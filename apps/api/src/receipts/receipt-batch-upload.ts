import {
  BadRequestException,
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  PayloadTooLargeException,
} from '@nestjs/common';
import busboy from 'busboy';
import type { Request } from 'express';
import { type Readable, Transform } from 'node:stream';
import { finished } from 'node:stream/promises';
import {
  type ImageFailure,
  ImageQrError,
  MAX_IMAGE_BYTES,
  readReceiptUidFromImage,
  sanitizeFileName,
} from './image-qr.js';

const MAX_FILES = 100;
const MAX_REQUEST_BYTES = MAX_FILES * MAX_IMAGE_BYTES + 1024 * 1024;
type PhotoFailure = ImageFailure | 'PAYLOAD_TOO_LARGE';

export type BatchPhoto = { fileName: string } & (
  { uid: string } | { failureReason: PhotoFailure }
);
export type BatchUploadRequest = Request & { receiptPhotos: BatchPhoto[] };

async function decodePhoto(
  stream: Readable & { truncated?: boolean },
  originalName: string | undefined,
): Promise<BatchPhoto> {
  const fileName = sanitizeFileName(originalName);
  const chunks: Buffer[] = [];

  try {
    for await (const chunk of stream as AsyncIterable<Buffer>)
      chunks.push(chunk);
    if (stream.truncated)
      return { fileName, failureReason: 'PAYLOAD_TOO_LARGE' };
    const image = Buffer.concat(chunks);
    chunks.length = 0;
    try {
      return { fileName, uid: await readReceiptUidFromImage(image) };
    } catch (error) {
      return {
        fileName,
        failureReason:
          error instanceof ImageQrError ? error.reason : 'IMAGE_CORRUPT',
      };
    }
  } finally {
    chunks.length = 0;
  }
}

/** Streams multipart photos through the decoder in order, with backpressure during decoding. */
@Injectable()
export class ReceiptBatchUpload implements NestInterceptor {
  async intercept(context: ExecutionContext, next: CallHandler) {
    const request = context.switchToHttp().getRequest<BatchUploadRequest>();
    if (!request.is('multipart/form-data')) throw new BadRequestException();
    if (Number(request.headers['content-length']) > MAX_REQUEST_BYTES)
      throw new PayloadTooLargeException();

    let parser: ReturnType<typeof busboy>;
    try {
      parser = busboy({
        headers: request.headers,
        limits: {
          files: MAX_FILES,
          fileSize: MAX_IMAGE_BYTES + 1,
          fields: 3,
          fieldSize: 1024,
          parts: MAX_FILES + 4,
        },
      });
    } catch {
      throw new BadRequestException();
    }

    const fields: Record<string, string> = {};
    const photos: Promise<BatchPhoto>[] = [];
    let last = Promise.resolve();
    let invalid = false;
    let overLimit = false;
    let bytes = 0;
    const limiter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > MAX_REQUEST_BYTES) {
          overLimit = true;
          callback(new Error('Batch upload too large'));
          return;
        }
        callback(null, chunk);
      },
    });

    parser.on('file', (field, stream, { filename }) => {
      stream.on('error', () => undefined);
      if (field !== 'images') {
        invalid = true;
        stream.resume();
        return;
      }
      const photo = last.then(() => decodePhoto(stream, filename));
      photos.push(photo);
      last = photo.then(
        () => undefined,
        () => undefined,
      );
    });
    parser.on('field', (field, value, { nameTruncated, valueTruncated }) => {
      if (
        !['accountId', 'beneficiaryId', 'affectsBalance'].includes(field) ||
        Object.hasOwn(fields, field) ||
        nameTruncated ||
        valueTruncated
      ) {
        invalid = true;
        return;
      }
      fields[field] = value;
    });
    parser.on('filesLimit', () => {
      overLimit = true;
    });
    parser.on('fieldsLimit', () => {
      invalid = true;
    });
    parser.on('partsLimit', () => {
      overLimit = true;
    });

    const abort = () => parser.destroy(new Error('Incomplete batch upload'));
    const upload = finished(parser, { cleanup: true });
    request.once('aborted', abort);
    request.once('error', abort);
    limiter.once('error', abort);
    try {
      if (request.destroyed && !request.complete) abort();
      else request.pipe(limiter).pipe(parser);
      await upload;
      if (overLimit) throw new PayloadTooLargeException();
      if (invalid || !photos.length) throw new BadRequestException();
      request.receiptPhotos = await Promise.all(photos);
      request.body = fields;
    } catch {
      if (overLimit) throw new PayloadTooLargeException();
      throw new BadRequestException();
    } finally {
      request.unpipe(limiter);
      limiter.destroy();
      request.off('aborted', abort);
      request.off('error', abort);
      if (!request.complete) request.resume();
      await last;
    }
    return next.handle();
  }
}

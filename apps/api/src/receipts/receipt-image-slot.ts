import { type CallHandler, type ExecutionContext, HttpException, HttpStatus, Injectable, type NestInterceptor } from '@nestjs/common';
import { defer, finalize } from 'rxjs';

/** Reserve one slot per API process before the multipart parser starts buffering a photo. */
@Injectable()
export class ReceiptImageSlot implements NestInterceptor {
  private static busy = false;

  intercept(context: ExecutionContext, next: CallHandler) {
    if (ReceiptImageSlot.busy) {
      throw new HttpException(
        { error: 'RECEIPT_IMAGE_BUSY', message: 'Another receipt image is being processed' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    ReceiptImageSlot.busy = true;
    const request = context.switchToHttp().getRequest<{ file?: { buffer?: Buffer } }>();
    return defer(() => next.handle()).pipe(finalize(() => {
      if (request.file) delete request.file.buffer;
      ReceiptImageSlot.busy = false;
    }));
  }
}

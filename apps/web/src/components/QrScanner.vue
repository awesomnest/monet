<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Camera, Flashlight, FlashlightOff, X } from '@lucide/vue'
import { cameraAvailable, cameraProblemOf, type CameraProblem } from '@/utils/camera'
import { toReceiptId } from '@/utils/receipts'

/**
 * Reads the QR code in the browser. Only the text of the code is passed on, never a picture:
 * the video frames stay in this component and are not sent or stored anywhere.
 */
const emit = defineEmits<{ code: [uid: string]; close: []; takePhoto: [] }>()
const { t } = useI18n()

const video = ref<HTMLVideoElement | null>(null)
const heading = ref<HTMLHeadingElement | null>(null)
const starting = ref(true)
const problem = ref<CameraProblem | null>(null)
const torchAvailable = ref(false)
const torchOn = ref(false)

interface WakeLockSentinelLike {
  released?: boolean
  release: () => Promise<void>
  addEventListener?: (type: 'release', listener: () => void) => void
}

let stream: MediaStream | null = null
let timer: ReturnType<typeof setTimeout> | undefined
let wakeLock: WakeLockSentinelLike | null = null
let stopped = false

async function acquireWakeLock(): Promise<void> {
  if (stopped || (wakeLock && !wakeLock.released)) return
  const api = (navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> } }).wakeLock
  if (!api || typeof api.request !== 'function') return
  try {
    const sentinel = await api.request('screen')
    if (stopped) {
      await sentinel.release().catch(() => undefined)
      return
    }
    sentinel.addEventListener?.('release', () => {
      if (wakeLock === sentinel) wakeLock = null
    })
    wakeLock = sentinel
  } catch {
    // Wake Lock is optional (battery saver / unsupported browser); scanning continues normally.
  }
}

function releaseWakeLock(): void {
  const sentinel = wakeLock
  wakeLock = null
  if (sentinel) void sentinel.release().catch(() => undefined)
}

function onVisibilityChange(): void {
  if (!document.hidden && stream && !stopped) {
    void acquireWakeLock()
  }
}

interface Detector {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>
}

async function makeDetector(): Promise<Detector> {
  // The browser's own detector is used where it exists (Chrome on Android). Elsewhere a WebAssembly
  // reader is loaded from this app, not from a CDN, so scanning works without any third party.
  const native = (globalThis as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector
  if (native) {
    try {
      return new native({ formats: ['qr_code'] })
    } catch {
      // Falls through to the WebAssembly reader.
    }
  }
  const [{ BarcodeDetector, prepareZXingModule }, wasm] = await Promise.all([
    import('barcode-detector/ponyfill'),
    import('zxing-wasm/reader/zxing_reader.wasm?url'),
  ])
  prepareZXingModule({
    overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasm.default : prefix + path) },
    fireImmediately: false,
  })
  return new BarcodeDetector({ formats: ['qr_code'] })
}

async function start(): Promise<void> {
  const unavailable = cameraAvailable({ isSecureContext: globalThis.isSecureContext, mediaDevices: navigator.mediaDevices })
  if (unavailable) {
    problem.value = unavailable
    starting.value = false
    return
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
    if (stopped) return stop()
    const el = video.value
    if (!el) return stop()
    el.srcObject = stream
    await el.play()
    void acquireWakeLock()
    const track = stream.getVideoTracks()[0]
    const caps = track?.getCapabilities?.() as ({ torch?: boolean } | undefined)
    torchAvailable.value = Boolean(caps?.torch)
    const detector = await makeDetector()
    starting.value = false
    scan(detector)
  } catch (e) {
    problem.value = cameraProblemOf(e)
    starting.value = false
    stop()
  }
}

async function toggleTorch(): Promise<void> {
  const track = stream?.getVideoTracks()[0]
  if (!track || !torchAvailable.value) return
  const next = !torchOn.value
  try {
    await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] })
    torchOn.value = next
  } catch {
    torchAvailable.value = false
    torchOn.value = false
  }
}

function switchToPhoto(): void {
  stop()
  emit('takePhoto')
}

function scan(detector: Detector): void {
  const el = video.value
  if (stopped || !el) return
  const next = () => {
    timer = setTimeout(() => scan(detector), 200)
  }
  if (el.readyState < 2) return next()
  detector
    .detect(el)
    .then((found) => {
      for (const f of found) {
        // Only a receipt code is accepted. Any other QR code is ignored and never leaves this component.
        const uid = toReceiptId(f.rawValue)
        if (uid) {
          stop()
          emit('code', uid)
          return
        }
      }
      next()
    })
    .catch(next)
}

function stop(): void {
  stopped = true
  clearTimeout(timer)
  releaseWakeLock()
  torchOn.value = false
  torchAvailable.value = false
  stream?.getTracks().forEach((track) => track.stop())
  stream = null
  if (video.value) video.value.srcObject = null
}

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange)
  heading.value?.focus()
  void start()
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange)
  stop()
})
</script>

<template>
  <section class="monet-panel monet-stack">
    <header class="monet-toolbar scanner-heading">
      <h2 ref="heading" tabindex="-1">{{ t('receipts.upload.camera.title') }}</h2>
      <div class="scanner-controls">
        <button
          v-if="torchAvailable"
          type="button"
          class="monet-icon-button"
          :aria-pressed="torchOn"
          :aria-label="t(torchOn ? 'receipts.upload.camera.torchOff' : 'receipts.upload.camera.torchOn')"
          @click="toggleTorch"
        >
          <component :is="torchOn ? FlashlightOff : Flashlight" :size="18" aria-hidden="true" />
        </button>
        <button type="button" class="monet-icon-button" :aria-label="t('receipts.upload.camera.close')" @click="emit('close')">
          <X :size="18" aria-hidden="true" />
        </button>
      </div>
    </header>
    <p v-if="problem" class="monet-notice monet-notice--warning" role="alert">{{ t('receipts.upload.camera.' + problem) }}</p>
    <template v-else>
      <video ref="video" class="scanner-video" playsinline muted />
      <p v-if="starting" class="monet-muted" role="status">{{ t('receipts.upload.camera.starting') }}</p>
    </template>
    <div class="monet-actions">
      <button type="button" class="monet-button" @click="switchToPhoto">
        <Camera :size="18" aria-hidden="true" />{{ t('capture.takePhotoInstead') }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.scanner-heading { margin: 0; }
.scanner-controls { display: flex; gap: 0.375rem; }
.scanner-video { width: 100%; max-height: 60dvh; background: #000; object-fit: contain; }
</style>

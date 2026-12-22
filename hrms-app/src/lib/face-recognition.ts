// Real face recognition. Each face is turned into 128 numbers by a trained neural network
// (face-api, FaceNet-style). Two photos of the same person give numbers that are close together;
// different people are far apart. This replaces the old brightness-and-edge profile, which could
// not tell people apart.

export const FACE_MODEL_VERSION = 'v5.0-faceapi-128'

// Distance between two faces. Same person is usually 0.2 to 0.4; different people are 0.6 or more.
// Lower is stricter. Raise to 0.55 only if real employees are being rejected too often.
export const MAX_FACE_DISTANCE = 0.5

type FaceApi = typeof import('@vladmandic/face-api')
let loading: Promise<FaceApi> | null = null

function loadFaceApi(): Promise<FaceApi> {
  if (!loading) {
    loading = (async () => {
      const faceapi = await import('@vladmandic/face-api')
      let ok = false
      try {
        ok = await faceapi.tf.setBackend('webgl')
      } catch {
        ok = false
      }
      if (!ok) await faceapi.tf.setBackend('cpu')
      await faceapi.tf.ready()

      // Your own copy in public/models is used first. If it is missing, fetch the same model files
      // from the CDN so face recognition still works.
      const sources = [`${import.meta.env.BASE_URL}models`, 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model']
      let lastError: unknown
      for (const url of sources) {
        try {
          await Promise.all([
            faceapi.nets.tinyFaceDetector.loadFromUri(url),
            faceapi.nets.faceLandmark68Net.loadFromUri(url),
            faceapi.nets.faceRecognitionNet.loadFromUri(url),
          ])
          lastError = undefined
          break
        } catch (err) {
          lastError = err
        }
      }
      if (lastError) throw lastError
      return faceapi
    })()
    loading.catch(() => {
      loading = null // allow a retry after a failed load
    })
  }
  return loading
}

export interface DescriptorResult {
  descriptor: number[] | null
  reason?: string
}

export async function getFaceDescriptor(video: HTMLVideoElement | HTMLCanvasElement): Promise<DescriptorResult> {
  let faceapi: FaceApi
  try {
    faceapi = await loadFaceApi()
  } catch (err) {
    console.error('Face models failed to load:', err)
    const detail = err instanceof Error ? err.message : String(err)
    return {
      descriptor: null,
      reason: `Face models could not be loaded: ${detail.slice(0, 140)} (tried ${import.meta.env.BASE_URL}models and the CDN)`,
    }
  }

  const found = await faceapi
    .detectAllFaces(video, new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.5 }))
    .withFaceLandmarks()
    .withFaceDescriptors()

  if (found.length === 0) return { descriptor: null, reason: 'No face found. Look straight at the camera in good light.' }
  if (found.length > 1) return { descriptor: null, reason: 'More than one face is visible. Only you should be in the frame.' }

  const width = (video as HTMLVideoElement).videoWidth || (video as HTMLCanvasElement).width || 1
  if (found[0].detection.box.width < width * 0.18) {
    return { descriptor: null, reason: 'Move closer to the camera.' }
  }
  return { descriptor: Array.from(found[0].descriptor) }
}

const distance = (a: number[], b: number[]) => {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2
  return Math.sqrt(sum)
}

// Averages a few frames when registering, so the saved face is steady. Frames that disagree are rejected.
export async function getAveragedDescriptor(
  video: HTMLVideoElement | HTMLCanvasElement,
  samples = 3,
  gapMs = 250
): Promise<DescriptorResult> {
  const taken: number[][] = []
  let lastReason: string | undefined
  for (let i = 0; i < samples; i++) {
    const r = await getFaceDescriptor(video)
    if (r.descriptor) taken.push(r.descriptor)
    else lastReason = r.reason
    if (i < samples - 1) await new Promise((res) => setTimeout(res, gapMs))
  }
  if (taken.length < 2) return { descriptor: null, reason: lastReason || 'Could not read your face clearly. Try again.' }

  for (let i = 1; i < taken.length; i++) {
    if (distance(taken[0], taken[i]) > 0.4) {
      return { descriptor: null, reason: 'Please hold still and look straight at the camera.' }
    }
  }
  const avg = taken[0].map((_, k) => taken.reduce((s, d) => s + d[k], 0) / taken.length)
  return { descriptor: avg }
}

export function compareDescriptors(live: number[], stored: number[]) {
  if (!live?.length || live.length !== stored?.length) return { isMatch: false, distance: 9, confidence: 0 }
  const d = distance(live, stored)
  return {
    isMatch: d < MAX_FACE_DISTANCE,
    distance: Number(d.toFixed(3)),
    // 0.5 maps to 60%, which matches the threshold shown on screen
    confidence: Math.round(Math.max(1, Math.min(99, 99 - d * 78))),
  }
}

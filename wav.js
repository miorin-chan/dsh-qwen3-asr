const INVALID_WAV = 'Expected a 16 kHz mono PCM16 WAV recording'

/**
 * Parse a 16 kHz mono signed 16-bit PCM WAV buffer into a fresh Float32Array.
 * Walks RIFF chunks with 2-byte alignment so metadata chunks (JUNK, LIST, bext)
 * or extended fmt chunks are handled safely without assuming a 44-byte header.
 */
export function readWavPcm16Mono16k(input) {
  if (!(input instanceof Uint8Array)) throw new Error(INVALID_WAV)
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength)
  if (view.byteLength < 12) throw new Error(INVALID_WAV)
  const tag = (offset) => String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  )
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error(INVALID_WAV)
  let hasFmt = false
  let offset = 12
  while (offset + 8 <= view.byteLength) {
    const id = tag(offset)
    const size = view.getUint32(offset + 4, true)
    const payload = offset + 8
    const end = payload + size
    if (end > view.byteLength) throw new Error(INVALID_WAV)
    if (id === 'fmt ') {
      if (size < 16) throw new Error(INVALID_WAV)
      const audioFormat = view.getUint16(payload, true)
      const numChannels = view.getUint16(payload + 2, true)
      const sampleRate = view.getUint32(payload + 4, true)
      const blockAlign = view.getUint16(payload + 12, true)
      const bitsPerSample = view.getUint16(payload + 14, true)
      if (audioFormat !== 1 || numChannels !== 1 || sampleRate !== 16_000
          || bitsPerSample !== 16 || blockAlign !== 2) {
        throw new Error(INVALID_WAV)
      }
      hasFmt = true
    } else if (id === 'data') {
      if (!hasFmt || size % 2 !== 0) throw new Error(INVALID_WAV)
      const frames = size / 2
      const pcm = new Float32Array(frames)
      for (let i = 0; i < frames; i++) {
        pcm[i] = view.getInt16(payload + i * 2, true) / 32768
      }
      return pcm
    }
    offset = end + (size & 1)
  }
  throw new Error(INVALID_WAV)
}

// Keep in sync with index.js: strip only recognized Qwen language headers, never dictation text.
const MODEL_LANGUAGE_LABELS = new Set([
  'Chinese', 'English', 'Cantonese', 'Arabic', 'German', 'French', 'Spanish',
  'Portuguese', 'Indonesian', 'Italian', 'Korean', 'Russian', 'Thai', 'Vietnamese',
  'Japanese', 'Turkish', 'Hindi', 'Malay', 'Dutch', 'Swedish', 'Danish', 'Finnish',
  'Polish', 'Czech', 'Filipino', 'Persian', 'Greek', 'Romanian', 'Hungarian',
  'Macedonian', 'None',
])

/**
 * Split long mono PCM into zero-copy Float32Array slices at low-energy silence valleys.
 * Clips at or below thresholdSeconds are returned untouched as a single-element array.
 */
export function splitPcmAtSilence(pcm, {
  sampleRate = 16_000,
  thresholdSeconds = 60,
  targetSeconds = 50,
  maxChunkSeconds = 58,
  searchSeconds = 8,
  minTailSeconds = 10,
  frameMs = 50,
} = {}) {
  if (!(pcm instanceof Float32Array)) {
    throw new TypeError('Expected PCM audio as a Float32Array')
  }
  if (pcm.length <= thresholdSeconds * sampleRate) return [pcm]

  const maxChunkSamples = Math.floor(maxChunkSeconds * sampleRate)
  const targetSamples = Math.round(targetSeconds * sampleRate)
  const searchSamples = Math.round(searchSeconds * sampleRate)
  const minTailSamples = Math.round(minTailSeconds * sampleRate)
  const frameSamples = Math.max(1, Math.round(sampleRate * frameMs / 1000))

  const chunks = []
  let start = 0
  while (pcm.length - start > maxChunkSamples) {
    const maxSplit = Math.min(start + maxChunkSamples, pcm.length - minTailSamples)
    const preferredStart = start + targetSamples - searchSamples
    let split = Math.min(pcm.length, start + maxChunkSamples)
    if (maxSplit > start) {
      const searchStart = Math.max(start, Math.min(preferredStart, maxSplit))
      if (maxSplit - searchStart >= frameSamples) {
        let bestEnergy = Infinity
        for (let offset = searchStart; offset + frameSamples <= maxSplit; offset += frameSamples) {
          let energy = 0
          for (let i = offset; i < offset + frameSamples; i++) {
            const sample = pcm[i]
            energy += sample * sample
          }
          if (energy < bestEnergy) {
            bestEnergy = energy
            split = offset + Math.floor(frameSamples / 2)
          }
        }
      } else {
        split = maxSplit
      }
    }
    if (split <= start) split = Math.min(pcm.length, start + Math.max(1, maxChunkSamples))
    chunks.push(pcm.subarray(start, split))
    start = split
  }
  if (start < pcm.length) chunks.push(pcm.subarray(start))
  return chunks
}

function stripQwenLanguageHeader(raw) {
  const text = String(raw ?? '').trim()
  const header = /^language[ \t]+([A-Za-z]+)[ \t\r\n]*<asr_text>/.exec(text)
  return header && MODEL_LANGUAGE_LABELS.has(header[1])
    ? text.slice(header[0].length).trim()
    : text
}

/**
 * Join per-chunk transcripts after removing recognized leading Qwen language headers.
 * Inserts a space only across ASCII alphanumeric word boundaries.
 */
export function joinChunkTranscripts(parts) {
  if (!Array.isArray(parts)) return ''
  let result = ''
  for (const part of parts) {
    const text = stripQwenLanguageHeader(part)
    if (!text) continue
    if (!result) {
      result = text
    } else {
      const needsSpace = /[A-Za-z0-9]$/.test(result) && /^[A-Za-z0-9]/.test(text)
      result += needsSpace ? ` ${text}` : text
    }
  }
  return result
}

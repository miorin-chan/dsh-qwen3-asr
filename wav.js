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

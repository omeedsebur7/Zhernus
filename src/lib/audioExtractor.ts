export interface AudioWavChunk {
  index: number;
  blob: Blob;
  startOffsetSec: number;
  durationSec: number;
  sizeBytes: number;
}

const TARGET_SAMPLE_RATE = 16000;
const MAX_CHUNK_SECONDS = 600; // 10 minutes (~19.2 MB at 16kHz 16-bit Mono, well under Groq's 25 MB limit)
const SILENCE_SEARCH_WINDOW_SEC = 15;

/**
 * Extracts audio directly in-browser using native Web Audio API (AudioContext + OfflineAudioContext),
 * downsampling to 16kHz Mono 16-bit PCM WAV (~1.92 MB/minute) and splitting into ~10-minute chunks
 * at low-energy silence points while tracking each chunk's exact sample-accurate time offset.
 */
export async function extractAudioChunksTo16kMonoWav(
  source: File | Blob | ArrayBuffer,
  onProgress?: (percent: number, detail: string) => void,
  signal?: AbortSignal
): Promise<{ chunks: AudioWavChunk[]; totalDurationSec: number }> {
  throwIfAborted(signal);
  onProgress?.(5, 'خوێندنەوەی داتای دەنگی ڤیدیۆکە...');

  let rawBuffer: ArrayBuffer;
  if (source instanceof ArrayBuffer) {
    rawBuffer = source;
  } else {
    rawBuffer = await source.arrayBuffer();
  }

  throwIfAborted(signal);
  onProgress?.(18, 'شیکردنەوەی تراکی دەنگ بە Web Audio API...');

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;

  if (!AudioCtx) {
    throw new Error('وێبگەڕەکەت پشتگیری Web Audio API ناکات.');
  }

  let audioCtx: AudioContext;
  try {
    audioCtx = new AudioCtx({ sampleRate: TARGET_SAMPLE_RATE });
  } catch {
    audioCtx = new AudioCtx();
  }

  let decodedBuffer: AudioBuffer;
  try {
    decodedBuffer = await audioCtx.decodeAudioData(rawBuffer);
  } catch {
    await safeCloseAudioContext(audioCtx);
    throw new Error(
      'نەتوانرا تراکی دەنگ لەم فایلە دەربهێنرێت (دڵنیابە ڤیدیۆکە دەنگی تێدایە و کۆدێکی ستانداردە).'
    );
  } finally {
    await safeCloseAudioContext(audioCtx);
  }

  throwIfAborted(signal);

  const srcRate = decodedBuffer.sampleRate;
  const totalFrames = decodedBuffer.length;
  const totalDurationSec = decodedBuffer.duration;

  if (totalFrames === 0 || totalDurationSec <= 0.1) {
    throw new Error('تراکی دەنگی ئەم ڤیدیۆیە بەتاڵە.');
  }

  // Compute smart chunk boundaries (~10 min each, snapping to quietest 200ms window near boundary)
  const boundariesFrames = computeSilenceAwareChunkBoundaries(decodedBuffer);
  const numChunks = boundariesFrames.length - 1;
  const chunks: AudioWavChunk[] = [];

  for (let i = 0; i < numChunks; i++) {
    throwIfAborted(signal);

    const startFrame = boundariesFrames[i];
    const endFrame = boundariesFrames[i + 1];
    const sliceFrames = endFrame - startFrame;
    const startOffsetSec = startFrame / srcRate;
    const sliceDurationSec = sliceFrames / srcRate;

    const pctBase = 25 + Math.round((i / numChunks) * 70);
    onProgress?.(
      pctBase,
      `گۆڕینی دەنگ بۆ 16kHz Mono WAV — بەشی ${i + 1} لە ${numChunks}...`
    );

    const targetFrames16k = Math.max(1, Math.round(sliceDurationSec * TARGET_SAMPLE_RATE));
    const offlineCtx = new OfflineAudioContext(1, targetFrames16k, TARGET_SAMPLE_RATE);

    const numChannels = decodedBuffer.numberOfChannels;
    const sliceBuffer = offlineCtx.createBuffer(numChannels, sliceFrames, srcRate);

    for (let ch = 0; ch < numChannels; ch++) {
      const dest = sliceBuffer.getChannelData(ch);
      if (typeof decodedBuffer.copyFromChannel === 'function') {
        decodedBuffer.copyFromChannel(dest, ch, startFrame);
      } else {
        dest.set(decodedBuffer.getChannelData(ch).subarray(startFrame, endFrame));
      }
    }

    const bufferSource = offlineCtx.createBufferSource();
    bufferSource.buffer = sliceBuffer;
    bufferSource.connect(offlineCtx.destination);
    bufferSource.start(0);

    const renderedMono16k = await offlineCtx.startRendering();
    const pcmFloat32 = renderedMono16k.getChannelData(0);
    const wavBlob = encodeMono16BitPcmWav(pcmFloat32, TARGET_SAMPLE_RATE);

    chunks.push({
      index: i,
      blob: wavBlob,
      startOffsetSec,
      durationSec: renderedMono16k.duration,
      sizeBytes: wavBlob.size,
    });
  }

  onProgress?.(100, `ئامادەکردنی دەنگ تەواو بوو (${chunks.length} بەش).`);
  return { chunks, totalDurationSec };
}

function computeSilenceAwareChunkBoundaries(buffer: AudioBuffer): number[] {
  const sampleRate = buffer.sampleRate;
  const totalFrames = buffer.length;
  const maxChunkFrames = Math.floor(MAX_CHUNK_SECONDS * sampleRate);

  if (totalFrames <= maxChunkFrames) {
    return [0, totalFrames];
  }

  const boundaries: number[] = [0];
  let cursor = 0;
  const primaryChannel = buffer.getChannelData(0);
  const windowFrames = Math.max(1, Math.floor(0.2 * sampleRate)); // 200ms energy window
  const stepFrames = Math.max(1, Math.floor(0.05 * sampleRate));  // 50ms scan step
  const searchBackFrames = Math.floor(SILENCE_SEARCH_WINDOW_SEC * sampleRate);

  while (cursor + maxChunkFrames < totalFrames) {
    const hardLimit = cursor + maxChunkFrames;
    // Avoid creating a tiny trailing chunk (< 20s) if close to end, unless hardLimit would exceed Groq's 25MB
    const remainingAfterHard = totalFrames - hardLimit;
    if (remainingAfterHard < Math.floor(20 * sampleRate)) {
      // Safe: 620s * 32000 B/s = 19.84 MB, still well under 25 MB
      break;
    }

    const searchStart = Math.max(cursor + Math.floor(60 * sampleRate), hardLimit - searchBackFrames);
    let bestSplit = hardLimit;
    let lowestEnergy = Number.POSITIVE_INFINITY;

    for (let pos = searchStart; pos + windowFrames <= hardLimit; pos += stepFrames) {
      let sumSq = 0;
      // Stride by 4 samples for ultra-fast RMS scan
      for (let j = pos; j < pos + windowFrames; j += 4) {
        const s = primaryChannel[j];
        sumSq += s * s;
      }
      if (sumSq < lowestEnergy) {
        lowestEnergy = sumSq;
        bestSplit = pos + Math.floor(windowFrames / 2);
      }
    }

    boundaries.push(bestSplit);
    cursor = bestSplit;
  }

  boundaries.push(totalFrames);
  return boundaries;
}

function encodeMono16BitPcmWav(samples: Float32Array, sampleRate: number): Blob {
  const numSamples = samples.length;
  const dataByteLength = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  // RIFF chunk descriptor
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(view, 8, 'WAVE');

  // fmt sub-chunk (16-bit Mono PCM)
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);             // Subchunk1Size (16 for PCM)
  view.setUint16(20, 1, true);              // AudioFormat (1 = PCM)
  view.setUint16(22, 1, true);              // NumChannels (1 = Mono)
  view.setUint32(24, sampleRate, true);     // SampleRate (16000)
  view.setUint32(28, sampleRate * 2, true); // ByteRate (SampleRate * NumChannels * BytesPerSample)
  view.setUint16(32, 2, true);              // BlockAlign (NumChannels * BytesPerSample)
  view.setUint16(34, 16, true);             // BitsPerSample (16)

  // data sub-chunk
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

async function safeCloseAudioContext(ctx: AudioContext): Promise<void> {
  try {
    if (ctx.state !== 'closed') {
      await ctx.close();
    }
  } catch {
    // Ignore close errors
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('پڕۆسەکە لەلایەن بەکارهێنەرەوە ڕاگیرا.', 'AbortError');
  }
}

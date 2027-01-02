/**
 * Whether a clip is effectively silent (RMS below `threshold`) - used to
 * skip transcribing an accidental tap or empty room, which Whisper would
 * otherwise "hear" as a stock phrase.
 */
export function isAudioSilent(samples: Float32Array, threshold = 0.006): boolean {
  if (samples.length === 0) return true;
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i] ?? 0;
    sumSquares += sample * sample;
  }
  return Math.sqrt(sumSquares / samples.length) < threshold;
}

/**
 * Whisper hallucinates stock phrases on silence/noise. Drop the output only
 * when the entire transcript is one of these, so genuinely saying "thank
 * you" mid-sentence still goes through. Letters of every script count, so a
 * transcript in Chinese, Japanese or Korean is never read as the empty one
 * (INF-608).
 */
// i18n-exempt: not shown (transcripts compared, never shown)
const STOCK_HALLUCINATIONS = new Set([
  "",
  "you",
  "thank you",
  "thanks",
  "thank you very much",
  "thanks for watching",
  "thank you for watching",
  "please subscribe",
  "subscribe",
  "bye",
  "bye bye",
  "okay",
  "ok",
  "music",
  "applause",
  "blank audio",
  "blankaudio",
]);

export function isLikelyHallucination(text: string): boolean {
  const normalized = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return STOCK_HALLUCINATIONS.has(normalized);
}

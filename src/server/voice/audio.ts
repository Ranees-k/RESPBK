export const INPUT_SAMPLE_RATE = 16_000;
export const OUTPUT_SAMPLE_RATE = 24_000;
export const MAX_PCM_CHUNK_BYTES = INPUT_SAMPLE_RATE * 2;
export const MAX_PCM_BYTES_PER_SECOND = INPUT_SAMPLE_RATE * 2 * 2;

export function asPcmChunk(payload: unknown): Buffer | null {
  const buffer = toBuffer(payload);
  if (!buffer) return null;
  if (buffer.length < 2 || buffer.length > MAX_PCM_CHUNK_BYTES || buffer.length % 2 !== 0) return null;
  return buffer;
}

export function allowAudioRate(bytesSoFar: number, nextBytes: number) {
  return bytesSoFar + nextBytes <= MAX_PCM_BYTES_PER_SECOND;
}

export function safeVoiceError(error: unknown, secret = ""): string {
  const raw = readError(error);
  const cleaned = secret ? raw.split(secret).join("[redacted]") : raw;
  if (/not set|not configured/i.test(cleaned)) {
    return "Voice is not configured yet. Add GEMINI_API_KEY on the server.";
  }
  if (/api key|unauth|permission denied|401|403/i.test(cleaned)) {
    return "Gemini rejected the voice connection. Check GEMINI_API_KEY.";
  }
  if (/not found|404|is not supported|unsupported model/i.test(cleaned)) {
    return "The configured Gemini Live model is not available.";
  }
  if (/ENOTFOUND|ECONN|EAI_AGAIN|network|fetch failed|timed out|socket/i.test(cleaned)) {
    return "The voice service could not reach Gemini. Try again.";
  }
  return "The voice conversation stopped. Start it again.";
}

export function redactedVoiceDetail(error: unknown, secret = "") {
  const raw = readError(error);
  const cleaned = (secret ? raw.split(secret).join("[redacted]") : raw).replace(/\s+/g, " ").trim();
  return cleaned.slice(0, 180);
}

function readError(error: unknown) {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const record = error as { message?: unknown; error?: unknown };
    if (typeof record.message === "string") return record.message;
    if (record.error instanceof Error) return record.error.message;
  }
  return "";
}

function toBuffer(payload: unknown) {
  if (Buffer.isBuffer(payload)) return payload;
  if (payload instanceof Uint8Array) return Buffer.from(payload);
  if (payload instanceof ArrayBuffer) return Buffer.from(payload);
  return null;
}

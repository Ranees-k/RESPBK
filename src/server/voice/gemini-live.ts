import { GoogleGenAI, Modality, type LiveServerMessage } from "@google/genai";
import { OUTPUT_SAMPLE_RATE, redactedVoiceDetail, safeVoiceError } from "./audio.js";

export const LIVE_MODEL = () => process.env.GEMINI_LIVE_MODEL?.trim() || "gemini-4-live";
export const LIVE_VOICE = () => process.env.GEMINI_LIVE_VOICE?.trim() || "Kore";
export const INPUT_MIME = "audio/pcm;rate=16000";

export type LiveHandlers = {
  onOpen: () => void;
  onAudio: (pcmBase64: string) => void;
  onInputTranscript: (text: string, finished: boolean) => void;
  onOutputTranscript: (text: string, finished: boolean) => void;
  onInterrupted: () => void;
  onTurnComplete: () => void;
  onError: (message: string) => void;
  onClose: () => void;
};

export type LiveConnection = {
  sendPcm: (chunk: Buffer) => void;
  close: () => void;
};

export function geminiLiveConfigured() {
  return (process.env.GEMINI_API_KEY?.trim() ?? "") !== "";
}

export async function connectGeminiLive(prompt: string, handlers: LiveHandlers): Promise<LiveConnection> {
  const apiKey = process.env.GEMINI_API_KEY?.trim() ?? "";
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set");
  const ai = new GoogleGenAI({
    apiKey,
    apiVersion: "v1beta",
    httpOptions: { apiVersion: "v1beta" },
  });
  let closed = false;
  const session = await ai.live.connect({
    model: LIVE_MODEL(),
    config: {
      responseModalities: [Modality.AUDIO],
      systemInstruction: prompt,
      speechConfig: {
        languageCode: "ml-IN",
        voiceConfig: { prebuiltVoiceConfig: { voiceName: LIVE_VOICE() } },
      },
      inputAudioTranscription: { languageCodes: ["ml-IN", "en-IN"] },
      outputAudioTranscription: {},
    },
    callbacks: {
      onopen: () => handlers.onOpen(),
      onmessage: (message) => dispatchLiveMessage(message, handlers),
      onerror: (event) => handlers.onError(safeVoiceError(event, apiKey)),
      onclose: () => {
        if (!closed) handlers.onClose();
      },
    },
  });
  return {
    sendPcm(chunk) {
      if (closed) return;
      session.sendRealtimeInput({
        audio: { data: chunk.toString("base64"), mimeType: INPUT_MIME },
      });
    },
    close() {
      if (closed) return;
      closed = true;
      session.close();
    },
  };
}

export function dispatchLiveMessage(message: LiveServerMessage, handlers: LiveHandlers) {
  if (message.goAway) {
    handlers.onError("The voice session reached its time limit. Start again to continue.");
    return;
  }
  const content = message.serverContent;
  if (!content) return;
  if (content.interrupted) handlers.onInterrupted();
  for (const part of content.modelTurn?.parts ?? []) {
    const inline = part.inlineData;
    const mime = inline?.mimeType ?? "";
    const data = inline?.data;
    if (typeof data === "string" && data.length > 0 && mime.startsWith("audio/pcm")) {
      handlers.onAudio(data);
    }
  }
  const interim = content.interimInputTranscription;
  if (interim?.text) handlers.onInputTranscript(interim.text, false);
  const input = content.inputTranscription;
  if (input?.text) handlers.onInputTranscript(input.text, input.finished !== false);
  const output = content.outputTranscription;
  if (output?.text) handlers.onOutputTranscript(output.text, output.finished === true);
  if (content.turnComplete) handlers.onTurnComplete();
}

export function logVoiceFailure(error: unknown) {
  const secret = process.env.GEMINI_API_KEY?.trim() ?? "";
  const detail = redactedVoiceDetail(error, secret);
  console.error(detail ? `voice session error: ${detail}` : "voice session error");
}

export { OUTPUT_SAMPLE_RATE };

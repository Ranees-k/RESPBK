import { describe, expect, it, vi } from "vitest";
import { asPcmChunk, safeVoiceError } from "./audio.js";
import { dispatchLiveMessage } from "./gemini-live.js";
import { receptionistPrompt } from "./prompt.js";
import { VoiceSessionService, type VoiceEmit } from "./voice-session.service.js";
import type { Viewer } from "../viewer.js";
import type { TenantRecord } from "../tenant.service.js";
import type { LiveServerMessage } from "@google/genai";

const viewer: Viewer = {
  sub: "voice-test",
  stage: "production",
  name: "Meera",
  email: "meera@example.com",
  simulated: false,
  kind: "person",
  role: "manager",
  homeTenantId: "11111111-1111-4111-8111-111111111111",
};

const tenant: TenantRecord = {
  id: viewer.homeTenantId!,
  owner_sub: "platform",
  stage: "production",
  name: "ABC Dental Clinic",
  slug: "abc-dental",
  industry: "clinic",
  timezone: "Asia/Kolkata",
};

function emit(): VoiceEmit & { errors: string[]; endings: string[]; audioCount: number; readyCount: number } {
  const sink = {
    errors: [] as string[],
    endings: [] as string[],
    audioCount: 0,
    readyCount: 0,
    ready() {
      sink.readyCount += 1;
    },
    audio() {
      sink.audioCount += 1;
    },
    transcript() {},
    interrupted() {},
    turnComplete() {},
    error(message: string) {
      sink.errors.push(message);
    },
    ended(message?: string) {
      sink.endings.push(message ?? "");
    },
  };
  return sink;
}

describe("voice receptionist", () => {
  it("keeps the Kannur receptionist prompt free of secrets and names the business", () => {
    const prompt = receptionistPrompt({ businessName: tenant.name, industry: "clinic", timezone: "Asia/Kolkata" });
    expect(prompt).toContain("ABC Dental Clinic");
    expect(prompt).toContain("Kannur");
    expect(prompt).toContain("നാളെ ഒരു appointment കിട്ടുമോ?");
    expect(prompt).not.toMatch(/AIza|api[_-]?key/i);
  });

  it("accepts 16-bit PCM chunks and rejects anything else", () => {
    expect(asPcmChunk(Buffer.alloc(3200))).toHaveLength(3200);
    expect(asPcmChunk(Buffer.alloc(1))).toBeNull();
    expect(asPcmChunk(Buffer.alloc(3))).toBeNull();
    expect(asPcmChunk(Buffer.alloc(16_000 * 2 + 2))).toBeNull();
    expect(asPcmChunk("not-audio")).toBeNull();
  });

  it("hides the API key and maps connection failures", () => {
    expect(safeVoiceError(new Error("request failed for key sk-live-secret"), "sk-live-secret")).toBe(
      "The voice conversation stopped. Start it again.",
    );
    expect(safeVoiceError(new Error("401 API key not valid. sk-live-secret"), "sk-live-secret")).toBe(
      "Gemini rejected the voice connection. Check GEMINI_API_KEY.",
    );
    expect(safeVoiceError(new Error("getaddrinfo ENOTFOUND generativelanguage.googleapis.com"))).toBe(
      "The voice service could not reach Gemini. Try again.",
    );
    expect(safeVoiceError(new Error("GEMINI_API_KEY is not set"))).toBe(
      "Voice is not configured yet. Add GEMINI_API_KEY on the server.",
    );
  });

  it("forwards spoken audio from a live message and ignores other parts", () => {
    const sink = emit();
    dispatchLiveMessage(
      {
        serverContent: {
          modelTurn: { parts: [{ text: "hello" }, { inlineData: { data: "AQID", mimeType: "audio/pcm;rate=24000" } }] },
          inputTranscription: { text: "നാളെ", finished: true },
          interrupted: true,
        },
      } as LiveServerMessage,
      {
        onOpen: () => {},
        onAudio: (pcm) => expect(pcm).toBe("AQID"),
        onInputTranscript: (text, finished) => {
          expect(text).toBe("നാളെ");
          expect(finished).toBe(true);
        },
        onOutputTranscript: () => {},
        onInterrupted: () => sink.interrupted(),
        onTurnComplete: () => {},
        onError: () => {},
        onClose: () => {},
      },
    );
  });

  it("opens one live session, replaces a duplicate, and refuses a busy desk", async () => {
    const connections: { closed: boolean; pcm: Buffer[] }[] = [];
    const service = new VoiceSessionService();
    service.useDeps({
      findTenant: async () => tenant,
      configured: () => true,
      connect: async () => {
        const connection = { closed: false, pcm: [] as Buffer[] };
        connections.push(connection);
        return {
          sendPcm(chunk) {
            connection.pcm.push(chunk);
          },
          close() {
            connection.closed = true;
          },
        };
      },
    });
    const first = emit();
    await service.start(viewer, "socket-1", tenant.id, first);
    expect(first.readyCount).toBe(1);
    service.sendAudio("socket-1", Buffer.alloc(320));
    expect(connections[0]?.pcm).toHaveLength(1);
    service.sendAudio("socket-1", Buffer.alloc(1));
    expect(connections[0]?.pcm).toHaveLength(1);

    const second = emit();
    await service.start(viewer, "socket-2", tenant.id, second);
    expect(connections[0]?.closed).toBe(true);
    expect(first.endings[0]).toContain("somewhere else");
    expect(service.activeCount()).toBe(1);

    service.stop("socket-2");
    expect(connections[1]?.closed).toBe(true);
    expect(service.activeCount()).toBe(0);

    const busy = new VoiceSessionService();
    busy.useDeps({
      findTenant: async () => tenant,
      configured: () => true,
      connect: async () => ({ sendPcm() {}, close() {} }),
    });
    for (let index = 0; index < 12; index += 1) {
      await busy.start({ ...viewer, sub: `person-${index}` }, `socket-${index}`, tenant.id, emit());
    }
    const rejected = emit();
    await busy.start({ ...viewer, sub: "person-extra" }, "socket-extra", tenant.id, rejected);
    expect(rejected.errors[0]).toMatch(/busy/i);
    expect(busy.activeCount()).toBe(12);
  });

  it("does not open Gemini when the key is missing and reports a failed connection", async () => {
    const connect = vi.fn();
    const missing = new VoiceSessionService();
    missing.useDeps({
      findTenant: async () => tenant,
      configured: () => false,
      connect,
    });
    const sink = emit();
    await missing.start(viewer, "socket-a", tenant.id, sink);
    expect(connect).not.toHaveBeenCalled();
    expect(sink.errors[0]).toMatch(/GEMINI_API_KEY/);

    const failed = new VoiceSessionService();
    failed.useDeps({
      findTenant: async () => tenant,
      configured: () => true,
      connect: async () => {
        throw new Error("401 API key not valid");
      },
    });
    const errorSink = emit();
    await failed.start(viewer, "socket-b", tenant.id, errorSink);
    expect(errorSink.errors[0]).toMatch(/GEMINI_API_KEY/);
    expect(failed.activeCount()).toBe(0);
  });
});

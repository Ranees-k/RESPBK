import { Injectable } from "@nestjs/common";
import { findTenant } from "../tenant.service.js";
import type { Viewer } from "../viewer.js";
import { asPcmChunk, safeVoiceError } from "./audio.js";
import { connectGeminiLive, geminiLiveConfigured, logVoiceFailure, type LiveConnection } from "./gemini-live.js";
import { receptionistPrompt } from "./prompt.js";
import { clinicHours, formatResourceKnowledge, listResourceBriefs } from "../resource-brief.js";

const MAX_SESSIONS = 12;

export type VoiceEmit = {
  ready: () => void;
  audio: (pcm: Buffer) => void;
  transcript: (role: "user" | "agent", text: string, finished: boolean) => void;
  interrupted: () => void;
  turnComplete: () => void;
  error: (message: string) => void;
  ended: (message?: string) => void;
};

export type VoiceConnect = typeof connectGeminiLive;

type ActiveSession = {
  viewerSub: string;
  socketId: string;
  live: LiveConnection;
  emit: VoiceEmit;
};

export type VoiceDeps = {
  findTenant: typeof findTenant;
  connect: VoiceConnect;
  configured: () => boolean;
};

@Injectable()
export class VoiceSessionService {
  private readonly sessions = new Map<string, ActiveSession>();
  private readonly byViewer = new Map<string, string>();
  private readonly epoch = new Map<string, number>();
  private readonly audioBytes = new Map<string, { second: number; bytes: number }>();
  private deps: VoiceDeps = defaultDeps;

  useDeps(deps: VoiceDeps) {
    this.deps = deps;
  }

  async start(viewer: Viewer, socketId: string, tenantId: string, emit: VoiceEmit) {
    const epoch = (this.epoch.get(socketId) ?? 0) + 1;
    this.epoch.set(socketId, epoch);
    this.closeSocket(socketId);
    if (!this.deps.configured()) {
      emit.error("Voice is not configured yet. Add GEMINI_API_KEY on the server.");
      return;
    }
    if (this.sessions.size >= MAX_SESSIONS && !this.byViewer.has(viewer.sub)) {
      emit.error("The voice desk is busy. Try again in a moment.");
      return;
    }
    const previousSocket = this.byViewer.get(viewer.sub);
    if (previousSocket && previousSocket !== socketId) {
      this.closeSocket(previousSocket, "This conversation was opened somewhere else.");
    }
    const tenant = await this.deps.findTenant(viewer, tenantId);
    if (this.epoch.get(socketId) !== epoch) return;
    if (!tenant) {
      emit.error("That workspace is not available.");
      return;
    }
    let failed = false;
    try {
      const knowledge = await resourceKnowledge(tenantId);
      const live = await this.deps.connect(
        receptionistPrompt({
          businessName: tenant.name,
          industry: tenant.industry,
          timezone: tenant.timezone,
          resourceKnowledge: knowledge,
        }),
        {
          onOpen: () => {},
          onAudio: (pcmBase64) => {
            if (this.epoch.get(socketId) !== epoch) return;
            emit.audio(Buffer.from(pcmBase64, "base64"));
          },
          onInputTranscript: (text, finished) => emit.transcript("user", text, finished),
          onOutputTranscript: (text, finished) => emit.transcript("agent", text, finished),
          onInterrupted: () => emit.interrupted(),
          onTurnComplete: () => emit.turnComplete(),
          onError: (message) => {
            if (this.epoch.get(socketId) !== epoch || failed) return;
            failed = true;
            emit.error(message);
            this.closeSocket(socketId);
          },
          onClose: () => {
            if (this.epoch.get(socketId) !== epoch) return;
            if (!this.sessions.has(socketId)) return;
            this.closeSocket(socketId);
            emit.ended();
          },
        },
      );
      if (this.epoch.get(socketId) !== epoch) {
        live.close();
        return;
      }
      this.sessions.set(socketId, { viewerSub: viewer.sub, socketId, live, emit });
      this.byViewer.set(viewer.sub, socketId);
      emit.ready();
    } catch (error) {
      logVoiceFailure(error);
      if (!failed && this.epoch.get(socketId) === epoch) {
        failed = true;
        emit.error(safeVoiceError(error, process.env.GEMINI_API_KEY?.trim() ?? ""));
      }
    }
  }

  sendAudio(socketId: string, payload: unknown) {
    const session = this.sessions.get(socketId);
    const chunk = asPcmChunk(payload);
    if (!session || !chunk) return;
    const second = Math.floor(Date.now() / 1000);
    const window = this.audioBytes.get(socketId);
    const used = window && window.second === second ? window.bytes : 0;
    if (used + chunk.length > 64_000) return;
    this.audioBytes.set(socketId, { second, bytes: used + chunk.length });
    session.live.sendPcm(chunk);
  }

  stop(socketId: string) {
    this.epoch.set(socketId, (this.epoch.get(socketId) ?? 0) + 1);
    this.closeSocket(socketId);
    this.audioBytes.delete(socketId);
  }

  activeCount() {
    return this.sessions.size;
  }

  private closeSocket(socketId: string, message?: string) {
    const session = this.sessions.get(socketId);
    if (!session) return;
    this.sessions.delete(socketId);
    if (this.byViewer.get(session.viewerSub) === socketId) this.byViewer.delete(session.viewerSub);
    this.audioBytes.delete(socketId);
    try {
      session.live.close();
    } catch (error) {
      logVoiceFailure(error);
    }
    if (message) session.emit.ended(message);
  }
}

async function resourceKnowledge(tenantId: string) {
  try {
    const [hours, resources] = await Promise.all([clinicHours(tenantId), listResourceBriefs(tenantId)]);
    return formatResourceKnowledge(hours, resources);
  } catch {
    return "";
  }
}

const defaultDeps: VoiceDeps = {
  findTenant,
  connect: connectGeminiLive,
  configured: geminiLiveConfigured,
};

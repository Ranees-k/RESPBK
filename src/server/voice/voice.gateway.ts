import { Injectable } from "@nestjs/common";
import type { Server, Socket } from "socket.io";
import type { AuthService } from "../auth.service.js";
import { isUuid } from "../tenant.service.js";
import type { Viewer } from "../viewer.js";
import { VoiceSessionService, type VoiceEmit } from "./voice-session.service.js";

@Injectable()
export class VoiceGateway {
  constructor(private readonly sessions: VoiceSessionService) {}

  attach(io: Server, auth: AuthService) {
    const namespace = io.of("/voice");
    namespace.use(async (socket, next) => {
      const siteHeader = socket.request.headers["sec-fetch-site"];
      const site = Array.isArray(siteHeader) ? siteHeader[0] : siteHeader;
      if (site && site !== "same-origin" && site !== "none") {
        next(new Error("Cross-site socket blocked"));
        return;
      }
      const viewer = await auth.viewerFromRequest(socket.request.headers);
      if (!viewer) {
        next(new Error("Sign in required"));
        return;
      }
      socket.data.viewer = viewer;
      next();
    });
    namespace.on("connection", (socket) => {
      socket.on("voice:start", (payload: unknown) => {
        const viewer = socket.data.viewer as Viewer | undefined;
        const tenantId = readTenantId(payload);
        if (!viewer || !tenantId) {
          socket.emit("voice:error", { message: "Choose a workspace first." });
          return;
        }
        void this.sessions.start(viewer, socket.id, tenantId, emitFor(socket));
      });
      socket.on("voice:audio", (payload: unknown) => {
        this.sessions.sendAudio(socket.id, payload);
      });
      socket.on("voice:stop", () => {
        this.sessions.stop(socket.id);
        socket.emit("voice:ended", {});
      });
      socket.on("disconnect", () => {
        this.sessions.stop(socket.id);
      });
    });
  }
}

function emitFor(socket: Socket): VoiceEmit {
  return {
    ready: () => socket.emit("voice:ready"),
    audio: (pcm) => socket.emit("voice:audio", pcm),
    transcript: (role, text, finished) => socket.emit("voice:transcript", { role, text, finished }),
    interrupted: () => socket.emit("voice:interrupted"),
    turnComplete: () => socket.emit("voice:turn-complete"),
    error: (message) => socket.emit("voice:error", { message }),
    ended: (message) => socket.emit("voice:ended", message ? { message } : {}),
  };
}

function readTenantId(payload: unknown) {
  if (!payload || typeof payload !== "object") return null;
  const tenantId = (payload as { tenantId?: unknown }).tenantId;
  return typeof tenantId === "string" && isUuid(tenantId) ? tenantId : null;
}

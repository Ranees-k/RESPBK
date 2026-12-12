import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { json, type NextFunction, type Request, type Response } from "express";
import { Server } from "socket.io";
import { geminiConfigured } from "./ai/gemini.js";
import { AppModule } from "./app.module.js";
import { sql } from "./db.js";
import { readViewer } from "./http.js";
import { RealtimeService } from "./realtime.service.js";
import { isUuid } from "./tenant.service.js";

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  app.use(json({ limit: "64kb" }));
  app.setGlobalPrefix("api");
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith("/api") || req.originalUrl.startsWith("/api")) {
      res.setHeader("cache-control", "private, no-store");
    }
    next();
  });
  const port = Number(process.env.PORT) || 4178;
  const host = process.env.HOST || (process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1");
  await app.init();
  const realtime = app.get(RealtimeService);
  const io = new Server(app.getHttpServer(), { path: "/socket.io" });
  realtime.attach(io);
  io.use(async (socket, next) => {
    const siteHeader = socket.request.headers["sec-fetch-site"];
    const site = Array.isArray(siteHeader) ? siteHeader[0] : siteHeader;
    if (site && site !== "same-origin" && site !== "none") {
      next(new Error("Cross-site socket blocked"));
      return;
    }
    const viewer = await readViewer(socket.request);
    if (!viewer) {
      next(new Error("Sign in required"));
      return;
    }
    socket.data.viewer = viewer;
    next();
  });
  io.on("connection", (socket) => {
    socket.on("join", async (payload: { tenantId?: string }, cb?: (result: { ok: boolean }) => void) => {
      const viewer = socket.data.viewer as { sub: string; stage: string };
      const tenantId = payload?.tenantId ?? "";
      if (!isUuid(tenantId)) {
        cb?.({ ok: false });
        return;
      }
      const rows = await sql(`select id from tenants where id = $1 and owner_sub = $2 and stage = $3`, [
        tenantId,
        viewer.sub,
        viewer.stage,
      ]);
      if (!rows[0]) {
        cb?.({ ok: false });
        return;
      }
      await socket.join(`tenant:${tenantId}`);
      cb?.({ ok: true });
    });
  });
  setInterval(() => {
    void realtime.publishPending().catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : "outbox publish failed");
    });
  }, 2000).unref();

  await app.listen(port, host);
  console.log(`Meridian API listening on ${host}:${port} (${geminiConfigured() ? "Gemini live" : "demo AI"})`);
}

void bootstrap();

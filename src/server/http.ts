import {
  type ArgumentsHost,
  type CanActivate,
  type ExecutionContext,
  BadRequestException,
  Catch,
  type ExceptionFilter,
  ForbiddenException,
  HttpException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { ZodError, type ZodType } from "zod";
import type { Viewer } from "./viewer.js";

type IdentityResult =
  | { verified: false; reason: string }
  | {
      verified: true;
      sub: string;
      name: string;
      email: string;
      simulated: boolean;
      kind: string;
      stage?: string;
    };

let identityLoader: Promise<{ getIdentity: (request: unknown) => Promise<IdentityResult> }> | undefined;

function loadIdentity() {
  identityLoader ??= import("../../cursor/identity.js") as Promise<{
    getIdentity: (request: unknown) => Promise<IdentityResult>;
  }>;
  return identityLoader;
}

export function toViewer(identity: Extract<IdentityResult, { verified: true }>): Viewer {
  return {
    sub: identity.sub,
    stage: identity.stage === "preview" ? "preview" : "production",
    name: identity.name || "Signed-in viewer",
    email: identity.email,
    simulated: identity.simulated,
    kind: identity.kind === "key" ? "key" : "person",
  };
}

export type AuthedRequest = Request & { viewer: Viewer };

function header(req: Request, name: string) {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

export function assertWriteOrigin(req: Request) {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
  const site = header(req, "sec-fetch-site");
  if (site) {
    if (site !== "same-origin" && site !== "none") {
      throw new ForbiddenException("Cross-site request blocked");
    }
    return;
  }
  const origin = header(req, "origin");
  if (!origin || origin === "null") {
    throw new ForbiddenException("Cross-site request blocked");
  }
}

@Injectable()
export class AppGuard implements CanActivate {
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const url = (req.originalUrl || req.url || "").split("?")[0];
    if (url === "/api/health") return true;
    const { getIdentity } = await loadIdentity();
    const identity = await getIdentity(req);
    if (!identity.verified) throw new UnauthorizedException("Sign in required");
    req.viewer = toViewer(identity);
    assertWriteOrigin(req);
    return true;
  }
}

export function parseBody<T>(schema: ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new BadRequestException(result.error.issues[0]?.message ?? "Invalid request");
  }
  return result.data;
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    if (exception instanceof ZodError) {
      response.status(400).json({ error: exception.issues[0]?.message ?? "Invalid request" });
      return;
    }
    if (exception instanceof HttpException) {
      const payload = exception.getResponse();
      const message =
        typeof payload === "string"
          ? payload
          : typeof payload === "object" && payload && "message" in payload
            ? Array.isArray(payload.message)
              ? String(payload.message[0])
              : String(payload.message)
            : exception.message;
      response.status(exception.getStatus()).json({ error: message });
      return;
    }
    const message = exception instanceof Error ? exception.message : "request failed";
    console.error(message);
    response.status(500).json({ error: "Something went wrong" });
  }
}

export async function readViewer(request: unknown) {
  const { getIdentity } = await loadIdentity();
  const identity = await getIdentity(request);
  if (!identity.verified) return null;
  return toViewer(identity);
}

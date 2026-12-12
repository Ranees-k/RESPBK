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
import { ZodError, type ZodType, type ZodTypeDef } from "zod";
import { AuthService } from "./auth.service.js";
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

function requestPath(req: Request) {
  const raw = (req.originalUrl || req.url || "").split("?")[0] ?? "";
  return raw.length > 1 && raw.endsWith("/") ? raw.slice(0, -1) : raw;
}

@Injectable()
export class AppGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const url = requestPath(req);
    if (url === "/api/health" || url === "/health") return true;
    const { getIdentity } = await loadIdentity();
    const identity = await getIdentity(req);
    if (!identity.verified) throw new UnauthorizedException("Sign in required");
    assertWriteOrigin(req);
    if (url === "/api/login" || url === "/login") return true;
    const viewer = await this.auth.viewerFromRequest(req.headers);
    if (!viewer) throw new UnauthorizedException("Sign in with your user ID");
    req.viewer = viewer;
    return true;
  }
}

export function parseBody<T>(schema: ZodType<T, ZodTypeDef, unknown>, body: unknown): T {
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


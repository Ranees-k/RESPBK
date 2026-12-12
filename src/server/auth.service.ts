import { createHash, randomBytes } from "node:crypto";
import { Injectable, UnauthorizedException } from "@nestjs/common";
import { sql, one } from "./db.js";
import { verifyPassword } from "./passwords.js";
import { SeedService } from "./seed.service.js";
import type { AccountRole, Viewer } from "./viewer.js";

const SESSION_SECONDS = 60 * 60 * 24 * 7;

type AccountRow = {
  id: string;
  login_id: string;
  password_hash: string;
  display_name: string;
  role: AccountRole;
  tenant_id: string | null;
};

type HeaderBag = { cookie?: string | string[] | undefined };

@Injectable()
export class AuthService {
  constructor(private readonly seed: SeedService) {}

  async login(loginId: string, password: string) {
    await this.seed.ensurePlatform();
    const account = await one<AccountRow>(
      sql,
      `select id, login_id, password_hash, display_name, role, tenant_id from accounts where login_id = $1`,
      [loginId],
    );
    if (!account || !(await verifyPassword(password, account.password_hash))) {
      throw new UnauthorizedException("That user ID or password is not right.");
    }
    const token = randomBytes(32).toString("base64url");
    await sql(`insert into sessions (account_id, token_hash, expires_at) values ($1, $2, now() + ($3::int * interval '1 second'))`, [
      account.id,
      hashToken(token),
      SESSION_SECONDS,
    ]);
    return { token, maxAge: SESSION_SECONDS, viewer: toViewer(account) };
  }

  async logout(token: string) {
    if (!token) return;
    await sql(`delete from sessions where token_hash = $1`, [hashToken(token)]);
  }

  async viewerFromRequest(headers: HeaderBag) {
    return this.viewerFromToken(readCookie(headers, "meridian.session"));
  }

  async viewerFromToken(token: string): Promise<Viewer | null> {
    if (!token) return null;
    const account = await one<AccountRow>(
      sql,
      `select a.id, a.login_id, a.password_hash, a.display_name, a.role, a.tenant_id
       from sessions s
       join accounts a on a.id = s.account_id
       where s.token_hash = $1 and s.expires_at > now()`,
      [hashToken(token)],
    );
    return account ? toViewer(account) : null;
  }
}

function toViewer(account: AccountRow): Viewer {
  return {
    sub: account.login_id,
    stage: "production",
    name: account.display_name,
    email: account.login_id,
    simulated: false,
    kind: "person",
    role: account.role,
    loginId: account.login_id,
    accountId: account.id,
    homeTenantId: account.tenant_id,
  };
}

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function readCookie(headers: HeaderBag, name: string) {
  const raw = headers.cookie;
  const header = Array.isArray(raw) ? raw.join(";") : (raw ?? "");
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return "";
}

export function sessionCookie(token: string, secure: boolean, maxAge: number) {
  const parts = [`meridian.session=${encodeURIComponent(token)}`, "HttpOnly", "Path=/", "SameSite=Lax", `Max-Age=${maxAge}`];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function requestIsSecure(proto: string | string[] | undefined) {
  const value = Array.isArray(proto) ? proto[0] : proto;
  return value === "https";
}

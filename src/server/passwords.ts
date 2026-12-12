import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { one, sql } from "./db.js";

const scryptAsync = promisify(scrypt);

export const DEMO_LOGINS = [
  {
    loginId: "owner",
    password: "meridian",
    name: "Product owner",
    role: "super_admin" as const,
    slug: null,
  },
  {
    loginId: "abc.manager",
    password: "clinic123",
    name: "Meera Shah",
    role: "manager" as const,
    slug: "abc-dental",
  },
  {
    loginId: "abc.reception",
    password: "clinic123",
    name: "Neelam Joshi",
    role: "receptionist" as const,
    slug: "abc-dental",
  },
];

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const hash = (await scryptAsync(password, salt, 32)) as Buffer;
  return `scrypt$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [algo, salt, digest] = stored.split("$");
  if (algo !== "scrypt" || !salt || !digest) return false;
  const expected = Buffer.from(digest, "base64url");
  const hash = (await scryptAsync(password, Buffer.from(salt, "base64url"), expected.length)) as Buffer;
  if (hash.length !== expected.length) return false;
  return timingSafeEqual(hash, expected);
}

export async function ensureDemoAccounts() {
  const tenants = await sql<{ id: string; slug: string }>(
    `select id, slug from tenants where owner_sub = 'platform' and stage = 'production'`,
  );
  const bySlug = new Map(tenants.map((tenant) => [tenant.slug, tenant.id]));
  for (const sample of DEMO_LOGINS) {
    const tenantId = sample.slug ? (bySlug.get(sample.slug) ?? null) : null;
    if (sample.slug && !tenantId) continue;
    const existing = await one(sql, `select id from accounts where login_id = $1`, [sample.loginId]);
    if (existing) continue;
    await sql(
      `insert into accounts (login_id, password_hash, display_name, role, tenant_id)
       values ($1, $2, $3, $4, $5)
       on conflict (login_id) do nothing`,
      [sample.loginId, await hashPassword(sample.password), sample.name, sample.role, tenantId],
    );
  }
}

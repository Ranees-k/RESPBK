import { Injectable, NotFoundException } from "@nestjs/common";
import { resolveTerminology, type Industry, type Terminology } from "../shared/industry.js";
import { sql } from "./db.js";
import { isStaff, type Viewer } from "./viewer.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type TenantRecord = {
  id: string;
  owner_sub: string;
  stage: string;
  name: string;
  slug: string;
  industry: Industry;
  timezone: string;
  setup: unknown;
};

@Injectable()
export class TenantService {
  async get(viewer: Viewer, tenantId: string) {
    const tenant = await findTenant(viewer, tenantId);
    if (!tenant) throw new NotFoundException("Workspace not found");
    return tenant;
  }

  terminology(industry: Industry, setup?: unknown): Terminology {
    return resolveTerminology(industry, setup);
  }
}

export function isUuid(value: string) {
  return UUID.test(value);
}

const TENANT_COLUMNS = `id, owner_sub, stage, name, slug, industry, timezone, setup`;

export async function findTenant(viewer: Viewer, tenantId: string) {
  if (!UUID.test(tenantId)) return null;
  if (viewer.role === "super_admin") {
    const rows = await sql<TenantRecord>(`select ${TENANT_COLUMNS} from tenants where id = $1`, [tenantId]);
    return rows[0] ?? null;
  }
  if (isStaff(viewer)) {
    if (viewer.homeTenantId !== tenantId) return null;
    const rows = await sql<TenantRecord>(`select ${TENANT_COLUMNS} from tenants where id = $1`, [tenantId]);
    return rows[0] ?? null;
  }
  const rows = await sql<TenantRecord>(
    `select ${TENANT_COLUMNS} from tenants where id = $1 and owner_sub = $2 and stage = $3`,
    [tenantId, viewer.sub, viewer.stage],
  );
  return rows[0] ?? null;
}

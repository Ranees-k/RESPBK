import { Injectable, NotFoundException } from "@nestjs/common";
import { TERMINOLOGY, type Industry, type Terminology } from "../shared/industry.js";
import { sql } from "./db.js";
import type { Viewer } from "./viewer.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type TenantRecord = {
  id: string;
  owner_sub: string;
  stage: string;
  name: string;
  slug: string;
  industry: Industry;
  timezone: string;
};

@Injectable()
export class TenantService {
  async get(viewer: Viewer, tenantId: string) {
    if (!UUID.test(tenantId)) throw new NotFoundException("Workspace not found");
    const rows = await sql<TenantRecord>(
      `select id, owner_sub, stage, name, slug, industry, timezone
       from tenants
       where id = $1 and owner_sub = $2 and stage = $3`,
      [tenantId, viewer.sub, viewer.stage],
    );
    const tenant = rows[0];
    if (!tenant) throw new NotFoundException("Workspace not found");
    return tenant;
  }

  terminology(industry: Industry): Terminology {
    return TERMINOLOGY[industry];
  }
}

export function isUuid(value: string) {
  return UUID.test(value);
}

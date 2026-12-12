import { Injectable } from "@nestjs/common";
import type { Server } from "socket.io";
import { sql, type Sql } from "./db.js";

@Injectable()
export class RealtimeService {
  private io: Server | undefined;

  attach(io: Server) {
    this.io = io;
  }

  async enqueue(q: Sql, tenantId: string, eventName: string, payload: unknown) {
    await q(
      `insert into outbox (tenant_id, event_name, payload) values ($1, $2, $3::jsonb)`,
      [tenantId, eventName, JSON.stringify(payload)],
    );
  }

  async publishPending() {
    const rows = await sql<{ id: string; tenant_id: string; event_name: string; payload: unknown }>(
      `update outbox
       set published_at = now()
       where id in (
         select id from outbox
         where published_at is null
         order by created_at
         limit 50
       )
       returning id, tenant_id, event_name, payload`,
    );
    for (const row of rows) {
      this.io?.to(`tenant:${row.tenant_id}`).emit("event", {
        name: row.event_name,
        payload: row.payload,
      });
    }
  }
}

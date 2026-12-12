import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { one, sql } from "./db.js";
import { RealtimeService } from "./realtime.service.js";
import { TenantService } from "./tenant.service.js";
import type { Viewer } from "./viewer.js";

@Injectable()
export class InboxService {
  constructor(
    private readonly tenants: TenantService,
    private readonly realtime: RealtimeService,
  ) {}

  async list(viewer: Viewer, tenantId: string, filter = "all", q = "") {
    await this.tenants.get(viewer, tenantId);
    const search = q.trim().replace(/[%_]/g, "");
    const rows = await sql(
      `select c.id, c.subject, c.channel, c.status, c.summary, c.intent, c.ai_paused, c.unread_count,
              c.last_message_at, c.customer_id, cu.name as customer_name, cu.phone as customer_phone,
              s.name as assignee_name,
              (select body from messages m where m.conversation_id = c.id order by m.created_at desc limit 1) as last_message
       from conversations c
       left join customers cu on cu.id = c.customer_id
       left join staff s on s.id = c.assignee_staff_id
       where c.tenant_id = $1
         and ($2 = 'all' or c.status = $2)
         and ($3 = '' or cu.name ilike $4 or c.subject ilike $4 or c.summary ilike $4)
       order by c.last_message_at desc
       limit 200`,
      [tenantId, filter, search, `%${search}%`],
    );
    return rows.map(presentConversation);
  }

  async get(viewer: Viewer, tenantId: string, conversationId: string) {
    await this.tenants.get(viewer, tenantId);
    const conversation = await one(
      sql,
      `select c.*, cu.name as customer_name, cu.phone as customer_phone, cu.email as customer_email,
              s.name as assignee_name
       from conversations c
       left join customers cu on cu.id = c.customer_id
       left join staff s on s.id = c.assignee_staff_id
       where c.id = $1 and c.tenant_id = $2`,
      [conversationId, tenantId],
    );
    if (!conversation) throw new NotFoundException("Conversation not found");
    const messages = await sql(
      `select id, role, body, channel, origin, tool_name, tool_payload, created_at
       from messages where conversation_id = $1 order by created_at asc`,
      [conversationId],
    );
    const state = await one<{ task: unknown }>(sql, `select task from conversation_states where conversation_id = $1`, [conversationId]);
    const bookings = conversation.customer_id
      ? await sql(
          `select id, reference, status, starts_at, service_id from appointments
           where tenant_id = $1 and customer_id = $2 order by starts_at desc limit 8`,
          [tenantId, conversation.customer_id],
        )
      : [];
    await sql(`update conversations set unread_count = 0 where id = $1 and tenant_id = $2`, [conversationId, tenantId]);
    return {
      ...presentConversation(conversation),
      email: conversation.customer_email ?? "",
      notes: conversation.notes ?? "",
      task: state?.task ?? {},
      messages: messages.map((message) => ({
        id: message.id,
        role: message.role,
        body: message.body,
        channel: message.channel,
        origin: message.origin,
        toolName: message.tool_name,
        toolPayload: message.tool_payload,
        createdAt: new Date(String(message.created_at)).toISOString(),
      })),
      bookings: bookings.map((booking) => ({
        id: booking.id,
        reference: booking.reference,
        status: booking.status,
        startsAt: new Date(String(booking.starts_at)).toISOString(),
      })),
    };
  }

  async openPlayground(viewer: Viewer, tenantId: string) {
    const tenant = await this.tenants.get(viewer, tenantId);
    const row = await one<{ id: string }>(
      sql,
      `insert into conversations (tenant_id, channel, status, subject, summary, intent, ai_paused)
       values ($1, 'web', 'ai_handling', 'Playground', '', '', false) returning id`,
      [tenantId],
    );
    await sql(`insert into conversation_states (conversation_id, task) values ($1, '{}'::jsonb)`, [row!.id]);
    await sql(`insert into outbox (tenant_id, event_name, payload) values ($1, 'conversation.created', $2::jsonb)`, [
      tenantId,
      JSON.stringify({ id: row!.id }),
    ]);
    await this.realtime.publishPending();
    return { id: row!.id, industry: tenant.industry };
  }

  async staffReply(viewer: Viewer, tenantId: string, conversationId: string, body: string) {
    await this.tenants.get(viewer, tenantId);
    const conversation = await this.require(tenantId, conversationId);
    if (conversation.status === "ai_handling") {
      throw new BadRequestException("Take over the conversation before replying as staff.");
    }
    await sql(
      `insert into messages (tenant_id, conversation_id, role, body, channel, origin) values ($1, $2, 'staff', $3, $4, '')`,
      [tenantId, conversationId, body, conversation.channel],
    );
    await sql(
      `update conversations set last_message_at = now(), ai_paused = true, status = 'staff_handling' where id = $1`,
      [conversationId],
    );
    await this.emit(tenantId, conversationId, "conversation.message_received");
    return this.get(viewer, tenantId, conversationId);
  }

  async setStatus(viewer: Viewer, tenantId: string, conversationId: string, status: "ai_handling" | "staff_handling" | "resolved" | "waiting_staff", event: string) {
    await this.tenants.get(viewer, tenantId);
    await this.require(tenantId, conversationId);
    const paused = status !== "ai_handling";
    await sql(`update conversations set status = $3, ai_paused = $4, last_message_at = now() where id = $1 and tenant_id = $2`, [
      conversationId,
      tenantId,
      status,
      paused,
    ]);
    await this.emit(tenantId, conversationId, event);
    return { ok: true, status };
  }

  async assign(viewer: Viewer, tenantId: string, conversationId: string, staffId: string | null) {
    await this.tenants.get(viewer, tenantId);
    if (staffId) {
      const member = await one(sql, `select id from staff where id = $1 and tenant_id = $2`, [staffId, tenantId]);
      if (!member) throw new BadRequestException("Staff member not found in this workspace");
    }
    await sql(`update conversations set assignee_staff_id = $3 where id = $1 and tenant_id = $2`, [conversationId, tenantId, staffId]);
    await this.emit(tenantId, conversationId, "conversation.assigned");
    return { ok: true };
  }

  async saveNotes(viewer: Viewer, tenantId: string, conversationId: string, notes: string) {
    await this.tenants.get(viewer, tenantId);
    await sql(`update conversations set notes = $3 where id = $1 and tenant_id = $2`, [conversationId, tenantId, notes]);
    return { ok: true };
  }

  private async require(tenantId: string, conversationId: string) {
    const row = await one<{ id: string; channel: string; status: string }>(
      sql,
      `select id, channel, status from conversations where id = $1 and tenant_id = $2`,
      [conversationId, tenantId],
    );
    if (!row) throw new NotFoundException("Conversation not found");
    return row;
  }

  private async emit(tenantId: string, conversationId: string, event: string) {
    await sql(`insert into outbox (tenant_id, event_name, payload) values ($1, $2, $3::jsonb)`, [
      tenantId,
      event,
      JSON.stringify({ id: conversationId }),
    ]);
    await this.realtime.publishPending();
  }
}

function presentConversation(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    subject: String(row.subject ?? ""),
    channel: String(row.channel ?? "web"),
    status: String(row.status),
    summary: String(row.summary ?? ""),
    intent: String(row.intent ?? ""),
    aiPaused: Boolean(row.ai_paused),
    unread: Number(row.unread_count ?? 0),
    lastMessageAt: new Date(String(row.last_message_at)).toISOString(),
    lastMessage: String(row.last_message ?? ""),
    customerId: row.customer_id ? String(row.customer_id) : null,
    customerName: String(row.customer_name ?? "New customer"),
    customerPhone: String(row.customer_phone ?? ""),
    assigneeName: row.assignee_name ? String(row.assignee_name) : null,
  };
}

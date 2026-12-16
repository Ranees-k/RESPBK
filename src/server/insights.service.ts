import { Injectable } from "@nestjs/common";
import { SOURCE_LABELS } from "../shared/industry.js";
import { sql } from "./db.js";
import { addDays, todayInZone, zonedToUtc } from "./time.js";
import { TenantService } from "./tenant.service.js";
import type { Viewer } from "./viewer.js";

@Injectable()
export class InsightsService {
  constructor(private readonly tenants: TenantService) {}

  async overview(viewer: Viewer, tenantId: string) {
    const tenant = await this.tenants.get(viewer, tenantId);
    const tz = tenant.timezone;
    const today = todayInZone(tz);
    const chartStart = addDays(today, -13);
    const monthStartDate = `${today.slice(0, 8)}01`;
    const from = zonedToUtc(chartStart < monthStartDate ? chartStart : monthStartDate, "00:00", tz);
    const tomorrow = zonedToUtc(addDays(today, 1), "00:00", tz);
    const monthStart = zonedToUtc(`${today.slice(0, 8)}01`, "00:00", tz);
    const [customers, bookings, conversations, messages, audits] = await Promise.all([
      sql<{ n: number }>(`select count(*)::int as n from customers where tenant_id = $1 and status = 'active'`, [tenantId]),
      sql<{ id: string; status: string; source: string; starts_at: string; price_cents: number; reference: string; customer_name: string; service_name: string; resource_name: string }>(
        `select a.id, a.status, a.source, a.starts_at, s.price_cents, a.reference, c.name as customer_name, s.name as service_name, r.name as resource_name
         from appointments a
         join services s on s.id = a.service_id
         join customers c on c.id = a.customer_id
         join resources r on r.id = a.resource_id
         where a.tenant_id = $1 and a.starts_at >= $2
         order by a.starts_at asc`,
        [tenantId, from],
      ),
      sql<{ id: string; status: string; assignee_staff_id: string | null; created_at: string; subject: string; customer_name: string | null; channel: string; last_message_at: string }>(
        `select c.id, c.status, c.assignee_staff_id, c.created_at, c.subject, cu.name as customer_name, c.channel, c.last_message_at
         from conversations c left join customers cu on cu.id = c.customer_id
         where c.tenant_id = $1`,
        [tenantId],
      ),
      sql<{ created_at: string; role: string }>(
        `select created_at, role from messages where tenant_id = $1 and role = 'customer' and created_at >= $2`,
        [tenantId, from],
      ),
      sql<{ id: string; action: string; actor: string; created_at: string; detail: { reference?: string } }>(
        `select id, action, actor, created_at, detail from audit_logs where tenant_id = $1 order by created_at desc limit 6`,
        [tenantId],
      ),
    ]);
    const dayKey = (value: string) =>
      new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value));
    const days = Array.from({ length: 14 }, (_, index) => addDays(today, index - 13));
    const activeBookings = bookings.filter((item) => item.status !== "cancelled");
    const todayBookings = activeBookings.filter((item) => dayKey(item.starts_at) === today);
    const upcoming = activeBookings.filter((item) => new Date(item.starts_at) > new Date() && ["pending", "confirmed"].includes(item.status));
    const aiHandled = conversations.filter((item) => item.status === "ai_handling" || (item.status === "resolved" && !item.assignee_staff_id));
    const revenue = activeBookings
      .filter((item) => ["confirmed", "completed"].includes(item.status) && new Date(item.starts_at) >= monthStart)
      .reduce((sum, item) => sum + Number(item.price_cents), 0);
    const sources = ["ai_whatsapp", "ai_phone", "website", "manual", "ai_web"].map((source) => ({
      source,
      label: SOURCE_LABELS[source] ?? source,
      count: activeBookings.filter((item) => item.source === source).length,
    })).filter((item) => item.count > 0);
    const resolved = conversations.filter((item) => item.status === "resolved").length;
    return {
      terminology: this.tenants.terminology(tenant.industry, tenant.setup),
      timezone: tz,
      cards: {
        customers: Number(customers[0]?.n ?? 0),
        todayBookings: todayBookings.length,
        upcomingBookings: upcoming.length,
        aiConversations: aiHandled.length,
        pendingHandovers: conversations.filter((item) => item.status === "waiting_staff").length,
        estimatedRevenueCents: revenue,
        currency: "INR",
      },
      bookingsOverTime: days.map((date) => ({
        date,
        count: activeBookings.filter((item) => dayKey(item.starts_at) === date).length,
      })),
      enquiriesOverTime: days.map((date) => ({
        date,
        count: messages.filter((item) => dayKey(item.created_at) === date).length,
      })),
      handling: {
        ai: conversations.filter((item) => item.status === "ai_handling").length,
        human: conversations.filter((item) => item.status === "staff_handling").length,
        waiting: conversations.filter((item) => item.status === "waiting_staff").length,
        resolved,
      },
      sources,
      resolutionRate: conversations.length ? Math.round((resolved / conversations.length) * 100) : 0,
      schedule: todayBookings.map(briefBooking),
      recentConversations: [...conversations]
        .sort((a, b) => +new Date(b.last_message_at) - +new Date(a.last_message_at))
        .slice(0, 5)
        .map((item) => ({
          id: item.id,
          subject: item.subject,
          status: item.status,
          channel: item.channel,
          customerName: item.customer_name ?? "New customer",
          lastMessageAt: new Date(item.last_message_at).toISOString(),
        })),
      recentBookings: [...activeBookings].reverse().slice(0, 5).map(briefBooking),
      activity: audits.map((item) => ({
        id: item.id,
        text: `${item.actor} · ${item.action.replaceAll(".", " ")}${item.detail?.reference ? ` ${item.detail.reference}` : ""}`,
        at: new Date(item.created_at).toISOString(),
      })),
      pendingActions: conversations
        .filter((item) => item.status === "waiting_staff")
        .slice(0, 5)
        .map((item) => ({
          id: item.id,
          text: `${item.customer_name ?? "A customer"} is waiting for staff`,
          href: "/inbox",
        })),
    };
    void tomorrow;
  }

  async analytics(viewer: Viewer, tenantId: string, query: { from?: string; to?: string; channel?: string }) {
    const tenant = await this.tenants.get(viewer, tenantId);
    const today = todayInZone(tenant.timezone);
    const fromDate = query.from || addDays(today, -29);
    const toDate = query.to || today;
    const from = zonedToUtc(fromDate, "00:00", tenant.timezone);
    const to = zonedToUtc(addDays(toDate, 1), "00:00", tenant.timezone);
    const channel = query.channel || "";
    const bookings = await sql<{ status: string; source: string; starts_at: string }>(
      `select status, source, starts_at from appointments where tenant_id = $1 and starts_at >= $2 and starts_at < $3`,
      [tenantId, from, to],
    );
    const conversations = await sql<{ status: string; channel: string; created_at: string }>(
      `select status, channel, created_at from conversations where tenant_id = $1 and created_at >= $2 and created_at < $3 and ($4 = '' or channel = $4)`,
      [tenantId, from, to, channel],
    );
    const pairs = await sql<{ customer_at: string; reply_at: string | null }>(
      `select m.created_at as customer_at,
              (select min(n.created_at) from messages n where n.conversation_id = m.conversation_id and n.created_at > m.created_at and n.role in ('assistant','staff')) as reply_at
       from messages m
       where m.tenant_id = $1 and m.role = 'customer' and m.created_at >= $2 and m.created_at < $3`,
      [tenantId, from, to],
    );
    const delays = pairs
      .filter((item) => item.reply_at)
      .map((item) => (new Date(String(item.reply_at)).getTime() - new Date(String(item.customer_at)).getTime()) / 1000);
    const aiBookings = bookings.filter((item) => item.status !== "cancelled" && item.source.startsWith("ai_")).length;
    const kept = bookings.filter((item) => item.status === "confirmed" || item.status === "completed").length;
    return {
      from: fromDate,
      to: toDate,
      enquiries: conversations.length,
      bookings: bookings.filter((item) => item.status !== "cancelled").length,
      aiConversations: conversations.filter((item) => item.status === "ai_handling" || item.status === "resolved").length,
      handovers: conversations.filter((item) => item.status === "waiting_staff" || item.status === "staff_handling").length,
      averageResponseSeconds: delays.length ? Math.round(delays.reduce((sum, item) => sum + item, 0) / delays.length) : null,
      bookingConversion: conversations.length ? Math.round((aiBookings / conversations.length) * 100) : 0,
      kept,
      channels: ["whatsapp", "phone", "web", "manual"].map((item) => ({
        channel: item,
        count: conversations.filter((conversation) => conversation.channel === item).length,
      })),
      daily: rangeDays(fromDate, toDate).map((date) => ({
        date,
        bookings: bookings.filter((item) => item.status !== "cancelled" && day(item.starts_at, tenant.timezone) === date).length,
        enquiries: conversations.filter((item) => day(item.created_at, tenant.timezone) === date).length,
      })),
    };
  }

  async search(viewer: Viewer, tenantId: string, q: string) {
    await this.tenants.get(viewer, tenantId);
    const search = q.trim().replace(/[%_]/g, "");
    if (search.length < 2) return [];
    const like = `%${search}%`;
    const [customers, bookings, conversations] = await Promise.all([
      sql(`select id, name, phone from customers where tenant_id = $1 and (name ilike $2 or phone ilike $2) limit 6`, [tenantId, like]),
      sql(
        `select a.id, a.reference, c.name as customer_name from appointments a join customers c on c.id = a.customer_id
         where a.tenant_id = $1 and (a.reference ilike $2 or c.name ilike $2) limit 6`,
        [tenantId, like],
      ),
      sql(
        `select c.id, c.subject, cu.name as customer_name from conversations c left join customers cu on cu.id = c.customer_id
         where c.tenant_id = $1 and (c.subject ilike $2 or cu.name ilike $2) limit 6`,
        [tenantId, like],
      ),
    ]);
    return [
      ...customers.map((item) => ({ type: "customer", id: item.id, label: item.name, hint: item.phone, href: `/customers/${item.id}` })),
      ...bookings.map((item) => ({ type: "booking", id: item.id, label: item.reference, hint: item.customer_name, href: "/bookings" })),
      ...conversations.map((item) => ({ type: "conversation", id: item.id, label: item.subject || item.customer_name, hint: item.customer_name, href: "/inbox" })),
    ];
  }

  async notifications(viewer: Viewer, tenantId: string) {
    await this.tenants.get(viewer, tenantId);
    const rows = await sql(
      `select id, title, body, kind, href, read_at, created_at from notifications where tenant_id = $1 order by created_at desc limit 20`,
      [tenantId],
    );
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      body: row.body,
      kind: row.kind,
      href: row.href,
      read: Boolean(row.read_at),
      createdAt: new Date(String(row.created_at)).toISOString(),
    }));
  }

  async markNotifications(viewer: Viewer, tenantId: string) {
    await this.tenants.get(viewer, tenantId);
    await sql(`update notifications set read_at = now() where tenant_id = $1 and read_at is null`, [tenantId]);
    return { ok: true };
  }

  async audit(viewer: Viewer, tenantId: string) {
    await this.tenants.get(viewer, tenantId);
    const rows = await sql(
      `select id, actor, action, entity, entity_id, detail, created_at from audit_logs where tenant_id = $1 order by created_at desc limit 40`,
      [tenantId],
    );
    return rows.map((row) => ({
      id: row.id,
      actor: row.actor,
      action: row.action,
      entity: row.entity,
      detail: row.detail,
      createdAt: new Date(String(row.created_at)).toISOString(),
    }));
  }
}

function briefBooking(item: { id: string; reference: string; status: string; starts_at: string; customer_name: string; service_name: string; resource_name: string; source: string }) {
  return {
    id: item.id,
    reference: item.reference,
    status: item.status,
    startsAt: new Date(item.starts_at).toISOString(),
    customerName: item.customer_name,
    serviceName: item.service_name,
    resourceName: item.resource_name,
    source: item.source,
  };
}

function day(value: string, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value));
}

function rangeDays(from: string, to: string) {
  const days: string[] = [];
  let cursor = from;
  while (cursor <= to && days.length < 62) {
    days.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return days;
}

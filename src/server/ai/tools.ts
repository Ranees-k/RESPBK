import { Injectable } from "@nestjs/common";
import type { ToolName } from "../../shared/industry.js";
import { one, sql } from "../db.js";
import { listResourceBriefs } from "../resource-brief.js";
import { BookingService } from "../booking.service.js";
import { TenantService } from "../tenant.service.js";
import type { Viewer } from "../viewer.js";
import type { TaskState, ToolTrace } from "./types.js";

@Injectable()
export class ToolService {
  constructor(
    private readonly tenants: TenantService,
    private readonly bookings: BookingService,
  ) {}

  async execute(
    viewer: Viewer,
    tenantId: string,
    conversationId: string,
    name: ToolName,
    args: Record<string, unknown>,
  ): Promise<ToolTrace> {
    const allowed = await one<{ enabled: boolean; require_confirmation: boolean; require_approval: boolean }>(
      sql,
      `select t.enabled, a.require_confirmation, a.require_approval
       from ai_agent_tools t
       join ai_agents a on a.id = t.agent_id
       where a.tenant_id = $1 and t.tool_name = $2`,
      [tenantId, name],
    );
    if (!allowed?.enabled) {
      return { name, args, ok: false, error: "This action is turned off for the agent." };
    }
    try {
      const result = await this.run(viewer, tenantId, conversationId, name, args, allowed);
      return { name, args, ok: true, result };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Tool failed";
      return { name, args, ok: false, error: message };
    }
  }

  private async run(
    viewer: Viewer,
    tenantId: string,
    conversationId: string,
    name: ToolName,
    args: Record<string, unknown>,
    policy: { require_confirmation: boolean; require_approval: boolean },
  ) {
    const tenant = await this.tenants.get(viewer, tenantId);
    if (name === "getBusinessInformation") {
      const profile = await one(sql, `select * from business_profiles where tenant_id = $1`, [tenantId]);
      const faqs = await sql(`select question, answer from faqs where tenant_id = $1 order by position`, [tenantId]);
      const services = await sql(
        `select name, description, duration_min, price_cents from services where tenant_id = $1 and active = true order by name`,
        [tenantId],
      );
      const notes = await sql(
        `select c.content from knowledge_chunks c
         join knowledge_documents d on d.id = c.document_id
         where c.tenant_id = $1 and d.status = 'approved' order by c.position`,
        [tenantId],
      );
      const resources = await listResourceBriefs(tenantId);
      return { profile, faqs, services, resources, approvedNotes: notes.map((row) => row.content), timezone: tenant.timezone };
    }
    if (name === "getCustomerDetails") {
      const lookup = String(args.name ?? args.phone ?? "").trim();
      const rows = await sql(
        `select id, name, phone, email, customer_type, status from customers
         where tenant_id = $1 and ($2 = '' or name ilike $3 or phone ilike $3)
         order by name limit 5`,
        [tenantId, lookup, `%${lookup.replace(/[%_]/g, "")}%`],
      );
      return { customers: rows };
    }
    if (name === "getAppointmentDetails") {
      const customer = String(args.customerName ?? "");
      const reference = String(args.reference ?? "");
      const rows = await sql(
        `select a.id, a.reference, a.status, a.starts_at, a.ends_at, c.name as customer_name, s.name as service_name, r.name as resource_name
         from appointments a
         join customers c on c.id = a.customer_id
         join services s on s.id = a.service_id
         join resources r on r.id = a.resource_id
         where a.tenant_id = $1 and a.status in ('pending', 'confirmed')
           and ($2 = '' or c.name ilike $3)
           and ($4 = '' or a.reference ilike $4)
         order by a.starts_at asc limit 5`,
        [tenantId, customer, `%${customer.replace(/[%_]/g, "")}%`, reference],
      );
      return { appointments: rows };
    }
    if (name === "checkAvailability") {
      const availability = await this.bookings.availability(viewer, tenantId, {
        date: String(args.date ?? ""),
        time: args.time ? String(args.time) : undefined,
        checkOut: args.checkOut ? String(args.checkOut) : undefined,
        serviceId: args.serviceId ? String(args.serviceId) : undefined,
        serviceName: args.serviceName ? String(args.serviceName) : undefined,
        resourceId: args.resourceId ? String(args.resourceId) : undefined,
      });
      return availability;
    }
    if (name === "requestHumanHandover") {
      const reason = String(args.reason ?? "The customer asked for a person.");
      await sql(
        `update conversations
         set status = 'waiting_staff', ai_paused = true, intent = 'handover', summary = $2, unread_count = unread_count + 1
         where id = $1 and tenant_id = $3`,
        [conversationId, reason, tenantId],
      );
      await sql(
        `insert into notifications (tenant_id, title, body, kind, href) values ($1, 'Human handover', $2, 'handover', '/inbox')`,
        [tenantId, reason],
      );
      return { handedOver: true, reason };
    }
    const sensitive = name === "createAppointment" || name === "rescheduleAppointment" || name === "cancelAppointment";
    if (sensitive && policy.require_approval) {
      await sql(
        `update conversations set status = 'waiting_staff', ai_paused = true, summary = $2 where id = $1 and tenant_id = $3`,
        [conversationId, "The agent needs human approval before changing a booking.", tenantId],
      );
      return { pendingApproval: true };
    }
    if (sensitive && policy.require_confirmation && args.confirmed !== true) {
      return { needsConfirmation: true, message: "Ask the customer to confirm before changing the booking." };
    }
    if (name === "createAppointment") {
      const created = await this.bookings.create(
        viewer,
        tenantId,
        {
          serviceId: String(args.serviceId),
          resourceId: args.resourceId ? String(args.resourceId) : undefined,
          customerName: args.customerName ? String(args.customerName) : undefined,
          customerPhone: args.customerPhone ? String(args.customerPhone) : undefined,
          customerId: args.customerId ? String(args.customerId) : undefined,
          date: String(args.date),
          time: args.time ? String(args.time) : undefined,
          checkOut: args.checkOut ? String(args.checkOut) : undefined,
          source: "ai_web",
          status: "confirmed",
          notes: "Created by the workspace agent",
        },
        "AI agent",
      );
      await sql(`update conversations set customer_id = $2 where id = $1 and customer_id is null`, [
        conversationId,
        created.customerId,
      ]);
      return created;
    }
    if (name === "rescheduleAppointment") {
      return this.bookings.reschedule(
        viewer,
        tenantId,
        String(args.appointmentId),
        {
          date: String(args.date),
          time: args.time ? String(args.time) : undefined,
          checkOut: args.checkOut ? String(args.checkOut) : undefined,
          resourceId: args.resourceId ? String(args.resourceId) : undefined,
        },
        "AI agent",
      );
    }
    if (name === "cancelAppointment") {
      return this.bookings.setStatus(viewer, tenantId, String(args.appointmentId), "cancelled", "AI agent");
    }
    return { unsupported: name };
  }
}

export function patchFromTrace(trace: ToolTrace): Partial<TaskState> {
  if (!trace.ok || !trace.result || typeof trace.result !== "object") return {};
  const result = trace.result as Record<string, unknown>;
  if (trace.name === "checkAvailability") {
    const slots = Array.isArray(result.slots) ? result.slots : [];
    const first = slots[0] as { resourceId?: string; resourceName?: string; time?: string } | undefined;
    if (result.available && first?.resourceId) {
      return {
        resourceId: first.resourceId,
        resourceName: first.resourceName,
        ...(first.time ? { time: first.time } : {}),
      };
    }
  }
  if (trace.name === "createAppointment" && result.reference) {
    return {
      appointmentId: String(result.id),
      appointmentReference: String(result.reference),
      customerId: String(result.customerId),
      stage: "done",
    };
  }
  if (trace.name === "rescheduleAppointment" && result.reference) {
    return { appointmentReference: String(result.reference), stage: "done" };
  }
  if (trace.name === "cancelAppointment") return { stage: "done" };
  if (trace.name === "requestHumanHandover") return { flow: "handover", stage: "done" };
  return {};
}

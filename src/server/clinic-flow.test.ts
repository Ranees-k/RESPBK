import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Orchestrator } from "./ai/orchestrator.js";
import { ToolService } from "./ai/tools.js";
import { BookingService } from "./booking.service.js";
import { sql } from "./db.js";
import { RealtimeService } from "./realtime.service.js";
import { TenantService } from "./tenant.service.js";
import { addDays, parseSchedule, todayInZone } from "./time.js";
import type { Viewer } from "./viewer.js";

const viewer: Viewer = {
  sub: "clinic-flow-test",
  stage: "production",
  name: "Presenter",
  email: "presenter@example.com",
  simulated: true,
  kind: "person",
};

describe("clinic agent booking", () => {
  const realtime = new RealtimeService();
  const tenants = new TenantService();
  const bookings = new BookingService(tenants, realtime);
  const orchestrator = new Orchestrator(tenants, new ToolService(tenants, bookings), realtime);
  let tenantId = "";
  let conversationId = "";

  beforeAll(async () => {
    const tenant = await sql<{ id: string }>(
      `insert into tenants (owner_sub, stage, name, slug, industry, timezone)
       values ($1, 'production', 'Flow Clinic', 'flow-clinic', 'clinic', 'Asia/Kolkata') returning id`,
      [viewer.sub],
    );
    tenantId = tenant[0]!.id;
    const hours = {
      mon: ["09:00", "18:00"],
      tue: ["09:00", "18:00"],
      wed: ["09:00", "18:00"],
      thu: ["09:00", "18:00"],
      fri: ["09:00", "18:00"],
      sat: ["09:00", "18:00"],
      sun: ["09:00", "18:00"],
    };
    await sql(
      `insert into business_profiles (tenant_id, legal_name, description, phone, email, address, city, hours, policies)
       values ($1, 'Flow Clinic', 'Test clinic', '+91 80 4000 1111', 'hello@flow.example', '12 Residency Road', 'Bengaluru', $2::jsonb, 'Cancel with four hours notice.')`,
      [tenantId, JSON.stringify(hours)],
    );
    const staff = await sql<{ id: string }>(
      `insert into staff (tenant_id, name, role, title) values ($1, 'Dr. Meera Shah', 'staff', 'Dentist') returning id`,
      [tenantId],
    );
    const resource = await sql<{ id: string }>(
      `insert into resources (tenant_id, staff_id, name, kind, capacity) values ($1, $2, 'Dr. Meera Shah', 'doctor', 1) returning id`,
      [tenantId, staff[0]!.id],
    );
    const service = await sql<{ id: string }>(
      `insert into services (tenant_id, name, duration_min, price_cents) values ($1, 'Dental consultation', 30, 80000) returning id`,
      [tenantId],
    );
    await sql(`insert into service_resources (service_id, resource_id) values ($1, $2)`, [service[0]!.id, resource[0]!.id]);
    const agent = await sql<{ id: string }>(
      `insert into ai_agents (tenant_id, name, description, enabled, tone, languages, default_language, greeting, channels, require_confirmation, require_approval, escalation_rules)
       values ($1, 'Maya', 'Test', true, 'Warm', '["English"]'::jsonb, 'English', 'Hello', '["web"]'::jsonb, true, false, 'Hand over billing') returning id`,
      [tenantId],
    );
    for (const tool of [
      "getBusinessInformation",
      "getCustomerDetails",
      "checkAvailability",
      "createAppointment",
      "rescheduleAppointment",
      "cancelAppointment",
      "getAppointmentDetails",
      "requestHumanHandover",
    ]) {
      await sql(`insert into ai_agent_tools (agent_id, tool_name, enabled) values ($1, $2, true)`, [agent[0]!.id, tool]);
    }
    const conversation = await sql<{ id: string }>(
      `insert into conversations (tenant_id, channel, status, subject) values ($1, 'web', 'ai_handling', 'Playground') returning id`,
      [tenantId],
    );
    conversationId = conversation[0]!.id;
    await sql(`insert into conversation_states (conversation_id, task) values ($1, '{}'::jsonb)`, [conversationId]);
  });

  afterAll(async () => {
    await sql(`delete from tenants where id = $1`, [tenantId]);
  });

  it("parses tomorrow at 12 PM in Asia/Kolkata", () => {
    const parsed = parseSchedule("Hi, I need a dental appointment tomorrow at 12 PM.", "Asia/Kolkata");
    expect(parsed.date).toBe(addDays(todayInZone("Asia/Kolkata"), 1));
    expect(parsed.time).toBe("12:00");
  });

  it("books a consultation only after the customer confirms", async () => {
    const first = await orchestrator.customerTurn(
      viewer,
      tenantId,
      conversationId,
      "Hi, I need a dental appointment tomorrow at 12 PM.",
      "demo",
    );
    expect(first.reply?.toLowerCase()).toContain("which service");
    expect(first.traces.some((trace) => trace.name === "createAppointment")).toBe(false);

    const second = await orchestrator.customerTurn(viewer, tenantId, conversationId, "Dental consultation.", "demo");
    expect(second.traces.some((trace) => trace.name === "checkAvailability" && trace.ok)).toBe(true);
    expect(second.reply?.toLowerCase()).toContain("name");

    const third = await orchestrator.customerTurn(viewer, tenantId, conversationId, "My name is Ananya Iyer.", "demo");
    expect(third.reply?.toLowerCase()).toContain("confirm");
    expect(third.traces.some((trace) => trace.name === "createAppointment")).toBe(false);

    const fourth = await orchestrator.customerTurn(viewer, tenantId, conversationId, "Yes, please confirm the booking.", "demo");
    expect(fourth.reply).toMatch(/APT-\d+/);
    const saved = await sql<{ reference: string; status: string }>(
      `select a.reference, a.status from appointments a join customers c on c.id = a.customer_id
       where a.tenant_id = $1 and c.name = 'Ananya Iyer'`,
      [tenantId],
    );
    expect(saved).toHaveLength(1);
    expect(saved[0]?.status).toBe("confirmed");
    expect(fourth.reply).toContain(saved[0]!.reference);
  });
});

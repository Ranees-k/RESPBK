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

  it("cancels that appointment after the customer confirms", async () => {
    const ask = await orchestrator.customerTurn(viewer, tenantId, conversationId, "Cancel Ananya Iyer's appointment.", "demo");
    expect(ask.reply?.toLowerCase()).toContain("confirm");
    expect(ask.traces.some((trace) => trace.name === "cancelAppointment")).toBe(false);

    const yes = await orchestrator.customerTurn(viewer, tenantId, conversationId, "Yes, cancel it.", "demo");
    expect(yes.reply?.toLowerCase()).toContain("cancelled");
    const saved = await sql<{ status: string }>(
      `select a.status from appointments a join customers c on c.id = a.customer_id
       where a.tenant_id = $1 and c.name = 'Ananya Iyer'`,
      [tenantId],
    );
    expect(saved[0]?.status).toBe("cancelled");
  });

  it("does not offer a time that falls inside a break", async () => {
    const days = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
    await sql(`update resources set meta = $2::jsonb where tenant_id = $1`, [
      tenantId,
      JSON.stringify({ breaks: days.map((day) => ({ day, from: "12:00", to: "12:30", note: "Lunch" })) }),
    ]);
    const chat = await sql<{ id: string }>(
      `insert into conversations (tenant_id, channel, status, subject) values ($1, 'web', 'ai_handling', 'Break check') returning id`,
      [tenantId],
    );
    await sql(`insert into conversation_states (conversation_id, task) values ($1, '{}'::jsonb)`, [chat[0]!.id]);
    await orchestrator.customerTurn(viewer, tenantId, chat[0]!.id, "I need a dental appointment tomorrow at 12 PM.", "demo");
    const turn = await orchestrator.customerTurn(viewer, tenantId, chat[0]!.id, "Dental consultation.", "demo");
    const availability = turn.traces.find((trace) => trace.name === "checkAvailability");
    const result = availability?.result as { available?: boolean; slots?: { time: string }[] } | undefined;
    expect(availability?.ok).toBe(true);
    expect(result?.available).toBe(false);
    expect(result?.slots?.some((slot) => slot.time === "12:00")).toBe(false);
    expect(turn.reply?.toLowerCase()).toMatch(/not free/);
    expect(turn.reply).toMatch(/11:30|12:30/);
    expect(turn.traces.some((trace) => trace.name === "requestHumanHandover")).toBe(false);
  });

  it("hands an unresolved question to a staff member", async () => {
    const chat = await sql<{ id: string }>(
      `insert into conversations (tenant_id, channel, status, subject) values ($1, 'web', 'ai_handling', 'Unknown question') returning id`,
      [tenantId],
    );
    await sql(`insert into conversation_states (conversation_id, task) values ($1, '{}'::jsonb)`, [chat[0]!.id]);
    const turn = await orchestrator.customerTurn(
      viewer,
      tenantId,
      chat[0]!.id,
      "Please file my insurance claim from 2019.",
      "demo",
    );
    expect(turn.traces.some((trace) => trace.name === "requestHumanHandover" && trace.ok)).toBe(true);
    expect(turn.reply?.toLowerCase()).toContain("staff member");
    const row = await sql<{ status: string; ai_paused: boolean }>(
      `select status, ai_paused from conversations where id = $1`,
      [chat[0]!.id],
    );
    expect(row[0]?.status).toBe("waiting_staff");
    expect(row[0]?.ai_paused).toBe(true);
  });
});

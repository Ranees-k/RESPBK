import { BadRequestException } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BookingService } from "./booking.service.js";
import { sql } from "./db.js";
import { RealtimeService } from "./realtime.service.js";
import { TenantService } from "./tenant.service.js";
import { zonedToUtc } from "./time.js";
import type { Viewer } from "./viewer.js";

const viewer: Viewer = {
  sub: "booking-test",
  stage: "production",
  name: "Test",
  email: "test@example.com",
  simulated: true,
  kind: "person",
};

describe("booking overlap", () => {
  const bookings = new BookingService(new TenantService(), new RealtimeService());
  let tenantId = "";
  let serviceId = "";
  let resourceId = "";
  let customerId = "";

  beforeAll(async () => {
    const tenant = await sql<{ id: string }>(
      `insert into tenants (owner_sub, stage, name, slug, industry) values ($1, 'production', 'Test Clinic', 'test-clinic', 'clinic') returning id`,
      [viewer.sub],
    );
    tenantId = tenant[0]!.id;
    await sql(
      `insert into business_profiles (tenant_id, legal_name, description, phone, email, address, city, hours, policies)
       values ($1, 'Test Clinic', 'Test', '1', 'a@example.com', '1 Road', 'Bengaluru', $2::jsonb, 'Cancel with notice')`,
      [tenantId, JSON.stringify({ mon: ["09:00", "18:00"], tue: ["09:00", "18:00"], wed: ["09:00", "18:00"], thu: ["09:00", "18:00"], fri: ["09:00", "18:00"], sat: ["09:00", "14:00"], sun: ["10:00", "13:00"] })],
    );
    const staff = await sql<{ id: string }>(
      `insert into staff (tenant_id, name, role, title) values ($1, 'Dr. Test', 'staff', 'Dentist') returning id`,
      [tenantId],
    );
    const resource = await sql<{ id: string }>(
      `insert into resources (tenant_id, staff_id, name, kind, capacity) values ($1, $2, 'Dr. Test', 'doctor', 1) returning id`,
      [tenantId, staff[0]!.id],
    );
    resourceId = resource[0]!.id;
    const service = await sql<{ id: string }>(
      `insert into services (tenant_id, name, duration_min, price_cents) values ($1, 'Consult', 30, 80000) returning id`,
      [tenantId],
    );
    serviceId = service[0]!.id;
    await sql(`insert into service_resources (service_id, resource_id) values ($1, $2)`, [serviceId, resourceId]);
    const customer = await sql<{ id: string }>(
      `insert into customers (tenant_id, name) values ($1, 'Asha') returning id`,
      [tenantId],
    );
    customerId = customer[0]!.id;
  });

  afterAll(async () => {
    await sql(`delete from tenants where id = $1`, [tenantId]);
  });

  it("rejects a second booking on the same resource and frees the slot after cancel", async () => {
    const date = "2026-12-16";
    const first = await bookings.create(
      viewer,
      tenantId,
      { customerId, serviceId, resourceId, date, time: "12:00", source: "manual" },
      "Test",
    );
    expect(first.reference.startsWith("APT-")).toBe(true);
    await expect(
      bookings.create(viewer, tenantId, { customerId, serviceId, resourceId, date, time: "12:00", source: "manual" }, "Test"),
    ).rejects.toBeInstanceOf(BadRequestException);
    await bookings.setStatus(viewer, tenantId, first.id, "cancelled", "Test");
    const third = await bookings.create(
      viewer,
      tenantId,
      { customerId, serviceId, resourceId, date, time: "12:00", source: "manual" },
      "Test",
    );
    expect(third.id).not.toBe(first.id);
    const taken = await bookings.availability(viewer, tenantId, { date, time: "12:00", serviceId, resourceId });
    expect(taken.available).toBe(false);
    const next = await bookings.availability(viewer, tenantId, { date, time: "12:30", serviceId, resourceId });
    expect(next.available).toBe(true);
  });

  it("does not let another owner read the booking", async () => {
    const other: Viewer = { ...viewer, sub: "someone-else" };
    await expect(bookings.list(other, tenantId, {})).rejects.toBeInstanceOf(Error);
  });

  it("converts Kolkata wall time to UTC", () => {
    expect(zonedToUtc("2026-12-13", "12:00", "Asia/Kolkata").toISOString()).toBe("2026-12-13T06:30:00.000Z");
  });
});

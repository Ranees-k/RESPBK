import { BadRequestException } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resourceSchema } from "../shared/schemas.js";
import { readResourceMeta } from "./resource-brief.js";
import { BookingService } from "./booking.service.js";
import { CatalogService } from "./catalog.service.js";
import { sql } from "./db.js";
import { RealtimeService } from "./realtime.service.js";
import { TenantService } from "./tenant.service.js";
import type { Viewer } from "./viewer.js";

const viewer: Viewer = {
  sub: "resource-test",
  stage: "production",
  name: "Test",
  email: "test@example.com",
  simulated: true,
  kind: "person",
};

describe("resource onboarding", () => {
  const catalog = new CatalogService(new TenantService());
  const bookings = new BookingService(new TenantService(), new RealtimeService());
  let tenantId = "";
  let otherServiceId = "";
  let serviceId = "";
  let staffId = "";

  beforeAll(async () => {
    const tenant = await sql<{ id: string }>(
      `insert into tenants (owner_sub, stage, name, slug, industry) values ($1, 'production', 'Resource Clinic', 'resource-clinic', 'clinic') returning id`,
      [viewer.sub],
    );
    tenantId = tenant[0]!.id;
    const other = await sql<{ id: string }>(
      `insert into tenants (owner_sub, stage, name, slug, industry) values ('someone-else', 'production', 'Other', 'other-clinic', 'clinic') returning id`,
      [],
    );
    await sql(
      `insert into business_profiles (tenant_id, legal_name, description, phone, email, address, city, hours, policies)
       values ($1, 'Resource Clinic', 'Test', '1', 'a@example.com', '1 Road', 'Bengaluru', $2::jsonb, 'Cancel with notice')`,
      [tenantId, JSON.stringify({ mon: ["09:00", "18:00"], tue: ["09:00", "18:00"], wed: ["09:00", "18:00"], thu: ["09:00", "18:00"], fri: ["09:00", "18:00"], sat: ["09:00", "14:00"], sun: ["10:00", "13:00"] })],
    );
    const staff = await sql<{ id: string }>(
      `insert into staff (tenant_id, name, role) values ($1, 'Dr. Ada', 'staff') returning id`,
      [tenantId],
    );
    staffId = staff[0]!.id;
    const service = await sql<{ id: string }>(
      `insert into services (tenant_id, name, duration_min, price_cents) values ($1, 'Consult', 30, 50000) returning id`,
      [tenantId],
    );
    serviceId = service[0]!.id;
    const foreign = await sql<{ id: string }>(
      `insert into services (tenant_id, name, duration_min, price_cents) values ($1, 'Other', 30, 100) returning id`,
      [other[0]!.id],
    );
    otherServiceId = foreign[0]!.id;
  });

  afterAll(async () => {
    await sql(`delete from tenants where owner_sub in ($1, 'someone-else')`, [viewer.sub]);
  });

  it("stores lowercase kind and extra fields, then allows a booking", async () => {
    const input = resourceSchema.parse({
      name: "Bay 2",
      kind: "Chair",
      capacity: 1,
      staffId,
      serviceIds: [serviceId],
      fields: [
        { key: "", value: "" },
        { key: "Bay color", value: "Blue" },
      ],
    });
    expect(input.kind).toBe("chair");
    expect(input.fields).toEqual([{ key: "Bay color", value: "Blue" }]);
    const created = await catalog.saveResource(viewer, tenantId, input);
    const listed = await catalog.catalog(viewer, tenantId);
    const resource = listed.resources.find((item) => item.id === created.id);
    expect(resource?.kind).toBe("chair");
    expect(resource?.meta).toEqual([{ key: "Bay color", value: "Blue" }]);
    expect(resource?.serviceNames).toEqual(["Consult"]);
    const booking = await bookings.create(
      viewer,
      tenantId,
      { customerName: "Nila", serviceId, resourceId: created.id, date: "2026-12-16", time: "10:00", source: "manual" },
      "Test",
    );
    expect(booking.resourceName).toBe("Bay 2");
  });

  it("rejects a duplicate extra field and a service from another workspace", async () => {
    expect(() =>
      resourceSchema.parse({
        name: "Bay 3",
        kind: "chair",
        serviceIds: [serviceId],
        fields: [
          { key: "Color", value: "Red" },
          { key: "color", value: "Blue" },
        ],
      }),
    ).toThrow(/unique/i);
    await expect(
      catalog.saveResource(viewer, tenantId, {
        name: "Wrong",
        kind: "chair",
        capacity: 1,
        staffId: null,
        serviceIds: [otherServiceId],
        fields: [],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("creates a new service from the add-doctor form and links it", async () => {
    const input = resourceSchema.parse({
      name: "Dr. Nila",
      kind: "doctor",
      serviceIds: [],
      newServices: [{ name: "Implant review", durationMin: 40, priceRupees: 1500 }],
    });
    expect(input.newServices).toEqual([{ name: "Implant review", durationMin: 40, priceCents: 150000 }]);
    const created = await catalog.saveResource(viewer, tenantId, input);
    const listed = await catalog.catalog(viewer, tenantId);
    expect(listed.services.some((service) => service.name === "Implant review" && service.priceCents === 150000)).toBe(true);
    expect(listed.resources.find((resource) => resource.id === created.id)?.serviceNames).toEqual(["Implant review"]);
  });

  it("updates, disables, and deletes a resource, and refuses to delete one with appointments", async () => {
    const created = await catalog.saveResource(viewer, tenantId, {
      name: "Dr. Temporary",
      kind: "doctor",
      capacity: 1,
      staffId,
      serviceIds: [serviceId],
      fields: [{ key: "Registration", value: "KAR-1" }],
    });
    await catalog.updateResource(viewer, tenantId, created.id, {
      name: "Dr. Temporary Edited",
      kind: "orthodontics",
      capacity: 2,
      specialty: "Orthodontics",
      registrationNo: "KAR-DEN-99999",
      serviceIds: [serviceId],
      about: "Sees new patients in the morning.",
      hours: { mon: ["09:00", "13:00"], sun: null },
      breaks: [
        { day: "mon", from: "11:00", to: "11:30", note: "Tea" },
        { day: "mon", from: "13:00", to: "14:00", note: "Lunch" },
      ],
      leave: [{ from: "2026-12-24", to: "2026-12-26", note: "Away" }],
      notes: "Speaks Malayalam and English.",
      fields: [{ key: "Registration", value: "KAR-2" }],
    });
    const edited = (await catalog.catalog(viewer, tenantId)).resources.find((item) => item.id === created.id);
    expect(edited?.name).toBe("Dr. Temporary Edited");
    expect(edited?.kind).toBe("orthodontics");
    expect(edited?.capacity).toBe(2);
    expect(edited?.specialty).toBe("Orthodontics");
    expect(edited?.registrationNo).toBe("KAR-DEN-99999");
    expect(edited?.about).toBe("Sees new patients in the morning.");
    expect(edited?.hours).toEqual({ mon: ["09:00", "13:00"], sun: null });
    expect(readResourceMeta({ breaks: { mon: ["11:00", "11:30"], tue: null } }).breaks).toEqual([
      { day: "mon", from: "11:00", to: "11:30", note: "" },
    ]);
    expect(edited?.breaks).toEqual([
      { day: "mon", from: "11:00", to: "11:30", note: "Tea" },
      { day: "mon", from: "13:00", to: "14:00", note: "Lunch" },
    ]);
    expect(edited?.leave).toEqual([{ from: "2026-12-24", to: "2026-12-26", note: "Away" }]);
    expect(edited?.notes).toBe("Speaks Malayalam and English.");
    expect(edited?.meta).toEqual([{ key: "Registration", value: "KAR-2" }]);
    expect(edited?.serviceIds).toEqual([serviceId]);
    expect(edited?.staffName).toBe("Dr. Ada");

    await catalog.setResourceActive(viewer, tenantId, created.id, false);
    const disabled = (await catalog.catalog(viewer, tenantId)).resources.find((item) => item.id === created.id);
    expect(disabled?.active).toBe(false);
    await expect(
      bookings.create(
        viewer,
        tenantId,
        { customerName: "Nila", serviceId, resourceId: created.id, date: "2026-12-17", time: "11:00", source: "manual" },
        "Test",
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await catalog.setResourceActive(viewer, tenantId, created.id, true);
    const booked = (await catalog.catalog(viewer, tenantId)).resources.find((item) => item.name === "Bay 2");
    await expect(catalog.deleteResource(viewer, tenantId, booked!.id)).rejects.toBeInstanceOf(BadRequestException);
    expect((await catalog.catalog(viewer, tenantId)).resources.some((item) => item.id === booked!.id)).toBe(true);

    await catalog.deleteResource(viewer, tenantId, created.id);
    expect((await catalog.catalog(viewer, tenantId)).resources.some((item) => item.id === created.id)).toBe(false);
  });
});

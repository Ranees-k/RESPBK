import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { SOURCE_LABELS } from "../shared/industry.js";
import { one, sql, withTransaction, type Sql } from "./db.js";
import { RealtimeService } from "./realtime.service.js";
import { TenantService, type TenantRecord } from "./tenant.service.js";
import { addDays, minutesOf, timeOf, weekdayIndex, zonedToUtc } from "./time.js";
import type { Viewer } from "./viewer.js";

const PREFIX: Record<string, string> = {
  clinic: "APT",
  hotel: "RSV",
  gym: "SES",
  salon: "BKG",
  other: "BKG",
};

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

type Hours = Record<string, [string, string] | null>;

export type AppointmentInput = {
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  customerEmail?: string;
  serviceId: string;
  resourceId?: string;
  date: string;
  time?: string;
  checkOut?: string;
  notes?: string;
  source?: string;
  status?: string;
};

type AppointmentRow = {
  id: string;
  reference: string;
  customer_id: string;
  customer_name: string;
  customer_phone: string;
  customer_email: string;
  service_id: string;
  service_name: string;
  price_cents: number;
  resource_id: string;
  resource_name: string;
  staff_id: string | null;
  staff_name: string | null;
  status: string;
  source: string;
  starts_at: string | Date;
  ends_at: string | Date;
  notes: string;
  created_by: string;
  created_at: string | Date;
};

@Injectable()
export class BookingService {
  constructor(
    private readonly tenants: TenantService,
    private readonly realtime: RealtimeService,
  ) {}

  async list(
    viewer: Viewer,
    tenantId: string,
    query: { from?: string; to?: string; status?: string; q?: string; source?: string },
  ) {
    const tenant = await this.tenants.get(viewer, tenantId);
    const from = query.from ? zonedToUtc(query.from, "00:00", tenant.timezone) : addUtcDays(-21);
    const to = query.to ? zonedToUtc(addDays(query.to, 1), "00:00", tenant.timezone) : addUtcDays(45);
    const q = (query.q ?? "").trim().replace(/[%_]/g, "");
    const rows = await sql<AppointmentRow>(
      `select a.id, a.reference, a.customer_id, c.name as customer_name, c.phone as customer_phone, c.email as customer_email,
              a.service_id, s.name as service_name, s.price_cents, a.resource_id, r.name as resource_name,
              a.staff_id, st.name as staff_name, a.status, a.source, a.starts_at, a.ends_at, a.notes, a.created_by, a.created_at
       from appointments a
       join customers c on c.id = a.customer_id and c.tenant_id = a.tenant_id
       join services s on s.id = a.service_id and s.tenant_id = a.tenant_id
       join resources r on r.id = a.resource_id and r.tenant_id = a.tenant_id
       left join staff st on st.id = a.staff_id
       where a.tenant_id = $1
         and a.starts_at < $3 and a.ends_at > $2
         and ($4 = '' or a.status = $4)
         and ($5 = '' or a.source = $5)
         and ($6 = '' or c.name ilike $7 or a.reference ilike $7 or s.name ilike $7 or r.name ilike $7)
       order by a.starts_at asc
       limit 500`,
      [tenantId, from, to, query.status ?? "", query.source ?? "", q, `%${q}%`],
    );
    return rows.map(present);
  }

  async get(viewer: Viewer, tenantId: string, appointmentId: string) {
    await this.tenants.get(viewer, tenantId);
    const row = await one<AppointmentRow>(sql, appointmentSelect("a.id = $2"), [tenantId, appointmentId]);
    if (!row) throw new NotFoundException("Booking not found");
    return present(row);
  }

  async availability(
    viewer: Viewer,
    tenantId: string,
    query: { date: string; serviceId?: string; serviceName?: string; resourceId?: string; time?: string; checkOut?: string },
  ) {
    const tenant = await this.tenants.get(viewer, tenantId);
    const service = await this.resolveService(tenantId, query.serviceId, query.serviceName);
    const profile = await one<{ hours: Hours }>(
      sql,
      `select hours from business_profiles where tenant_id = $1`,
      [tenantId],
    );
    const hours = profile?.hours ?? {};
    if (query.checkOut || tenant.industry === "hotel") {
      const checkIn = query.date;
      const checkOut = query.checkOut ?? addDays(query.date, 1);
      const resources = await this.candidateResources(tenantId, service.id, query.resourceId);
      const open = [];
      for (const resource of resources) {
        const range = stayRange(checkIn, checkOut, tenant.timezone);
        const count = await this.overlapCount(sql, tenantId, resource.id, range.start, range.end);
        if (count < resource.capacity) {
          open.push({ resourceId: resource.id, resourceName: resource.name, date: checkIn, checkOut });
        }
      }
      return { date: checkIn, checkOut, slots: open, available: open.length > 0 };
    }
    if (!query.date) throw new BadRequestException("Choose a date");
    const duration = service.duration_min > 0 ? service.duration_min : 60;
    const resources = await this.candidateResources(tenantId, service.id, query.resourceId);
    const dayKey = WEEKDAYS[weekdayIndex(query.date, tenant.timezone)] ?? "mon";
    const window = hours[dayKey];
    if (!window) return { date: query.date, closed: true, slots: [], available: false };
    const slots = [];
    for (let minute = minutesOf(window[0]); minute + duration <= minutesOf(window[1]); minute += 30) {
      const time = timeOf(minute);
      if (query.time && time !== query.time) continue;
      const start = zonedToUtc(query.date, time, tenant.timezone);
      const end = new Date(start.getTime() + duration * 60_000);
      for (const resource of resources) {
        const count = await this.overlapCount(sql, tenantId, resource.id, start, end);
        if (count < resource.capacity) {
          slots.push({ time, resourceId: resource.id, resourceName: resource.name, available: true });
          break;
        }
      }
    }
    return {
      date: query.date,
      closed: false,
      slots,
      available: query.time ? slots.some((slot) => slot.time === query.time) : slots.length > 0,
    };
  }

  async create(viewer: Viewer, tenantId: string, input: AppointmentInput, actor: string) {
    const tenant = await this.tenants.get(viewer, tenantId);
    const created = await withTransaction((q) => this.insertAppointment(q, tenant, input, actor));
    await this.realtime.publishPending();
    return created;
  }

  async reschedule(
    viewer: Viewer,
    tenantId: string,
    appointmentId: string,
    input: { date: string; time?: string; checkOut?: string; resourceId?: string },
    actor: string,
  ) {
    const tenant = await this.tenants.get(viewer, tenantId);
    const updated = await withTransaction(async (q) => {
      const current = await one<AppointmentRow>(q, appointmentSelect("a.id = $2"), [tenantId, appointmentId]);
      if (!current) throw new NotFoundException("Booking not found");
      if (current.status === "cancelled") throw new BadRequestException("Cancelled bookings cannot be rescheduled");
      const service = await this.requireService(q, tenantId, current.service_id);
      const resourceId = input.resourceId ?? current.resource_id;
      const range = this.rangeFor(tenant, service.duration_min, input.date, input.time, input.checkOut);
      await this.assertFree(q, tenant, service, resourceId, range.start, range.end, appointmentId);
      await q(
        `update appointments
         set resource_id = $3, starts_at = $4, ends_at = $5, updated_at = now(),
             staff_id = (select staff_id from resources where id = $3)
         where id = $2 and tenant_id = $1`,
        [tenantId, appointmentId, resourceId, range.start, range.end],
      );
      await this.audit(q, tenantId, actor, "appointment.rescheduled", current.id, {
        reference: current.reference,
        date: input.date,
        time: input.time ?? null,
      });
      await this.realtime.enqueue(q, tenantId, "appointment.updated", { id: current.id, reference: current.reference });
      const row = await one<AppointmentRow>(q, appointmentSelect("a.id = $2"), [tenantId, appointmentId]);
      return present(row!);
    });
    await this.realtime.publishPending();
    return updated;
  }

  async setStatus(viewer: Viewer, tenantId: string, appointmentId: string, status: string, actor: string) {
    const tenant = await this.tenants.get(viewer, tenantId);
    const updated = await withTransaction(async (q) => {
      const current = await one<AppointmentRow>(q, appointmentSelect("a.id = $2"), [tenantId, appointmentId]);
      if (!current) throw new NotFoundException("Booking not found");
      if (status !== "cancelled" && current.status === "cancelled") {
        const service = await this.requireService(q, tenantId, current.service_id);
        await this.assertFree(
          q,
          tenant,
          service,
          current.resource_id,
          new Date(current.starts_at),
          new Date(current.ends_at),
          current.id,
        );
      }
      await q(`update appointments set status = $3, updated_at = now() where id = $2 and tenant_id = $1`, [
        tenantId,
        appointmentId,
        status,
      ]);
      const event = status === "cancelled" ? "appointment.cancelled" : "appointment.updated";
      await this.audit(q, tenantId, actor, event, current.id, { reference: current.reference, status });
      await this.realtime.enqueue(q, tenantId, event, { id: current.id, reference: current.reference, status });
      const row = await one<AppointmentRow>(q, appointmentSelect("a.id = $2"), [tenantId, appointmentId]);
      return present(row!);
    });
    await this.realtime.publishPending();
    return updated;
  }

  private async insertAppointment(q: Sql, tenant: TenantRecord, input: AppointmentInput, actor: string) {
    const service = await this.requireService(q, tenant.id, input.serviceId);
    const range = this.rangeFor(tenant, service.duration_min, input.date, input.time, input.checkOut);
    const resourceId =
      input.resourceId ??
      (await this.firstFreeResource(q, tenant.id, service.id, range.start, range.end));
    if (!resourceId) throw new BadRequestException("That time is no longer available.");
    await this.assertFree(q, tenant, service, resourceId, range.start, range.end);
    const customerId = await this.resolveCustomer(q, tenant, input);
    const reference = await this.nextReference(q, tenant.industry);
    const status = input.status ?? "confirmed";
    const source = input.source ?? "manual";
    const inserted = await one<{ id: string }>(
      q,
      `insert into appointments
        (tenant_id, reference, customer_id, service_id, resource_id, staff_id, status, source, starts_at, ends_at, notes, created_by)
       values (
         $1, $2, $3, $4, $5,
         (select staff_id from resources where id = $5 and tenant_id = $1),
         $6, $7, $8, $9, $10, $11
       )
       returning id`,
      [
        tenant.id,
        reference,
        customerId,
        service.id,
        resourceId,
        status,
        source,
        range.start,
        range.end,
        input.notes ?? "",
        actor,
      ],
    );
    await this.audit(q, tenant.id, actor, "appointment.created", inserted!.id, { reference, source });
    await this.realtime.enqueue(q, tenant.id, "appointment.created", { id: inserted!.id, reference });
    const row = await one<AppointmentRow>(q, appointmentSelect("a.id = $2"), [tenant.id, inserted!.id]);
    return present(row!);
  }

  private rangeFor(tenant: TenantRecord, durationMin: number, date: string, time?: string, checkOut?: string) {
    if (tenant.industry === "hotel" || checkOut) {
      if (!checkOut) throw new BadRequestException("A check-out date is required");
      return stayRange(date, checkOut, tenant.timezone);
    }
    if (!time) throw new BadRequestException("A start time is required");
    const duration = durationMin > 0 ? durationMin : 60;
    const start = zonedToUtc(date, time, tenant.timezone);
    return { start, end: new Date(start.getTime() + duration * 60_000) };
  }

  private async assertFree(
    q: Sql,
    tenant: TenantRecord,
    service: { id: string; duration_min: number },
    resourceId: string,
    start: Date,
    end: Date,
    ignoreId?: string,
  ) {
    if (tenant.industry !== "hotel") {
      const profile = await one<{ hours: Hours }>(q, `select hours from business_profiles where tenant_id = $1`, [
        tenant.id,
      ]);
      const date = new Intl.DateTimeFormat("en-CA", {
        timeZone: tenant.timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(start);
      const time = new Intl.DateTimeFormat("en-GB", {
        timeZone: tenant.timezone,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(start);
      const dayKey = WEEKDAYS[weekdayIndex(date, tenant.timezone)] ?? "mon";
      const window = profile?.hours?.[dayKey];
      const duration = Math.round((end.getTime() - start.getTime()) / 60_000);
      if (!window) throw new BadRequestException("The business is closed then");
      const clock = time.length > 5 ? time.slice(0, 5) : time;
      if (minutesOf(clock) < minutesOf(window[0]) || minutesOf(clock) + duration > minutesOf(window[1])) {
        throw new BadRequestException("That time is outside opening hours");
      }
    }
    const resource = await one<{ id: string; capacity: number }>(
      q,
      `select id, capacity from resources where id = $1 and tenant_id = $2 and active = true for update`,
      [resourceId, tenant.id],
    );
    if (!resource) throw new BadRequestException("That resource is not available in this workspace");
    const linked = await one(
      q,
      `select 1 as ok from service_resources where service_id = $1 and resource_id = $2`,
      [service.id, resourceId],
    );
    if (!linked) throw new BadRequestException("That resource does not offer the selected service");
    const count = await this.overlapCount(q, tenant.id, resourceId, start, end, ignoreId);
    if (count >= Number(resource.capacity)) throw new BadRequestException("That time is no longer available.");
  }

  private async overlapCount(q: Sql, tenantId: string, resourceId: string, start: Date, end: Date, ignoreId?: string) {
    const row = await one<{ n: number }>(
      q,
      `select count(*)::int as n
       from appointments
       where tenant_id = $1 and resource_id = $2
         and status <> 'cancelled'
         and starts_at < $4 and ends_at > $3
         and ($5::text is null or id::text <> $5)`,
      [tenantId, resourceId, start, end, ignoreId ?? null],
    );
    return Number(row?.n ?? 0);
  }

  private async firstFreeResource(q: Sql, tenantId: string, serviceId: string, start: Date, end: Date) {
    const resources = await q<{ id: string; capacity: number }>(
      `select r.id, r.capacity
       from resources r
       join service_resources sr on sr.resource_id = r.id
       where r.tenant_id = $1 and sr.service_id = $2 and r.active = true
       order by r.name`,
      [tenantId, serviceId],
    );
    for (const resource of resources) {
      const count = await this.overlapCount(q, tenantId, resource.id, start, end);
      if (count < Number(resource.capacity)) return resource.id;
    }
    return undefined;
  }

  private async candidateResources(tenantId: string, serviceId: string, resourceId?: string) {
    return sql<{ id: string; name: string; capacity: number }>(
      `select r.id, r.name, r.capacity
       from resources r
       join service_resources sr on sr.resource_id = r.id
       where r.tenant_id = $1 and sr.service_id = $2 and r.active = true
         and ($3::text is null or r.id::text = $3)
       order by r.name`,
      [tenantId, serviceId, resourceId ?? null],
    );
  }

  private async resolveService(tenantId: string, serviceId?: string, serviceName?: string) {
    if (serviceId) return this.requireService(sql, tenantId, serviceId);
    if (!serviceName) throw new BadRequestException("Choose a service");
    const rows = await sql<{ id: string; name: string; duration_min: number }>(
      `select id, name, duration_min from services where tenant_id = $1 and active = true and name ilike $2`,
      [tenantId, serviceName.trim()],
    );
    if (!rows[0]) throw new BadRequestException("Service not found");
    return rows[0];
  }

  private async requireService(q: Sql, tenantId: string, serviceId: string) {
    const service = await one<{ id: string; name: string; duration_min: number; price_cents: number }>(
      q,
      `select id, name, duration_min, price_cents from services where id = $1 and tenant_id = $2 and active = true`,
      [serviceId, tenantId],
    );
    if (!service) throw new BadRequestException("Service not found");
    return service;
  }

  private async resolveCustomer(q: Sql, tenant: TenantRecord, input: AppointmentInput) {
    if (input.customerId) {
      const existing = await one<{ id: string }>(
        q,
        `select id from customers where id = $1 and tenant_id = $2`,
        [input.customerId, tenant.id],
      );
      if (!existing) throw new BadRequestException("Customer not found in this workspace");
      return existing.id;
    }
    const name = input.customerName?.trim();
    if (!name) throw new BadRequestException("A customer name is required");
    const term = this.tenants.terminology(tenant.industry);
    const created = await one<{ id: string }>(
      q,
      `insert into customers (tenant_id, name, phone, email, customer_type)
       values ($1, $2, $3, $4, $5)
       returning id`,
      [tenant.id, name, input.customerPhone ?? "", input.customerEmail ?? "", term.customer],
    );
    return created!.id;
  }

  private async nextReference(q: Sql, industry: string) {
    const row = await one<{ n: string | number }>(q, `select nextval('booking_ref_seq') as n`);
    const prefix = PREFIX[industry] ?? "BKG";
    return `${prefix}-${String(row?.n ?? 1).padStart(5, "0")}`;
  }

  private async audit(q: Sql, tenantId: string, actor: string, action: string, entityId: string, detail: unknown) {
    await q(
      `insert into audit_logs (tenant_id, actor, action, entity, entity_id, detail)
       values ($1, $2, $3, 'appointment', $4, $5::jsonb)`,
      [tenantId, actor, action, entityId, JSON.stringify(detail)],
    );
  }
}

function stayRange(checkIn: string, checkOut: string, timeZone: string) {
  const start = zonedToUtc(checkIn, "15:00", timeZone);
  const end = zonedToUtc(checkOut, "11:00", timeZone);
  if (end <= start) throw new BadRequestException("Check-out must be after check-in");
  return { start, end };
}

function appointmentSelect(where: string) {
  return `select a.id, a.reference, a.customer_id, c.name as customer_name, c.phone as customer_phone, c.email as customer_email,
            a.service_id, s.name as service_name, s.price_cents, a.resource_id, r.name as resource_name,
            a.staff_id, st.name as staff_name, a.status, a.source, a.starts_at, a.ends_at, a.notes, a.created_by, a.created_at
     from appointments a
     join customers c on c.id = a.customer_id
     join services s on s.id = a.service_id
     join resources r on r.id = a.resource_id
     left join staff st on st.id = a.staff_id
     where a.tenant_id = $1 and ${where}`;
}

function present(row: AppointmentRow) {
  return {
    id: row.id,
    reference: row.reference,
    customerId: row.customer_id,
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    customerEmail: row.customer_email,
    serviceId: row.service_id,
    serviceName: row.service_name,
    priceCents: Number(row.price_cents),
    resourceId: row.resource_id,
    resourceName: row.resource_name,
    staffId: row.staff_id,
    staffName: row.staff_name,
    status: row.status,
    source: row.source,
    sourceLabel: SOURCE_LABELS[row.source] ?? row.source,
    startsAt: new Date(row.starts_at).toISOString(),
    endsAt: new Date(row.ends_at).toISOString(),
    notes: row.notes,
    createdBy: row.created_by,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function addUtcDays(days: number) {
  return new Date(Date.now() + days * 86_400_000);
}

export type PresentedAppointment = ReturnType<typeof present>;

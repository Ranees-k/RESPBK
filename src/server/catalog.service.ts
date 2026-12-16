import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { TOOL_NAMES } from "../shared/industry.js";
import { one, sql, withTransaction, type Sql } from "./db.js";
import { readResourceMeta, storedResourceMeta } from "./resource-brief.js";
import { TenantService } from "./tenant.service.js";
import type { Viewer } from "./viewer.js";

@Injectable()
export class CatalogService {
  constructor(private readonly tenants: TenantService) {}

  async customers(viewer: Viewer, tenantId: string, q = "", status = "") {
    await this.tenants.get(viewer, tenantId);
    const search = q.trim().replace(/[%_]/g, "");
    const rows = await sql(
      `select c.*,
        (select count(*)::int from appointments a where a.customer_id = c.id) as booking_count,
        (select max(m.created_at) from messages m join conversations cv on cv.id = m.conversation_id where cv.customer_id = c.id) as last_interaction
       from customers c
       where c.tenant_id = $1
         and ($2 = '' or c.status = $2)
         and ($3 = '' or c.name ilike $4 or c.phone ilike $4 or c.email ilike $4)
       order by c.name
       limit 300`,
      [tenantId, status, search, `%${search}%`],
    );
    return rows.map(presentCustomer);
  }

  async customer(viewer: Viewer, tenantId: string, customerId: string) {
    await this.tenants.get(viewer, tenantId);
    const row = await one(sql, `select * from customers where id = $1 and tenant_id = $2`, [customerId, tenantId]);
    if (!row) throw new NotFoundException("Customer not found");
    const bookings = await sql(
      `select a.id, a.reference, a.status, a.starts_at, a.source, s.name as service_name, r.name as resource_name
       from appointments a
       join services s on s.id = a.service_id
       join resources r on r.id = a.resource_id
       where a.customer_id = $1 and a.tenant_id = $2
       order by a.starts_at desc`,
      [customerId, tenantId],
    );
    const conversations = await sql(
      `select id, subject, status, channel, last_message_at, summary from conversations
       where customer_id = $1 and tenant_id = $2 order by last_message_at desc`,
      [customerId, tenantId],
    );
    const memberships = await sql(
      `select plan_name, status, starts_on, ends_on, price_cents from gym_memberships where customer_id = $1 and tenant_id = $2`,
      [customerId, tenantId],
    );
    return {
      ...presentCustomer(row),
      bookings: bookings.map((item) => ({
        id: item.id,
        reference: item.reference,
        status: item.status,
        startsAt: new Date(String(item.starts_at)).toISOString(),
        source: item.source,
        serviceName: item.service_name,
        resourceName: item.resource_name,
      })),
      conversations: conversations.map((item) => ({
        id: item.id,
        subject: item.subject,
        status: item.status,
        channel: item.channel,
        summary: item.summary,
        lastMessageAt: new Date(String(item.last_message_at)).toISOString(),
      })),
      memberships,
    };
  }

  async saveCustomer(viewer: Viewer, tenantId: string, input: Record<string, unknown>, customerId?: string) {
    const tenant = await this.tenants.get(viewer, tenantId);
    if (customerId) {
      const existing = await one(sql, `select id from customers where id = $1 and tenant_id = $2`, [customerId, tenantId]);
      if (!existing) throw new NotFoundException("Customer not found");
      await sql(
        `update customers set name = $3, phone = $4, email = $5, customer_type = $6, status = $7, tags = $8::jsonb, notes = $9
         where id = $1 and tenant_id = $2`,
        [customerId, tenantId, input.name, input.phone ?? "", input.email ?? "", input.customerType || this.tenants.terminology(tenant.industry, tenant.setup).customer, input.status ?? "active", JSON.stringify(input.tags ?? []), input.notes ?? ""],
      );
      return this.customer(viewer, tenantId, customerId);
    }
    const created = await one<{ id: string }>(
      sql,
      `insert into customers (tenant_id, name, phone, email, customer_type, status, tags, notes)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8) returning id`,
      [tenantId, input.name, input.phone ?? "", input.email ?? "", input.customerType || this.tenants.terminology(tenant.industry, tenant.setup).customer, input.status ?? "active", JSON.stringify(input.tags ?? []), input.notes ?? ""],
    );
    return this.customer(viewer, tenantId, created!.id);
  }

  async staff(viewer: Viewer, tenantId: string) {
    await this.tenants.get(viewer, tenantId);
    const rows = await sql(
      `select s.*,
        (select count(*)::int from conversations c where c.assignee_staff_id = s.id and c.status <> 'resolved') as open_conversations,
        (select count(*)::int from appointments a where a.staff_id = s.id and a.starts_at > now() and a.status in ('pending','confirmed')) as upcoming_bookings
       from staff s where s.tenant_id = $1 order by s.name`,
      [tenantId],
    );
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      role: row.role,
      title: row.title,
      email: row.email,
      phone: row.phone,
      status: row.status,
      openConversations: Number(row.open_conversations ?? 0),
      upcomingBookings: Number(row.upcoming_bookings ?? 0),
    }));
  }

  async saveStaff(viewer: Viewer, tenantId: string, input: Record<string, string>, staffId?: string) {
    await this.tenants.get(viewer, tenantId);
    if (staffId) {
      await sql(
        `update staff set name = $3, role = $4, title = $5, email = $6, phone = $7, status = $8 where id = $1 and tenant_id = $2`,
        [staffId, tenantId, input.name, input.role, input.title ?? "", input.email ?? "", input.phone ?? "", input.status ?? "active"],
      );
      return { id: staffId };
    }
    const created = await one<{ id: string }>(
      sql,
      `insert into staff (tenant_id, name, role, title, email, phone, status) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
      [tenantId, input.name, input.role, input.title ?? "", input.email ?? "", input.phone ?? "", input.status ?? "active"],
    );
    return { id: created!.id };
  }

  async saveService(viewer: Viewer, tenantId: string, input: { name: string; description?: string; durationMin: number; priceCents: number; category?: string }) {
    await this.tenants.get(viewer, tenantId);
    const row = await one<{ id: string }>(
      sql,
      `insert into services (tenant_id, name, description, duration_min, price_cents, category) values ($1, $2, $3, $4, $5, $6) returning id`,
      [tenantId, input.name, input.description ?? "", input.durationMin, input.priceCents, input.category ?? ""],
    );
    return { id: row!.id };
  }

  async saveResource(
    viewer: Viewer,
    tenantId: string,
    input: {
      name: string;
      kind: string;
      capacity?: number;
      staffId?: string | null;
      specialty?: string;
      registrationNo?: string;
      about?: string;
      hours?: Record<string, [string, string] | string[] | null>;
      breaks?: { day: string; from: string; to: string; note?: string }[];
      leave?: { from: string; to: string; note?: string }[];
      notes?: string;
      serviceIds: string[];
      newServices?: { name: string; durationMin: number; priceCents: number }[];
      fields?: { key: string; value: string }[];
    },
  ) {
    const tenant = await this.tenants.get(viewer, tenantId);
    const capacity = input.capacity ?? 1;
    const staffId = input.staffId ?? null;
    const fields = input.fields ?? [];
    const newServices = input.newServices ?? [];
    return withTransaction(async (q) => {
      if (staffId) {
        const staff = await one(q, `select id from staff where id = $1 and tenant_id = $2`, [staffId, tenantId]);
        if (!staff) throw new BadRequestException("Choose a staff member from this workspace");
      }
      const serviceIds = [...input.serviceIds];
      if (serviceIds.length > 0) {
        const placeholders = serviceIds.map((_, index) => `$${index + 2}`).join(", ");
        const services = await q<{ id: string }>(
          `select id from services where tenant_id = $1 and id in (${placeholders})`,
          [tenantId, ...serviceIds],
        );
        if (services.length !== serviceIds.length) {
          throw new BadRequestException("Choose services from this workspace");
        }
      }
      for (const service of newServices) {
        const createdService = await one<{ id: string }>(
          q,
          `insert into services (tenant_id, name, duration_min, price_cents) values ($1, $2, $3, $4) returning id`,
          [tenantId, service.name, service.durationMin, service.priceCents],
        );
        serviceIds.push(createdService!.id);
      }
      if (serviceIds.length === 0) throw new BadRequestException("Choose or add at least one service");
      const created = await one<{ id: string }>(
        q,
        `insert into resources (tenant_id, staff_id, name, kind, capacity, meta)
         values ($1, $2, $3, $4, $5, $6::jsonb)
         returning id`,
        [tenantId, staffId, input.name, input.kind, capacity, storedResourceMeta(input)],
      );
      for (const serviceId of serviceIds) {
        await q(`insert into service_resources (service_id, resource_id) values ($1, $2)`, [serviceId, created!.id]);
      }
      await syncDoctorProfile(q, tenant.industry, created!.id, input.specialty ?? "", input.registrationNo ?? "");
      return { id: created!.id };
    });
  }

  async updateResource(
    viewer: Viewer,
    tenantId: string,
    resourceId: string,
    input: {
      name: string;
      kind: string;
      capacity?: number;
      serviceIds: string[];
      newServices?: { name: string; durationMin: number; priceCents: number }[];
      fields?: { key: string; value: string }[];
      specialty?: string;
      registrationNo?: string;
      about?: string;
      hours?: Record<string, [string, string] | string[] | null>;
      breaks?: { day: string; from: string; to: string; note?: string }[];
      leave?: { from: string; to: string; note?: string }[];
      notes?: string;
    },
  ) {
    const tenant = await this.tenants.get(viewer, tenantId);
    const capacity = input.capacity ?? 1;
    const fields = input.fields ?? [];
    const newServices = input.newServices ?? [];
    return withTransaction(async (q) => {
      const existing = await one(q, `select id from resources where id = $1 and tenant_id = $2`, [resourceId, tenantId]);
      if (!existing) throw new NotFoundException("That record was not found");
      const serviceIds = [...input.serviceIds];
      if (serviceIds.length > 0) {
        const placeholders = serviceIds.map((_, index) => `$${index + 2}`).join(", ");
        const services = await q<{ id: string }>(
          `select id from services where tenant_id = $1 and id in (${placeholders})`,
          [tenantId, ...serviceIds],
        );
        if (services.length !== serviceIds.length) throw new BadRequestException("Choose services from this workspace");
      }
      for (const service of newServices) {
        const createdService = await one<{ id: string }>(
          q,
          `insert into services (tenant_id, name, duration_min, price_cents) values ($1, $2, $3, $4) returning id`,
          [tenantId, service.name, service.durationMin, service.priceCents],
        );
        serviceIds.push(createdService!.id);
      }
      if (serviceIds.length === 0) throw new BadRequestException("Choose or add at least one service");
      await q(
        `update resources set name = $3, kind = $4, capacity = $5, meta = $6::jsonb where id = $1 and tenant_id = $2`,
        [resourceId, tenantId, input.name, input.kind, capacity, storedResourceMeta(input)],
      );
      await q(`delete from service_resources where resource_id = $1`, [resourceId]);
      for (const serviceId of serviceIds) {
        await q(`insert into service_resources (service_id, resource_id) values ($1, $2)`, [serviceId, resourceId]);
      }
      await syncDoctorProfile(q, tenant.industry, resourceId, input.specialty ?? "", input.registrationNo ?? "");
      return { id: resourceId };
    });
  }

  async setResourceActive(viewer: Viewer, tenantId: string, resourceId: string, active: boolean) {
    await this.tenants.get(viewer, tenantId);
    const row = await one(
      sql,
      `update resources set active = $3 where id = $1 and tenant_id = $2 returning id`,
      [resourceId, tenantId, active],
    );
    if (!row) throw new NotFoundException("That record was not found");
    return { id: resourceId, active };
  }

  async deleteResource(viewer: Viewer, tenantId: string, resourceId: string) {
    await this.tenants.get(viewer, tenantId);
    const existing = await one(sql, `select id from resources where id = $1 and tenant_id = $2`, [resourceId, tenantId]);
    if (!existing) throw new NotFoundException("That record was not found");
    const booked = await one<{ n: number }>(
      sql,
      `select count(*)::int as n from appointments where resource_id = $1 and tenant_id = $2`,
      [resourceId, tenantId],
    );
    if ((booked?.n ?? 0) > 0) {
      throw new BadRequestException("This one has appointments. Disable it so it cannot be booked.");
    }
    await sql(`delete from resources where id = $1 and tenant_id = $2`, [resourceId, tenantId]);
    return { id: resourceId };
  }

  async catalog(viewer: Viewer, tenantId: string) {
    const tenant = await this.tenants.get(viewer, tenantId);
    const services = await sql(`select * from services where tenant_id = $1 and active = true order by name`, [tenantId]);
    const resources = await sql(
      `select r.*, s.name as staff_name,
              dp.specialty, dp.registration_no,
              hr.room_number, hr.category, hr.floor, hr.beds,
              coalesce(
                (select json_agg(sv.name order by sv.name)
                 from service_resources sr
                 join services sv on sv.id = sr.service_id
                 where sr.resource_id = r.id),
                '[]'::json
              ) as service_names,
              coalesce(
                (select json_agg(sv.id order by sv.name)
                 from service_resources sr
                 join services sv on sv.id = sr.service_id
                 where sr.resource_id = r.id),
                '[]'::json
              ) as service_ids
       from resources r
       left join staff s on s.id = r.staff_id
       left join doctor_profiles dp on dp.resource_id = r.id
       left join hotel_rooms hr on hr.resource_id = r.id
       where r.tenant_id = $1
       order by r.active desc, r.name`,
      [tenantId],
    );
    const classes = await sql(
      `select g.id, g.name, g.starts_at, g.duration_min, g.capacity, r.name as trainer_name
       from gym_classes g left join resources r on r.id = g.trainer_resource_id
       where g.tenant_id = $1 order by g.starts_at`,
      [tenantId],
    );
    const memberships = await sql(
      `select plan_name, status, count(*)::int as members from gym_memberships where tenant_id = $1 group by plan_name, status`,
      [tenantId],
    );
    return {
      industry: tenant.industry,
      services: services.map((item) => ({
        id: item.id,
        name: item.name,
        description: item.description,
        durationMin: item.duration_min,
        priceCents: item.price_cents,
        category: item.category,
      })),
      resources: resources.map((item) => {
        const meta = readResourceMeta(item.meta);
        return {
          id: item.id,
          name: item.name,
          kind: item.kind,
          capacity: item.capacity,
          staffName: item.staff_name,
          specialty: item.specialty,
          registrationNo: item.registration_no,
          roomNumber: item.room_number,
          category: item.category,
          floor: item.floor,
          beds: item.beds,
          meta: meta.fields,
          about: meta.about,
          hours: meta.hours,
          breaks: meta.breaks,
          leave: meta.leave,
          notes: meta.notes,
          serviceNames: presentNames(item.service_names),
          serviceIds: presentNames(item.service_ids),
          active: item.active !== false,
        };
      }),
      classes: classes.map((item) => ({
        id: item.id,
        name: item.name,
        startsAt: new Date(String(item.starts_at)).toISOString(),
        durationMin: item.duration_min,
        capacity: item.capacity,
        trainerName: item.trainer_name,
      })),
      memberships,
    };
  }

  async knowledge(viewer: Viewer, tenantId: string) {
    await this.tenants.get(viewer, tenantId);
    const profile = await one(sql, `select * from business_profiles where tenant_id = $1`, [tenantId]);
    const faqs = await sql(`select id, question, answer, position from faqs where tenant_id = $1 order by position`, [tenantId]);
    const documents = await sql(
      `select d.id, d.title, d.status, d.note, d.created_at, c.content
       from knowledge_documents d
       left join knowledge_chunks c on c.document_id = d.id and c.position = 0
       where d.tenant_id = $1 order by d.created_at desc`,
      [tenantId],
    );
    return { profile: presentProfile(profile), faqs, documents };
  }

  async saveProfile(viewer: Viewer, tenantId: string, input: Record<string, unknown>) {
    await this.tenants.get(viewer, tenantId);
    await sql(
      `update business_profiles
       set legal_name = $2, description = $3, phone = $4, email = $5, address = $6, city = $7, location_notes = $8, policies = $9, hours = $10::jsonb
       where tenant_id = $1`,
      [tenantId, input.legalName, input.description, input.phone, input.email, input.address, input.city, input.locationNotes ?? "", input.policies, JSON.stringify(input.hours)],
    );
    return this.knowledge(viewer, tenantId);
  }

  async saveFaq(viewer: Viewer, tenantId: string, input: { question: string; answer: string }, faqId?: string) {
    await this.tenants.get(viewer, tenantId);
    if (faqId) {
      await sql(`update faqs set question = $3, answer = $4 where id = $1 and tenant_id = $2`, [faqId, tenantId, input.question, input.answer]);
      return { id: faqId };
    }
    const row = await one<{ id: string }>(
      sql,
      `insert into faqs (tenant_id, question, answer, position)
       values ($1, $2, $3, (select coalesce(max(position), -1) + 1 from faqs where tenant_id = $1)) returning id`,
      [tenantId, input.question, input.answer],
    );
    return { id: row!.id };
  }

  async deleteFaq(viewer: Viewer, tenantId: string, faqId: string) {
    await this.tenants.get(viewer, tenantId);
    await sql(`delete from faqs where id = $1 and tenant_id = $2`, [faqId, tenantId]);
    return { ok: true };
  }

  async addDocument(viewer: Viewer, tenantId: string, input: { title: string; content: string; status?: string }) {
    await this.tenants.get(viewer, tenantId);
    const status = input.status === "approved" ? "approved" : "draft";
    const row = await one<{ id: string }>(
      sql,
      `insert into knowledge_documents (tenant_id, title, status, note) values ($1, $2, $3, $4) returning id`,
      [tenantId, input.title, status, status === "approved" ? "Approved for the agent." : "Draft. The agent cannot use this until it is approved."],
    );
    await sql(`insert into knowledge_chunks (document_id, tenant_id, content, position) values ($1, $2, $3, 0)`, [row!.id, tenantId, input.content]);
    return { id: row!.id };
  }

  async deleteDocument(viewer: Viewer, tenantId: string, documentId: string) {
    await this.tenants.get(viewer, tenantId);
    await sql(`delete from knowledge_documents where id = $1 and tenant_id = $2`, [documentId, tenantId]);
    return { ok: true };
  }

  async agent(viewer: Viewer, tenantId: string) {
    await this.tenants.get(viewer, tenantId);
    const agent = await one(sql, `select * from ai_agents where tenant_id = $1`, [tenantId]);
    if (!agent) throw new NotFoundException("Agent not found");
    const tools = await sql<{ tool_name: string; enabled: boolean }>(
      `select tool_name, enabled from ai_agent_tools where agent_id = $1`,
      [agent.id],
    );
    const activity = await sql(
      `select body, origin, tool_name, created_at from messages
       where tenant_id = $1 and role = 'assistant' order by created_at desc limit 6`,
      [tenantId],
    );
    return {
      id: agent.id,
      name: agent.name,
      description: agent.description,
      enabled: agent.enabled,
      tone: agent.tone,
      languages: agent.languages,
      defaultLanguage: agent.default_language,
      greeting: agent.greeting,
      channels: agent.channels,
      requireConfirmation: agent.require_confirmation,
      requireApproval: agent.require_approval,
      escalationRules: agent.escalation_rules,
      tools: Object.fromEntries(TOOL_NAMES.map((name) => [name, tools.find((tool) => tool.tool_name === name)?.enabled ?? false])),
      mode: process.env.GEMINI_API_KEY?.trim() ? "live" : "demo",
      model: process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash",
      activity: activity.map((item) => ({
        body: item.body,
        origin: item.origin,
        toolName: item.tool_name,
        createdAt: new Date(String(item.created_at)).toISOString(),
      })),
    };
  }

  async saveAgent(viewer: Viewer, tenantId: string, input: Record<string, unknown>) {
    const current = await this.agent(viewer, tenantId);
    await sql(
      `update ai_agents
       set name = $2, description = $3, enabled = $4, tone = $5, languages = $6::jsonb, default_language = $7,
           greeting = $8, channels = $9::jsonb, require_confirmation = $10, require_approval = $11, escalation_rules = $12
       where tenant_id = $1`,
      [
        tenantId,
        input.name,
        input.description,
        input.enabled,
        input.tone,
        JSON.stringify(input.languages),
        input.defaultLanguage,
        input.greeting,
        JSON.stringify(input.channels),
        input.requireConfirmation,
        input.requireApproval,
        input.escalationRules,
      ],
    );
    const tools = input.tools as Record<string, boolean>;
    for (const name of TOOL_NAMES) {
      await sql(
        `update ai_agent_tools set enabled = $3 where agent_id = $1 and tool_name = $2`,
        [current.id, name, Boolean(tools[name])],
      );
    }
    return this.agent(viewer, tenantId);
  }

  async directory(viewer: Viewer, q = "") {
    if (viewer.role !== "super_admin") throw new ForbiddenException("Only the product owner can see every workspace");
    const search = q.trim().replace(/[%_]/g, "");
    const tenants = await sql<{
      id: string;
      name: string;
      slug: string;
      industry: string;
      timezone: string;
      customers: number;
    }>(
      `select t.id, t.name, t.slug, t.industry, t.timezone,
              (select count(*)::int from customers c where c.tenant_id = t.id) as customers
       from tenants t
       order by t.name`,
    );
    const customers = await sql(
      `select c.id, c.name, c.phone, c.email, c.customer_type, c.status, t.id as tenant_id, t.name as tenant_name, t.industry
       from customers c
       join tenants t on t.id = c.tenant_id
       where $1 = '' or c.name ilike $2 or c.phone ilike $2 or c.email ilike $2 or t.name ilike $2
       order by t.name, c.name
       limit 200`,
      [search, `%${search}%`],
    );
    return {
      tenants: tenants.map((tenant) => ({
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        industry: tenant.industry,
        timezone: tenant.timezone,
        customers: Number(tenant.customers),
      })),
      customers: customers.map((row) => ({
        id: String(row.id),
        name: String(row.name),
        phone: String(row.phone ?? ""),
        email: String(row.email ?? ""),
        customerType: String(row.customer_type ?? ""),
        status: String(row.status ?? "active"),
        tenantId: String(row.tenant_id),
        tenantName: String(row.tenant_name),
        industry: String(row.industry),
      })),
    };
  }

  async integrations(viewer: Viewer, tenantId: string) {
    await this.tenants.get(viewer, tenantId);
    const rows = await sql<{ provider: string; status: string; description: string; last_sync_at: string | null }>(
      `select provider, status, description, last_sync_at from integrations where tenant_id = $1 order by provider`,
      [tenantId],
    );
    const whatsappReady = Boolean(process.env.WHATSAPP_TOKEN?.trim() && process.env.WHATSAPP_PHONE_NUMBER_ID?.trim());
    return rows.map((row) => {
      const simulated = row.status === "demo_ready";
      return {
        provider: row.provider,
        status: row.status === "connected" ? "connected" : row.status,
        connected: row.status === "connected",
        simulated,
        credentialsPresent: row.provider === "whatsapp" ? whatsappReady : false,
        description: row.description,
        lastSyncAt: row.last_sync_at ? new Date(row.last_sync_at).toISOString() : null,
      };
    });
  }
}

async function syncDoctorProfile(q: Sql, industry: string, resourceId: string, specialty: string, registrationNo: string) {
  if (industry !== "clinic") return;
  const specialtyValue = specialty.trim();
  const registrationValue = registrationNo.trim();
  if (!specialtyValue && !registrationValue) {
    await q(`delete from doctor_profiles where resource_id = $1`, [resourceId]);
    return;
  }
  await q(
    `insert into doctor_profiles (resource_id, specialty, registration_no)
     values ($1, $2, $3)
     on conflict (resource_id) do update set specialty = excluded.specialty, registration_no = excluded.registration_no`,
    [resourceId, specialtyValue || "General", registrationValue],
  );
}

function presentNames(value: unknown): string[] {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

function presentMeta(value: unknown): { key: string; value: string }[] {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as { key?: unknown; value?: unknown };
    const key = typeof record.key === "string" ? record.key.trim() : "";
    const fieldValue = typeof record.value === "string" ? record.value.trim() : "";
    if (!key || !fieldValue) return [];
    return [{ key, value: fieldValue }];
  });
}

function presentCustomer(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    name: String(row.name),
    phone: String(row.phone ?? ""),
    email: String(row.email ?? ""),
    customerType: String(row.customer_type ?? ""),
    status: String(row.status ?? "active"),
    tags: Array.isArray(row.tags) ? row.tags : [],
    notes: String(row.notes ?? ""),
    registeredAt: new Date(String(row.registered_at ?? row.created_at)).toISOString(),
    bookingCount: Number(row.booking_count ?? 0),
    lastInteraction: row.last_interaction ? new Date(String(row.last_interaction)).toISOString() : null,
  };
}

function presentProfile(row: Record<string, unknown> | null) {
  if (!row) return null;
  return {
    legalName: row.legal_name,
    description: row.description,
    phone: row.phone,
    email: row.email,
    address: row.address,
    city: row.city,
    locationNotes: row.location_notes,
    policies: row.policies,
    hours: row.hours,
    currency: row.currency,
  };
}

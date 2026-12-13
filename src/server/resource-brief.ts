import { one, sql } from "./db.js";

export type WeekHours = Record<string, [string, string] | null>;

export type LeaveSpan = { from: string; to: string; note: string };

export type BreakSpan = { day: string; from: string; to: string; note: string };

export type ResourceBrief = {
  id: string;
  name: string;
  kind: string;
  active: boolean;
  capacity: number;
  staffName: string | null;
  specialty: string;
  registrationNo: string;
  about: string;
  hours: WeekHours;
  breaks: BreakSpan[];
  leave: LeaveSpan[];
  notes: string;
  fields: { key: string; value: string }[];
  services: { name: string; durationMin: number; priceCents: number }[];
};

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

export function readResourceMeta(value: unknown) {
  const parsed = parseJson(value);
  if (Array.isArray(parsed)) return emptyMeta(readFields(parsed));
  if (!parsed || typeof parsed !== "object") return emptyMeta([]);
  const record = parsed as { about?: unknown; hours?: unknown; breaks?: unknown; leave?: unknown; notes?: unknown; fields?: unknown };
  return {
    about: typeof record.about === "string" ? record.about.trim() : "",
    hours: readHours(record.hours),
    breaks: readBreaks(record.breaks),
    leave: readLeave(record.leave),
    notes: typeof record.notes === "string" ? record.notes.trim() : "",
    fields: readFields(record.fields),
  };
}

export function storedResourceMeta(input: {
  about?: string;
  hours?: Record<string, [string, string] | string[] | null>;
  breaks?: { day: string; from: string; to: string; note?: string }[] | Record<string, [string, string] | string[] | null>;
  leave?: { from: string; to: string; note?: string }[];
  notes?: string;
  fields?: { key: string; value: string }[];
}) {
  return JSON.stringify({
    about: input.about?.trim() ?? "",
    hours: normalizeHours(input.hours),
    breaks: normalizeBreaks(input.breaks),
    leave: (input.leave ?? [])
      .filter((row) => row.from && row.to)
      .map((row) => ({ from: row.from, to: row.to, note: row.note?.trim() ?? "" })),
    notes: input.notes?.trim() ?? "",
    fields: input.fields ?? [],
  });
}

export async function listResourceBriefs(tenantId: string): Promise<ResourceBrief[]> {
  const rows = await sql(
    `select r.id, r.name, r.kind, r.capacity, r.active, r.meta, s.name as staff_name,
            dp.specialty, dp.registration_no,
            coalesce((
              select json_agg(json_build_object(
                'name', sv.name,
                'durationMin', sv.duration_min,
                'priceCents', sv.price_cents
              ) order by sv.name)
              from service_resources sr
              join services sv on sv.id = sr.service_id
              where sr.resource_id = r.id
            ), '[]'::json) as services
     from resources r
     left join staff s on s.id = r.staff_id
     left join doctor_profiles dp on dp.resource_id = r.id
     where r.tenant_id = $1
     order by r.active desc, r.name`,
    [tenantId],
  );
  return rows.map((row) => {
    const meta = readResourceMeta(row.meta);
    return {
      id: String(row.id ?? ""),
      name: String(row.name ?? ""),
      kind: String(row.kind ?? ""),
      active: row.active !== false,
      capacity: Number(row.capacity) || 1,
      staffName: typeof row.staff_name === "string" ? row.staff_name : null,
      specialty: typeof row.specialty === "string" ? row.specialty : "",
      registrationNo: typeof row.registration_no === "string" ? row.registration_no : "",
      about: meta.about,
      hours: meta.hours,
      breaks: meta.breaks,
      leave: meta.leave,
      notes: meta.notes,
      fields: meta.fields,
      services: readServices(row.services),
    };
  });
}

export async function clinicHours(tenantId: string) {
  const row = await one<{ hours: unknown }>(sql, `select hours from business_profiles where tenant_id = $1`, [tenantId]);
  return readHours(row?.hours);
}

export function formatResourceKnowledge(clinic: WeekHours, resources: ResourceBrief[]) {
  const lines = [`Business hours: ${formatHours(clinic) || "not set"}`];
  if (resources.length === 0) {
    lines.push("Resources: none on file.");
    return lines.join("\n");
  }
  lines.push("Resources:");
  for (const resource of resources) {
    const services = resource.services
      .map((service) => `${service.name} (${service.durationMin} min, ₹${Math.round(service.priceCents / 100)})`)
      .join(", ");
    const details = resource.fields.map((field) => `${field.key}: ${field.value}`).join(", ");
    const ownHours = formatHours(resource.hours);
    const breaks = formatBreaks(resource.breaks);
    const leave = resource.leave
      .map((span) => `${span.from} to ${span.to}${span.note ? ` (${span.note})` : ""}`)
      .join("; ");
    lines.push(
      [
        `- ${resource.name}`,
        resource.active ? "active" : "disabled",
        resource.kind,
        `capacity ${resource.capacity}`,
        resource.specialty,
        resource.registrationNo,
        resource.staffName ? `staff ${resource.staffName}` : "",
        resource.about ? `about: ${resource.about}` : "",
        ownHours ? `timing: ${ownHours}` : "timing: uses the business hours",
        breaks ? `breaks: ${breaks}` : "breaks: none",
        leave ? `leave: ${leave}` : "leave: none",
        resource.notes ? `other details: ${resource.notes}` : "",
        services ? `services: ${services}` : "",
        details ? `details: ${details}` : "",
      ]
        .filter(Boolean)
        .join("; "),
    );
  }
  return lines.join("\n");
}

export function formatBreaks(breaks: BreakSpan[]) {
  return [...breaks]
    .sort((left, right) => DAYS.indexOf(left.day as (typeof DAYS)[number]) - DAYS.indexOf(right.day as (typeof DAYS)[number]) || left.from.localeCompare(right.from))
    .map((span) => `${span.day} ${span.from}-${span.to}${span.note ? ` (${span.note})` : ""}`)
    .join(", ");
}

export function formatHours(hours: WeekHours) {
  return DAYS.flatMap((day) => {
    const window = hours[day];
    if (!window) return [];
    return [`${day} ${window[0]}-${window[1]}`];
  }).join(", ");
}

function emptyMeta(fields: { key: string; value: string }[]) {
  return { about: "", hours: {} as WeekHours, breaks: [] as BreakSpan[], leave: [] as LeaveSpan[], notes: "", fields };
}

function normalizeHours(value: Record<string, [string, string] | string[] | null> | undefined) {
  const hours: WeekHours = {};
  for (const [day, window] of Object.entries(value ?? {})) {
    hours[day] = window ? [String(window[0]).slice(0, 5), String(window[1]).slice(0, 5)] : null;
  }
  return hours;
}

function normalizeBreaks(value: { day: string; from: string; to: string; note?: string }[] | Record<string, [string, string] | string[] | null> | undefined) {
  return readBreaks(value);
}

function readBreaks(value: unknown): BreakSpan[] {
  const parsed = parseJson(value);
  if (Array.isArray(parsed)) {
    return parsed.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const record = item as { day?: unknown; from?: unknown; to?: unknown; note?: unknown };
      const day = typeof record.day === "string" ? record.day : "";
      const from = typeof record.from === "string" ? record.from.slice(0, 5) : "";
      const to = typeof record.to === "string" ? record.to.slice(0, 5) : "";
      const note = typeof record.note === "string" ? record.note.trim() : "";
      if (!DAYS.includes(day as (typeof DAYS)[number])) return [];
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(from) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(to) || from >= to) return [];
      return [{ day, from, to, note }];
    });
  }
  return DAYS.flatMap((day) => {
    const window = readHours(parsed)[day];
    return window ? [{ day, from: window[0], to: window[1], note: "" }] : [];
  });
}

function readLeave(value: unknown): LeaveSpan[] {
  const parsed = parseJson(value);
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as { from?: unknown; to?: unknown; note?: unknown };
    const from = typeof record.from === "string" ? record.from : "";
    const to = typeof record.to === "string" ? record.to : "";
    const note = typeof record.note === "string" ? record.note.trim() : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return [];
    return [{ from, to, note }];
  });
}

function readFields(value: unknown) {
  const parsed = parseJson(value);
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

function readHours(value: unknown): WeekHours {
  const parsed = parseJson(value);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const hours: WeekHours = {};
  for (const [day, window] of Object.entries(parsed)) {
    if (window === null) {
      hours[day] = null;
      continue;
    }
    if (!Array.isArray(window) || window.length < 2) continue;
    const open = String(window[0] ?? "");
    const close = String(window[1] ?? "");
    if (/^([01]\d|2[0-3]):[0-5]\d$/.test(open) && /^([01]\d|2[0-3]):[0-5]\d$/.test(close)) hours[day] = [open, close];
  }
  return hours;
}

function readServices(value: unknown) {
  const parsed = parseJson(value);
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as { name?: unknown; durationMin?: unknown; priceCents?: unknown };
    if (typeof record.name !== "string" || record.name.trim() === "") return [];
    return [{ name: record.name, durationMin: Number(record.durationMin) || 0, priceCents: Number(record.priceCents) || 0 }];
  });
}

function parseJson(value: unknown) {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

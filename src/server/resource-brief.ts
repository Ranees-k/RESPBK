import { one, sql } from "./db.js";

export type WeekHours = Record<string, [string, string] | null>;

export type ResourceBrief = {
  name: string;
  kind: string;
  active: boolean;
  capacity: number;
  staffName: string | null;
  specialty: string;
  registrationNo: string;
  about: string;
  hours: WeekHours;
  fields: { key: string; value: string }[];
  services: { name: string; durationMin: number; priceCents: number }[];
};

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

export function readResourceMeta(value: unknown) {
  const parsed = parseJson(value);
  if (Array.isArray(parsed)) return { about: "", hours: {} as WeekHours, fields: readFields(parsed) };
  if (!parsed || typeof parsed !== "object") return { about: "", hours: {} as WeekHours, fields: [] };
  const record = parsed as { about?: unknown; hours?: unknown; fields?: unknown };
  return {
    about: typeof record.about === "string" ? record.about.trim() : "",
    hours: readHours(record.hours),
    fields: readFields(record.fields),
  };
}

export function storedResourceMeta(input: {
  about?: string;
  hours?: Record<string, [string, string] | string[] | null>;
  fields?: { key: string; value: string }[];
}) {
  const hours: WeekHours = {};
  for (const [day, window] of Object.entries(input.hours ?? {})) {
    hours[day] = window ? [String(window[0]).slice(0, 5), String(window[1]).slice(0, 5)] : null;
  }
  return JSON.stringify({
    about: input.about?.trim() ?? "",
    hours,
    fields: input.fields ?? [],
  });
}

export async function listResourceBriefs(tenantId: string): Promise<ResourceBrief[]> {
  const rows = await sql(
    `select r.name, r.kind, r.capacity, r.active, r.meta, s.name as staff_name,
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
      name: String(row.name ?? ""),
      kind: String(row.kind ?? ""),
      active: row.active !== false,
      capacity: Number(row.capacity) || 1,
      staffName: typeof row.staff_name === "string" ? row.staff_name : null,
      specialty: typeof row.specialty === "string" ? row.specialty : "",
      registrationNo: typeof row.registration_no === "string" ? row.registration_no : "",
      about: meta.about,
      hours: meta.hours,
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
        ownHours ? `hours: ${ownHours}` : "hours: uses the business hours",
        services ? `services: ${services}` : "",
        details ? `details: ${details}` : "",
      ]
        .filter(Boolean)
        .join("; "),
    );
  }
  return lines.join("\n");
}

export function formatHours(hours: WeekHours) {
  return DAYS.flatMap((day) => {
    const window = hours[day];
    if (!window) return [];
    return [`${day} ${window[0]}-${window[1]}`];
  }).join(", ");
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

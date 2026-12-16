import { z } from "zod";
import { INDUSTRIES, MODULES, TOOL_NAMES } from "./industry.js";

const setupLabel = z.string().trim().min(2, "Use at least 2 letters").max(40);

export const entityKindSchema = z.object({
  singular: setupLabel,
  plural: setupLabel,
});

export const tenantSetupSchema = z.object({
  customer: setupLabel,
  customers: setupLabel,
  resourceKinds: z.array(entityKindSchema).min(1, "Add at least one bookable role").max(6),
  service: setupLabel,
  services: setupLabel,
  booking: setupLabel,
  bookings: setupLabel,
  team: setupLabel,
  modules: z.array(z.enum(MODULES)).min(1, "Keep at least one module"),
});

export const uuidSchema = z.string().uuid();

export const createTenantSchema = z.object({
  name: z.string().trim().min(2).max(80),
  industry: z.enum(INDUSTRIES),
  setup: tenantSetupSchema.optional(),
});

export const loginSchema = z.object({
  loginId: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .regex(/^[a-z0-9][a-z0-9._-]*$/i, "Use letters, numbers, dots, or hyphens")
    .transform((value) => value.toLowerCase()),
  password: z.string().min(4).max(80),
});

export const customerSchema = z.object({
  name: z.string().trim().min(2).max(80),
  phone: z.string().trim().max(30).optional().default(""),
  email: z.string().trim().email().or(z.literal("")).optional().default(""),
  customerType: z.string().trim().max(40).optional().default(""),
  status: z.enum(["active", "inactive"]).optional().default("active"),
  tags: z.array(z.string().trim().min(1).max(30)).max(12).optional().default([]),
  notes: z.string().trim().max(2000).optional().default(""),
});

export const appointmentSchema = z.object({
  customerId: uuidSchema.optional(),
  customerName: z.string().trim().min(2).max(80).optional(),
  customerPhone: z.string().trim().max(30).optional(),
  customerEmail: z.string().trim().email().or(z.literal("")).optional(),
  serviceId: uuidSchema,
  resourceId: uuidSchema.optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  checkOut: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  notes: z.string().trim().max(500).optional().default(""),
  source: z.enum(["ai_whatsapp", "ai_phone", "website", "manual", "ai_web"]).optional().default("manual"),
  status: z.enum(["pending", "confirmed", "cancelled", "completed", "no_show"]).optional(),
});

export const rescheduleSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  checkOut: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  resourceId: uuidSchema.optional(),
});

export const statusSchema = z.object({
  status: z.enum(["pending", "confirmed", "cancelled", "completed", "no_show"]),
});

export const staffSchema = z.object({
  name: z.string().trim().min(2).max(80),
  role: z.enum(["owner", "admin", "manager", "receptionist", "staff"]),
  title: z.string().trim().max(80).optional().default(""),
  email: z.string().trim().email().or(z.literal("")).optional().default(""),
  phone: z.string().trim().max(30).optional().default(""),
  status: z.enum(["active", "inactive"]).optional().default("active"),
});

export const resourceActiveSchema = z.object({
  active: z.boolean(),
});

export const serviceSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(400).optional().default(""),
  durationMin: z.number().int().min(0).max(24 * 60),
  priceCents: z.number().int().min(0).max(10_000_000),
  category: z.string().trim().max(40).optional().default(""),
});

const resourceFieldSchema = z.object({
  key: z.string().trim().max(40),
  value: z.string().trim().max(200),
});

const newServiceSchema = z.object({
  name: z.string().trim().max(80),
  durationMin: z.preprocess(
    (value) => (value === "" || value === undefined || Number.isNaN(value) ? 30 : value),
    z.number().int().min(0).max(24 * 60),
  ),
  priceRupees: z.preprocess(
    (value) => (value === "" || value === undefined || Number.isNaN(value) ? 0 : value),
    z.number().int().min(0).max(100_000),
  ),
});

export const resourceSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    kind: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .regex(/^[a-z0-9][a-z0-9 _-]*$/i, "Use letters, numbers, spaces, or hyphens")
      .transform((value) => value.toLowerCase()),
    capacity: z.number().int().min(1).max(500).default(1),
    specialty: z.string().trim().max(80).default(""),
    registrationNo: z.string().trim().max(80).default(""),
    about: z.string().trim().max(800).default(""),
    hours: z.record(z.tuple([z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/)]).nullable()).default({}),
    breaks: z
      .array(
        z.object({
          day: z.string().default(""),
          from: z.string().default(""),
          to: z.string().default(""),
          note: z.string().trim().max(80).default(""),
        }),
      )
      .max(40)
      .default([]),
    leave: z
      .array(
        z.object({
          from: z.string().default(""),
          to: z.string().default(""),
          note: z.string().trim().max(160).default(""),
        }),
      )
      .max(20)
      .default([]),
    notes: z.string().trim().max(800).default(""),
    staffId: z
      .union([z.string().uuid(), z.literal(""), z.null()])
      .optional()
      .transform((value) => (value ? value : null)),
    serviceIds: z.array(z.string().uuid()).max(40).default([]),
    newServices: z.array(newServiceSchema).max(20).default([]),
    fields: z.array(resourceFieldSchema).max(20).default([]),
  })
  .superRefine((value, ctx) => {
    const seenServices = new Set<string>();
    value.newServices.forEach((service, index) => {
      if (service.name === "") return;
      if (service.name.length < 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Service name needs at least 2 characters",
          path: ["newServices", index, "name"],
        });
        return;
      }
      const key = service.name.toLowerCase();
      if (seenServices.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Service names must be unique",
          path: ["newServices", index, "name"],
        });
        return;
      }
      seenServices.add(key);
    });
    const added = value.newServices.filter((service) => service.name.length >= 2).length;
    if (value.serviceIds.length + added < 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Choose or add at least one service",
        path: ["serviceIds"],
      });
    }
    const seen = new Set<string>();
    value.fields.forEach((field, index) => {
      if (field.key === "" && field.value === "") return;
      if (field.key === "" || field.value === "") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Enter both a name and a value for each extra field",
          path: ["fields", index, field.key === "" ? "key" : "value"],
        });
        return;
      }
      const key = field.key.toLowerCase();
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Extra field names must be unique",
          path: ["fields", index, "key"],
        });
        return;
      }
      seen.add(key);
    });
    const weekdays = new Set(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);
    const clock = /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
    value.breaks.forEach((row, index) => {
      if (row.day === "" && row.from === "" && row.to === "" && row.note === "") return;
      if (!weekdays.has(row.day)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Choose a day for each break",
          path: ["breaks", index, "day"],
        });
        return;
      }
      if (!clock.test(row.from) || !clock.test(row.to)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Enter a start and end time for each break",
          path: ["breaks", index, row.from === "" ? "from" : "to"],
        });
        return;
      }
      if (row.from.slice(0, 5) >= row.to.slice(0, 5)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "A break ends before it starts",
          path: ["breaks", index, "to"],
        });
      }
    });
    value.leave.forEach((row, index) => {
      if (row.from === "" && row.to === "" && row.note === "") return;
      const dated = /^\d{4}-\d{2}-\d{2}$/;
      if (!dated.test(row.from) || !dated.test(row.to)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Enter a start and end date for each leave",
          path: ["leave", index, row.from === "" ? "from" : "to"],
        });
        return;
      }
      if (row.to < row.from) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Leave ends before it starts",
          path: ["leave", index, "to"],
        });
      }
    });
  })
  .transform((value) => ({
    ...value,
    serviceIds: [...new Set(value.serviceIds)],
    newServices: value.newServices
      .filter((service) => service.name.length >= 2)
      .map((service) => ({
        name: service.name,
        durationMin: service.durationMin,
        priceCents: service.priceRupees * 100,
      })),
    fields: value.fields.filter((field) => field.key !== "" && field.value !== ""),
    breaks: value.breaks
      .filter((row) => row.day !== "" || row.from !== "" || row.to !== "" || row.note !== "")
      .map((row) => ({ day: row.day, from: row.from.slice(0, 5), to: row.to.slice(0, 5), note: row.note })),
    leave: value.leave.filter((row) => row.from !== "" || row.to !== "" || row.note !== ""),
  }));

export const faqSchema = z.object({
  question: z.string().trim().min(4).max(200),
  answer: z.string().trim().min(2).max(2000),
});

export const profileSchema = z.object({
  legalName: z.string().trim().min(2).max(120),
  description: z.string().trim().min(2).max(800),
  phone: z.string().trim().min(5).max(30),
  email: z.string().trim().email(),
  address: z.string().trim().min(4).max(200),
  city: z.string().trim().min(2).max(80),
  locationNotes: z.string().trim().max(400).optional().default(""),
  policies: z.string().trim().min(2).max(2000),
  hours: z.record(z.tuple([z.string(), z.string()]).nullable()),
});

export const agentSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().min(2).max(400),
  enabled: z.boolean(),
  tone: z.string().trim().min(2).max(400),
  languages: z.array(z.string().trim().min(2).max(40)).min(1).max(8),
  defaultLanguage: z.string().trim().min(2).max(40),
  greeting: z.string().trim().min(2).max(400),
  channels: z.array(z.enum(["whatsapp", "phone", "web"])).min(1),
  requireConfirmation: z.boolean(),
  requireApproval: z.boolean(),
  escalationRules: z.string().trim().min(2).max(800),
  tools: z.record(z.enum(TOOL_NAMES), z.boolean()),
});

export const playgroundSchema = z.object({
  text: z.string().trim().min(1).max(2000),
  conversationId: uuidSchema.optional(),
  mode: z.enum(["demo", "live"]).optional(),
});

export const staffMessageSchema = z.object({
  body: z.string().trim().min(1).max(2000),
});

export const assignSchema = z.object({
  staffId: uuidSchema.nullable(),
});

export const notesSchema = z.object({
  notes: z.string().trim().max(2000),
});

export const documentSchema = z.object({
  title: z.string().trim().min(2).max(120),
  content: z.string().trim().min(2).max(4000),
  status: z.enum(["draft", "approved"]).optional().default("draft"),
});

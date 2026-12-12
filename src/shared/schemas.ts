import { z } from "zod";
import { INDUSTRIES, TOOL_NAMES } from "./industry.js";

export const uuidSchema = z.string().uuid();

export const createTenantSchema = z.object({
  name: z.string().trim().min(2).max(80),
  industry: z.enum(INDUSTRIES),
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

export const serviceSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(400).optional().default(""),
  durationMin: z.number().int().min(0).max(24 * 60),
  priceCents: z.number().int().min(0).max(10_000_000),
  category: z.string().trim().max(40).optional().default(""),
});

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

import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { resolveTerminology, TOOL_NAMES, type Industry, type TenantSetup } from "../shared/industry.js";
import { one, sql, withTransaction, type Sql } from "./db.js";
import { ensureDemoAccounts } from "./passwords.js";
import { findTenant } from "./tenant.service.js";
import { addDays, minutesOf, timeOf, todayInZone, weekdayIndex, zonedToUtc } from "./time.js";
import { isStaff, type Viewer } from "./viewer.js";

type Hours = Record<string, [string, string] | null>;

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

@Injectable()
export class SeedService {
  async ensure(viewer: Viewer) {
    await withTransaction(async (q) => {
      await q(
        `insert into viewer_seeds (owner_sub, stage) values ($1, $2) on conflict do nothing`,
        [viewer.sub, viewer.stage],
      );
      const row = await one<{ seeded_at: string | null }>(
        q,
        `select seeded_at from viewer_seeds where owner_sub = $1 and stage = $2 for update`,
        [viewer.sub, viewer.stage],
      );
      if (row?.seeded_at) return;
      const user = await one<{ id: string }>(
        q,
        `insert into users (owner_sub, stage, display_name, email)
         values ($1, $2, $3, $4)
         on conflict (owner_sub, stage) do update set display_name = excluded.display_name
         returning id`,
        [viewer.sub, viewer.stage, viewer.kind === "key" ? viewer.name || "API key" : viewer.name, viewer.email],
      );
      const clinic = await seedClinic(q, viewer, user!.id);
      const hotel = await seedHotel(q, viewer, user!.id);
      const gym = await seedGym(q, viewer, user!.id);
      await q(`update viewer_seeds set seeded_at = now() where owner_sub = $1 and stage = $2`, [
        viewer.sub,
        viewer.stage,
      ]);
      void clinic;
      void hotel;
      void gym;
    });
  }

  async ensurePlatform() {
    await this.ensure(platformViewer());
    // The local simulated viewer used to keep a second copy of the demo businesses.
    await sql(`delete from tenants where owner_sub = 'user:dev'`);
    await ensureDemoAccounts();
  }

  async create(viewer: Viewer, name: string, industry: Industry, setup?: TenantSetup) {
    if (isStaff(viewer)) throw new ForbiddenException("Only the product owner can add a workspace");
    const owner = viewer.role === "super_admin" ? platformViewer() : viewer;
    await this.ensure(owner);
    const user = await one<{ id: string }>(
      sql,
      `select id from users where owner_sub = $1 and stage = $2`,
      [owner.sub, owner.stage],
    );
    const terms = resolveTerminology(industry, setup);
    const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${Math.floor(Math.random() * 900 + 100)}`;
    const hours: Hours = {
      mon: ["09:00", "18:00"],
      tue: ["09:00", "18:00"],
      wed: ["09:00", "18:00"],
      thu: ["09:00", "18:00"],
      fri: ["09:00", "18:00"],
      sat: ["09:00", "14:00"],
      sun: null,
    };
    const tenantId = await withTransaction((q) =>
      createTenant(q, owner, user!.id, {
        name,
        slug,
        industry,
        setup: setup ?? null,
        description: `${name} is a new ${terms.industryLabel.toLowerCase()} workspace.`,
        phone: "+91 80 4000 0000",
        email: "hello@example.com",
        address: "Add the street address",
        city: "Bengaluru",
        locationNotes: "",
        policies: "Cancellations need notice. The agent only uses information saved in the knowledge base.",
        hours,
        greeting: `Hello, this is the assistant for ${name}. I can answer from the knowledge base and take bookings you have enabled.`,
        agentName: "Assistant",
        tone: "Clear, calm, and brief.",
      }),
    );
    await withTransaction(async (q) => {
      await staff(q, tenantId, "Desk manager", "manager", "Manager", "desk@example.com");
      const kinds = terms.resourceKinds ?? [{ singular: terms.resource, plural: terms.resources }];
      const ids: string[] = [];
      for (const kind of kinds) {
        ids.push(await resource(q, tenantId, null, `New ${kind.singular.toLowerCase()}`, kind.singular.toLowerCase(), 1));
      }
      await service(q, tenantId, terms.service, `A standard ${terms.service.toLowerCase()}`, 30, 100000, "General", ids);
    });
    const rows = await this.list(viewer);
    return rows.find((item) => item.id === tenantId) ?? rows[0];
  }

  async remove(viewer: Viewer, tenantId: string) {
    if (viewer.role !== "super_admin") throw new ForbiddenException("Only the product owner can remove a workspace");
    const tenant = await findTenant(viewer, tenantId);
    if (!tenant) throw new NotFoundException("Workspace not found");
    if (["ABC Dental Clinic", "Grand Horizon Hotel", "FitZone Gym"].includes(tenant.name)) {
      throw new ForbiddenException("Sample workspaces stay on the desk");
    }
    await sql(`delete from appointments where tenant_id = $1`, [tenantId]);
    await sql(`delete from tenants where id = $1`, [tenantId]);
    return { ok: true };
  }

  async updateSetup(viewer: Viewer, tenantId: string, setup: TenantSetup) {
    if (viewer.role !== "super_admin") throw new ForbiddenException("Only the product owner can set up a workspace");
    const tenant = await findTenant(viewer, tenantId);
    if (!tenant) throw new NotFoundException("Workspace not found");
    await sql(`update tenants set setup = $2::jsonb where id = $1`, [tenantId, JSON.stringify(setup)]);
    const rows = await this.list(viewer);
    return rows.find((item) => item.id === tenantId) ?? rows[0];
  }

  async list(viewer: Viewer) {
    if (viewer.role === "super_admin") {
      await this.ensurePlatform();
      return listTenants(`select id, name, slug, industry, timezone, setup from tenants order by case industry when 'clinic' then 0 when 'hotel' then 1 when 'gym' then 2 else 3 end, name`);
    }
    if (isStaff(viewer)) {
      await this.ensurePlatform();
      if (!viewer.homeTenantId) return [];
      return listTenants(
        `select id, name, slug, industry, timezone, setup from tenants where id = $1`,
        [viewer.homeTenantId],
      );
    }
    await this.ensure(viewer);
    return listTenants(
      `select id, name, slug, industry, timezone, setup
       from tenants
       where owner_sub = $1 and stage = $2
       order by case industry when 'clinic' then 0 when 'hotel' then 1 when 'gym' then 2 else 3 end, created_at`,
      [viewer.sub, viewer.stage],
    );
  }
}

function platformViewer(): Viewer {
  return {
    sub: "platform",
    stage: "production",
    name: "Meridian",
    email: "platform@meridian.example",
    simulated: false,
    kind: "person",
  };
}

function readSetup(value: unknown): unknown {
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return {};
    }
  }
  return value ?? {};
}

async function listTenants(text: string, params: unknown[] = []) {
  const rows = await sql<{ id: string; name: string; slug: string; industry: Industry; timezone: string; setup: unknown }>(text, params);
  return rows.map((row) => {
    const setup = readSetup(row.setup);
    return { ...row, setup, terminology: resolveTerminology(row.industry, setup) };
  });
}

async function seedClinic(q: Sql, viewer: Viewer, userId: string) {
  const hours: Hours = {
    mon: ["09:00", "18:00"],
    tue: ["09:00", "18:00"],
    wed: ["09:00", "18:00"],
    thu: ["09:00", "18:00"],
    fri: ["09:00", "18:00"],
    sat: ["09:00", "14:00"],
    sun: ["10:00", "13:00"],
  };
  const tenantId = await createTenant(q, viewer, userId, {
    name: "ABC Dental Clinic",
    slug: "abc-dental",
    industry: "clinic",
    description: "A three-chair dental practice in Indiranagar. Consultations, hygiene, and specialist visits are booked by the front desk or by the clinic agent.",
    phone: "+91 80 4123 8800",
    email: "hello@abcdental.example",
    address: "42, 12th Main, Indiranagar",
    city: "Bengaluru",
    locationNotes: "Second floor, above the pharmacy. Lift access from the side entrance.",
    policies: "Please arrive 10 minutes early. Cancellations need 4 hours' notice. A missed visit is marked as a no-show.",
    hours,
    greeting: "Hello, this is Maya at ABC Dental Clinic. I can help with appointments, timings, and treatment questions.",
    agentName: "Maya",
    tone: "Warm, concise, and careful. Use plain language. Never invent prices or clinical advice.",
  });
  const reception = await staff(q, tenantId, "Neelam Joshi", "receptionist", "Front desk", "desk@abcdental.example");
  const meera = await resource(q, tenantId, await staff(q, tenantId, "Dr. Meera Shah", "owner", "Principal dentist", "meera@abcdental.example"), "Dr. Meera Shah", "doctor", 1);
  const arjun = await resource(q, tenantId, await staff(q, tenantId, "Dr. Arjun Kapoor", "staff", "Orthodontist", "arjun@abcdental.example"), "Dr. Arjun Kapoor", "doctor", 1);
  const lila = await resource(q, tenantId, await staff(q, tenantId, "Dr. Lila Nair", "staff", "Dental hygienist", "lila@abcdental.example"), "Dr. Lila Nair", "doctor", 1);
  await q(`insert into doctor_profiles (resource_id, specialty, registration_no) values ($1, 'General dentistry', 'KAR-DEN-44120'), ($2, 'Orthodontics', 'KAR-DEN-33811'), ($3, 'Dental hygiene', 'KAR-DEN-55290')`, [meera, arjun, lila]);
  const consult = await service(q, tenantId, "Dental consultation", "New and follow-up dental consultation", 30, 80000, "General", [meera, arjun]);
  const cleaning = await service(q, tenantId, "Teeth cleaning", "Scale and polish with a hygienist", 45, 150000, "Hygiene", [lila]);
  const root = await service(q, tenantId, "Root canal consultation", "Assessment before root canal treatment", 40, 120000, "Specialist", [arjun]);
  const white = await service(q, tenantId, "Teeth whitening", "In-clinic whitening session", 60, 450000, "Cosmetic", [meera]);
  const services = [
    { id: consult, duration: 30, resources: [meera, arjun] },
    { id: cleaning, duration: 45, resources: [lila] },
    { id: root, duration: 40, resources: [arjun] },
    { id: white, duration: 60, resources: [meera] },
  ];
  const patients = [
    ["Priya Nair", "+91 98450 11001", "priya.nair@example.com"],
    ["Rohan Mehta", "+91 98450 11002", "rohan.mehta@example.com"],
    ["Vikram Desai", "+91 98450 11003", "vikram.desai@example.com"],
    ["Sana Qureshi", "+91 98450 11004", "sana.qureshi@example.com"],
    ["Neha Kulkarni", "+91 98450 11005", "neha.kulkarni@example.com"],
    ["Fatima Sheikh", "+91 98450 11006", "fatima.sheikh@example.com"],
    ["Joseph D'Souza", "+91 98450 11007", "joseph.dsouza@example.com"],
    ["Ishaan Bedi", "+91 98450 11008", "ishaan.bedi@example.com"],
    ["Tara Krishnan", "+91 98450 11009", "tara.krishnan@example.com"],
    ["Omar Farooq", "+91 98450 11010", "omar.farooq@example.com"],
  ] as const;
  const customerIds: string[] = [];
  for (const [name, phone, email] of patients) {
    customerIds.push(await customer(q, tenantId, name, phone, email, "Patient", -40));
  }
  const today = todayInZone("Asia/Kolkata");
  const tomorrow = addDays(today, 1);
  const friday = nextWeekdayDate(today, 5);
  const priyaDate = firstOpenDate(today, "11:00", 45, hours, 2);
  const rohanDate = firstOpenDate(today, "15:30", 30, hours, 1);
  const holds = [
    { date: tomorrow, resourceId: meera, start: minutesOf("12:00"), end: minutesOf("12:30") },
    { date: tomorrow, resourceId: arjun, start: minutesOf("12:00"), end: minutesOf("12:30") },
    { date: friday, resourceId: lila, start: minutesOf("16:00"), end: minutesOf("16:45") },
    { date: priyaDate, resourceId: lila, start: minutesOf("11:00"), end: minutesOf("11:45") },
    { date: rohanDate, resourceId: meera, start: minutesOf("15:30"), end: minutesOf("16:00") },
  ];
  const busy: { date: string; resourceId: string; start: number; end: number }[] = [...holds];
  const random = mulberry(42);
  const sources = ["ai_whatsapp", "ai_whatsapp", "ai_phone", "website", "manual"];
  for (let offset = -12; offset <= 6; offset += 1) {
    const date = addDays(today, offset);
    const window = hours[WEEKDAYS[weekdayIndex(date, "Asia/Kolkata")] ?? "mon"];
    if (!window) continue;
    const count = 3 + Math.floor(random() * 3);
    for (let index = 0; index < count; index += 1) {
      const chosen = services[Math.floor(random() * services.length)]!;
      const resourceId = chosen.resources[Math.floor(random() * chosen.resources.length)]!;
      const latest = minutesOf(window[1]) - chosen.duration;
      const startMin = minutesOf(window[0]) + Math.floor(random() * Math.max(1, (latest - minutesOf(window[0])) / 30)) * 30;
      if (startMin > latest) continue;
      const endMin = startMin + chosen.duration;
      if (busy.some((item) => item.date === date && item.resourceId === resourceId && startMin < item.end && endMin > item.start)) continue;
      busy.push({ date, resourceId, start: startMin, end: endMin });
      const status = offset < 0 ? (random() < 0.12 ? "no_show" : random() < 0.18 ? "cancelled" : "completed") : offset === 0 ? (random() < 0.2 ? "pending" : "confirmed") : "confirmed";
      await appointment(q, {
        tenantId,
        customerId: customerIds[Math.floor(random() * customerIds.length)]!,
        serviceId: chosen.id,
        resourceId,
        date,
        time: timeOf(startMin),
        duration: chosen.duration,
        status,
        source: sources[Math.floor(random() * sources.length)]!,
        actor: "Front desk",
      });
    }
  }
  const priyaCleaning = await appointment(q, {
    tenantId,
    customerId: customerIds[0]!,
    serviceId: cleaning,
    resourceId: lila,
    date: priyaDate,
    time: "11:00",
    duration: 45,
    status: "confirmed",
    source: "ai_whatsapp",
    actor: "Maya",
  });
  const rohanVisit = await appointment(q, {
    tenantId,
    customerId: customerIds[1]!,
    serviceId: consult,
    resourceId: meera,
    date: rohanDate,
    time: "15:30",
    duration: 30,
    status: "confirmed",
    source: "website",
    actor: "Website",
  });
  await featuredClinicConversations(q, tenantId, reception, customerIds, priyaCleaning, rohanVisit);
  await faqs(q, tenantId, [
    ["What are your Saturday hours?", "Saturday hours are 9:00 AM to 2:00 PM. Sunday hours are 10:00 AM to 1:00 PM."],
    ["Where is the clinic?", "ABC Dental Clinic is at 42, 12th Main, Indiranagar, Bengaluru. Take the lift from the side entrance to the second floor."],
    ["How much is a dental consultation?", "A dental consultation is ₹800 for 30 minutes."],
    ["What is your cancellation policy?", "Cancellations need 4 hours' notice. A missed visit is marked as a no-show."],
  ]);
  await document(q, tenantId, "New patient note", "approved", "First visits include a consultation and, if needed, an X-ray referral. The agent may book the consultation only.");
  await notify(q, tenantId, "Handover waiting", "Fatima Sheikh asked for a person about a billing question.", "handover");
  return tenantId;
}

async function seedHotel(q: Sql, viewer: Viewer, userId: string) {
  const hours: Hours = { mon: ["00:00", "23:59"], tue: ["00:00", "23:59"], wed: ["00:00", "23:59"], thu: ["00:00", "23:59"], fri: ["00:00", "23:59"], sat: ["00:00", "23:59"], sun: ["00:00", "23:59"] };
  const tenantId = await createTenant(q, viewer, userId, {
    name: "Grand Horizon Hotel",
    slug: "grand-horizon",
    industry: "hotel",
    description: "A 48-room city hotel in Colaba. Reservations cover room type, check-in, and check-out.",
    phone: "+91 22 6601 2400",
    email: "stay@grandhorizon.example",
    address: "18, Arthur Bunder Road, Colaba",
    city: "Mumbai",
    locationNotes: "Opposite the causeway. Valet at the porch.",
    policies: "Check-in is 3:00 PM and check-out is 11:00 AM. Cancellations are free until 24 hours before arrival.",
    hours,
    greeting: "Welcome to Grand Horizon Hotel. I can check room availability and hold a reservation for you.",
    agentName: "Nia",
    tone: "Polite and specific. Confirm dates and room type before creating a reservation.",
  });
  await staff(q, tenantId, "Rahul Banerjee", "manager", "Front office manager", "rahul@grandhorizon.example");
  const king = await service(q, tenantId, "Deluxe King", "King room with city view", 0, 840000, "Room", []);
  const twin = await service(q, tenantId, "Deluxe Twin", "Twin room for two guests", 0, 760000, "Room", []);
  const queen = await service(q, tenantId, "City Queen", "Queen room on the city side", 0, 620000, "Room", []);
  const suite = await service(q, tenantId, "Premier Suite", "Suite with a separate sitting room", 0, 1450000, "Suite", []);
  const rooms = [
    ["1204", "Deluxe King", 12, 1, king],
    ["1208", "Deluxe King", 12, 1, king],
    ["808", "City Queen", 8, 1, queen],
    ["810", "City Queen", 8, 1, queen],
    ["1510", "Premier Suite", 15, 1, suite],
    ["906", "Deluxe Twin", 9, 2, twin],
  ] as const;
  const roomIds: Record<string, string> = {};
  for (const [number, category, floor, beds, serviceId] of rooms) {
    const id = await resource(q, tenantId, null, `Room ${number}`, "room", 1);
    roomIds[number] = id;
    await q(`insert into hotel_rooms (resource_id, room_number, category, floor, beds) values ($1, $2, $3, $4, $5)`, [id, number, category, floor, beds]);
    await q(`insert into service_resources (service_id, resource_id) values ($1, $2)`, [serviceId, id]);
  }
  const guests = [
    ["Kabir Malhotra", "+91 98200 22001"],
    ["Elena Voss", "+91 98200 22002"],
    ["Harpreet Singh", "+91 98200 22003"],
    ["Naomi Clarke", "+91 98200 22004"],
    ["Aisha Rahman", "+91 98200 22005"],
  ] as const;
  const guestIds = [];
  for (const [name, phone] of guests) guestIds.push(await customer(q, tenantId, name, phone, "", "Guest", -10));
  const today = todayInZone("Asia/Kolkata");
  const stays = [
    [guestIds[0], king, roomIds["1208"], -1, 2, "confirmed"],
    [guestIds[1], suite, roomIds["1510"], 1, 4, "confirmed"],
    [guestIds[2], queen, roomIds["808"], -3, -1, "completed"],
    [guestIds[3], twin, roomIds["906"], 3, 5, "confirmed"],
    [guestIds[4], queen, roomIds["810"], 0, 1, "confirmed"],
  ] as const;
  for (const [customerId, serviceId, resourceId, startOffset, endOffset, status] of stays) {
    await stay(q, tenantId, customerId!, serviceId, resourceId!, addDays(today, startOffset), addDays(today, endOffset), status);
  }
  await faqs(q, tenantId, [
    ["What time is check-in?", "Check-in is 3:00 PM and check-out is 11:00 AM."],
    ["Where is the hotel?", "Grand Horizon Hotel is at 18, Arthur Bunder Road, Colaba, Mumbai."],
    ["What is the Deluxe King rate?", "A Deluxe King room is ₹8,400 per night."],
  ]);
  const conversationId = await conversation(q, tenantId, guestIds[1]!, "web", "ai_handling", "Suite for next month", "Guest is asking about a Premier Suite.", "booking");
  await message(q, tenantId, conversationId, "customer", "Do you have the Premier Suite free next weekend?", "web", minutesAgo(40));
  await message(q, tenantId, conversationId, "assistant", "I can check the Premier Suite. Which dates should I use for check-in and check-out?", "web", minutesAgo(39), "demo");
  return tenantId;
}

async function seedGym(q: Sql, viewer: Viewer, userId: string) {
  const hours: Hours = { mon: ["06:00", "21:00"], tue: ["06:00", "21:00"], wed: ["06:00", "21:00"], thu: ["06:00", "21:00"], fri: ["06:00", "21:00"], sat: ["07:00", "18:00"], sun: ["07:00", "13:00"] };
  const tenantId = await createTenant(q, viewer, userId, {
    name: "FitZone Gym",
    slug: "fitzone",
    industry: "gym",
    description: "A neighbourhood gym in Koramangala with coached classes and personal training.",
    phone: "+91 80 4155 0190",
    email: "hello@fitzone.example",
    address: "88, 4th Block, Koramangala",
    city: "Bengaluru",
    locationNotes: "Basement level, next to the metro exit.",
    policies: "Class spots are held for 10 minutes. Membership freezes need a day's notice.",
    hours,
    greeting: "Hi, this is Kiran at FitZone. I can book a class or a training session.",
    agentName: "Kiran",
    tone: "Energetic but brief. Confirm the class, trainer, and time before booking.",
  });
  const aditi = await resource(q, tenantId, await staff(q, tenantId, "Aditi Rao", "manager", "Head coach", "aditi@fitzone.example"), "Aditi Rao", "trainer", 12);
  const imran = await resource(q, tenantId, await staff(q, tenantId, "Imran Qureshi", "staff", "Strength coach", "imran@fitzone.example"), "Imran Qureshi", "trainer", 8);
  const hana = await resource(q, tenantId, await staff(q, tenantId, "Hana George", "staff", "Yoga instructor", "hana@fitzone.example"), "Hana George", "trainer", 10);
  const hiit = await service(q, tenantId, "Morning HIIT", "High-intensity class", 45, 50000, "Class", [aditi]);
  const yoga = await service(q, tenantId, "Yoga Flow", "All-level yoga", 60, 40000, "Class", [hana]);
  const strength = await service(q, tenantId, "Strength session", "Personal strength training", 60, 90000, "Personal", [imran]);
  const members = [
    ["Aditya Jain", "+91 98450 33001", "Monthly"],
    ["Sara D'Cruz", "+91 98450 33002", "Annual"],
    ["Nikhil Menon", "+91 98450 33003", "Quarterly"],
    ["Pooja Reddy", "+91 98450 33004", "Monthly"],
    ["Leela Iyer", "+91 98450 33005", "Annual"],
  ] as const;
  const memberIds: string[] = [];
  const today = todayInZone("Asia/Kolkata");
  for (const [name, phone, plan] of members) {
    const id = await customer(q, tenantId, name, phone, "", "Member", -20);
    memberIds.push(id);
    await q(
      `insert into gym_memberships (tenant_id, customer_id, plan_name, status, starts_on, ends_on, price_cents)
       values ($1, $2, $3, 'active', $4::date, $5::date, $6)`,
      [tenantId, id, plan, addDays(today, -30), addDays(today, plan === "Annual" ? 335 : plan === "Quarterly" ? 60 : 30), plan === "Annual" ? 1800000 : plan === "Quarterly" ? 540000 : 200000],
    );
  }
  await appointment(q, { tenantId, customerId: memberIds[0]!, serviceId: hiit, resourceId: aditi, date: tomorrowSafe(today, hours, "07:00"), time: "07:00", duration: 45, status: "confirmed", source: "ai_whatsapp", actor: "Kiran" });
  await appointment(q, { tenantId, customerId: memberIds[3]!, serviceId: yoga, resourceId: hana, date: addDays(today, 1), time: "18:00", duration: 60, status: "confirmed", source: "website", actor: "Website" });
  await appointment(q, { tenantId, customerId: memberIds[2]!, serviceId: strength, resourceId: imran, date: addDays(today, 2), time: "17:00", duration: 60, status: "pending", source: "manual", actor: "Front desk" });
  const classStart = zonedToUtc(addDays(today, 1), "07:00", "Asia/Kolkata");
  await q(
    `insert into gym_classes (tenant_id, trainer_resource_id, name, starts_at, duration_min, capacity)
     values ($1, $2, 'Morning HIIT', $3, 45, 12), ($1, $4, 'Yoga Flow', $5, 60, 10)`,
    [tenantId, aditi, classStart, hana, zonedToUtc(addDays(today, 1), "18:00", "Asia/Kolkata")],
  );
  await faqs(q, tenantId, [
    ["What are your opening hours?", "Weekdays are 6:00 AM to 9:00 PM. Saturday is 7:00 AM to 6:00 PM. Sunday is 7:00 AM to 1:00 PM."],
    ["How much is Morning HIIT?", "Morning HIIT is ₹500 for members booking a single class."],
    ["Where are you located?", "FitZone Gym is at 88, 4th Block, Koramangala, Bengaluru, on the basement level by the metro exit."],
  ]);
  const conversationId = await conversation(q, tenantId, memberIds[4]!, "whatsapp", "waiting_staff", "Membership freeze", "Member wants a person to freeze an annual plan.", "handover");
  await message(q, tenantId, conversationId, "customer", "I need a person to freeze my annual membership for two weeks.", "whatsapp", minutesAgo(25));
  await message(q, tenantId, conversationId, "assistant", "I can't change a membership freeze from here. I've asked the coaching team to take this.", "whatsapp", minutesAgo(24), "demo");
  await q(`update conversations set status = 'waiting_staff', ai_paused = true, intent = 'handover' where id = $1`, [conversationId]);
  return tenantId;
}

async function featuredClinicConversations(
  q: Sql,
  tenantId: string,
  receptionId: string,
  customers: string[],
  priyaRef: string,
  rohanRef: string,
) {
  const booking = await conversation(q, tenantId, customers[2]!, "whatsapp", "ai_handling", "Whitening next week", "Vikram wants a whitening visit and has not chosen a time.", "booking");
  await message(q, tenantId, booking, "customer", "Hi, can I book teeth whitening sometime next week?", "whatsapp", minutesAgo(18));
  await message(q, tenantId, booking, "assistant", "Yes. Teeth whitening is ₹4,500 and takes 60 minutes with Dr. Meera Shah. Which day next week works?", "whatsapp", minutesAgo(17), "demo");

  const move = await conversation(q, tenantId, customers[3]!, "web", "ai_handling", "Move Sana's cleaning", "Sana asked to move a cleaning and is waiting to confirm a new time.", "reschedule");
  await message(q, tenantId, move, "customer", "Can we move my cleaning to a later slot this week?", "web", minutesAgo(55));
  await message(q, tenantId, move, "assistant", "I can reschedule it. Tell me the day and time you prefer, and I will check Dr. Lila Nair's book before changing it.", "web", minutesAgo(54), "demo");

  const cancel = await conversation(q, tenantId, customers[9]!, "phone", "ai_handling", "Omar cancellation", `Omar asked to cancel ${rohanRef === rohanRef ? "an upcoming visit" : ""}. Waiting for confirmation.`.replace("an upcoming visit", `visit ${priyaRef}`), "cancel");
  await message(q, tenantId, cancel, "customer", "Please cancel my appointment. Something came up at work.", "phone", minutesAgo(80));
  await message(q, tenantId, cancel, "assistant", "I can cancel it once you confirm. Reply yes and I will mark the visit cancelled.", "phone", minutesAgo(79), "demo");

  const faq = await conversation(q, tenantId, customers[4]!, "whatsapp", "resolved", "Saturday hours", "Neha asked about Saturday hours and the Indiranagar address. Answered from the knowledge base.", "faq");
  await message(q, tenantId, faq, "customer", "What time do you open on Saturday, and where are you located?", "whatsapp", minutesAgo(180));
  await message(q, tenantId, faq, "assistant", "Saturday hours are 9:00 AM to 2:00 PM. The clinic is at 42, 12th Main, Indiranagar, Bengaluru.", "whatsapp", minutesAgo(179), "demo");
  await q(`update conversations set status = 'resolved', unread_count = 0 where id = $1`, [faq]);

  const human = await conversation(q, tenantId, customers[5]!, "whatsapp", "waiting_staff", "Billing dispute", "Fatima wants a staff member to review a billing dispute. AI responses are paused.", "handover");
  await message(q, tenantId, human, "customer", "This charge on my last visit looks wrong. I need to speak to a person.", "whatsapp", minutesAgo(12));
  await message(q, tenantId, human, "assistant", "I've paused and asked the front desk to take over. Someone will reply in this chat.", "whatsapp", minutesAgo(11), "demo");
  await q(`update conversations set ai_paused = true, summary = $2, notes = $3 where id = $1`, [human, "Billing dispute. Customer wants a person. AI is paused.", "Check the last invoice before replying."]);

  const staffChat = await conversation(q, tenantId, customers[6]!, "manual", "staff_handling", "Records request", "Joseph is speaking with the front desk about a records copy.", "general");
  await message(q, tenantId, staffChat, "customer", "Could someone email a copy of my last consultation note?", "manual", minutesAgo(30));
  await message(q, tenantId, staffChat, "staff", "Yes, Joseph. I'll send it to the email on your file this afternoon.", "manual", minutesAgo(20), "");
  await q(`update conversations set assignee_staff_id = $2, ai_paused = true where id = $1`, [staffChat, receptionId]);

  const today = todayInZone("Asia/Kolkata");
  for (let offset = 13; offset >= 1; offset -= 1) {
    const when = zonedToUtc(addDays(today, -offset), "11:00", "Asia/Kolkata");
    const id = await conversation(q, tenantId, customers[offset % customers.length]!, offset % 2 === 0 ? "whatsapp" : "web", "resolved", "Earlier enquiry", "Resolved enquiry kept for the analytics trend.", "faq");
    await q(`insert into messages (tenant_id, conversation_id, role, body, channel, origin, created_at) values ($1, $2, 'customer', 'What are your opening hours?', $3, '', $4)`, [tenantId, id, offset % 2 === 0 ? "whatsapp" : "web", when]);
    await q(`insert into messages (tenant_id, conversation_id, role, body, channel, origin, created_at) values ($1, $2, 'assistant', 'Weekday hours are 9:00 AM to 6:00 PM.', $3, 'demo', $4)`, [tenantId, id, offset % 2 === 0 ? "whatsapp" : "web", new Date(when.getTime() + 90_000)]);
    await q(`update conversations set last_message_at = $2, unread_count = 0 where id = $1`, [id, new Date(when.getTime() + 90_000)]);
  }
}

async function createTenant(
  q: Sql,
  viewer: Viewer,
  userId: string,
  input: {
    name: string;
    slug: string;
    industry: Industry;
    description: string;
    phone: string;
    email: string;
    address: string;
    city: string;
    locationNotes: string;
    policies: string;
    hours: Hours;
    greeting: string;
    agentName: string;
    tone: string;
    setup?: TenantSetup | null;
  },
) {
  const tenant = await one<{ id: string }>(
    q,
    `insert into tenants (owner_sub, stage, name, slug, industry, timezone, setup)
     values ($1, $2, $3, $4, $5, 'Asia/Kolkata', $6::jsonb) returning id`,
    [viewer.sub, viewer.stage, input.name, input.slug, input.industry, JSON.stringify(input.setup ?? {})],
  );
  const tenantId = tenant!.id;
  await q(`insert into tenant_members (tenant_id, user_id, role) values ($1, $2, 'owner')`, [tenantId, userId]);
  await q(
    `insert into business_profiles (tenant_id, legal_name, description, phone, email, address, city, location_notes, hours, policies)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)`,
    [tenantId, input.name, input.description, input.phone, input.email, input.address, input.city, input.locationNotes, JSON.stringify(input.hours), input.policies],
  );
  const agent = await one<{ id: string }>(
    q,
    `insert into ai_agents (tenant_id, name, description, enabled, tone, languages, default_language, greeting, channels, require_confirmation, require_approval, escalation_rules)
     values ($1, $2, $3, true, $4, $5::jsonb, 'English', $6, $7::jsonb, true, false, $8)
     returning id`,
    [
      tenantId,
      input.agentName,
      `Front-desk agent for ${input.name}. Books, reschedules, and cancels only through approved tools.`,
      input.tone,
      JSON.stringify(["English", "Hindi"]),
      input.greeting,
      JSON.stringify(["whatsapp", "phone", "web"]),
      "Hand over billing disputes, clinical or safety questions, and anything not in the approved knowledge.",
    ],
  );
  for (const tool of TOOL_NAMES) {
    await q(`insert into ai_agent_tools (agent_id, tool_name, enabled) values ($1, $2, true)`, [agent!.id, tool]);
  }
  const integrations = [
    ["whatsapp", "demo_ready", "WhatsApp Cloud API is architected. No Meta credential is connected, so this channel stays simulated."],
    ["phone", "not_connected", "Voice is prepared as a future telephony adapter. No carrier is connected."],
    ["web", "demo_ready", "Website chat is available in the playground. It is not a live widget on an external site."],
    ["google_calendar", "not_connected", "Calendar sync is a future integration and is not connected."],
    ["payments", "not_connected", "Payments are a future integration and are not connected."],
  ] as const;
  for (const [provider, status, description] of integrations) {
    await q(`insert into integrations (tenant_id, provider, status, description) values ($1, $2, $3, $4)`, [tenantId, provider, status, description]);
  }
  return tenantId;
}

async function staff(q: Sql, tenantId: string, name: string, role: string, title: string, email: string) {
  const row = await one<{ id: string }>(
    q,
    `insert into staff (tenant_id, name, role, title, email, status) values ($1, $2, $3, $4, $5, 'active') returning id`,
    [tenantId, name, role, title, email],
  );
  return row!.id;
}

async function resource(q: Sql, tenantId: string, staffId: string | null, name: string, kind: string, capacity: number) {
  const row = await one<{ id: string }>(
    q,
    `insert into resources (tenant_id, staff_id, name, kind, capacity) values ($1, $2, $3, $4, $5) returning id`,
    [tenantId, staffId, name, kind, capacity],
  );
  return row!.id;
}

async function service(q: Sql, tenantId: string, name: string, description: string, duration: number, price: number, category: string, resources: string[]) {
  const row = await one<{ id: string }>(
    q,
    `insert into services (tenant_id, name, description, duration_min, price_cents, category) values ($1, $2, $3, $4, $5, $6) returning id`,
    [tenantId, name, description, duration, price, category],
  );
  for (const resourceId of resources) {
    await q(`insert into service_resources (service_id, resource_id) values ($1, $2)`, [row!.id, resourceId]);
  }
  return row!.id;
}

async function customer(q: Sql, tenantId: string, name: string, phone: string, email: string, type: string, registeredDaysAgo: number) {
  const row = await one<{ id: string }>(
    q,
    `insert into customers (tenant_id, name, phone, email, customer_type, registered_at)
     values ($1, $2, $3, $4, $5, now() - ($6 || ' days')::interval) returning id`,
    [tenantId, name, phone, email, type, String(Math.abs(registeredDaysAgo))],
  );
  return row!.id;
}

async function appointment(q: Sql, input: {
  tenantId: string;
  customerId: string;
  serviceId: string;
  resourceId: string;
  date: string;
  time: string;
  duration: number;
  status: string;
  source: string;
  actor: string;
}) {
  const start = zonedToUtc(input.date, input.time, "Asia/Kolkata");
  const end = new Date(start.getTime() + input.duration * 60_000);
  const reference = await one<{ ref: string }>(
    q,
    `select 'APT-' || lpad(nextval('booking_ref_seq')::text, 5, '0') as ref`,
  );
  const industry = await one<{ industry: string }>(q, `select industry from tenants where id = $1`, [input.tenantId]);
  const prefix = industry?.industry === "hotel" ? "RSV" : industry?.industry === "gym" ? "SES" : "APT";
  const ref = `${prefix}-${String(reference?.ref ?? "").split("-")[1] ?? "00001"}`;
  await q(
    `insert into appointments (tenant_id, reference, customer_id, service_id, resource_id, staff_id, status, source, starts_at, ends_at, created_by)
     values ($1, $2, $3, $4, $5, (select staff_id from resources where id = $5), $6, $7, $8, $9, $10)`,
    [input.tenantId, ref, input.customerId, input.serviceId, input.resourceId, input.status, input.source, start, end, input.actor],
  );
  return ref;
}

async function stay(q: Sql, tenantId: string, customerId: string, serviceId: string, resourceId: string, checkIn: string, checkOut: string, status: string) {
  const start = zonedToUtc(checkIn, "15:00", "Asia/Kolkata");
  const end = zonedToUtc(checkOut, "11:00", "Asia/Kolkata");
  const reference = await one<{ n: string }>(q, `select lpad(nextval('booking_ref_seq')::text, 5, '0') as n`);
  await q(
    `insert into appointments (tenant_id, reference, customer_id, service_id, resource_id, staff_id, status, source, starts_at, ends_at, created_by)
     values ($1, $2, $3, $4, $5, (select staff_id from resources where id = $5), $6, 'website', $7, $8, 'Front office')`,
    [tenantId, `RSV-${reference!.n}`, customerId, serviceId, resourceId, status, start, end],
  );
}

async function conversation(q: Sql, tenantId: string, customerId: string, channel: string, status: string, subject: string, summary: string, intent: string) {
  const row = await one<{ id: string }>(
    q,
    `insert into conversations (tenant_id, customer_id, channel, status, subject, summary, intent, unread_count, last_message_at)
     values ($1, $2, $3, $4, $5, $6, $7, 1, now()) returning id`,
    [tenantId, customerId, channel, status, subject, summary, intent],
  );
  await q(`insert into conversation_states (conversation_id, task) values ($1, '{}'::jsonb)`, [row!.id]);
  return row!.id;
}

async function message(q: Sql, tenantId: string, conversationId: string, role: string, body: string, channel: string, at: Date, origin = "") {
  await q(
    `insert into messages (tenant_id, conversation_id, role, body, channel, origin, created_at) values ($1, $2, $3, $4, $5, $6, $7)`,
    [tenantId, conversationId, role, body, channel, origin, at],
  );
}

async function faqs(q: Sql, tenantId: string, pairs: string[][]) {
  let position = 0;
  for (const [question, answer] of pairs) {
    await q(`insert into faqs (tenant_id, question, answer, position) values ($1, $2, $3, $4)`, [tenantId, question, answer, position]);
    position += 1;
  }
}

async function document(q: Sql, tenantId: string, title: string, status: string, content: string) {
  const row = await one<{ id: string }>(
    q,
    `insert into knowledge_documents (tenant_id, title, status, note) values ($1, $2, $3, $4) returning id`,
    [tenantId, title, status, status === "approved" ? "Approved for the agent." : "Draft. The agent cannot use this yet."],
  );
  await q(`insert into knowledge_chunks (document_id, tenant_id, content, position) values ($1, $2, $3, 0)`, [row!.id, tenantId, content]);
}

async function notify(q: Sql, tenantId: string, title: string, body: string, kind: string) {
  await q(`insert into notifications (tenant_id, title, body, kind, href) values ($1, $2, $3, $4, '/inbox')`, [tenantId, title, body, kind]);
}

function minutesAgo(minutes: number) {
  return new Date(Date.now() - minutes * 60_000);
}

function mulberry(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function nextWeekdayDate(from: string, target: number) {
  for (let offset = 1; offset <= 7; offset += 1) {
    const date = addDays(from, offset);
    if (weekdayIndex(date, "Asia/Kolkata") === target) return date;
  }
  return addDays(from, 7);
}

function firstOpenDate(today: string, time: string, duration: number, hours: Hours, minOffset: number) {
  for (let offset = minOffset; offset <= 10; offset += 1) {
    const date = addDays(today, offset);
    const window = hours[WEEKDAYS[weekdayIndex(date, "Asia/Kolkata")] ?? "mon"];
    if (!window) continue;
    const start = minutesOf(time);
    if (start >= minutesOf(window[0]) && start + duration <= minutesOf(window[1])) return date;
  }
  return addDays(today, minOffset);
}

function tomorrowSafe(today: string, hours: Hours, time: string) {
  for (let offset = 1; offset <= 7; offset += 1) {
    const date = addDays(today, offset);
    const window = hours[WEEKDAYS[weekdayIndex(date, "Asia/Kolkata")] ?? "mon"];
    if (!window) continue;
    if (minutesOf(time) >= minutesOf(window[0]) && minutesOf(time) < minutesOf(window[1])) return date;
  }
  return addDays(today, 1);
}

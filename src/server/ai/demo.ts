import type { Industry } from "../../shared/industry.js";
import { formatBreaks, formatHours, type ResourceBrief } from "../resource-brief.js";
import { addDays, parseName, parseSchedule } from "../time.js";
import { patchFromTrace, type ToolService } from "./tools.js";
import type { AgentTurn, TaskState, ToolTrace } from "./types.js";
import type { Viewer } from "../viewer.js";

type ServiceRow = { id: string; name: string; duration_min: number; price_cents: number };
type CustomerRow = { id: string; name: string };
type Profile = {
  legal_name: string;
  address: string;
  city: string;
  phone: string;
  policies: string;
  hours: Record<string, [string, string] | null>;
};
type Faq = { question: string; answer: string };

const DAY_LABEL: Record<string, string> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

export async function runDemoTurn(input: {
  viewer: Viewer;
  tenantId: string;
  conversationId: string;
  industry: Industry;
  timezone: string;
  text: string;
  state: TaskState;
  services: ServiceRow[];
  customers: CustomerRow[];
  profile: Profile;
  faqs: Faq[];
  resources: ResourceBrief[];
  tools: ToolService;
}): Promise<AgentTurn> {
  const text = input.text.trim();
  let state: TaskState = { ...input.state };
  const traces: ToolTrace[] = [];
  const call = async (name: ToolTrace["name"], args: Record<string, unknown>) => {
    const trace = await input.tools.execute(input.viewer, input.tenantId, input.conversationId, name, args);
    traces.push(trace);
    Object.assign(state, patchFromTrace(trace));
    return trace;
  };

  if (wantsHuman(text) && state.stage !== "confirm") {
    return handOver(input, state, traces, call, "Customer asked for a staff member.", "I've asked a staff member to take over this conversation. Automated replies are paused.");
  }

  if (state.stage === "done") {
    const next = detectFlow(text);
    state = next ? { flow: next } : {};
  }

  const flow = state.flow ?? detectFlow(text);
  if (flow === "cancel" || state.flow === "cancel") return cancelFlow(input, state, traces, call, text);
  if (flow === "reschedule" || state.flow === "reschedule") return rescheduleFlow(input, state, traces, call, text);
  if (flow === "booking" || state.flow === "booking" || looksLikeBooking(text)) return bookingFlow(input, state, traces, call, text);
  return faqFlow(input, state, traces, call, text);
}

function finish(input: { industry: Industry }, state: TaskState, traces: ToolTrace[], reply: string): AgentTurn {
  return { reply, state, traces, mode: "demo" };
}

async function handOver(
  input: Parameters<typeof runDemoTurn>[0],
  state: TaskState,
  traces: ToolTrace[],
  call: (name: ToolTrace["name"], args: Record<string, unknown>) => Promise<ToolTrace>,
  reason: string,
  reply: string,
) {
  state.flow = "handover";
  state.stage = "done";
  await call("requestHumanHandover", { reason });
  return finish(input, state, traces, reply);
}

async function bookingFlow(
  input: Parameters<typeof runDemoTurn>[0],
  state: TaskState,
  traces: ToolTrace[],
  call: (name: ToolTrace["name"], args: Record<string, unknown>) => Promise<ToolTrace>,
  text: string,
): Promise<AgentTurn> {
  state.flow = "booking";
  const when = parseSchedule(text, input.timezone);
  if (when.date) state.date = when.date;
  if (when.time) state.time = when.time;
  const nights = text.match(/\b(\d+)\s+nights?\b/i);
  if (nights && state.date) state.checkOut = addDays(state.date, Number(nights[1]));
  const service = matchService(text, input.services);
  if (service) {
    state.serviceId = service.id;
    state.serviceName = service.name;
  }
  const resource = matchResource(text, input.resources);
  if (resource) {
    state.resourceId = resource.id;
    state.resourceName = resource.name;
  }
  const named = parseName(text);
  if (named) state.customerName = named;
  if (state.stage === "name" && !state.customerName && isLikelyName(text)) state.customerName = titleCase(text);

  if (state.stage === "confirm" && isYes(text)) {
    const trace = await call("createAppointment", {
      serviceId: state.serviceId,
      resourceId: state.resourceId,
      customerName: state.customerName,
      customerId: state.customerId,
      date: state.date,
      time: state.time,
      checkOut: state.checkOut,
      confirmed: true,
    });
    if (!trace.ok || !trace.result || typeof trace.result !== "object" || !("reference" in trace.result)) {
      return handOver(
        input,
        state,
        traces,
        call,
        trace.error ?? "The booking could not be saved.",
        "I couldn't save that booking, so I've asked a staff member to take it from here.",
      );
    }
    const booking = trace.result as { reference: string; startsAt: string; resourceName: string; serviceName: string };
    state.stage = "done";
    return finish(
      input,
      state,
      traces,
      `You're booked. ${booking.serviceName} is confirmed as ${booking.reference} with ${booking.resourceName}. I've saved it on the ${input.industry === "hotel" ? "reservation" : "booking"} list.`,
    );
  }

  if (!state.serviceId) {
    state.stage = "service";
    const names = input.services
      .map((item) => `${item.name} (${item.duration_min} min, ₹${Math.round(item.price_cents / 100).toLocaleString("en-IN")})`)
      .join(", ");
    const whenText = state.date ? ` on ${prettyDate(state.date, state.time)}` : "";
    return finish(input, state, traces, `Sure. Which service would you like${whenText}? We offer ${names}.`);
  }
  if (input.industry === "hotel" && !state.checkOut) {
    state.stage = "schedule";
    return finish(input, state, traces, `Which dates should I use for check-in and check-out for the ${state.serviceName}?`);
  }
  if (input.industry !== "hotel" && (!state.date || !state.time)) {
    state.stage = "schedule";
    return finish(input, state, traces, `What day and time would you like for the ${state.serviceName}?`);
  }
  if (!state.resourceId) {
    const trace = await call("checkAvailability", {
      serviceId: state.serviceId,
      serviceName: state.serviceName,
      resourceId: state.resourceId,
      date: state.date,
      time: state.time,
      checkOut: state.checkOut,
    });
    const available = Boolean(trace.ok && trace.result && typeof trace.result === "object" && (trace.result as { available?: boolean }).available);
    if (!available) {
      const slots = Array.isArray((trace.result as { slots?: unknown[] } | undefined)?.slots)
        ? ((trace.result as { slots: { time?: string }[] }).slots.map((slot) => slot.time).filter(Boolean).slice(0, 3) as string[])
        : [];
      state.stage = "schedule";
      if (!slots.length) {
        return handOver(
          input,
          state,
          traces,
          call,
          "No bookable time was available for the requested service.",
          "I can't find a free time for that. I've asked a staff member to help.",
        );
      }
      state.resourceId = undefined;
      return finish(input, state, traces, `That time is not free. I can do ${slots.join(", ")} instead.`);
    }
  }
  if (!state.customerName && !state.customerId) {
    state.stage = "name";
    return finish(input, state, traces, `${state.serviceName} is free on ${prettyDate(state.date, state.time)} with ${state.resourceName ?? "the team"}. What name should I put on the booking?`);
  }
  state.stage = "confirm";
  return finish(
    input,
    state,
    traces,
    `Please confirm: ${state.serviceName} for ${state.customerName} on ${prettyDate(state.date, state.time)}${state.checkOut ? `, checking out ${state.checkOut}` : ""} with ${state.resourceName}. Shall I book it?`,
  );
}

async function rescheduleFlow(
  input: Parameters<typeof runDemoTurn>[0],
  state: TaskState,
  traces: ToolTrace[],
  call: (name: ToolTrace["name"], args: Record<string, unknown>) => Promise<ToolTrace>,
  text: string,
): Promise<AgentTurn> {
  state.flow = "reschedule";
  const customer = findCustomer(text, input.customers);
  if (customer) {
    state.customerId = customer.id;
    state.customerName = customer.name;
  }
  const when = parseSchedule(text, input.timezone);
  if (when.date) state.date = when.date;
  if (when.time) state.time = when.time;
  if (!state.appointmentId) {
    const trace = await call("getAppointmentDetails", { customerName: state.customerName ?? "" });
    const appointments = Array.isArray((trace.result as { appointments?: unknown[] } | undefined)?.appointments)
      ? ((trace.result as { appointments: { id: string; reference: string; service_name: string }[] }).appointments)
      : [];
    const match = appointments[0];
    if (!match) {
      return handOver(
        input,
        state,
        traces,
        call,
        "No upcoming booking matched the reschedule request.",
        "I couldn't find an upcoming booking to move, so I've asked a staff member to help.",
      );
    }
    state.appointmentId = match.id;
    state.appointmentReference = match.reference;
    state.serviceName = match.service_name;
  }
  if (state.stage === "confirm" && isYes(text)) {
    const trace = await call("rescheduleAppointment", {
      appointmentId: state.appointmentId,
      date: state.date,
      time: state.time,
      confirmed: true,
    });
    if (!trace.ok) {
      return handOver(input, state, traces, call, trace.error ?? "The booking could not be moved.", "I couldn't move that booking, so I've asked a staff member to help.");
    }
    const reference = (trace.result as { reference?: string }).reference ?? state.appointmentReference;
    state.stage = "done";
    return finish(input, state, traces, `Done. ${reference} is now ${prettyDate(state.date, state.time)}. The booking list is updated.`);
  }
  if (!state.date || (input.industry !== "hotel" && !state.time)) {
    state.stage = "schedule";
    return finish(input, state, traces, `I found ${state.appointmentReference}. What day and time should I move it to?`);
  }
  const avail = await call("checkAvailability", { serviceName: state.serviceName, date: state.date, time: state.time });
  if (!avail.ok || !(avail.result as { available?: boolean })?.available) {
    return finish(input, state, traces, "That new time is not free. Please give me another one.");
  }
  state.stage = "confirm";
  return finish(input, state, traces, `I can move ${state.appointmentReference} to ${prettyDate(state.date, state.time)}. Should I confirm the change?`);
}

async function cancelFlow(
  input: Parameters<typeof runDemoTurn>[0],
  state: TaskState,
  traces: ToolTrace[],
  call: (name: ToolTrace["name"], args: Record<string, unknown>) => Promise<ToolTrace>,
  text: string,
): Promise<AgentTurn> {
  state.flow = "cancel";
  const customer = findCustomer(text, input.customers);
  if (customer) {
    state.customerId = customer.id;
    state.customerName = customer.name;
  }
  if (!state.appointmentId) {
    const trace = await call("getAppointmentDetails", { customerName: state.customerName ?? "" });
    const appointments = ((trace.result as { appointments?: { id: string; reference: string; service_name: string }[] })?.appointments) ?? [];
    if (!appointments[0]) {
      if (!state.customerName) return finish(input, state, traces, "I couldn't find an upcoming booking to cancel. Whose booking is it?");
      return handOver(
        input,
        state,
        traces,
        call,
        `No upcoming booking was found for ${state.customerName}.`,
        `I couldn't find an upcoming booking for ${state.customerName}, so I've asked a staff member to help.`,
      );
    }
    state.appointmentId = appointments[0].id;
    state.appointmentReference = appointments[0].reference;
    state.serviceName = appointments[0].service_name;
  }
  if (state.stage === "confirm" && isYes(text)) {
    const trace = await call("cancelAppointment", { appointmentId: state.appointmentId, confirmed: true });
    if (!trace.ok) {
      return handOver(input, state, traces, call, trace.error ?? "The booking could not be cancelled.", "I couldn't cancel that booking, so I've asked a staff member to help.");
    }
    state.stage = "done";
    return finish(input, state, traces, `${state.appointmentReference} is cancelled. The change is saved.`);
  }
  state.stage = "confirm";
  return finish(input, state, traces, `I can cancel ${state.appointmentReference} (${state.serviceName}). Please confirm and I will mark it cancelled.`);
}

async function faqFlow(
  input: Parameters<typeof runDemoTurn>[0],
  state: TaskState,
  traces: ToolTrace[],
  call: (name: ToolTrace["name"], args: Record<string, unknown>) => Promise<ToolTrace>,
  text: string,
): Promise<AgentTurn> {
  state.flow = "faq";
  const info = await call("getBusinessInformation", {});
  if (!info.ok) return finish(input, state, traces, "I can't read the business profile right now.");
  const resources = ((info.result as { resources?: ResourceBrief[] } | undefined)?.resources) ?? [];
  const answer = answerFromKnowledge(text, input.profile, input.faqs, input.services, resources);
  if (!answer) {
    return handOver(
      input,
      state,
      traces,
      call,
      "The question is not covered by approved business information.",
      "I don't have that in the approved business information. I've asked a staff member to help.",
    );
  }
  state.stage = "done";
  return finish(input, state, traces, answer);
}

function answerFromKnowledge(text: string, profile: Profile, faqs: Faq[], services: ServiceRow[], resources: ResourceBrief[] = []) {
  const lower = text.toLowerCase();
  const parts: string[] = [];
  if (/\b(hour|open|opening|close|timing)\b/.test(lower)) {
    const day = Object.keys(DAY_LABEL).find((key) => lower.includes(DAY_LABEL[key]!.toLowerCase()));
    if (day) parts.push(describeDay(day, profile.hours));
    else parts.push("Weekday hours follow the schedule in the business profile. Ask about a specific day if you need one.");
    const hoursFaq = faqs.find((faq) => /hour|open|saturday|sunday/i.test(faq.question));
    if (hoursFaq && !day) parts[0] = hoursFaq.answer;
  }
  if (/\b(where|located|address|location)\b/.test(lower)) {
    parts.push(`${profile.legal_name} is at ${profile.address}, ${profile.city}.`);
  }
  if (/\b(service|services|offer|treatment|menu)\b/.test(lower)) {
    const list = services
      .map((service) => `${service.name} (${service.duration_min} min, ₹${Math.round(service.price_cents / 100).toLocaleString("en-IN")})`)
      .join(", ");
    if (list) parts.push(`We offer ${list}.`);
  }
  if (/\b(how much|price|cost|rate|charge)\b/.test(lower)) {
    const service = matchService(text, services);
    if (service) parts.push(`${service.name} is ₹${Math.round(service.price_cents / 100).toLocaleString("en-IN")}.`);
    else {
      const priced = faqs.find((faq) => /how much|rate|price/i.test(faq.question));
      if (priced) parts.push(priced.answer);
    }
  }
  if (/\b(cancel|policy|notice)\b/.test(lower) && !looksLikeBooking(lower)) {
    parts.push(profile.policies);
  }
  const named = resources.filter((resource) => lower.includes(resource.name.toLowerCase()));
  const asksForResources = /\b(doctor|doctors|who|staff|room|rooms|trainer|resource|break|breaks|leave|timing)\b/.test(lower);
  const chosen = named.length > 0 ? named : asksForResources ? resources.filter((resource) => resource.active) : [];
  if (chosen.length > 0) parts.push(chosen.map(describeResource).join(" "));
  if (parts.length > 0) return parts.join(" ");
  const scored = faqs
    .map((faq) => ({ faq, score: tokenScore(lower, faq.question) }))
    .sort((a, b) => b.score - a.score);
  if ((scored[0]?.score ?? 0) >= 2) return scored[0]!.faq.answer;
  return undefined;
}

function describeResource(resource: ResourceBrief) {
  const hours = formatHours(resource.hours);
  const services = resource.services.map((service) => service.name).join(", ");
  const about = resource.about ? ` ${resource.about}` : "";
  const schedule = hours ? ` Timing: ${hours}.` : " Timing follows the business.";
  const breaks = formatBreaks(resource.breaks);
  const leave = resource.leave.map((span) => `${span.from} to ${span.to}${span.note ? ` (${span.note})` : ""}`).join("; ");
  const notes = resource.notes ? ` Other details: ${resource.notes}.` : "";
  return `${resource.name} (${resource.specialty || resource.kind}).${about}${services ? ` Services: ${services}.` : ""}${schedule}${breaks ? ` Break: ${breaks}.` : ""}${leave ? ` Leave: ${leave}.` : ""}${notes}`;
}

function describeDay(day: string, hours: Record<string, [string, string] | null>) {
  const window = hours[day];
  const label = DAY_LABEL[day] ?? day;
  if (!window) return `${label} is closed.`;
  return `${label} hours are ${clock(window[0])} to ${clock(window[1])}.`;
}

function clock(time: string) {
  const [hourText, minute] = time.split(":");
  let hour = Number(hourText);
  const suffix = hour >= 12 ? "PM" : "AM";
  hour = hour % 12 || 12;
  return `${hour}:${minute} ${suffix}`;
}

function detectFlow(text: string): TaskState["flow"] | undefined {
  const lower = text.toLowerCase();
  if (/\b(cancel|call off)\b/.test(lower)) return "cancel";
  if (/\b(reschedule|move|shift|change my)\b/.test(lower)) return "reschedule";
  if (looksLikeBooking(lower)) return "booking";
  return undefined;
}

function looksLikeBooking(text: string) {
  return /\b(book|appointment|reservation|reserve|check[\s-]?in|consultation|session|class)\b/i.test(text);
}

function wantsHuman(text: string) {
  return /\b(speak to a person|talk to a person|human|receptionist|staff member|billing dispute|need a person)\b/i.test(text);
}

function isYes(text: string) {
  return /\b(yes|yeah|yep|confirm|go ahead|book it|please do|that is correct|that's right)\b/i.test(text);
}

function matchResource(text: string, resources: ResourceBrief[]) {
  const lower = text.toLowerCase();
  return resources
    .filter((resource) => resource.active && lower.includes(resource.name.toLowerCase()))
    .sort((left, right) => right.name.length - left.name.length)[0];
}

function matchService(text: string, services: ServiceRow[]) {
  const lower = text.toLowerCase();
  const exact = services.find((service) => lower.includes(service.name.toLowerCase()));
  if (exact) return exact;
  const generic = new Set(["dental", "appointment", "clinic", "hotel", "room", "gym", "class", "session", "booking", "service"]);
  const ranked = services
    .map((service) => ({
      service,
      score: service.name
        .toLowerCase()
        .split(/\s+/)
        .filter((word) => word.length > 3 && !generic.has(word) && lower.includes(word)).length,
    }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);
  if (!ranked[0] || (ranked[1] && ranked[1].score === ranked[0].score)) return undefined;
  return ranked[0].service;
}

function findCustomer(text: string, customers: CustomerRow[]) {
  const lower = text.toLowerCase();
  return customers
    .filter((customer) => lower.includes(customer.name.toLowerCase()))
    .sort((a, b) => b.name.length - a.name.length)[0];
}

function isLikelyName(text: string) {
  const cleaned = text.replace(/[.!]/g, "").trim();
  return /^[A-Za-z][A-Za-z.'-]+(?:\s+[A-Za-z][A-Za-z.'-]+){0,2}$/.test(cleaned) && cleaned.split(/\s+/).length <= 3;
}

function titleCase(text: string) {
  return text
    .replace(/[.!]/g, "")
    .trim()
    .split(/\s+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

function prettyDate(date?: string, time?: string) {
  if (!date) return "";
  const [year, month, day] = date.split("-").map(Number);
  const label = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }).format(
    new Date(Date.UTC(year, month - 1, day)),
  );
  return time ? `${label} at ${clock(time)}` : label;
}

function tokenScore(text: string, question: string) {
  const words = new Set(question.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 3));
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => words.has(word)).length;
}

import { TOOL_NAMES, type ToolName } from "../../shared/industry.js";
import type { TaskState, ToolTrace } from "./types.js";
import { patchFromTrace, type ToolService } from "./tools.js";
import type { Viewer } from "../viewer.js";

type Part =
  | { text: string }
  | { functionCall: { name: string; args: Record<string, unknown> } }
  | { functionResponse: { name: string; response: Record<string, unknown> } };

type Content = { role: "user" | "model"; parts: Part[] };

const declarations = [
  ["getBusinessInformation", "Read the approved profile, FAQs, services, and every resource, including its description, timing, breaks, leave, other details, services, prices, and extra fields.", {}],
  ["getCustomerDetails", "Find a customer in this workspace by name or phone.", { name: "string", phone: "string" }],
  ["checkAvailability", "Check whether a service can be booked. Does not create a booking.", { serviceName: "string", serviceId: "string", date: "string", time: "string", checkOut: "string" }],
  ["createAppointment", "Create a booking only after the customer has explicitly confirmed.", { serviceId: "string", resourceId: "string", customerName: "string", date: "string", time: "string", checkOut: "string", confirmed: "boolean" }],
  ["rescheduleAppointment", "Move an existing booking after the customer confirms the new time.", { appointmentId: "string", date: "string", time: "string", confirmed: "boolean" }],
  ["cancelAppointment", "Cancel a booking after the customer confirms.", { appointmentId: "string", confirmed: "boolean" }],
  ["getAppointmentDetails", "Look up upcoming bookings for a customer or reference.", { customerName: "string", reference: "string" }],
  ["requestHumanHandover", "Pause the agent and ask a staff member to take the conversation.", { reason: "string" }],
] as const;

export function geminiConfigured() {
  return (process.env.GEMINI_API_KEY?.trim() ?? "") !== "";
}

export async function runGeminiTurn(input: {
  viewer: Viewer;
  tenantId: string;
  conversationId: string;
  timezone: string;
  text: string;
  state: TaskState;
  history: { role: string; body: string }[];
  knowledge: unknown;
  tools: ToolService;
}): Promise<{ reply: string; state: TaskState; traces: ToolTrace[] }> {
  const key = process.env.GEMINI_API_KEY?.trim() ?? "";
  if (!key) throw new Error("Gemini is not configured");
  const model = process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";
  const state: TaskState = { ...input.state };
  const traces: ToolTrace[] = [];
  const contents: Content[] = input.history
    .filter((message) => message.role === "customer" || message.role === "assistant")
    .slice(-12)
    .map((message) => ({
      role: message.role === "assistant" ? "model" : "user",
      parts: [{ text: message.body }],
    }));
  contents.push({ role: "user", parts: [{ text: input.text }] });

  for (let round = 0; round < 4; round += 1) {
    const payload = await generate(model, key, contents, input, state);
    const parts = payload.candidates?.[0]?.content?.parts ?? [];
    const calls = parts.filter((part) => "functionCall" in part && part.functionCall) as { functionCall: { name: string; args?: Record<string, unknown> } }[];
    if (calls.length === 0) {
      const reply = parts.map((part) => ("text" in part ? part.text : "")).join("").trim();
      return { reply: reply || "I need a little more detail to help with that.", state, traces };
    }
    contents.push({ role: "model", parts: calls.map((call) => ({ functionCall: { name: call.functionCall.name, args: call.functionCall.args ?? {} } })) });
    const responses: Part[] = [];
    for (const call of calls) {
      const name = call.functionCall.name as ToolName;
      if (!TOOL_NAMES.includes(name)) {
        responses.push({ functionResponse: { name: call.functionCall.name, response: { error: "Unknown tool" } } });
        continue;
      }
      const trace = await input.tools.execute(input.viewer, input.tenantId, input.conversationId, name, call.functionCall.args ?? {});
      traces.push(trace);
      Object.assign(state, patchFromTrace(trace));
      responses.push({
        functionResponse: {
          name,
          response: trace.ok ? { result: jsonSafe(trace.result) } : { error: trace.error ?? "Tool failed" },
        },
      });
    }
    contents.push({ role: "user", parts: responses });
  }
  throw new Error("Gemini did not finish within the tool-call limit");
}

async function generate(model: string, key: string, contents: Content[], input: { timezone: string; knowledge: unknown }, state: TaskState) {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": key,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{
            text: [
              "You are the front-desk agent for this business. You book, reschedule, and cancel appointments, answer from the approved services and resource records, and hand the conversation to a staff member when you cannot finish.",
              "Never claim a booking, reschedule, or cancellation succeeded unless the matching tool returned a saved reference.",
              "Offer every active service, with its duration and price, when the customer has not chosen one.",
              "Ask the customer to confirm before createAppointment, rescheduleAppointment, or cancelAppointment, and pass confirmed:true only after they agree.",
              "If you cannot answer, cannot find the booking, or a tool fails, call requestHumanHandover and tell the customer a staff member will take over.",
              "Each resource record includes its description, timing, breaks, leave, other details, services, prices, and extra fields. When a resource has its own timing, use that. When it does not, use the business profile hours. A day can list more than one break. Do not offer a time that falls in any listed break, or a day covered by leave. Use the other details when a customer asks. Do not invent timing, breaks, or leave. Do not offer a disabled resource.",
              `Current time zone: ${input.timezone}.`,
              `Structured task state: ${JSON.stringify(state)}`,
              `Approved business information: ${JSON.stringify(input.knowledge).slice(0, 12000)}`,
            ].join("\n"),
          }],
        },
        contents,
        tools: [{
          functionDeclarations: declarations.map(([name, description, fields]) => ({
            name,
            description,
            parameters: {
              type: "OBJECT",
              properties: Object.fromEntries(Object.entries(fields).map(([field, type]) => [field, { type: type.toUpperCase() }])),
            },
          })),
        }],
      }),
    },
  );
  if (!response.ok) {
    const detail = (await response.text()).replaceAll(key, "[redacted]").slice(0, 240);
    throw new Error(`Gemini request failed (${response.status}). ${detail}`);
  }
  return (await response.json()) as { candidates?: { content?: { parts?: Part[] } }[] };
}

function jsonSafe(value: unknown) {
  return JSON.parse(JSON.stringify(value ?? {})) as Record<string, unknown>;
}

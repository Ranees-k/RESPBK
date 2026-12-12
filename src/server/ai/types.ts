import type { ToolName } from "../../shared/industry.js";

export type TaskState = {
  flow?: "booking" | "reschedule" | "cancel" | "faq" | "handover";
  stage?: "service" | "schedule" | "name" | "confirm" | "done";
  serviceId?: string;
  serviceName?: string;
  resourceId?: string;
  resourceName?: string;
  date?: string;
  time?: string;
  checkOut?: string;
  customerName?: string;
  customerId?: string;
  appointmentId?: string;
  appointmentReference?: string;
};

export type ToolTrace = {
  name: ToolName;
  args: Record<string, unknown>;
  ok: boolean;
  result?: unknown;
  error?: string;
};

export type AgentTurn = {
  reply: string;
  state: TaskState;
  traces: ToolTrace[];
  mode: "demo" | "live";
};

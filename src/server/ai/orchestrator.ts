import { BadRequestException, Injectable } from "@nestjs/common";
import { one, sql } from "../db.js";
import { listResourceBriefs } from "../resource-brief.js";
import { RealtimeService } from "../realtime.service.js";
import { TenantService } from "../tenant.service.js";
import type { Viewer } from "../viewer.js";
import { runDemoTurn } from "./demo.js";
import { geminiConfigured, runGeminiTurn } from "./gemini.js";
import { ToolService } from "./tools.js";
import type { TaskState } from "./types.js";

const hits = new Map<string, number[]>();

@Injectable()
export class Orchestrator {
  constructor(
    private readonly tenants: TenantService,
    private readonly tools: ToolService,
    private readonly realtime: RealtimeService,
  ) {}

  mode() {
    return geminiConfigured() ? "live" : "demo";
  }

  async customerTurn(viewer: Viewer, tenantId: string, conversationId: string, text: string, requested?: "demo" | "live") {
    if (!allow(viewer.sub)) throw new BadRequestException("Too many messages. Wait a minute and try again.");
    const tenant = await this.tenants.get(viewer, tenantId);
    const conversation = await one<{ id: string; ai_paused: boolean; status: string }>(
      sql,
      `select id, ai_paused, status from conversations where id = $1 and tenant_id = $2`,
      [conversationId, tenantId],
    );
    if (!conversation) throw new BadRequestException("Conversation not found");
    const mode = requested ?? this.mode();
    if (mode === "live" && !geminiConfigured()) {
      throw new BadRequestException("Gemini is not configured. Switch to demo mode or add GEMINI_API_KEY.");
    }
    await sql(
      `insert into messages (tenant_id, conversation_id, role, body, channel, origin) values ($1, $2, 'customer', $3, 'web', '')`,
      [tenantId, conversationId, text],
    );
    await this.touch(tenantId, conversationId, "conversation.message_received");
    if (conversation.ai_paused || conversation.status === "staff_handling" || conversation.status === "resolved") {
      return { mode, paused: true, traces: [], reply: null as string | null };
    }
    const agent = await one<{ enabled: boolean }>(sql, `select enabled from ai_agents where tenant_id = $1`, [tenantId]);
    if (!agent?.enabled) return { mode, paused: true, traces: [], reply: null };
    const stateRow = await one<{ task: TaskState }>(
      sql,
      `select task from conversation_states where conversation_id = $1`,
      [conversationId],
    );
    const services = await sql<{ id: string; name: string; duration_min: number; price_cents: number }>(
      `select id, name, duration_min, price_cents from services where tenant_id = $1 and active = true order by name`,
      [tenantId],
    );
    const customers = await sql<{ id: string; name: string }>(
      `select id, name from customers where tenant_id = $1 order by name`,
      [tenantId],
    );
    const profile = await one<{
      legal_name: string;
      address: string;
      city: string;
      phone: string;
      policies: string;
      hours: Record<string, [string, string] | null>;
    }>(sql, `select * from business_profiles where tenant_id = $1`, [tenantId]);
    const faqs = await sql<{ question: string; answer: string }>(
      `select question, answer from faqs where tenant_id = $1 order by position`,
      [tenantId],
    );
    const history = await sql<{ role: string; body: string }>(
      `select role, body from messages where conversation_id = $1 and role in ('customer', 'assistant') order by created_at desc limit 12`,
      [conversationId],
    );
    const prior = history.reverse().slice(0, -1);
    let turn;
    try {
    if (mode === "live") {
      turn = await runGeminiTurn({
        viewer,
        tenantId,
        conversationId,
        timezone: tenant.timezone,
        text,
        state: stateRow?.task ?? {},
        history: prior,
        knowledge: { resources: await listResourceBriefs(tenantId), profile, faqs, services },
        tools: this.tools,
      });
      turn = { ...turn, mode: "live" as const };
    } else {
      turn = await runDemoTurn({
        viewer,
        tenantId,
        conversationId,
        industry: tenant.industry,
        timezone: tenant.timezone,
        text,
        state: stateRow?.task ?? {},
        services,
        customers,
        profile: profile ?? {
          legal_name: tenant.name,
          address: "",
          city: "",
          phone: "",
          policies: "",
          hours: {},
        },
        faqs,
        resources: await listResourceBriefs(tenantId),
        tools: this.tools,
      });
    }
    } catch (error) {
      const reason = error instanceof Error ? error.message : "The agent could not complete the request.";
      const trace = await this.tools.execute(viewer, tenantId, conversationId, "requestHumanHandover", { reason });
      turn = {
        reply: "I couldn't finish that, so I've asked a staff member to take over.",
        state: { flow: "handover" as const, stage: "done" as const },
        traces: [trace],
        mode,
      };
    }
    for (const trace of turn.traces) {
      await sql(
        `insert into messages (tenant_id, conversation_id, role, body, channel, origin, tool_name, tool_payload)
         values ($1, $2, 'tool', $3, 'web', $4, $5, $6::jsonb)`,
        [
          tenantId,
          conversationId,
          trace.ok ? "Tool completed" : (trace.error ?? "Tool failed"),
          mode,
          trace.name,
          JSON.stringify({ args: trace.args, ok: trace.ok, result: trace.result ?? null, error: trace.error ?? null }),
        ],
      );
    }
    await sql(
      `insert into messages (tenant_id, conversation_id, role, body, channel, origin) values ($1, $2, 'assistant', $3, 'web', $4)`,
      [tenantId, conversationId, turn.reply, mode],
    );
    const summary = summarize(turn.state);
    await sql(
      `insert into conversation_states (conversation_id, task, updated_at) values ($1, $2::jsonb, now())
       on conflict (conversation_id) do update set task = excluded.task, updated_at = now()`,
      [conversationId, JSON.stringify(turn.state)],
    );
    await sql(
      `update conversations set summary = $2, intent = $3, last_message_at = now(), unread_count = unread_count + 1 where id = $1`,
      [conversationId, summary, turn.state.flow ?? "general"],
    );
    await this.realtime.publishPending();
    await this.touch(tenantId, conversationId, "conversation.updated");
    return { mode, paused: false, reply: turn.reply, traces: turn.traces, state: turn.state };
  }

  private async touch(tenantId: string, conversationId: string, eventName: string) {
    await sql(`insert into outbox (tenant_id, event_name, payload) values ($1, $2, $3::jsonb)`, [
      tenantId,
      eventName,
      JSON.stringify({ id: conversationId }),
    ]);
    await this.realtime.publishPending();
  }
}

function allow(sub: string) {
  const now = Date.now();
  const recent = (hits.get(sub) ?? []).filter((stamp) => now - stamp < 60_000);
  if (recent.length >= 30) return false;
  recent.push(now);
  hits.set(sub, recent);
  return true;
}

function summarize(state: TaskState) {
  if (state.flow === "handover") return "Handed to a staff member. AI replies are paused.";
  if (state.appointmentReference && state.stage === "done" && state.flow === "cancel") {
    return `${state.appointmentReference} was cancelled by the agent.`;
  }
  if (state.appointmentReference && state.stage === "done") {
    return `${state.appointmentReference} was saved by the agent for ${state.customerName ?? "the customer"}.`;
  }
  if (state.stage === "confirm") {
    return `Waiting for confirmation: ${state.serviceName ?? state.appointmentReference ?? "booking"} ${state.date ?? ""} ${state.time ?? ""} ${state.customerName ?? ""}`.trim();
  }
  if (state.flow) return `${state.flow} in progress.`;
  return "";
}

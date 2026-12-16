import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import {
  agentSchema,
  appointmentSchema,
  assignSchema,
  createTenantSchema,
  tenantSetupSchema,
  customerSchema,
  documentSchema,
  faqSchema,
  loginSchema,
  notesSchema,
  playgroundSchema,
  profileSchema,
  rescheduleSchema,
  resourceActiveSchema,
  resourceSchema,
  serviceSchema,
  staffMessageSchema,
  staffSchema,
  statusSchema,
} from "../shared/schemas.js";
import { AuthService, readCookie, requestIsSecure, sessionCookie } from "./auth.service.js";
import { BookingService } from "./booking.service.js";
import { CatalogService } from "./catalog.service.js";
import { parseBody, type AuthedRequest } from "./http.js";
import { InboxService } from "./inbox.service.js";
import { InsightsService } from "./insights.service.js";
import { Orchestrator } from "./ai/orchestrator.js";
import { SeedService } from "./seed.service.js";
import { geminiConfigured } from "./ai/gemini.js";
import type { Viewer } from "./viewer.js";

function profile(viewer: Viewer) {
  return {
    name: viewer.name,
    email: viewer.email,
    loginId: viewer.loginId ?? viewer.sub,
    role: viewer.role ?? "super_admin",
    tenantId: viewer.homeTenantId ?? null,
    simulated: viewer.simulated,
    kind: viewer.kind,
    aiMode: geminiConfigured() ? "live" : "demo",
    model: process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash",
  };
}

@Controller()
export class ApiController {
  constructor(
    private readonly seed: SeedService,
    private readonly bookings: BookingService,
    private readonly catalog: CatalogService,
    private readonly inbox: InboxService,
    private readonly insights: InsightsService,
    private readonly orchestrator: Orchestrator,
    private readonly auth: AuthService,
  ) {}

  @Get("health")
  health() {
    return { ok: true };
  }

  @Post("login")
  async login(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    const input = parseBody(loginSchema, body);
    const session = await this.auth.login(input.loginId, input.password);
    res.setHeader("Set-Cookie", sessionCookie(session.token, requestIsSecure(req.headers["x-forwarded-proto"]), session.maxAge));
    return profile(session.viewer);
  }

  @Post("logout")
  async logout(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(readCookie(req.headers, "meridian.session"));
    res.setHeader("Set-Cookie", sessionCookie("", requestIsSecure(req.headers["x-forwarded-proto"]), 0));
    return { ok: true };
  }

  @Get("me")
  me(@Req() req: AuthedRequest) {
    return profile(req.viewer);
  }

  @Get("platform")
  platform(@Req() req: AuthedRequest, @Query("q") q = "") {
    return this.catalog.directory(req.viewer, q);
  }

  @Get("tenants")
  tenants(@Req() req: AuthedRequest) {
    return this.seed.list(req.viewer);
  }

  @Post("tenants")
  createTenant(@Req() req: AuthedRequest, @Body() body: unknown) {
    const input = parseBody(createTenantSchema, body);
    return this.seed.create(req.viewer, input.name, input.industry, input.setup);
  }

  @Patch("tenants/:tenantId/setup")
  updateSetup(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.seed.updateSetup(req.viewer, tenantId, parseBody(tenantSetupSchema, body));
  }

  @Delete("tenants/:tenantId")
  removeTenant(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string) {
    return this.seed.remove(req.viewer, tenantId);
  }

  @Get("tenants/:tenantId/overview")
  overview(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string) {
    return this.insights.overview(req.viewer, tenantId);
  }

  @Get("tenants/:tenantId/analytics")
  analytics(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Query() query: Record<string, string>) {
    return this.insights.analytics(req.viewer, tenantId, query);
  }

  @Get("tenants/:tenantId/search")
  search(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Query("q") q = "") {
    return this.insights.search(req.viewer, tenantId, q);
  }

  @Get("tenants/:tenantId/notifications")
  notifications(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string) {
    return this.insights.notifications(req.viewer, tenantId);
  }

  @Post("tenants/:tenantId/notifications/read")
  readNotifications(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string) {
    return this.insights.markNotifications(req.viewer, tenantId);
  }

  @Get("tenants/:tenantId/audit")
  audit(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string) {
    return this.insights.audit(req.viewer, tenantId);
  }

  @Get("tenants/:tenantId/customers")
  customers(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Query() query: Record<string, string>) {
    return this.catalog.customers(req.viewer, tenantId, query.q, query.status);
  }

  @Get("tenants/:tenantId/customers/:customerId")
  customer(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Param("customerId") customerId: string) {
    return this.catalog.customer(req.viewer, tenantId, customerId);
  }

  @Post("tenants/:tenantId/customers")
  createCustomer(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.catalog.saveCustomer(req.viewer, tenantId, parseBody(customerSchema, body));
  }

  @Patch("tenants/:tenantId/customers/:customerId")
  updateCustomer(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Param("customerId") customerId: string, @Body() body: unknown) {
    return this.catalog.saveCustomer(req.viewer, tenantId, parseBody(customerSchema, body), customerId);
  }

  @Get("tenants/:tenantId/staff")
  staff(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string) {
    return this.catalog.staff(req.viewer, tenantId);
  }

  @Post("tenants/:tenantId/staff")
  createStaff(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.catalog.saveStaff(req.viewer, tenantId, parseBody(staffSchema, body));
  }

  @Patch("tenants/:tenantId/staff/:staffId")
  updateStaff(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Param("staffId") staffId: string, @Body() body: unknown) {
    return this.catalog.saveStaff(req.viewer, tenantId, parseBody(staffSchema, body), staffId);
  }

  @Get("tenants/:tenantId/catalog")
  workspaceCatalog(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string) {
    return this.catalog.catalog(req.viewer, tenantId);
  }

  @Post("tenants/:tenantId/services")
  createService(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.catalog.saveService(req.viewer, tenantId, parseBody(serviceSchema, body));
  }

  @Post("tenants/:tenantId/resources")
  createResource(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.catalog.saveResource(req.viewer, tenantId, parseBody(resourceSchema, body));
  }

  @Patch("tenants/:tenantId/resources/:resourceId")
  updateResource(
    @Req() req: AuthedRequest,
    @Param("tenantId") tenantId: string,
    @Param("resourceId") resourceId: string,
    @Body() body: unknown,
  ) {
    return this.catalog.updateResource(req.viewer, tenantId, resourceId, parseBody(resourceSchema, body));
  }

  @Patch("tenants/:tenantId/resources/:resourceId/active")
  setResourceActive(
    @Req() req: AuthedRequest,
    @Param("tenantId") tenantId: string,
    @Param("resourceId") resourceId: string,
    @Body() body: unknown,
  ) {
    const input = parseBody(resourceActiveSchema, body);
    return this.catalog.setResourceActive(req.viewer, tenantId, resourceId, input.active);
  }

  @Delete("tenants/:tenantId/resources/:resourceId")
  deleteResource(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Param("resourceId") resourceId: string) {
    return this.catalog.deleteResource(req.viewer, tenantId, resourceId);
  }

  @Get("tenants/:tenantId/appointments")
  appointments(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Query() query: Record<string, string>) {
    return this.bookings.list(req.viewer, tenantId, query);
  }

  @Get("tenants/:tenantId/appointments/:appointmentId")
  appointment(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Param("appointmentId") appointmentId: string) {
    return this.bookings.get(req.viewer, tenantId, appointmentId);
  }

  @Post("tenants/:tenantId/appointments")
  createAppointment(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Body() body: unknown) {
    const input = parseBody(appointmentSchema, body);
    return this.bookings.create(req.viewer, tenantId, input, req.viewer.name || "Staff");
  }

  @Post("tenants/:tenantId/appointments/:appointmentId/reschedule")
  reschedule(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Param("appointmentId") appointmentId: string, @Body() body: unknown) {
    return this.bookings.reschedule(req.viewer, tenantId, appointmentId, parseBody(rescheduleSchema, body), req.viewer.name || "Staff");
  }

  @Post("tenants/:tenantId/appointments/:appointmentId/status")
  status(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Param("appointmentId") appointmentId: string, @Body() body: unknown) {
    const input = parseBody(statusSchema, body);
    return this.bookings.setStatus(req.viewer, tenantId, appointmentId, input.status, req.viewer.name || "Staff");
  }

  @Get("tenants/:tenantId/availability")
  availability(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Query() query: Record<string, string>) {
    return this.bookings.availability(req.viewer, tenantId, {
      date: query.date ?? "",
      serviceId: query.serviceId,
      serviceName: query.serviceName,
      resourceId: query.resourceId,
      time: query.time,
      checkOut: query.checkOut,
    });
  }

  @Get("tenants/:tenantId/conversations")
  conversations(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Query() query: Record<string, string>) {
    return this.inbox.list(req.viewer, tenantId, query.filter, query.q);
  }

  @Post("tenants/:tenantId/playground")
  openPlayground(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string) {
    return this.inbox.openPlayground(req.viewer, tenantId);
  }

  @Post("tenants/:tenantId/playground/messages")
  playground(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Body() body: unknown) {
    const input = parseBody(playgroundSchema, body);
    return this.play(req, tenantId, input.conversationId, input.text, input.mode);
  }

  @Get("tenants/:tenantId/conversations/:conversationId")
  conversation(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Param("conversationId") conversationId: string) {
    return this.inbox.get(req.viewer, tenantId, conversationId);
  }

  @Post("tenants/:tenantId/conversations/:conversationId/messages")
  staffMessage(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Param("conversationId") conversationId: string, @Body() body: unknown) {
    const input = parseBody(staffMessageSchema, body);
    return this.inbox.staffReply(req.viewer, tenantId, conversationId, input.body);
  }

  @Post("tenants/:tenantId/conversations/:conversationId/takeover")
  takeover(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Param("conversationId") conversationId: string) {
    return this.inbox.setStatus(req.viewer, tenantId, conversationId, "staff_handling", "conversation.assigned");
  }

  @Post("tenants/:tenantId/conversations/:conversationId/release")
  release(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Param("conversationId") conversationId: string) {
    return this.inbox.setStatus(req.viewer, tenantId, conversationId, "ai_handling", "conversation.updated");
  }

  @Post("tenants/:tenantId/conversations/:conversationId/resolve")
  resolve(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Param("conversationId") conversationId: string) {
    return this.inbox.setStatus(req.viewer, tenantId, conversationId, "resolved", "conversation.updated");
  }

  @Post("tenants/:tenantId/conversations/:conversationId/assign")
  assign(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Param("conversationId") conversationId: string, @Body() body: unknown) {
    const input = parseBody(assignSchema, body);
    return this.inbox.assign(req.viewer, tenantId, conversationId, input.staffId);
  }

  @Post("tenants/:tenantId/conversations/:conversationId/notes")
  notes(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Param("conversationId") conversationId: string, @Body() body: unknown) {
    const input = parseBody(notesSchema, body);
    return this.inbox.saveNotes(req.viewer, tenantId, conversationId, input.notes);
  }

  @Get("tenants/:tenantId/knowledge")
  knowledge(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string) {
    return this.catalog.knowledge(req.viewer, tenantId);
  }

  @Put("tenants/:tenantId/profile")
  saveProfile(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.catalog.saveProfile(req.viewer, tenantId, parseBody(profileSchema, body));
  }

  @Post("tenants/:tenantId/faqs")
  createFaq(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.catalog.saveFaq(req.viewer, tenantId, parseBody(faqSchema, body));
  }

  @Patch("tenants/:tenantId/faqs/:faqId")
  updateFaq(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Param("faqId") faqId: string, @Body() body: unknown) {
    return this.catalog.saveFaq(req.viewer, tenantId, parseBody(faqSchema, body), faqId);
  }

  @Delete("tenants/:tenantId/faqs/:faqId")
  deleteFaq(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Param("faqId") faqId: string) {
    return this.catalog.deleteFaq(req.viewer, tenantId, faqId);
  }

  @Post("tenants/:tenantId/documents")
  addDocument(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.catalog.addDocument(req.viewer, tenantId, parseBody(documentSchema, body));
  }

  @Delete("tenants/:tenantId/documents/:documentId")
  deleteDocument(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Param("documentId") documentId: string) {
    return this.catalog.deleteDocument(req.viewer, tenantId, documentId);
  }

  @Get("tenants/:tenantId/agent")
  agent(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string) {
    return this.catalog.agent(req.viewer, tenantId);
  }

  @Patch("tenants/:tenantId/agent")
  saveAgent(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string, @Body() body: unknown) {
    return this.catalog.saveAgent(req.viewer, tenantId, parseBody(agentSchema, body));
  }

  @Get("tenants/:tenantId/integrations")
  integrations(@Req() req: AuthedRequest, @Param("tenantId") tenantId: string) {
    return this.catalog.integrations(req.viewer, tenantId);
  }

  private async play(req: AuthedRequest, tenantId: string, conversationId: string | undefined, text: string, mode?: "demo" | "live") {
    const conversation = conversationId ? { id: conversationId } : await this.inbox.openPlayground(req.viewer, tenantId);
    const result = await this.orchestrator.customerTurn(req.viewer, tenantId, conversation.id, text, mode);
    const detail = await this.inbox.get(req.viewer, tenantId, conversation.id);
    return { ...result, conversation: detail };
  }
}

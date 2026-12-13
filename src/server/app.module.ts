import { Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD } from "@nestjs/core";
import { Orchestrator } from "./ai/orchestrator.js";
import { ToolService } from "./ai/tools.js";
import { ApiController } from "./api.controller.js";
import { BookingService } from "./booking.service.js";
import { CatalogService } from "./catalog.service.js";
import { AuthService } from "./auth.service.js";
import { ApiExceptionFilter, AppGuard } from "./http.js";
import { InboxService } from "./inbox.service.js";
import { InsightsService } from "./insights.service.js";
import { RealtimeService } from "./realtime.service.js";
import { SeedService } from "./seed.service.js";
import { TenantService } from "./tenant.service.js";
import { VoiceModule } from "./voice/voice.module.js";

@Module({
  imports: [VoiceModule],
  controllers: [ApiController],
  providers: [
    TenantService,
    RealtimeService,
    BookingService,
    CatalogService,
    InboxService,
    InsightsService,
    SeedService,
    AuthService,
    ToolService,
    Orchestrator,
    { provide: APP_GUARD, useClass: AppGuard },
    { provide: APP_FILTER, useClass: ApiExceptionFilter },
  ],
})
export class AppModule {}

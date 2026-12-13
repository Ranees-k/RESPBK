import { Module } from "@nestjs/common";
import { VoiceGateway } from "./voice.gateway.js";
import { VoiceSessionService } from "./voice-session.service.js";

@Module({
  providers: [VoiceGateway, VoiceSessionService],
  exports: [VoiceGateway],
})
export class VoiceModule {}

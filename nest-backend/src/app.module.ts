import { Module } from "@nestjs/common";
import { HealthController } from "./health.controller";
import { QueueModule } from "./queue/queue.module";
import { ResumeModule } from "./resume/resume.module";

@Module({
  imports: [QueueModule, ResumeModule],
  controllers: [HealthController],
})
export class AppModule {}

import { Module } from "@nestjs/common";
import { KafkaModule } from "./kafka/kafka.module";
import { ResumeModule } from "./resume/resume.module";

@Module({
  imports: [KafkaModule, ResumeModule],
})
export class AppModule {}

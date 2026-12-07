import "reflect-metadata";
import { config } from "dotenv";
import { resolve } from "node:path";

// Load the shared project .env (repo root) before any module reads process.env.
config({ path: resolve(__dirname, "../../.env") });
config(); // nest-backend/.env, if present, fills in anything missing

import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix("api");
  app.enableCors();

  const port = Number(process.env.PORT ?? 8300);
  await app.listen(port);
  console.log(`Resume backend listening at http://localhost:${port}/api`);
}

void bootstrap();

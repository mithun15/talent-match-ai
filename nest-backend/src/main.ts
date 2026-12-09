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
  app.setGlobalPrefix("api", { exclude: ["healthz"] });

  // CORS_ORIGIN is a comma-separated list of allowed origins. Unset allows any
  // origin, which is fine for local development but not for production.
  const corsOrigins = (process.env.CORS_ORIGIN ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  app.enableCors(corsOrigins.length ? { origin: corsOrigins } : undefined);

  // Lets modules clean up (e.g. the SQS client) when the container gets SIGTERM.
  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 8300);
  await app.listen(port);
  console.log(`Resume backend listening at http://localhost:${port}/api`);
}

void bootstrap();

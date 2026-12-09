import { shutdownTracing } from "../observability";
import { assertQueueConfig, assertRuntimeConfig, config } from "./config";
import { startConsumer } from "./consumer";
import { initVectorStore } from "./vectorstore";

async function main(): Promise<void> {
  assertRuntimeConfig();
  assertQueueConfig();

  await initVectorStore();
  console.log(
    `[indexer] Qdrant collection "${config.qdrant.collection}" ready at ${config.qdrant.url}`,
  );

  const stop = await startConsumer();

  const shutdown = async (signal: string) => {
    console.log(`[indexer] ${signal} received, shutting down`);
    await stop();
    await shutdownTracing();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error) => {
  console.error("[indexer] fatal:", error);
  process.exit(1);
});

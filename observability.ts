// Langfuse tracing. It stays off unless both Langfuse keys are set.
// Note: chat traces include prompts, answers and retrieved resume text.
import "dotenv/config";
import { CallbackHandler } from "@langfuse/langchain";
import { LangfuseSpanProcessor } from "@langfuse/otel";
import { propagateAttributes, startObservation } from "@langfuse/tracing";
import { context, trace } from "@opentelemetry/api";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";

const enabled = Boolean(
  process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY,
);

const provider = enabled
  ? new NodeTracerProvider({ spanProcessors: [new LangfuseSpanProcessor()] })
  : undefined;
provider?.register();

/**
 * Starts one trace for one chat turn. Call the agent inside run() with the
 * returned callbacks, then call end(). sessionId groups a conversation's turns.
 */
export function startChatTrace(input: string, sessionId?: string) {
  const name = "talent-match-chat";
  const root = startObservation(name, { input }, { asType: "agent" });
  const rootContext = trace.setSpan(context.active(), root.otelSpan);

  return {
    callbacks: enabled ? [new CallbackHandler()] : [],
    run<T>(fn: () => Promise<T>): Promise<T> {
      return context.with(rootContext, () =>
        propagateAttributes({ traceName: name, sessionId }, fn),
      );
    },
    end(output: string, error?: unknown): void {
      root.update({
        output,
        ...(error !== undefined && {
          level: "ERROR" as const,
          statusMessage: String(error),
        }),
      });
      root.end();
    },
  };
}

/** Sends any buffered spans. Call before a process exits. */
export async function shutdownTracing(): Promise<void> {
  try {
    await provider?.shutdown();
  } catch (error) {
    console.warn("Could not flush Langfuse traces:", error);
  }
}

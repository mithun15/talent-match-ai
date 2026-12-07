import { Kafka, logLevel, Partitioners, type Producer } from "kafkajs";
import { config } from "./config";
import { NonRetryableError } from "./errors";
import { parseEvent } from "./event";
import { processResumeUploaded } from "./pipeline";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const kafka = new Kafka({
  clientId: config.kafka.clientId,
  brokers: config.kafka.brokers,
  logLevel: logLevel.WARN,
});

const consumer = kafka.consumer({ groupId: config.kafka.groupId });
const dlqProducer: Producer = kafka.producer({
  createPartitioner: Partitioners.DefaultPartitioner,
});

async function sendToDeadLetter(
  key: string | undefined,
  value: string | undefined,
  error: unknown,
): Promise<void> {
  await dlqProducer.send({
    topic: config.kafka.dlqTopic,
    messages: [
      {
        key,
        value: value ?? null,
        headers: {
          "x-error": error instanceof Error ? error.message : String(error),
          "x-source-topic": config.kafka.topic,
          "x-failed-at": new Date().toISOString(),
        },
      },
    ],
  });
}

async function handleMessage(
  key: string | undefined,
  value: string | undefined,
): Promise<void> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= config.kafka.maxAttempts; attempt++) {
    try {
      if (!value) throw new NonRetryableError("Empty message.");
      const event = parseEvent(value);
      const started = Date.now();
      const { chunks } = await processResumeUploaded(event);
      console.log(
        `[indexer] indexed resume ${event.resume.id} (${event.resume.originalName}): ` +
          `${chunks} chunks in ${Date.now() - started}ms`,
      );
      return;
    } catch (error) {
      lastError = error;
      const retryable = !(error instanceof NonRetryableError);
      console.error(
        `[indexer] attempt ${attempt}/${config.kafka.maxAttempts} failed` +
          `${retryable ? "" : " (non-retryable)"}: ${
            error instanceof Error ? error.message : String(error)
          }`,
      );
      if (!retryable) break;
      if (attempt < config.kafka.maxAttempts) await sleep(1000 * 2 ** attempt);
    }
  }

  // Give up on this message so one bad resume can't block the partition.
  // If this throws, the offset is not committed and the message is redelivered.
  await sendToDeadLetter(key, value, lastError);
  console.error(`[indexer] sent message to ${config.kafka.dlqTopic}`);
}

export async function startConsumer(): Promise<() => Promise<void>> {
  await dlqProducer.connect();
  await consumer.connect();
  await consumer.subscribe({ topic: config.kafka.topic, fromBeginning: true });

  await consumer.run({
    eachMessage: async ({ message }) => {
      await handleMessage(message.key?.toString(), message.value?.toString());
    },
  });

  console.log(
    `[indexer] consuming "${config.kafka.topic}" as group "${config.kafka.groupId}"`,
  );

  return async () => {
    await consumer.disconnect();
    await dlqProducer.disconnect();
  };
}

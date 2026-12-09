// Pulls resume.uploaded messages off an SQS queue and indexes them.
//
// How failures are handled (SQS has no offsets, so this replaces the old Kafka
// retry loop):
//  - success:        delete the message.
//  - bad message or other failure that retrying can't fix (NonRetryableError):
//                    copy it to the dead-letter queue with the error, delete it.
//  - retryable failure: leave it on the queue. It becomes visible again after a
//                    growing delay and is received again. The receive count is
//                    SQS's own (ApproximateReceiveCount).
//  - retries used up (receive count >= maxAttempts): same as non-retryable, so
//                    the dead-letter message carries the error text.
//  - worker crashes: the message reappears when its visibility timeout ends. The
//                    queue's own redrive policy moves it to the same DLQ after
//                    its maxReceiveCount, as a safety net.
import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  type Message,
  type SQSClient,
} from "@aws-sdk/client-sqs";
import { NonRetryableError } from "./errors";
import { parseEvent, type ResumeUploadedEvent } from "./event";

export interface WorkerSettings {
  queueUrl: string;
  dlqUrl: string;
  /** Receives per message before it is given up on. Keep it <= the queue's maxReceiveCount. */
  maxAttempts: number;
  /** Long-poll wait. SQS allows 0 to 20. */
  waitSeconds: number;
  /** Delay before retry n is retryBackoffSeconds * 2^(n-1), up to 15 minutes. */
  retryBackoffSeconds: number;
}

export interface WorkerDeps {
  client: Pick<SQSClient, "send">;
  settings: WorkerSettings;
  index: (event: ResumeUploadedEvent) => Promise<{ chunks: number }>;
}

const MAX_VISIBILITY_SECONDS = 900;
const RECEIVE_ERROR_PAUSE_MS = 5000;

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

async function sendToDeadLetter(
  { client, settings }: WorkerDeps,
  message: Message,
  error: unknown,
): Promise<void> {
  await client.send(
    new SendMessageCommand({
      QueueUrl: settings.dlqUrl,
      MessageBody: message.Body ?? "",
      MessageAttributes: {
        "x-error": { DataType: "String", StringValue: errorText(error).slice(0, 1000) || "unknown" },
        "x-source-queue": { DataType: "String", StringValue: settings.queueUrl },
        "x-failed-at": { DataType: "String", StringValue: new Date().toISOString() },
      },
    }),
  );
}

/**
 * Processes one message. It resolves once the message is dealt with (deleted,
 * or deliberately left for a retry). It throws only when the queue itself could
 * not be updated, in which case the message simply reappears later.
 */
export async function handleMessage(
  deps: WorkerDeps,
  message: Message,
): Promise<void> {
  const { client, settings, index } = deps;
  const receiveCount = Number(message.Attributes?.ApproximateReceiveCount ?? "1");

  const remove = () =>
    client.send(
      new DeleteMessageCommand({
        QueueUrl: settings.queueUrl,
        ReceiptHandle: message.ReceiptHandle,
      }),
    );

  let failure: unknown;
  try {
    if (!message.Body) throw new NonRetryableError("Empty message.");
    const event = parseEvent(message.Body);
    const started = Date.now();
    const { chunks } = await index(event);
    console.log(
      `[indexer] indexed resume ${event.resume.id} (${event.resume.originalName}): ` +
        `${chunks} chunks in ${Date.now() - started}ms`,
    );
  } catch (error) {
    failure = error;
  }

  // Deleting happens outside the try block: if it fails, the resume was indexed
  // fine, so it must not be treated as a processing failure. The message just
  // comes back, and indexing is idempotent per resume.
  if (failure === undefined) {
    await remove();
    return;
  }

  const retryable = !(failure instanceof NonRetryableError);
  console.error(
    `[indexer] attempt ${receiveCount}/${settings.maxAttempts} failed` +
      `${retryable ? "" : " (non-retryable)"}: ${errorText(failure)}`,
  );

  if (retryable && receiveCount < settings.maxAttempts) {
    const delay = Math.min(
      settings.retryBackoffSeconds * 2 ** (receiveCount - 1),
      MAX_VISIBILITY_SECONDS,
    );
    await client.send(
      new ChangeMessageVisibilityCommand({
        QueueUrl: settings.queueUrl,
        ReceiptHandle: message.ReceiptHandle,
        VisibilityTimeout: delay,
      }),
    );
    return;
  }

  // Give up on this message so one bad resume can't block the queue. If the
  // dead-letter send throws, the message is not deleted and reappears later.
  await sendToDeadLetter(deps, message, failure);
  await remove();
  console.error(`[indexer] moved message to the dead-letter queue`);
}

export interface Worker {
  /** Stops polling and waits for the message being processed, if any. */
  stop: () => Promise<void>;
}

export function startWorker(deps: WorkerDeps): Worker {
  const { client, settings } = deps;
  const abort = new AbortController();

  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      abort.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });

  const loop = (async () => {
    while (!abort.signal.aborted) {
      let messages: Message[];
      try {
        const result = await client.send(
          new ReceiveMessageCommand({
            QueueUrl: settings.queueUrl,
            // One at a time: indexing is heavy, and more tasks scale it better.
            MaxNumberOfMessages: 1,
            WaitTimeSeconds: settings.waitSeconds,
            MessageSystemAttributeNames: ["ApproximateReceiveCount"],
          }),
          { abortSignal: abort.signal },
        );
        messages = result.Messages ?? [];
      } catch (error) {
        if (abort.signal.aborted) break;
        console.error(`[indexer] receive failed: ${errorText(error)}`);
        await pause(RECEIVE_ERROR_PAUSE_MS);
        continue;
      }

      for (const message of messages) {
        try {
          await handleMessage(deps, message);
        } catch (error) {
          console.error(
            `[indexer] could not update the queue for message ${message.MessageId}: ${errorText(error)}`,
          );
        }
      }
    }
  })();

  return {
    stop: async () => {
      abort.abort();
      await loop;
    },
  };
}

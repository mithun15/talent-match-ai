import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  type Message,
} from "@aws-sdk/client-sqs";
import { NonRetryableError } from "./errors";
import type { ResumeUploadedEvent } from "./event";
import {
  handleMessage,
  startWorker,
  type WorkerDeps,
  type WorkerSettings,
} from "./sqs-worker";

const settings: WorkerSettings = {
  queueUrl: "http://queue/main",
  dlqUrl: "http://queue/dlq",
  maxAttempts: 3,
  waitSeconds: 20,
  retryBackoffSeconds: 30,
};

const validBody = JSON.stringify({
  eventId: "e1",
  type: "resume.uploaded",
  version: 1,
  occurredAt: "2026-01-01T00:00:00Z",
  resume: {
    id: "r1",
    bucket: "b",
    key: "resumes/r1.pdf",
    originalName: "cv.pdf",
    mimeType: "application/pdf",
    size: 10,
  },
});

function message(body: string | undefined, receiveCount = 1): Message {
  return {
    MessageId: "m1",
    ReceiptHandle: "handle-1",
    Body: body,
    Attributes: { ApproximateReceiveCount: String(receiveCount) },
  };
}

/** Records every command sent. `failOn` makes matching commands throw. */
function fakeClient(options: {
  onReceive?: (signal?: AbortSignal) => Promise<{ Messages?: Message[] }>;
  failOn?: unknown;
} = {}) {
  const sent: object[] = [];
  const client = {
    async send(command: object, opts?: { abortSignal?: AbortSignal }) {
      sent.push(command);
      if (command instanceof ReceiveMessageCommand) {
        return options.onReceive ? options.onReceive(opts?.abortSignal) : {};
      }
      if (
        options.failOn &&
        command instanceof (options.failOn as new (...a: never[]) => object)
      ) {
        throw new Error("queue unavailable");
      }
      return {};
    },
  };
  const of = <T extends object>(type: new (...a: never[]) => T) =>
    sent.filter((c): c is T => c instanceof type);
  return { client: client as unknown as WorkerDeps["client"], sent, of };
}

const succeeds = async () => ({ chunks: 4 });
const failsWith = (error: Error) => async (): Promise<{ chunks: number }> => {
  throw error;
};

// Silence the worker's console output while tests run.
function quiet<T>(fn: () => Promise<T>): Promise<T> {
  const { log, error } = console;
  console.log = console.error = () => {};
  return fn().finally(() => {
    console.log = log;
    console.error = error;
  });
}

describe("handleMessage", () => {
  it("deletes the message after indexing it", async () => {
    const fake = fakeClient();
    await quiet(() =>
      handleMessage({ client: fake.client, settings, index: succeeds }, message(validBody)),
    );

    const deletes = fake.of(DeleteMessageCommand);
    assert.equal(deletes.length, 1);
    assert.equal(deletes[0].input.QueueUrl, settings.queueUrl);
    assert.equal(deletes[0].input.ReceiptHandle, "handle-1");
    assert.equal(fake.of(SendMessageCommand).length, 0);
  });

  it("sends a malformed message to the DLQ with the error, then deletes it", async () => {
    const fake = fakeClient();
    let indexed = false;
    await quiet(() =>
      handleMessage(
        {
          client: fake.client,
          settings,
          index: async () => ((indexed = true), { chunks: 0 }),
        },
        message("not json"),
      ),
    );

    assert.equal(indexed, false);
    const [dlq] = fake.of(SendMessageCommand);
    assert.equal(dlq.input.QueueUrl, settings.dlqUrl);
    assert.equal(dlq.input.MessageBody, "not json");
    assert.match(
      dlq.input.MessageAttributes!["x-error"].StringValue!,
      /not valid JSON/,
    );
    assert.equal(fake.of(DeleteMessageCommand).length, 1);
  });

  it("treats an empty body as non-retryable", async () => {
    const fake = fakeClient();
    await quiet(() =>
      handleMessage({ client: fake.client, settings, index: succeeds }, message(undefined)),
    );
    assert.equal(fake.of(SendMessageCommand).length, 1);
    assert.equal(fake.of(DeleteMessageCommand).length, 1);
  });

  it("does not retry a NonRetryableError from indexing", async () => {
    const fake = fakeClient();
    await quiet(() =>
      handleMessage(
        { client: fake.client, settings, index: failsWith(new NonRetryableError("no text")) },
        message(validBody, 1),
      ),
    );
    assert.equal(fake.of(ChangeMessageVisibilityCommand).length, 0);
    assert.equal(fake.of(SendMessageCommand).length, 1);
    assert.equal(fake.of(DeleteMessageCommand).length, 1);
  });

  it("backs off and keeps the message after a retryable failure", async () => {
    const fake = fakeClient();
    await quiet(() =>
      handleMessage(
        { client: fake.client, settings, index: failsWith(new Error("timeout")) },
        message(validBody, 1),
      ),
    );

    const [change] = fake.of(ChangeMessageVisibilityCommand);
    assert.equal(change.input.VisibilityTimeout, 30);
    assert.equal(fake.of(DeleteMessageCommand).length, 0);
    assert.equal(fake.of(SendMessageCommand).length, 0);
  });

  it("doubles the delay on each later attempt", async () => {
    const fake = fakeClient();
    await quiet(() =>
      handleMessage(
        { client: fake.client, settings, index: failsWith(new Error("timeout")) },
        message(validBody, 2),
      ),
    );
    assert.equal(fake.of(ChangeMessageVisibilityCommand)[0].input.VisibilityTimeout, 60);
  });

  it("moves the message to the DLQ once attempts are used up", async () => {
    const fake = fakeClient();
    await quiet(() =>
      handleMessage(
        { client: fake.client, settings, index: failsWith(new Error("still failing")) },
        message(validBody, 3),
      ),
    );

    const [dlq] = fake.of(SendMessageCommand);
    assert.equal(dlq.input.MessageBody, validBody);
    assert.match(dlq.input.MessageAttributes!["x-error"].StringValue!, /still failing/);
    assert.equal(fake.of(ChangeMessageVisibilityCommand).length, 0);
    assert.equal(fake.of(DeleteMessageCommand).length, 1);
  });

  it("keeps the message if the DLQ send fails, so nothing is lost", async () => {
    const fake = fakeClient({ failOn: SendMessageCommand });
    await assert.rejects(
      quiet(() =>
        handleMessage(
          { client: fake.client, settings, index: failsWith(new NonRetryableError("bad")) },
          message(validBody),
        ),
      ),
      /queue unavailable/,
    );
    assert.equal(fake.of(DeleteMessageCommand).length, 0);
  });

  it("does not treat a failed delete as an indexing failure", async () => {
    const fake = fakeClient({ failOn: DeleteMessageCommand });
    await assert.rejects(
      quiet(() =>
        handleMessage({ client: fake.client, settings, index: succeeds }, message(validBody)),
      ),
      /queue unavailable/,
    );
    // The resume was indexed, so it must not be sent to the DLQ.
    assert.equal(fake.of(SendMessageCommand).length, 0);
  });
});

describe("startWorker", () => {
  it("processes a received message and stops cleanly on stop()", async () => {
    let calls = 0;
    const fake = fakeClient({
      onReceive: (signal) => {
        calls++;
        if (calls === 1) return Promise.resolve({ Messages: [message(validBody)] });
        // Later polls wait like a real long poll, and end when aborted.
        return new Promise((_, reject) =>
          signal?.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          ),
        );
      },
    });

    const indexed: string[] = [];
    const worker = startWorker({
      client: fake.client,
      settings,
      index: async (event: ResumeUploadedEvent) => {
        indexed.push(event.resume.id);
        return { chunks: 1 };
      },
    });

    await quiet(async () => {
      while (fake.of(DeleteMessageCommand).length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await worker.stop();
    });

    assert.deepEqual(indexed, ["r1"]);
    const receive = fake.of(ReceiveMessageCommand)[0];
    assert.equal(receive.input.MaxNumberOfMessages, 1);
    assert.equal(receive.input.WaitTimeSeconds, 20);
  });

  it("waits for the message being processed before stop() resolves", async () => {
    let finishIndexing!: () => void;
    const indexing = new Promise<void>((resolve) => (finishIndexing = resolve));
    let calls = 0;
    const fake = fakeClient({
      onReceive: (signal) => {
        calls++;
        if (calls === 1) return Promise.resolve({ Messages: [message(validBody)] });
        return new Promise((_, reject) =>
          signal?.addEventListener("abort", () => reject(new Error("aborted"))),
        );
      },
    });
    const worker = startWorker({
      client: fake.client,
      settings,
      index: async () => {
        await indexing;
        return { chunks: 1 };
      },
    });

    await quiet(async () => {
      while (calls === 0) await new Promise((resolve) => setTimeout(resolve, 5));
      let stopped = false;
      const stopping = worker.stop().then(() => (stopped = true));
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(stopped, false, "stop() returned while a message was in flight");
      finishIndexing();
      await stopping;
    });
    assert.equal(fake.of(DeleteMessageCommand).length, 1);
  });
});

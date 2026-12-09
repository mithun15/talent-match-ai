import { SQSClient } from "@aws-sdk/client-sqs";
import { config } from "./config";
import { processResumeUploaded } from "./pipeline";
import { startWorker } from "./sqs-worker";

export async function startConsumer(): Promise<() => Promise<void>> {
  // Region and credentials come from the AWS default chain (the task role on
  // ECS). The SDK connects to the host in SQS_QUEUE_URL, so a local ElasticMQ
  // queue URL works too; set AWS_ENDPOINT_URL_SQS to that same host to avoid a
  // warning about the mismatch.
  const client = new SQSClient({ region: config.aws.region });

  const worker = startWorker({
    client,
    index: processResumeUploaded,
    settings: {
      queueUrl: config.queue.url!,
      dlqUrl: config.queue.dlqUrl!,
      maxAttempts: config.queue.maxAttempts,
      waitSeconds: config.queue.waitSeconds,
      retryBackoffSeconds: config.queue.retryBackoffSeconds,
    },
  });

  console.log(`[indexer] consuming ${config.queue.url}`);

  return async () => {
    await worker.stop();
    client.destroy();
  };
}

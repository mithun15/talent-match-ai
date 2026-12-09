import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";
import { Injectable, OnModuleDestroy } from "@nestjs/common";

/** Puts messages on the resume-uploaded SQS queue. */
@Injectable()
export class SqsProducerService implements OnModuleDestroy {
  // Region and credentials come from the AWS default chain (an IAM role on ECS).
  // The SDK connects to the host in SQS_QUEUE_URL, so a local ElasticMQ queue
  // URL works too; set AWS_ENDPOINT_URL_SQS to that same host to avoid a
  // warning about the mismatch.
  private readonly client = new SQSClient({ region: process.env.AWS_REGION });
  private readonly queueUrl = process.env.SQS_QUEUE_URL;

  /** Sends one JSON message. Throws if the queue can't be reached. */
  async publish(message: unknown): Promise<void> {
    if (!this.queueUrl) {
      throw new Error("SQS_QUEUE_URL is not configured.");
    }
    await this.client.send(
      new SendMessageCommand({
        QueueUrl: this.queueUrl,
        MessageBody: JSON.stringify(message),
      }),
    );
  }

  onModuleDestroy(): void {
    this.client.destroy();
  }
}

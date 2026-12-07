import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import { KafkaProducerService } from "../kafka/kafka-producer.service";

export const RESUME_UPLOADED_TOPIC =
  process.env.KAFKA_RESUME_UPLOADED_TOPIC ?? "resume.uploaded";

/** Payload consumed by the LangChain indexing service. Keep it backwards compatible. */
export interface ResumeUploadedEvent {
  eventId: string;
  type: "resume.uploaded";
  version: 1;
  occurredAt: string;
  resume: {
    id: string;
    bucket: string;
    key: string;
    originalName: string;
    mimeType: string;
    size: number;
  };
}

export interface UploadedResume {
  id: string;
  originalName: string;
  storedName: string;
  mimeType: string;
  size: number;
  bucket: string;
  key: string;
  location: string;
  /** The resume.uploaded event is on Kafka; indexing happens asynchronously. */
  indexing: "queued";
}

@Injectable()
export class ResumeService {
  private readonly logger = new Logger(ResumeService.name);
  private readonly bucket = process.env.AWS_S3_BUCKET;
  private readonly prefix = (process.env.AWS_S3_RESUME_PREFIX ?? "resumes")
    .replace(/^\/+|\/+$/g, "");

  // Credentials come from the AWS default provider chain (AWS_ACCESS_KEY_ID /
  // AWS_SECRET_ACCESS_KEY env vars, shared profile, or an IAM role).
  private readonly s3 = new S3Client({ region: process.env.AWS_REGION });

  constructor(private readonly kafka: KafkaProducerService) {}

  async save(file: Express.Multer.File): Promise<UploadedResume> {
    if (!file.buffer) {
      throw new BadRequestException("Resume upload failed.");
    }
    if (!this.bucket) {
      throw new InternalServerErrorException(
        "AWS_S3_BUCKET is not configured.",
      );
    }

    const extension = extname(file.originalname).toLowerCase();
    const id = randomUUID();
    const storedName = `${id}${extension}`;
    const key = this.prefix ? `${this.prefix}/${storedName}` : storedName;

    try {
      await this.s3.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: file.buffer,
          ContentType: file.mimetype,
          ServerSideEncryption: "AES256",
          Metadata: { "original-name": encodeURIComponent(file.originalname) },
        }),
      );
    } catch (error) {
      this.logger.error(
        `S3 upload failed for s3://${this.bucket}/${key}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new BadGatewayException("Failed to store resume.");
    }

    await this.publishUploaded({
      eventId: randomUUID(),
      type: "resume.uploaded",
      version: 1,
      occurredAt: new Date().toISOString(),
      resume: {
        id,
        bucket: this.bucket,
        key,
        originalName: file.originalname,
        mimeType: file.mimetype,
        size: file.size,
      },
    });

    return {
      id,
      originalName: file.originalname,
      storedName,
      mimeType: file.mimetype,
      size: file.size,
      bucket: this.bucket,
      key,
      location: `s3://${this.bucket}/${key}`,
      indexing: "queued",
    };
  }

  // If the event can't be published the request fails: without it the resume would
  // sit in S3 and never be indexed. The object is left in place; a retry uploads a new copy.
  private async publishUploaded(event: ResumeUploadedEvent): Promise<void> {
    try {
      await this.kafka.publish(RESUME_UPLOADED_TOPIC, event.resume.id, event);
    } catch (error) {
      this.logger.error(
        `Failed to publish ${event.type} for s3://${event.resume.bucket}/${event.resume.key}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new BadGatewayException(
        "Resume was stored but could not be queued for indexing.",
      );
    }
  }
}

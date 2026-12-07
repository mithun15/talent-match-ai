import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { Kafka, logLevel, Partitioners, Producer } from "kafkajs";

@Injectable()
export class KafkaProducerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(KafkaProducerService.name);
  private readonly producer: Producer;
  private connected = false;

  constructor() {
    const brokers = (process.env.KAFKA_BROKERS ?? "localhost:9092")
      .split(",")
      .map((broker) => broker.trim())
      .filter(Boolean);

    const kafka = new Kafka({
      clientId: process.env.KAFKA_CLIENT_ID ?? "talent-match-nest-backend",
      brokers,
      logLevel: logLevel.WARN,
    });

    this.producer = kafka.producer({
      allowAutoTopicCreation: false,
      createPartitioner: Partitioners.DefaultPartitioner,
    });
  }

  async onModuleInit(): Promise<void> {
    // Don't crash the API if Kafka is down at boot; publish() retries the connection.
    try {
      await this.ensureConnected();
    } catch (error) {
      this.logger.warn(`Kafka not reachable at startup: ${String(error)}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.connected) {
      await this.producer.disconnect();
      this.connected = false;
    }
  }

  /** Publishes one JSON message. The key keeps events for one entity on one partition. */
  async publish(topic: string, key: string, value: unknown): Promise<void> {
    await this.ensureConnected();
    await this.producer.send({
      topic,
      acks: -1,
      messages: [{ key, value: JSON.stringify(value) }],
    });
  }

  private async ensureConnected(): Promise<void> {
    if (this.connected) return;
    await this.producer.connect();
    this.connected = true;
  }
}

import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { config } from "./config";
import { NonRetryableError } from "./errors";

const s3 = new S3Client({ region: config.aws.region });

export async function downloadObject(
  bucket: string,
  key: string,
): Promise<Buffer> {
  try {
    const response = await s3.send(
      new GetObjectCommand({ Bucket: bucket, Key: key }),
    );
    if (!response.Body) {
      throw new NonRetryableError(`s3://${bucket}/${key} has no body.`);
    }
    return Buffer.from(await response.Body.transformToByteArray());
  } catch (error) {
    if (error instanceof NonRetryableError) throw error;
    if (error instanceof Error && error.name === "NoSuchKey") {
      throw new NonRetryableError(`s3://${bucket}/${key} does not exist.`);
    }
    throw error; // credentials, throttling, network: worth retrying
  }
}

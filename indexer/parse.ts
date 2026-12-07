import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";
import { NonRetryableError } from "./errors";

const PDF = "application/pdf";
const DOCX =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export async function parseResume(
  file: Buffer,
  mimeType: string,
): Promise<string> {
  let text: string;

  if (mimeType === PDF) {
    const parser = new PDFParse({ data: new Uint8Array(file) });
    try {
      text = (await parser.getText()).text;
    } catch (error) {
      throw new NonRetryableError(`Could not read PDF: ${String(error)}`);
    } finally {
      await parser.destroy();
    }
  } else if (mimeType === DOCX) {
    try {
      text = (await mammoth.extractRawText({ buffer: file })).value;
    } catch (error) {
      throw new NonRetryableError(`Could not read DOCX: ${String(error)}`);
    }
  } else {
    // Legacy .doc (application/msword) is accepted by the upload API but not parseable here.
    throw new NonRetryableError(`Unsupported resume type: ${mimeType}`);
  }

  const cleaned = text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!cleaned) {
    throw new NonRetryableError(
      "No extractable text (scanned/image-only resume?).",
    );
  }
  return cleaned;
}

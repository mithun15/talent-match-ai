import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";
import type { ParsedPage } from "./chunking";
import { NonRetryableError } from "./errors";

const PDF = "application/pdf";
const DOCX =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const clean = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** The resume's text, page by page where the format has pages. */
export async function parseResume(
  file: Buffer,
  mimeType: string,
): Promise<ParsedPage[]> {
  let pages: ParsedPage[];

  if (mimeType === PDF) {
    const parser = new PDFParse({ data: new Uint8Array(file) });
    try {
      // Per page: the combined text would include "-- 1 of 2 --" markers.
      pages = (await parser.getText()).pages.map((page) => ({
        pageNumber: page.num,
        text: page.text,
      }));
    } catch (error) {
      throw new NonRetryableError(`Could not read PDF: ${String(error)}`);
    } finally {
      await parser.destroy();
    }
  } else if (mimeType === DOCX) {
    try {
      const { value } = await mammoth.extractRawText({ buffer: file });
      pages = [{ pageNumber: null, text: value }];
    } catch (error) {
      throw new NonRetryableError(`Could not read DOCX: ${String(error)}`);
    }
  } else {
    // Legacy .doc (application/msword) is accepted by the upload API but not parseable here.
    throw new NonRetryableError(`Unsupported resume type: ${mimeType}`);
  }

  const cleaned = pages
    .map((page) => ({ ...page, text: clean(page.text) }))
    .filter((page) => page.text);

  if (!cleaned.length) {
    throw new NonRetryableError(
      "No extractable text (scanned/image-only resume?).",
    );
  }
  return cleaned;
}

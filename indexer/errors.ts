/** A failure that retrying cannot fix (bad file, unsupported type, empty text, bad event). */
export class NonRetryableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NonRetryableError";
  }
}

export type ErrorCode =
  | "NOT_CONNECTED"
  | "TIMEOUT"
  | "NOT_FOUND"
  | "INVALID_PATH"
  | "INVALID_ARGUMENT"
  | "BRIDGE_ERROR"
  | "MOCK_UNSUPPORTED"
  | "UNAUTHORIZED"
  | "INTERNAL";

export class SpearmintError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "SpearmintError";
    this.code = code;
  }

  toJSON(): { code: ErrorCode; message: string } {
    return { code: this.code, message: this.message };
  }
}

export function toSpearmintError(err: unknown): SpearmintError {
  if (err instanceof SpearmintError) {
    return err;
  }
  if (err instanceof Error) {
    return new SpearmintError("INTERNAL", err.message);
  }
  return new SpearmintError("INTERNAL", String(err));
}

import { ConflictError, NotFoundError, ValidationError } from "../store";

export type ErrorCode = "VALIDATION" | "AUTHENTICATION" | "RATE_LIMIT" | "CONFLICT" | "NOT_FOUND" | "INTERNAL";

export class HttpError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly issues?: string[];
  readonly headers?: Record<string, string>;

  constructor(status: number, code: ErrorCode, message: string, options: { issues?: string[]; headers?: Record<string, string> } = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.issues = options.issues;
    this.headers = options.headers;
  }
}

function zodIssues(error: unknown): string[] | undefined {
  if (!error || typeof error !== "object" || !("issues" in error) || !Array.isArray((error as { issues: unknown }).issues)) return undefined;
  const issues = (error as { issues: Array<{ path?: PropertyKey[]; message?: string }> }).issues;
  return issues.map((issue) => `${issue.path?.join(".") || "数据"}: ${issue.message || "格式错误"}`);
}

export function toHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof ConflictError) return new HttpError(409, "CONFLICT", error.message);
  if (error instanceof NotFoundError) return new HttpError(404, "NOT_FOUND", error.message);
  if (error instanceof ValidationError) return new HttpError(400, "VALIDATION", error.message);
  const issues = zodIssues(error);
  if (issues) return new HttpError(400, "VALIDATION", "请求数据未通过校验", { issues });
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  const message = error instanceof Error ? error.message : "服务器内部错误";
  if (code === "AUTHENTICATION") return new HttpError(401, "AUTHENTICATION", message);
  if (code === "RATE_LIMIT") return new HttpError(429, "RATE_LIMIT", message);
  if (code === "VALIDATION") return new HttpError(400, "VALIDATION", message);
  if (code === "CONFLICT") return new HttpError(409, "CONFLICT", message);
  if (code === "NOT_FOUND") return new HttpError(404, "NOT_FOUND", message);
  return new HttpError(500, "INTERNAL", "服务器内部错误");
}

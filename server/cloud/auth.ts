import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { HttpError } from "./errors";
import type { ServerConfig } from "./config";

export function digestToken(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}

export function tokenMatches(provided: string, expected: string): boolean {
  return timingSafeEqual(digestToken(provided), digestToken(expected));
}

export function bearerToken(request: IncomingMessage): string | null {
  const header = request.headers.authorization;
  if (typeof header !== "string") return null;
  const match = header.match(/^Bearer ([^\s]+)$/i);
  return match ? match[1] : null;
}

export function isLoopback(request: IncomingMessage): boolean {
  const address = request.socket.remoteAddress || "";
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

export function clientAddress(request: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = request.headers["x-forwarded-for"];
    const value = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    const first = value?.split(",")[0]?.trim();
    if (first) return first;
  }
  return request.socket.remoteAddress || "unknown";
}

export function assertHttps(request: IncomingMessage, config: ServerConfig): void {
  if (config.trustProxy) {
    const forwarded = request.headers["x-forwarded-proto"];
    const proto = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim().toLowerCase();
    if (proto === "https") return;
    throw new HttpError(400, "VALIDATION", "必须通过 HTTPS 访问 Dayflow API");
  }
  if ((request.socket as { encrypted?: boolean }).encrypted) return;
  if (config.allowHttpForLoopback && isLoopback(request)) return;
  throw new HttpError(400, "VALIDATION", "必须通过 HTTPS 访问 Dayflow API");
}

import { readFile } from "node:fs/promises";
import path from "node:path";
import { ValidationError } from "../store";

const MIB = 1024 * 1024;

export type ServerConfig = {
  host: string;
  port: number;
  dataDir: string;
  databasePath: string;
  backupDir: string;
  token: string;
  maxBodyBytes: number;
  trustProxy: boolean;
  allowHttpForLoopback: boolean;
  sseHeartbeatMs: number;
  authFailureLimit: number;
  authFailureWindowMs: number;
  serverVersion: string;
  corsOrigins: string[];
};

function parseInteger(value: string | undefined, fallback: number, name: string, minimum: number, maximum: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new ValidationError(`${name} 必须是 ${minimum} 到 ${maximum} 之间的整数`);
  }
  return parsed;
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function readToken(env: Record<string, string | undefined>): Promise<string> {
  const file = env.DAYFLOW_API_TOKEN_FILE?.trim();
  let value = "";
  if (file) {
    try {
      value = await readFile(path.resolve(file), "utf8");
    } catch (error) {
      throw new ValidationError(`无法读取 DAYFLOW_API_TOKEN_FILE：${error instanceof Error ? error.message : String(error)}`);
    }
  } else {
    value = env.DAYFLOW_API_TOKEN ?? "";
  }
  const token = value.trim();
  if (token.length < 32) throw new ValidationError("DAYFLOW_API_TOKEN 至少需要 32 个字符");
  if (/[\s\u0000-\u001f\u007f]/.test(token)) throw new ValidationError("DAYFLOW_API_TOKEN 不能包含空白或控制字符");
  return token;
}

export async function loadServerConfig(env: Record<string, string | undefined> = process.env): Promise<ServerConfig> {
  const dataDir = path.resolve(env.DAYFLOW_DATA_DIR?.trim() || path.join(process.cwd(), "server-data"));
  const databasePath = path.resolve(env.DAYFLOW_DATABASE_PATH?.trim() || path.join(dataDir, "dayflow.sqlite3"));
  const backupDir = path.resolve(env.DAYFLOW_BACKUP_DIR?.trim() || path.join(process.cwd(), "server-backups"));
  if (isInside(dataDir, backupDir)) throw new ValidationError("完整备份目录不能位于运行时数据目录内部");
  return {
    host: env.DAYFLOW_LISTEN_HOST?.trim() || "127.0.0.1",
    port: parseInteger(env.DAYFLOW_LISTEN_PORT, 8787, "DAYFLOW_LISTEN_PORT", 1, 65535),
    dataDir,
    databasePath,
    backupDir,
    token: await readToken(env),
    maxBodyBytes: parseInteger(env.DAYFLOW_MAX_BODY_BYTES, 96 * MIB, "DAYFLOW_MAX_BODY_BYTES", 1 * MIB, 512 * MIB),
    trustProxy: env.DAYFLOW_TRUST_PROXY === "1" || env.DAYFLOW_TRUST_PROXY === "true",
    allowHttpForLoopback: env.DAYFLOW_ALLOW_HTTP_LOOPBACK !== "0",
    sseHeartbeatMs: parseInteger(env.DAYFLOW_SSE_HEARTBEAT_MS, 15_000, "DAYFLOW_SSE_HEARTBEAT_MS", 1_000, 120_000),
    authFailureLimit: parseInteger(env.DAYFLOW_AUTH_FAILURE_LIMIT, 10, "DAYFLOW_AUTH_FAILURE_LIMIT", 1, 1_000),
    authFailureWindowMs: parseInteger(env.DAYFLOW_AUTH_FAILURE_WINDOW_MS, 15 * 60_000, "DAYFLOW_AUTH_FAILURE_WINDOW_MS", 1_000, 24 * 60 * 60_000),
    serverVersion: env.DAYFLOW_SERVER_VERSION?.trim() || "dev",
    corsOrigins: (env.DAYFLOW_CORS_ORIGINS?.trim() || "https://localhost,capacitor://localhost,http://localhost:5173")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
  };
}

import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { defaultCloudEndpoint, legacyCloudEndpoint } from "../shared/ipc";
import { normalizeCloudEndpoint, validateCloudToken } from "./cloud-client";
import type { CloudConfigSnapshot, CloudConfigStore } from "./data-backend";

export type SecureStorageLike = {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
};

type StoredCloudConfig = {
  version?: unknown;
  endpoint?: unknown;
  token?: { scheme?: unknown; data?: unknown };
};

export function createCloudConfigStore(options: { userDataRoot: string; safeStorage: SecureStorageLike }): CloudConfigStore & { filename: string } {
  const filename = path.join(options.userDataRoot, "cloud.json");

  async function read(): Promise<CloudConfigSnapshot> {
    let raw: StoredCloudConfig;
    try {
      raw = JSON.parse(await readFile(filename, "utf8")) as StoredCloudConfig;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { configured: false };
      return { configured: false, error: "云端配置无法读取，请重新配置" };
    }
    const endpointValue = typeof raw.endpoint === "string" ? raw.endpoint : "";
    const data = raw.token && typeof raw.token === "object" && typeof raw.token.data === "string" ? raw.token.data : "";
    if (!endpointValue || !data) return { configured: false, error: "云端配置不完整，请重新配置" };
    let endpoint: string;
    try {
      const normalized = normalizeCloudEndpoint(endpointValue);
      endpoint = normalized === legacyCloudEndpoint ? defaultCloudEndpoint : normalized;
    } catch (error) {
      return { configured: false, error: error instanceof Error ? error.message : "云端地址无效" };
    }
    if (!options.safeStorage.isEncryptionAvailable()) {
      return { configured: false, error: "系统凭据加密不可用，无法读取云端令牌" };
    }
    try {
      const token = options.safeStorage.decryptString(Buffer.from(data, "base64"));
      if (!token) throw new Error("empty token");
      return { configured: true, endpoint, token };
    } catch {
      return { configured: false, error: "云端令牌无法解密，请重新配置" };
    }
  }

  async function write(input: { endpoint: string; token: string }): Promise<void> {
    const endpoint = normalizeCloudEndpoint(input.endpoint);
    const token = validateCloudToken(input.token);
    if (!options.safeStorage.isEncryptionAvailable()) {
      throw new Error("系统凭据加密不可用，无法保存访问令牌");
    }
    const payload = {
      version: 1,
      endpoint,
      token: {
        scheme: "safeStorage-v1",
        data: options.safeStorage.encryptString(token).toString("base64"),
      },
      updatedAt: new Date().toISOString(),
    };
    await mkdir(path.dirname(filename), { recursive: true });
    const temporary = `${filename}.${process.pid}.${Date.now()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      await rename(temporary, filename);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async function clear(): Promise<void> {
    await rm(filename, { force: true });
  }

  return { filename, read, write, clear };
}

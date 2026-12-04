import { createCloudBackend, normalizeCloudEndpoint, validateCloudToken, type CloudBackend } from "@/server/cloud-client";

export type MobileSession = {
  endpoint: string;
  token: string;
  backend: CloudBackend;
};

export function createMobileSession(endpoint: string, token: string): MobileSession {
  const normalizedEndpoint = normalizeCloudEndpoint(endpoint);
  const validatedToken = validateCloudToken(token);
  return {
    endpoint: normalizedEndpoint,
    token: validatedToken,
    backend: createCloudBackend({ endpoint: normalizedEndpoint, token: validatedToken }),
  };
}

export async function fetchMobileMedia(endpoint: string, token: string, kind: string, filename: string, thumbnail: boolean): Promise<string> {
  const query = thumbnail ? "?thumbnail=1" : "";
  const url = `${normalizeCloudEndpoint(endpoint)}/api/v1/media/${kind}/${encodeURIComponent(filename)}${query}`;
  const response = await fetch(url, { headers: { Authorization: `Bearer ${validateCloudToken(token)}` } });
  if (!response.ok) throw new Error(`图片加载失败（HTTP ${response.status}）`);
  return URL.createObjectURL(await response.blob());
}

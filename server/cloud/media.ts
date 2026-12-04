import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError } from "./errors";

export type AssetKind = "achievement" | "photo" | "cover";
export type AssetResponse = { content: Buffer; contentType: string; cacheControl: string };
export type AssetReader = (kind: AssetKind, filename: string, thumbnail: boolean) => Promise<AssetResponse>;

const kinds = new Set<AssetKind>(["achievement", "photo", "cover"]);
const thumbnailPreviews = new Set(["1", "thumbnail", "grid-v2", "crop-v1", "crop-v2", "crop-v3", "crop-v4"]);

export async function serveMedia(
  request: IncomingMessage,
  response: ServerResponse,
  readAsset: AssetReader,
  kindValue: string,
  filenameValue: string,
  searchParams: URLSearchParams,
): Promise<void> {
  if (!kinds.has(kindValue as AssetKind)) throw new HttpError(404, "NOT_FOUND", "未找到图片");
  let filename: string;
  try {
    filename = decodeURIComponent(filenameValue);
  } catch {
    throw new HttpError(404, "NOT_FOUND", "未找到图片");
  }
  if (!filename || filename === "." || filename === ".." || filename.includes("/") || filename.includes("\\") || filename.includes("\0")) {
    throw new HttpError(404, "NOT_FOUND", "未找到图片");
  }
  const thumbnail = searchParams.get("thumbnail") === "1" || thumbnailPreviews.has(searchParams.get("preview") || "");
  const asset = await readAsset(kindValue as AssetKind, filename, thumbnail);
  response.writeHead(200, {
    "Content-Type": asset.contentType,
    "Content-Length": asset.content.length,
    "Cache-Control": asset.cacheControl,
    "X-Content-Type-Options": "nosniff",
  });
  response.end(request.method === "HEAD" ? undefined : asset.content);
}

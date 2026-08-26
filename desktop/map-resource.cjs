/* eslint-disable @typescript-eslint/no-require-imports -- Electron helper is CommonJS */
const path = require("node:path");

const allowedMapResource = /^(?:basemap\/east-asia\.pmtiles|fonts\/(?:Noto Sans Regular|Noto Sans Medium|Noto Sans Italic|Noto Sans Devanagari Regular v1)\/\d+-\d+\.pbf|sprites\/v4\/(?:light|dark)(?:@2x)?\.(?:json|png))$/;

function resolveMapResource(mapRoot, requestUrl) {
  const url = new URL(requestUrl);
  if (url.protocol !== "dayflow-map:") return null;
  const relative = `${url.hostname}${decodeURIComponent(url.pathname)}`.replaceAll("\\", "/").replace(/^\/+/, "");
  if (!allowedMapResource.test(relative)) return null;
  const root = path.resolve(mapRoot);
  const target = path.resolve(root, ...relative.split("/"));
  return target.startsWith(`${root}${path.sep}`) ? target : null;
}

function parseByteRange(value, size) {
  if (!Number.isSafeInteger(size) || size <= 0) return null;
  if (!value) return { start: 0, end: size - 1, partial: false };
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim());
  if (!match || (!match[1] && !match[2])) return null;
  let start;
  let end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) return null;
  return { start, end: Math.min(end, size - 1), partial: true };
}

function mapContentType(filename) {
  if (filename.endsWith(".pmtiles")) return "application/octet-stream";
  if (filename.endsWith(".pbf")) return "application/x-protobuf";
  if (filename.endsWith(".json")) return "application/json; charset=utf-8";
  if (filename.endsWith(".png")) return "image/png";
  return "application/octet-stream";
}

module.exports = { mapContentType, parseByteRange, resolveMapResource };

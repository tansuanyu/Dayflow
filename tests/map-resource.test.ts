import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const mapResource = require("../desktop/map-resource.cjs") as {
  mapContentType(filename: string): string;
  parseByteRange(value: string | null, size: number): { start: number; end: number; partial: boolean } | null;
  resolveMapResource(root: string, url: string): string | null;
};

test("离线地图资源协议只允许固定底图、字体和精灵路径", () => {
  const root = path.resolve("resources/map");
  assert.equal(mapResource.resolveMapResource(root, "dayflow-map://basemap/east-asia.pmtiles"), path.join(root, "basemap", "east-asia.pmtiles"));
  assert.equal(mapResource.resolveMapResource(root, "dayflow-map://fonts/Noto%20Sans%20Regular/0-255.pbf"), path.join(root, "fonts", "Noto Sans Regular", "0-255.pbf"));
  assert.equal(mapResource.resolveMapResource(root, "dayflow-map://sprites/v4/light@2x.png"), path.join(root, "sprites", "v4", "light@2x.png"));
  assert.equal(mapResource.resolveMapResource(root, "dayflow-map://basemap/../secret.txt"), null);
  assert.equal(mapResource.resolveMapResource(root, "dayflow-map://fonts/Unknown/0-255.pbf"), null);
});

test("离线地图 Range 请求校验边界并支持后缀范围", () => {
  assert.deepEqual(mapResource.parseByteRange(null, 100), { start: 0, end: 99, partial: false });
  assert.deepEqual(mapResource.parseByteRange("bytes=10-19", 100), { start: 10, end: 19, partial: true });
  assert.deepEqual(mapResource.parseByteRange("bytes=-10", 100), { start: 90, end: 99, partial: true });
  assert.equal(mapResource.parseByteRange("bytes=100-101", 100), null);
  assert.equal(mapResource.parseByteRange("bytes=0-1,5-6", 100), null);
  assert.equal(mapResource.mapContentType("light.png"), "image/png");
});

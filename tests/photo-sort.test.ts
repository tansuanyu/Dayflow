import assert from "node:assert/strict";
import test from "node:test";
import type { Photo } from "../shared/model";
import { photosByCapturedAt } from "../shared/photo-sort";

function photo(id: string, name: string, capturedAt: string | null): Photo {
  return {
    id,
    name,
    category: "测试",
    assetPath: `uploads/photos/${id}.jpg`,
    sha256: id.padEnd(64, "0").slice(0, 64),
    mimeType: "image/jpeg",
    byteSize: 1,
    width: 1,
    height: 1,
    capturedAt,
    location: "",
    latitude: null,
    longitude: null,
    metadataSource: "none",
    createdAt: "2026-08-26T00:00:00.000Z",
    updatedAt: "2026-08-26T00:00:00.000Z",
  };
}

test("图片总览可切换拍摄时间正倒序且无时间图片始终在末尾", () => {
  const source = [
    photo("photo_5", "无时间10", null),
    photo("photo_3", "同刻乙", "2026-08-20T10:00:00.000Z"),
    photo("photo_1", "较早", "2026-08-19T10:00:00.000Z"),
    photo("photo_4", "无时间2", null),
    photo("photo_2", "同刻甲", "2026-08-20T10:00:00.000Z"),
  ];

  assert.deepEqual(photosByCapturedAt(source).map((item) => item.id), ["photo_1", "photo_2", "photo_3", "photo_4", "photo_5"]);
  assert.deepEqual(photosByCapturedAt(source, "desc").map((item) => item.id), ["photo_2", "photo_3", "photo_1", "photo_4", "photo_5"]);
  assert.deepEqual(source.map((item) => item.id), ["photo_5", "photo_3", "photo_1", "photo_4", "photo_2"]);
});

import assert from "node:assert/strict";
import test from "node:test";
import type { Photo } from "../shared/model";
import { chronologicalLocatedPhotos, interpolatePhotoCoordinate, photoTrackSegments } from "../shared/photo-map";

function photo(id: string, capturedAt: string | null, latitude: number | null, longitude: number | null): Photo {
  return {
    id,
    name: id,
    category: "旅行",
    assetPath: `uploads/photos/${id}.jpg`,
    sha256: id.padEnd(64, "0"),
    mimeType: "image/jpeg",
    byteSize: 100,
    width: 100,
    height: 100,
    capturedAt,
    location: "",
    latitude,
    longitude,
    metadataSource: "exif",
    createdAt: "2026-08-26T00:00:00.000Z",
    updatedAt: "2026-08-26T00:00:00.000Z",
  };
}

test("照片轨迹只使用有时间坐标的照片并按拍摄时间排序", () => {
  const photos = [
    photo("late", "2026-08-26T03:00:00.000Z", 23, 113),
    photo("missing-time", null, 22, 114),
    photo("early", "2026-08-26T01:00:00.000Z", 21, 115),
    photo("missing-gps", "2026-08-26T02:00:00.000Z", null, null),
  ];
  assert.deepEqual(chronologicalLocatedPhotos(photos).map((item) => item.id), ["early", "late"]);
});

test("照片轨迹在长时间间隔处分段并可插值动画坐标", () => {
  const first = photo("first", "2026-08-24T00:00:00.000Z", 20, 110);
  const second = photo("second", "2026-08-24T02:00:00.000Z", 22, 114);
  const later = photo("later", "2026-08-27T00:00:00.000Z", 30, 120);
  const segments = photoTrackSegments([later, second, first]);
  assert.deepEqual(segments.map((segment) => segment.map((item) => item.id)), [["first", "second"], ["later"]]);
  assert.deepEqual(interpolatePhotoCoordinate(segments[0][0], segments[0][1], 0.5), [112, 21]);
});

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import sharp from "sharp";

const require = createRequire(import.meta.url);
const { imageProcessor } = require("../desktop/image-processor.cjs") as {
  imageProcessor: { validate(content: Buffer): Promise<{ width: number; height: number; capturedAt: string | null; latitude: number | null; longitude: number | null }>; thumbnail(content: Buffer, kind: "icon" | "cover" | "photo-grid"): Promise<Buffer> };
};

test("photo inspection extracts EXIF capture time", async () => {
  const source = await sharp({ create: { width: 20, height: 16, channels: 3, background: "#167d72" } })
    .jpeg()
    .withExif({ IFD0: { DateTime: "2024:01:02 03:04:05" }, IFD2: { DateTimeOriginal: "2024:01:02 03:04:05" } })
    .toBuffer();
  const metadata = await imageProcessor.validate(source);
  assert.equal(metadata.capturedAt, "2024-01-01T19:04:05.000Z");
  assert.equal(metadata.width, 20);
  assert.equal(metadata.height, 16);
});

test("achievement thumbnail applies EXIF orientation before center cropping", async () => {
  const width = 40;
  const height = 80;
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 3;
      const topHalf = y < height / 2;
      pixels[offset] = topHalf ? 240 : 10;
      pixels[offset + 1] = 10;
      pixels[offset + 2] = topHalf ? 10 : 240;
    }
  }
  const source = await sharp(pixels, { raw: { width, height, channels: 3 } })
    .withMetadata({ orientation: 6 })
    .jpeg({ quality: 100 })
    .toBuffer();
  assert.equal((await sharp(source).metadata()).orientation, 6);

  const thumbnail = await imageProcessor.thumbnail(source, "cover");
  const { data, info } = await sharp(thumbnail).raw().toBuffer({ resolveWithObject: true });
  const pixelAt = (x: number, y: number) => {
    const offset = (y * info.width + x) * info.channels;
    return [data[offset], data[offset + 1], data[offset + 2]];
  };
  const left = pixelAt(Math.floor(info.width * 0.15), Math.floor(info.height / 2));
  const right = pixelAt(Math.floor(info.width * 0.85), Math.floor(info.height / 2));
  assert.ok(left[2] > left[0], `expected blue on the left, received ${left.join(",")}`);
  assert.ok(right[0] > right[2], `expected red on the right, received ${right.join(",")}`);
});

test("photo grid thumbnail is bounded to a 4:3 preview", async () => {
  const source = await sharp({ create: { width: 2400, height: 1600, channels: 3, background: "#167d72" } }).jpeg().toBuffer();
  const thumbnail = await imageProcessor.thumbnail(source, "photo-grid");
  const metadata = await sharp(thumbnail).metadata();
  assert.equal(metadata.width, 640);
  assert.equal(metadata.height, 480);
  assert.equal(metadata.format, "jpeg");
});

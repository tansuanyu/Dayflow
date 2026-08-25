/* eslint-disable @typescript-eslint/no-require-imports -- Electron main process uses CommonJS */
const sharp = require("sharp");
const readExif = require("exif-reader");

const maximumInputPixels = 80_000_000;

function exifCoordinate(value, reference) {
  if (!Array.isArray(value) || value.length < 3) return null;
  const coordinate = Number(value[0]) + Number(value[1]) / 60 + Number(value[2]) / 3600;
  if (!Number.isFinite(coordinate)) return null;
  return ["S", "W"].includes(String(reference).toUpperCase()) ? -coordinate : coordinate;
}

function exifDate(metadata) {
  const value = metadata?.Photo?.DateTimeOriginal || metadata?.Photo?.DateTimeDigitized || metadata?.Image?.DateTime;
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return null;
  const offset = metadata?.Photo?.OffsetTimeOriginal || metadata?.Photo?.OffsetTimeDigitized || metadata?.Photo?.OffsetTime;
  const match = typeof offset === "string" ? offset.match(/^([+-])(\d{2}):(\d{2})$/) : null;
  if (!match) return value.toISOString();
  const minutes = (Number(match[2]) * 60 + Number(match[3])) * (match[1] === "+" ? 1 : -1);
  return new Date(value.getTime() - minutes * 60_000).toISOString();
}

function extractExif(buffer) {
  if (!buffer) return { capturedAt: null, latitude: null, longitude: null };
  try {
    const metadata = readExif(buffer);
    const latitude = exifCoordinate(metadata.GPSInfo?.GPSLatitude, metadata.GPSInfo?.GPSLatitudeRef);
    const longitude = exifCoordinate(metadata.GPSInfo?.GPSLongitude, metadata.GPSInfo?.GPSLongitudeRef);
    return {
      capturedAt: exifDate(metadata),
      latitude: latitude !== null && Math.abs(latitude) <= 90 ? latitude : null,
      longitude: longitude !== null && Math.abs(longitude) <= 180 ? longitude : null,
    };
  } catch {
    return { capturedAt: null, latitude: null, longitude: null };
  }
}

const imageProcessor = {
  async validate(content) {
    const metadata = await sharp(content, { limitInputPixels: maximumInputPixels }).metadata();
    if (!metadata.width || !metadata.height || metadata.width * metadata.height > maximumInputPixels) {
      throw new Error("image dimensions invalid");
    }
    return { width: metadata.width, height: metadata.height, ...extractExif(metadata.exif) };
  },

  async thumbnail(content, kind) {
    const size = kind === "icon"
      ? { width: 256, height: 256, quality: 78 }
      : kind === "photo-grid"
        ? { width: 640, height: 480, quality: 74 }
        : { width: 640, height: 360, quality: 74 };
    return sharp(content, { limitInputPixels: maximumInputPixels })
      .rotate()
      .resize({ width: size.width, height: size.height, fit: "cover", position: "centre", withoutEnlargement: true })
      .jpeg({ quality: size.quality, progressive: true })
      .toBuffer();
  },
};

module.exports = { imageProcessor };

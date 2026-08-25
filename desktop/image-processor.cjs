/* eslint-disable @typescript-eslint/no-require-imports -- Electron main process uses CommonJS */
const sharp = require("sharp");

const maximumInputPixels = 80_000_000;

const imageProcessor = {
  async validate(content) {
    const metadata = await sharp(content, { limitInputPixels: maximumInputPixels }).metadata();
    if (!metadata.width || !metadata.height || metadata.width * metadata.height > maximumInputPixels) {
      throw new Error("image dimensions invalid");
    }
    return { width: metadata.width, height: metadata.height };
  },

  async thumbnail(content, kind) {
    const width = kind === "icon" ? 256 : 480;
    const height = kind === "icon" ? 256 : 270;
    return sharp(content, { limitInputPixels: maximumInputPixels })
      .rotate()
      .resize({ width, height, fit: "cover", position: "centre", withoutEnlargement: true })
      .jpeg({ quality: 72 })
      .toBuffer();
  },
};

module.exports = { imageProcessor };

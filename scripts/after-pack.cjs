/* eslint-disable @typescript-eslint/no-require-imports -- electron-builder hook uses CommonJS. */
const { rm } = require("node:fs/promises");
const path = require("node:path");

async function removeGeneratedFile(target) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await rm(target, { force: true });
      return;
    } catch (error) {
      if (!error || !["EBUSY", "EPERM"].includes(error.code)) throw error;
      if (attempt === 7) {
        console.warn(`[Dayflow] Windows 正在占用可选的 Electron 默认资源，保留该文件继续打包：${target}`);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
}

module.exports = async function afterPack(context) {
  const outputRoot = path.resolve(context.appOutDir);
  for (const relative of [path.join("resources", "default_app.asar"), "version"]) {
    const target = path.resolve(outputRoot, relative);
    if (!target.startsWith(`${outputRoot}${path.sep}`)) throw new Error(`拒绝清理输出目录之外的文件：${target}`);
    await removeGeneratedFile(target);
  }
};

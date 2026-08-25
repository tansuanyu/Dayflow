/* eslint-disable @typescript-eslint/no-require-imports -- electron-builder hook uses CommonJS. */
const { rmSync } = require("node:fs");
const path = require("node:path");

module.exports = async function afterPack(context) {
  const outputRoot = path.resolve(context.appOutDir);
  for (const relative of [path.join("resources", "default_app.asar"), "version"]) {
    const target = path.resolve(outputRoot, relative);
    if (!target.startsWith(`${outputRoot}${path.sep}`)) throw new Error(`拒绝清理输出目录之外的文件：${target}`);
    rmSync(target, { force: true });
  }
};

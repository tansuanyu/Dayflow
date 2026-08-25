import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import wallpaperEngine from "../desktop/wallpaper-engine.cjs";

test("Wallpaper Engine project.json 不能引用项目目录之外的文件", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "dayflow-wallpaper-"));
  const projectRoot = path.join(root, "project");
  await mkdir(projectRoot);
  const outside = path.join(root, "private.mp4");
  await writeFile(outside, "", "utf8");
  const projectFile = path.join(projectRoot, "project.json");
  await writeFile(projectFile, JSON.stringify({ file: "../private.mp4" }), "utf8");

  assert.equal(wallpaperEngine.playableFile(projectFile), null);
});

test("Wallpaper Engine project.json 可以引用项目内部媒体", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "dayflow-wallpaper-"));
  const media = path.join(root, "video.mp4");
  const projectFile = path.join(root, "project.json");
  await writeFile(media, "", "utf8");
  await writeFile(projectFile, JSON.stringify({ file: "video.mp4" }), "utf8");

  assert.equal(wallpaperEngine.playableFile(projectFile)?.path, media);
});

async function createMultiScreenConfig(selectedwallpapers: Record<string, { file: string }>) {
  const root = await mkdtemp(path.join(os.tmpdir(), "dayflow-wallpaper-config-"));
  const executable = path.join(root, "wallpaper64.exe");
  await writeFile(executable, "", "utf8");
  await writeFile(path.join(root, "config.json"), JSON.stringify({
    user: { general: { browser: { lastselectedmonitor: "Monitor0" }, wallpaperconfig: { selectedwallpapers } } },
  }), "utf8");
  return executable;
}

test("多屏壁纸会跳过不可直读的屏幕并选择后续可播放文件", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "dayflow-wallpaper-media-"));
  const scene = path.join(root, "scene.pkg");
  const video = path.join(root, "video.mp4");
  await writeFile(scene, "scene", "utf8");
  await writeFile(video, "video", "utf8");
  const executable = await createMultiScreenConfig({ Monitor0: { file: scene }, Monitor1: { file: video } });

  const media = wallpaperEngine.wallpaperMediaFromExecutable(executable);
  if (!media.available || !("monitorId" in media) || !("path" in media)) assert.fail("应选择后续屏幕的可播放媒体");
  assert.equal(media.monitorId, "Monitor1");
  assert.equal(media.path, video);
});

test("多个屏幕都可直读时按显示器编号顺序选择", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "dayflow-wallpaper-order-"));
  const first = path.join(root, "first.mp4");
  const second = path.join(root, "second.png");
  await writeFile(first, "first", "utf8");
  await writeFile(second, "second", "utf8");
  const executable = await createMultiScreenConfig({ Monitor1: { file: second }, Monitor0: { file: first } });

  assert.deepEqual(wallpaperEngine.activeWallpapersFromConfig(executable).map((candidate: { monitorId: string }) => candidate.monitorId), ["Monitor0", "Monitor1"]);
  const media = wallpaperEngine.wallpaperMediaFromExecutable(executable);
  if (!media.available || !("monitorId" in media) || !("path" in media)) assert.fail("应选择顺序最靠前屏幕的可播放媒体");
  assert.equal(media.monitorId, "Monitor0");
  assert.equal(media.path, first);
});

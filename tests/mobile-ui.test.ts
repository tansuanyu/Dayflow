import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("移动端入口、桥接与安全存储已接入", async () => {
  const [main, mobile, bridge, configStore, capacitor, shared] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../mobile/MobileApp.tsx", import.meta.url), "utf8"),
    readFile(new URL("../mobile/bridge.ts", import.meta.url), "utf8"),
    readFile(new URL("../mobile/config-store.ts", import.meta.url), "utf8"),
    readFile(new URL("../capacitor.config.ts", import.meta.url), "utf8"),
    readFile(new URL("../shared/ipc.ts", import.meta.url), "utf8"),
  ]);
  assert.match(shared, /platform\?: "desktop" \| "mobile"/);
  assert.match(main, /mobileClient/);
  assert.match(main, /allowMap=\{!mobileClient\}/);
  assert.match(main, /allowBatch=\{!mobileClient\}/);
  assert.match(main, /window\.__DAYFLOW_MOBILE__/);
  assert.match(mobile, /initializeMobile/);
  assert.match(mobile, /<CloudSyncSettings/);
  assert.match(bridge, /platform: "mobile"/);
  assert.match(bridge, /__dayflowMediaUrl/);
  assert.match(configStore, /SecureStoragePlugin/);
  assert.match(configStore, /@capacitor\/preferences/);
  assert.match(capacitor, /cafe\.yuebai\.dayflow/);
  assert.match(capacitor, /webDir: "mobile-dist"/);
  assert.match(capacitor, /androidScheme: "https"/);
});

test("手机端隐藏桌面专属功能", async () => {
  const [page, cloudSettings] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/cloud-settings.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(page, /\{!mobile && \(<>[\s\S]*?close-settings-card/);
  assert.match(page, /\{!mobile && \(<>[\s\S]*?security-card/);
  assert.match(page, /\{!mobile && \(<>[\s\S]*?diagnostics-card/);
  assert.match(page, /allowMap/);
  assert.match(page, /allowBatch/);
  assert.match(cloudSettings, /Android Keystore/);
  assert.match(cloudSettings, /remoteMode && !mobile/);
});

test("移动端图片通过带令牌的 blob 地址加载", async () => {
  const hook = await readFile(new URL("../app/use-asset-url.ts", import.meta.url), "utf8");
  assert.match(hook, /__dayflowMediaUrl/);
  assert.match(hook, /createObjectURL|useAssetUrl/);
  assert.match(hook, /dayflow-asset:\/\//);
});

test("云端配置默认允许 Capacitor 与本地预览跨域", async () => {
  const config = await readFile(new URL("../server/cloud/config.ts", import.meta.url), "utf8");
  assert.match(config, /https:\/\/localhost/);
  assert.match(config, /capacitor:\/\/localhost/);
  assert.match(config, /http:\/\/localhost:5173/);
  assert.match(config, /corsOrigins/);
});

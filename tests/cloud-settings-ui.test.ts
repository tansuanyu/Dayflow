import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import { CloudSyncSettings } from "../app/cloud-settings";

test("设置页提供云端同步配置且不把令牌保存到浏览器存储", async () => {
  const [page, component, preload] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/cloud-settings.tsx", import.meta.url), "utf8"),
    readFile(new URL("../desktop/preload.cjs", import.meta.url), "utf8"),
  ]);
  assert.match(page, /云端同步/);
  assert.match(page, /<CloudSyncSettings/);
  assert.match(component, /服务器地址/);
  assert.match(component, /访问令牌/);
  assert.match(component, /type="password"/);
  assert.match(component, /测试连接/);
  assert.match(component, /保存并连接/);
  assert.match(component, /切换到本地/);
  assert.match(component, /断开云端/);
  assert.match(component, /我了解云端初始为空，不会自动上传本地数据/);
  assert.doesNotMatch(component, /localStorage|sessionStorage/);
  assert.match(preload, /cloudStatus/);
  assert.match(preload, /cloudConfigure/);
  assert.match(preload, /onCloudStatus/);
});

test("主进程接入云端 IPC 与诊断信息", async () => {
  const main = await readFile(new URL("../desktop/main.cjs", import.meta.url), "utf8");
  assert.match(main, /createDataBackendManager/);
  assert.match(main, /createCloudConfigStore/);
  assert.match(main, /dayflow:cloud-status/);
  assert.match(main, /dayflow:cloud-configure/);
  assert.match(main, /dayflow:cloud-switch-local/);
  assert.match(main, /dayflow:cloud-retry/);
  assert.match(main, /dayflow:cloud-status-changed/);
  assert.match(main, /backendMode: dataService\?\.mode/);
});

test("云端同步组件可以在未配置状态下渲染", () => {
  const html = renderToStaticMarkup(createElement(CloudSyncSettings, {
    status: null,
    onStatusChange: () => undefined,
    onError: () => undefined,
  }));
  assert.match(html, /云端同步/);
  assert.match(html, /服务器地址/);
  assert.match(html, /访问令牌/);
  assert.match(html, /我了解云端初始为空/);
});

test("云端模式下显示提示并禁用本地批量图片导入", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /云端不可用，当前使用本地数据/);
  assert.match(page, /云端连接中断，正在重试/);
  assert.match(page, /云端认证失败/);
  assert.match(page, /云端已连接/);
  assert.match(page, /云端模式暂不支持按本地目录批量导入/);
  assert.match(page, /remoteMode=\{remoteMode\}/);
  assert.match(page, /云端 SQLite 同步正常/);
  assert.match(page, /快照保存在云端服务器/);
});

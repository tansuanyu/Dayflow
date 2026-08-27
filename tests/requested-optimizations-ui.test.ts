import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("桌面内容滚动区避开标题栏且滚动条跟随主题色", async () => {
  const styles = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(styles, /\.app-shell\.desktop-window[^}]*height:\s*100vh[^}]*overflow:\s*hidden/);
  assert.match(styles, /\.desktop-window \.main[^}]*height:\s*calc\(100vh - 46px\)[^}]*overflow-y:\s*auto/);
  assert.match(styles, /\*::\-webkit-scrollbar-thumb[^}]*var\(--primary\)/);
  assert.match(styles, /scrollbar-color:[^;]*var\(--primary\)/);
});

test("未来七天任务提供与无限制任务一致的直接完成入口", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /<CompactSection title="未来 7 天"[^>]*onAction=\{onAction\}/);
  assert.match(page, /function CompactSection[\s\S]*className="check"[\s\S]*onAction\(task, "complete", today\)/);
});

test("图片页提供批量删除和完成导入确认入口", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /type: "photo\.batchDelete"/);
  assert.match(page, /删除已选图片/);
  assert.match(page, /type: "photo\.batchDismiss"/);
  assert.match(page, /确认完成/);
  assert.match(page, /jobs\.find\(\(job\) => !job\.acknowledged\)/);
});

test("图片页提供时间正倒序切换并在切换时重置虚拟列表", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /时间从先到后/);
  assert.match(page, /时间从后到先/);
  assert.match(page, /photosByCapturedAt\([\s\S]*sortDirection\)/);
  assert.match(page, /resetKey=\{`\$\{category\}:\$\{sortDirection\}`\}/);
});

test("图片详情编辑类别支持选择已有类别或输入新类别", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /<PhotoDetails[\s\S]*categories=\{\[\.\.\.new Set\(state\.photos\.map/);
  assert.match(page, /list="photo-edit-category-list"/);
  assert.match(page, /<datalist id="photo-edit-category-list">[\s\S]*categories\.map/);
  assert.match(page, /placeholder="选择已有类别或输入新类别"/);
});

test("设置页提供启动封面与密码确认频率并支持托盘恢复锁定", async () => {
  const [page, main, preload] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../desktop/main.cjs", import.meta.url), "utf8"),
    readFile(new URL("../desktop/preload.cjs", import.meta.url), "utf8"),
  ]);
  assert.match(page, /启动时是否进入封面/);
  assert.match(page, /密码确认频率/);
  assert.match(page, /托盘打开确认/);
  assert.match(main, /passwordPromptMode === "tray_restore"[\s\S]*sessionUnlocked = false/);
  assert.match(main, /"dayflow:show-cover"/);
  assert.match(preload, /onShowCover/);
});

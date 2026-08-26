import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("桌面标题栏使用 Windows 原生窗口控件、原生拖动区并始终独占顶部", async () => {
  const [main, preload, page, styles] = await Promise.all([
    readFile(new URL("../desktop/main.cjs", import.meta.url), "utf8"),
    readFile(new URL("../desktop/preload.cjs", import.meta.url), "utf8"),
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);

  assert.match(main, /titleBarStyle: "hidden"/);
  assert.match(main, /titleBarOverlay: \{ color: "#00000000", symbolColor: "#ffffff", height: 46 \}/);
  assert.match(main, /transparent: false/);
  assert.doesNotMatch(main, /mainWindow\.setPosition/);
  assert.doesNotMatch(preload, /windowDrag(?:Start|Move|End)/);
  assert.match(page, /<DesktopTitlebar \/>/);
  assert.doesNotMatch(page, /onPointerMove=/);
  assert.match(styles, /\.desktop-titlebar[^}]*-webkit-app-region:\s*drag/);
  assert.match(styles, /\.desktop-titlebar[^}]*background:\s*linear-gradient\([^}]*var\(--theme-deeper\)/);
  assert.match(styles, /\.desktop-window \.overlay[^}]*top:\s*46px/);
  assert.match(styles, /\.desktop-window \.photo-detail-overlay \.photo-original-overlay[^}]*top:\s*0/);
  assert.match(styles, /\.desktop-window \.photo-detail-overlay \.photo-original-close[^}]*top:\s*18px/);
});

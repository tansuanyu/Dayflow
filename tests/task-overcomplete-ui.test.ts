import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("超量完成界面使用星号、四周淡出的金色底和一次性流光动画", async () => {
  const [page, styles] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);

  assert.match(page, /<strong>超量完成<\/strong>/);
  assert.match(page, /overcompleted \? "★"/);
  assert.match(styles, /\.task-row\.overcompleted[^}]*background:\s*radial-gradient\([^}]*transparent 100%\)/);
  assert.match(styles, /\.task-row\.overcompleted[^}]*box-shadow:\s*inset/);
  assert.match(styles, /animation:\s*shine 1s ease-out forwards/);
  assert.match(styles, /@keyframes shine/);
  assert.doesNotMatch(styles, /animation:\s*shine[^;}]*infinite/);
});

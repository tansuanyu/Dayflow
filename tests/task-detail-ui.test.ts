import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("任务标题打开只读详情，三个点打开编辑", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /function TaskDetailsDialog/);
  assert.match(page, /<div className="task-main" onClick=\{\(\) => onView\(task\)\}>/);
  assert.match(page, /<button className="more" onClick=\{\(\) => onEdit\(task\)\} aria-label="编辑任务">/);
  assert.match(page, /<button className="primary" onClick=\{onEdit\}>编辑任务<\/button>/);
  assert.match(page, /sortTasksByDueAndPriority/);
});

test("项目编辑窗口提供删除按钮与确认", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /function ProjectEditor/);
  assert.match(page, /删除项目/);
  assert.match(page, /type: "project.delete"/);
  assert.match(page, /className="dialog-foot project-dialog-foot"/);
  assert.doesNotMatch(page, /className="project-delete"/);
});

test("手机端三个点缩小且顶部加号居中", async () => {
  const styles = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(styles, /@media \(max-width: 560px\) \{[\s\S]*?\.more \{ padding: 2px 4px; font-size: 12px;/);
  assert.match(styles, /\.topbar \.primary \{ display: flex; align-items: center; justify-content: center;/);
  assert.match(styles, /\.topbar \.primary::after \{ display: block; line-height: 1;/);
});

test("手机端边缘滑动与任务详情新布局", async () => {
  const [mobile, page, styles, capacitor] = await Promise.all([
    readFile(new URL("../mobile/MobileApp.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
    readFile(new URL("../capacitor.config.ts", import.meta.url), "utf8"),
  ]);
  assert.match(mobile, /isDoubleBack/);
  assert.match(mobile, /addListener\("backButton"/);
  assert.match(mobile, /lastBackEventAt < 300/);
  assert.match(mobile, /exitApp/);
  assert.match(mobile, /再返回一次退出/);
  assert.doesNotMatch(mobile, /edgeGesture|detectEdgeSwipe|touchstart/);
  assert.doesNotMatch(capacitor, /enableEdgeGestureHandler/);
  assert.match(page, /className="task-detail-scroll"/);
  assert.match(page, /task-detail-meta-grid/);
  assert.match(page, /task-detail-panel/);
  assert.match(styles, /\.task-detail-scroll/);
  assert.match(styles, /\.task-detail-meta-card/);
  assert.match(styles, /\.task-detail-panel/);
});

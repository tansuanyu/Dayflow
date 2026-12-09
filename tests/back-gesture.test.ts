import assert from "node:assert/strict";
import test from "node:test";
import { isDoubleBack } from "../mobile/back-gesture";

test("1.8 秒内连续两次返回才算双击退出", () => {
  assert.equal(isDoubleBack(0, 1000), false);
  assert.equal(isDoubleBack(1000, 2200), true);
  assert.equal(isDoubleBack(1000, 3000), false);
});

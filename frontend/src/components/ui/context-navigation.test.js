import assert from "node:assert/strict";
import test from "node:test";
import { isPlainPrimaryActivation } from "./context-navigation.js";

test("context links preserve native modified-click behavior", () => {
  assert.equal(isPlainPrimaryActivation({ button: 0 }), true);
  assert.equal(isPlainPrimaryActivation({ button: 0, metaKey: true }), false);
  assert.equal(isPlainPrimaryActivation({ button: 0, ctrlKey: true }), false);
  assert.equal(isPlainPrimaryActivation({ button: 0, shiftKey: true }), false);
  assert.equal(isPlainPrimaryActivation({ button: 0, altKey: true }), false);
  assert.equal(isPlainPrimaryActivation({ button: 1 }), false);
});

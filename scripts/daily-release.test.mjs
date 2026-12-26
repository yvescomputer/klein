import assert from "node:assert/strict";
import { test } from "node:test";
import { skipReason } from "./daily-release.mjs";

const today = "2026-12-26";
const scheduled = { id: 10, created_at: today + "T02:17:00Z", tree: "a" };
const manual = { id: 11, created_at: today + "T03:00:00Z", tree: "b" };

test("manual dispatch can repeat the same tree even after both kinds of build today", () => {
  assert.equal(skipReason(today, "a", scheduled, undefined, "workflow_dispatch"), "");
  assert.equal(skipReason(today, "b", scheduled, manual, "workflow_dispatch"), "");
  assert.equal(skipReason(today, "c", scheduled, manual, "workflow_dispatch"), "");
});

test("manual builds update the source baseline without spending or resetting the scheduled slot", () => {
  assert.match(skipReason(today, "b", undefined, manual), /unchanged/);
  assert.equal(skipReason(today, "c", undefined, manual), "");
  assert.match(skipReason(today, "c", scheduled, manual), /today/);
  assert.match(skipReason("2026-12-27", "b", scheduled, manual), /unchanged/);
  assert.equal(skipReason("2026-12-27", "a", scheduled, manual), "");
  assert.match(skipReason("2026-12-27", "a", scheduled, { ...manual, id: 9 }), /unchanged/);
});

import assert from "node:assert/strict";
import test from "node:test";
import { GoogleApiError, missingSheetRange, replacementSheetTitle } from "../src/lib/google.ts";

test("a saved Feuille 1 tab follows the rename to Main", () => {
  const tabs = [{ title: "Main" }, { title: "Hot leads" }, { title: "Funnel" }];
  assert.equal(replacementSheetTitle("Feuille 1", tabs), "Main");
  assert.equal(replacementSheetTitle("Main", tabs), null);
  assert.equal(replacementSheetTitle("Hot leads", tabs), null);
  assert.equal(replacementSheetTitle("Feuille 1", [{ title: "Hot leads" }]), null);
});

test("a missing-tab response is the Sheets parse error", () => {
  const error = new GoogleApiError(400, '{"error":{"message":"Unable to parse range: \'Feuille 1\'!A1:ZZ1001"}}');
  assert.equal(missingSheetRange(error), true);
  assert.equal(missingSheetRange(new GoogleApiError(401, "unauthorized")), false);
  assert.equal(missingSheetRange(new Error("Unable to parse range")), false);
});

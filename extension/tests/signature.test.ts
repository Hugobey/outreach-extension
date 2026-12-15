import assert from "node:assert/strict";
import test from "node:test";
import { editorToStored, sanitizeMailHtml, usableSenderName } from "../src/lib/signature.ts";

test("a Gmail signature keeps its font and picture", () => {
  const imported = `<div><font face="georgia, serif">Hugo</font><br><img src="https://lh3.googleusercontent.com/a/logo.png" width="96" height="96"><img src="javascript:alert(1)"><script>alert(1)</script></div>`;
  const clean = sanitizeMailHtml(imported);
  assert.match(clean, /face="georgia, serif"/);
  assert.match(clean, /https:\/\/lh3\.googleusercontent\.com\/a\/logo\.png/);
  assert.doesNotMatch(clean, /script|javascript:/i);
  assert.equal(usableSenderName("Moi"), "");
  assert.equal(usableSenderName("me"), "");
  assert.equal(usableSenderName("Hugo Blanchart"), "Hugo Blanchart");
  const styled = editorToStored(`<div><span style="font-size:16px">Hi {{first_name}},</span></div>`);
  assert.match(styled, /font-size:16px/);
  assert.equal(editorToStored("<div>Hi Maya,</div>"), "Hi Maya,");
  const pasted = sanitizeMailHtml('<p data-pm-slice="1 1 []">Hi Maya,</p>ata-pm-slice="1 1 ["');
  assert.doesNotMatch(pasted, /pm-slice/i);
  assert.match(pasted, /Hi Maya,/);
});

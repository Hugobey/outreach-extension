import assert from "node:assert/strict";
import test from "node:test";
import { clientIdProblem, explainAuthError } from "../src/lib/auth.ts";
import { chooseClientId } from "../src/lib/oauth-client.ts";

test("a placeholder client id explains why Google does not open", () => {
  const message = clientIdProblem("REPLACE_WITH_CHROME_EXTENSION_CLIENT_ID.apps.googleusercontent.com");
  assert.match(message, /placeholder OAuth client/);
  assert.equal(clientIdProblem("123-abc.apps.googleusercontent.com"), "");
});

test("a doubled client-id suffix is trimmed back to one", () => {
  assert.equal(
    chooseClientId({ local: "123456-abc.apps.googleusercontent.com.apps.googleusercontent.com" }),
    "123456-abc.apps.googleusercontent.com",
  );
});

test("a client id saved in the built manifest survives the placeholder source", () => {
  const id = "123456-abc.apps.googleusercontent.com";
  assert.equal(chooseClientId({ local: "", built: id, source: "REPLACE_WITH_CHROME_EXTENSION_CLIENT_ID.apps.googleusercontent.com" }), id);
  assert.equal(chooseClientId({ local: id, built: "999-other.apps.googleusercontent.com", source: "" }), id);
});

test("a rejected client id points at the extension id", () => {
  const message = explainAuthError("OAuth2 request failed: Service responded with error: 'bad client id: example'");
  assert.match(message, /chrome:\/\/extensions/);
  assert.doesNotMatch(message, /bad client id/);
});

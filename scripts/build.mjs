import { spawnSync } from "node:child_process";
import { applyClientId, savedClientId } from "./oauth-client.mjs";

const saved = savedClientId();

function run(command) {
  const result = spawnSync(command, { stdio: "inherit", shell: true });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run("tsc --noEmit");
run("vite build");
run("node scripts/bundle-background.mjs");

if (saved && applyClientId("dist/manifest.json", saved)) {
  console.log("Kept your OAuth client id in dist/manifest.json.");
} else {
  console.log("No OAuth client id saved. Add it to oauth.local.json, then build again.");
}

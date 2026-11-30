import * as esbuild from "esbuild";

await esbuild.build({
  entryPoints: ["src/background/index.ts"],
  bundle: true,
  outfile: "dist/background.js",
  format: "esm",
  platform: "browser",
  target: "chrome120",
});

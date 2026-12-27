import * as fs from "node:fs";
import * as path from "node:path";

import { build } from "esbuild";

const root = path.dirname(import.meta.dirname);
const dist = path.join(root, "dist");
const at = (...parts: ReadonlyArray<string>) => path.join(root, ...parts);

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

await Promise.all([
  build({
    entryPoints: {
      main: at("src/main.ts"),
      preload: at("src/preload.ts"),
      reader: at("src/reader/process.ts"),
      worker: at("src/reader/worker.ts"),
    },
    outdir: dist,
    outExtension: { ".js": ".cjs" },
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node24",
    minify: true,
    external: ["electron"],
  }),
  build({
    entryPoints: { ui: at("src/ui/main.tsx") },
    outdir: dist,
    bundle: true,
    format: "iife",
    target: "chrome140",
    jsx: "automatic",
    minify: true,
    // React asks for its licence to stay with it.
    legalComments: "linked",
    define: { "process.env.NODE_ENV": '"production"' },
  }),
]);

fs.copyFileSync(at("src/ui/index.html"), path.join(dist, "index.html"));
fs.copyFileSync(at("src/ui/styles.css"), path.join(dist, "ui.css"));
fs.copyFileSync(at("assets/rates.json"), path.join(dist, "rates.json"));
for (const name of ["inter-latin-wght-normal", "inter-latin-ext-wght-normal"]) {
  fs.copyFileSync(
    at("node_modules/@fontsource-variable/inter/files", `${name}.woff2`),
    path.join(dist, `${name}.woff2`),
  );
}

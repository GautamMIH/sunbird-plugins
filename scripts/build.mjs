// Builds every plugin in plugins/<name>/ (manifest.ts + src/index.ts) into dist/<name>.js,
// with the manifest written as the `// @` header lines Sunbird reads, then writes index.json,
// the list Sunbird's "+ Repository" reads.
//
//   npm install
//   npm run build

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pluginsDir = join(root, "plugins");
const distDir = join(root, "dist");
mkdirSync(distDir, { recursive: true });

/** Loads a manifest.ts by bundling it to a temporary module. */
async function loadManifest(file) {
  const out = join(distDir, `.manifest-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`);
  await build({ entryPoints: [file], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "error" });
  try {
    return (await import(pathToFileURL(out).href)).default;
  } finally {
    (await import("node:fs")).rmSync(out, { force: true });
  }
}

/** The `// @key value` lines Sunbird reads at the top of a JavaScript plugin. */
function banner(m) {
  const lines = [
    ["description", m.description],
    ["version", m.version],
    ["author", m.author],
    ["permissions", (m.permissions ?? []).join(" ")],
    ["enabled", m.enabled === false ? "false" : undefined],
    ["warning", m.warning],
    ["min-sunbird", m.minSunbird],
  ];
  return lines
    .filter(([, value]) => value)
    .map(([key, value]) => `// @${key} ${String(value).replace(/\s*\n\s*/g, " ")}`)
    .join("\n");
}

const index = [];
for (const name of readdirSync(pluginsDir).sort()) {
  const dir = join(pluginsDir, name);
  const manifestFile = join(dir, "manifest.ts");
  const entry = join(dir, "src", "index.ts");
  if (!existsSync(manifestFile) || !existsSync(entry)) continue;

  const manifest = await loadManifest(manifestFile);
  const outfile = join(distDir, `${name}.js`);
  await build({
    entryPoints: [entry],
    bundle: true,
    format: "iife",
    target: "es2023",
    // Characters like "…" stay as they are instead of becoming \u escapes.
    charset: "utf8",
    banner: { js: banner(manifest) },
    outfile,
    logLevel: "warning",
  });

  const sha256 = createHash("sha256").update(readFileSync(outfile)).digest("hex");
  const item = { name, description: manifest.description, url: `dist/${name}.js`, sha256 };
  if (manifest.warning) item.warning = manifest.warning;
  index.push(item);
  console.log(`built ${name} ${manifest.version}`);
}

writeFileSync(join(root, "index.json"), JSON.stringify(index, null, 2) + "\n");
console.log(`wrote index.json with ${index.length} plugins`);

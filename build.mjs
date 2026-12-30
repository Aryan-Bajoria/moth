import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { context } from "esbuild";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const watch = process.argv.includes("--watch");
const shared = { bundle: true, minify: !watch, logLevel: "warning", define: { "process.env.MOTH_VERSION": JSON.stringify(version) } };
// Bundled CommonJS packages call `require`, which ES modules do not have.
const banner = { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' };

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/web", { recursive: true });

const targets = [
  {
    entryPoints: { cli: "src/cli.ts", server: "src/server/server.ts" },
    outdir: "dist",
    platform: "node",
    format: "esm",
    target: "node22",
    splitting: true,
    chunkNames: "chunks/[name]-[hash]",
    banner,
  },
  { entryPoints: ["src/desktop/main.ts"], outfile: "dist/desktop.cjs", platform: "node", format: "cjs", target: "node22", external: ["electron", "./server.js"] },
  {
    entryPoints: { app: "src/web/main.tsx" },
    outdir: "dist/web",
    platform: "browser",
    format: "esm",
    target: "es2022",
    jsx: "automatic",
    jsxImportSource: "preact",
    loader: { ".woff2": "file" },
    assetNames: "[name]-[hash]",
  },
];

for (const file of ["index.html", "app.webmanifest"]) copyFileSync(`src/web/${file}`, `dist/web/${file}`);
for (const file of ["icon.svg", "icon.png"]) copyFileSync(`assets/icon/${file}`, `dist/web/${file}`);

const contexts = await Promise.all(targets.map((target) => context({ ...shared, ...target })));
if (watch) {
  await Promise.all(contexts.map((build) => build.watch()));
} else {
  await Promise.all(contexts.map((build) => build.rebuild()));
  await Promise.all(contexts.map((build) => build.dispose()));
  writeFileSync("dist/package.json", '{ "type": "module" }\n');
  chmodSync("dist/cli.js", 0o755);
}

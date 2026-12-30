// Draws the app icon from the mascot. Run with `node scripts/icon.ts` after changing it. Needs Playwright.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pixelRuns, size } from "../src/shared/mascot.ts";

const canvas = 24;
const x = (canvas - size.width) / 2;
const y = (canvas - size.height) / 2;
const pixels = pixelRuns("open").map((run) => `<rect x="${run.x + x}" y="${run.y + y}" width="${run.width}" height="1" fill="${run.color}"/>`);
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${canvas} ${canvas}"><rect x="1" y="1" width="22" height="22" rx="5" fill="#1c1c1c"/><g shape-rendering="crispEdges">${pixels.join("")}</g></svg>`;
writeFileSync("assets/icon/icon.svg", `${svg}\n`);

const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
await page.setContent(`<body style="margin:0">${readFileSync("assets/icon/icon.svg", "utf8").replace("<svg", '<svg width="1024" height="1024"')}`);
await page.screenshot({ path: "assets/icon/icon.png", omitBackground: true });
await browser.close();

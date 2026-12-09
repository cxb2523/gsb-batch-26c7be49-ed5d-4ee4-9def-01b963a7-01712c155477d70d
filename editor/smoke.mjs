/**
 * End-to-end smoke test for the editor. Serves the built app and drives it in headless
 * Chromium with software WebGPU.
 *
 * Usage:
 *   pnpm build && pnpm exec vite preview --port 5274   # in this directory, keep running
 *   node smoke.mjs
 *
 * Environment:
 *   EDITOR_URL   - where the app is served (default http://localhost:5274/)
 *   CHROME_PATH  - chromium executable to use instead of the playwright-managed one
 */
import { chromium } from "playwright";

const url = process.env.EDITOR_URL ?? "http://localhost:5274/";
const errors = [];

const browser = await chromium.launch({
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  args: ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader", "--enable-features=Vulkan"],
});
const page = await browser.newPage();
page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
page.on("console", (message) => {
  if (message.type() === "error") errors.push(`console: ${message.text()}`);
});

const text = (selector) => page.textContent(selector).then((t) => t?.trim());
const assert = (condition, message) => {
  if (!condition) {
    errors.push(`assert: ${message}`);
    console.error(`FAIL ${message}`);
  } else {
    console.log(`ok   ${message}`);
  }
};

await page.goto(url, { waitUntil: "networkidle" });

// Demo automaton renders: 2 elements, 3 rules.
await page.waitForSelector("#rule-list .card");
assert((await page.$$("#rule-list .card")).length === 3, "demo has 3 rules");
assert((await page.$$("#element-list .card")).length === 2, "demo has 2 elements");
assert((await text("#commit-badge")) === "尚未提交", "no commit yet");

// Commit #1: canvas starts running the automaton.
await page.click("#commit");
await page.waitForFunction(() =>
  document.querySelector("#commit-info")?.textContent?.includes("准备耗时"),
);
assert(true, "commit info shows prep time");
assert((await text("#error")) === "", "no error after commit");

// Step twice: the generation counter advances.
await page.click("#step");
await page.click("#step");
assert((await text("#gen-badge")) === "第 2 代", "generation advances to 2");

// Add a square-only condition (count 5,8) to the second rule.
const ruleCards = await page.$$("#rule-list .card");
const rule2 = ruleCards[1];
await rule2.$eval("[data-condition-counts]", (el) => {
  el.value = "5,8";
});
await rule2.$eval("[data-condition-type]", (el) => {
  el.value = "count";
});
await rule2.$eval("button[data-add-condition]", (el) => el.click());
await page.waitForFunction(() =>
  document.querySelector("#rule-list")?.textContent?.includes("{5, 8}"),
);
assert(true, "square-only count 5,8 added");

// Switch to cross: the migration report appears, the 5,8 count converges to 4.
await page.selectOption("#neighborhood", "cross");
await page.waitForSelector("#migration-report:not(.hidden)");
const report = await text("#migration-report");
assert(report.includes("计数收敛 2 处"), `report mentions converged counts (${report})`);
assert(
  (await page.textContent("#rule-list")).includes("{4}"),
  "count 5,8 converged to {4} in the rule list",
);

// Commit #2 with the migrated rules: no wholesale validation failure.
await page.click("#commit");
await page.waitForFunction(() =>
  document.querySelector("#commit-badge")?.textContent?.includes("提交 #2"),
);
assert((await text("#error")) === "", "no error after migrated commit");
assert(
  (await page.textContent("#rules-revision")).includes("提交 #2"),
  "rule list stamped with commit #2",
);

// Evolution continues on the same grid after the switch (no reset of the generation counter).
await page.click("#step");
assert((await text("#gen-badge")) === "第 3 代", "evolution continues after switch, gen 3");

// Switch back to square and commit #3.
await page.selectOption("#neighborhood", "square");
await page.click("#commit");
await page.waitForFunction(() =>
  document.querySelector("#commit-badge")?.textContent?.includes("提交 #3"),
);
assert((await text("#error")) === "", "no error after switching back");

// Run/pause works.
await page.click("#run");
await page.waitForFunction(() => {
  const badge = document.querySelector("#gen-badge")?.textContent ?? "";
  const generation = Number(badge.replace(/\D/g, ""));
  return generation > 4;
});
await page.click("#run");
assert(true, "run loop advances generations");

// The grid the simulation runs, as element indices.
const readGrid = () => page.evaluate(() => window.__vivariumEditor.sim().readGrid());

const before = await readGrid();
const aliveIndex = await page.evaluate(() =>
  window.__vivariumEditor.store.committed.automaton.elements.findIndex((e) => e.name === "活"),
);
const aliveBefore = before.filter((cell) => cell === aliveIndex).length;
assert(aliveBefore > 0, `grid has living cells before switch (${aliveBefore})`);

// Switching neighborhood and committing must not blank or shift the frame:
// the grid is kept, so it is exactly the same right after the commit.
await page.selectOption("#neighborhood", "cross");
await page.click("#commit");
await page.waitForFunction(() =>
  document.querySelector("#commit-badge")?.textContent?.includes("提交 #4"),
);
const after = await readGrid();
assert(
  after.length === before.length && after.every((cell, i) => cell === before[i]),
  "grid untouched by the neighborhood switch (no blank or shifted frame)",
);

// And the migrated automaton keeps evolving from that grid. Paint a blinker so the
// next step is guaranteed to change something even if the ash settled into still lifes.
await page.evaluate((alive) => {
  const sim = window.__vivariumEditor.sim();
  sim.writeCellAt(2, 2, alive);
  sim.writeCellAt(3, 2, alive);
  sim.writeCellAt(4, 2, alive);
}, aliveIndex);
await page.click("#step");
const next = await readGrid();
assert(
  next.some((cell, i) => cell !== after[i]),
  "evolution continues on the kept grid after the switch",
);

await browser.close();

if (errors.length > 0) {
  console.error(`\n${errors.length} problem(s):`);
  errors.forEach((error) => console.error(` - ${error}`));
  process.exit(1);
}
console.log("\nSmoke test passed.");

# Testing Strategy
<!-- DYNAMIC FILE — updated by AI agents as testing patterns evolve -->
<!-- Last updated: 2026-07-08 02:50 IST -->

## Philosophy
- Tests are first-class — every change to gameplay logic must be verified in a real browser before being committed.
- Since this is a static, dependency-free HTML/CSS/JS project, "testing" means automated browser verification, not unit tests against isolated functions.
- Flaky tests must be fixed immediately and logged in `mistakes.md`.

## Test Types
| Type            | Tool                | Location                  | When to run |
|------------------|---------------------|----------------------------|-------------|
| Smoke test       | Playwright (Python)  | `.github/workflows/ci.yml` (inline script) | Every push/PR (CI) |
| Manual gameplay  | Local browser        | N/A — open `index.html`    | Before every feature change, for visual/feel verification |

## Commands
```bash
# CI runs this automatically on every push — to run locally:
pip install playwright
playwright install chromium
python3 -c "
import asyncio
from playwright.async_api import async_playwright
# see .github/workflows/ci.yml for the full smoke test script
"
```

## What CI Verifies
- The start screen renders without errors.
- No JavaScript console or page errors occur during load or gameplay.
- Score increments over time once the game starts.
- Jump input (mouse down/up) does not throw errors.

## Coverage Targets
- Not applicable in the traditional line-coverage sense (no unit-testable modules).
- Every user-facing gameplay change (jump physics, collisions, scoring, difficulty scaling) must be manually verified in a real browser session before commit, and ideally covered by an extension to the CI smoke test.

## Regression Policy
- Every bug fix must include a manual or automated verification step showing the fix works (see `docs/ai/mistakes.md` for examples, e.g. the ZOOM initialization-order bug).
- Log the bug in `docs/ai/mistakes.md` before writing the fix.

## Headless Pure-Sim Suites (since v2.6 / v2.7)
The simulation, replay engine, and storage layer are also factored into dependency-free Node modules under `src/`, verified by zero-dependency Node scripts in `tests/` (run with the project's Node, no install step):

| Suite | Covers |
|-------|--------|
| `run_m3_s1_pure_sim.js` | Pure-node sim vs built `index.html` bit-exact parity, RL bot weights, determinism, build hygiene |
| `run_m4_s1_replay_engine.js` | Replay encode/verify, 1,000-run randomized determinism property test, tamper rejection, payload budgets |
| `run_m4_s2_replay_ui_storage.js` | IndexedDB/memory-fallback storage, GC, replay playback UX, leaderboard isolation |
| `run_m5_round_flow.js` | Integer-tick cooldown readiness/progress, geometry-driven barrel warn/contact, timeout-vs-death settlement, cross-mode replay parity incl. multiplayer, storage round-trip, long-run memory/timing stability |
| `run_v2_6_regressions.js` | DOM/modal/settlement-screen regressions against the built single file |

```bash
# Rebuild the single-file game from src/template.html + inlined modules, then run all suites:
node scripts/build.js
for f in tests/run_m3_s1_pure_sim.js tests/run_m4_s1_replay_engine.js \
         tests/run_m4_s2_replay_ui_storage.js tests/run_m5_round_flow.js \
         tests/run_v2_6_regressions.js; do node "$f"; done
```
- The pre-v2.6 `run_m1_*` / `run_m2_*` suites target the removed monolithic `update(dt)` architecture and are superseded by M3–M5; they are retained only as historical artifacts.
- Determinism rule: any timer that affects gameplay must be expressed in whole fixed ticks, and collision/rendering must share one geometry helper, so identical seed + inputs reproduce per-frame snapshots across two runs and after a storage round-trip.

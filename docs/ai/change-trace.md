# Change Trace
<!-- DYNAMIC FILE — updated by AI agents after each meaningful implementation sub-step -->
<!-- Newest entries first -->

### 2026-12-10 — Round-Flow Cohesion Fixes (v2.7.0)
- **What Changed**:
  - `src/sim/core.js`: integer-frame hero cooldown with guaranteed `cooldownReady` on the zero frame; shared `BARREL_*` constants + `getBarrelSpikeEdge()`; barrel warn/touch driven by one geometry pipeline and gated on `player.stuck`; `barrelWarned` re-arm flag; snapshot exposes cooldown total, barrel catch-up/warned, stop cause; `SIM_VERSION` → `2.7.0-sim1`.
  - `src/sim/replay.js`: validates `multiplayer` mode and `timeout` cause; `verifyReplay` resolves `heroDiff` via the mode's `defaultHeroDiff`; replay loop drains final-tick inputs.
  - `src/template.html`: cooldown UI reconciled from sim state each sync with state-transition ready flash; renderer uses shared barrel geometry; `endGame` honors sim dead-state on timeout; 2P Versus start card, leaderboard bucket/tab; `startGame`/`startReplay` use unified mode-config resolution.
  - `src/bridge/contract.js`: restored missing module required by `scripts/build.js` (extracted from the previously built `index.html`).
  - `tests/run_m5_round_flow.js`: new 12-test regression suite; `tests/run_m3_s1_pure_sim.js` probe synced to the expanded snapshot schema.
- **Why**: Repair breakpoints between trap placement, stuck-chase, and settlement; guarantee replay reproducibility and stable long-run performance.
- **Affected Areas**: Pure simulation, replay encode/verify, storage round-trip, single-file UI, build pipeline, automated tests.
- **Risks / Follow-ups**: Pre-M3 legacy suites (`run_m1_*`, `run_m2_*`) still fail on the removed `update(dt)` architecture and remain superseded by M3–M5; consider retiring or rewriting them against the pure-sim API.


## Entry Template
### 2026-11-24 — v2.0 Release (Steps 1–4 Completed)
- Implemented `BASE_MODE`/`MODES` registry, atomic spawners, story hook, opt-in lore card, and reversible responsive zoom floor (Step 1).
- Implemented Hero mode 3 inline-SVG buttons (Pit, Bush, Purple Hero), shared deterministic cooldown with refill-wipe animation and tweakable `cooldownScale: 0.75`, Havoc / Min Havoc HUD, and `VILLAGE SAVED!` end screen (Step 2).
- Embedded trained `[21, 64, 64, 5]` DQN RL bot (`RL_WEIGHTS_B64`) with step-level `no-op` key-release fix (Step 3).
- Verified 24/24 automated tests (10 legacy non-regression + 14 Hero/RL/cooldown checks) and synced repo + Drive documentation (Step 4).

```
### [TIMESTAMP] — <Change Title>
- **What Changed**: 
- **Why**: 
- **Affected Areas**: 
- **Related Commit**: 
- **Risks / Follow-ups**: 
```

---

### [2026-07-08 02:50 IST] — Full repo audit: fixed CI and documentation drift
- **What Changed**: Replaced stub `.github/workflows/ci.yml` with a working Playwright smoke test; filled in TODO/TIMESTAMP placeholders in `.github/copilot-instructions.md` and `docs/ai/engineering-rules.md`; backfilled `docs/ai/decision-log.md` with 4 real decisions already referenced by `architecture.md`; backfilled `docs/ai/mistakes.md` with the CI failure and doc-drift findings; rewrote `docs/ai/testing-strategy.md` to describe the actual Playwright approach instead of a generic TODO stub.
- **Why**: User requested a full audit for discrepancies/misrepresentations across the repo (title, docs, everything) and asked for all CI errors to be fixed. Found and corrected 5 distinct sync/drift issues.
- **Affected Areas**: `.github/workflows/ci.yml`, `.github/copilot-instructions.md`, `docs/ai/engineering-rules.md`, `docs/ai/decision-log.md`, `docs/ai/mistakes.md`, `docs/ai/testing-strategy.md`
- **Related Commit**: See commit history on `main` around 2026-07-08 02:50 IST
- **Risks / Follow-ups**: Should verify the new CI workflow produces a green run on the next push; consider extending the Playwright smoke test to cover bush/pit/barrel collision scenarios in future CI runs, not just start/score/jump.

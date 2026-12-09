import assert from "node:assert/strict";
import test from "node:test";

import {
  BLOCK_ID,
  blockDef,
  isFluidBlock,
  isMineableBlock,
} from "../../chunk.js/play.js";
import { createBulkMiningController } from "../bulk-mining-controller.js";
import { createMiningController } from "../mining-controller.js";
import { createSupportCollapseMiningPlanner } from "../support-collapse-plan.js";

test("bulk confirm merges the whole selection and its collapse into one submission", () => {
  const world = new Map([
    ["0,10,0", BLOCK_ID.dirt],
    ["1,10,0", BLOCK_ID.dirt],
    ["0,11,0", BLOCK_ID.gravel],
    ["0,12,0", BLOCK_ID.gravel],
  ]);
  const submissions = [];
  const controller = createBulkMiningController({
    chunks: chunkStore(world),
    blockDef,
    isFluidBlock,
    isMineableBlock,
    planSubmission: (blocks) => plannerFor(world).forSelection(blocks),
    submitBlocks(blocks, options) {
      submissions.push({ blocks, options });
      return { txId: "bulk-tx-1" };
    },
  });

  controller.setEnabled(true, { quiet: true });
  controller.selectAtHit(hit(0, 10, 0));
  controller.selectAtHit(hit(1, 10, 0));
  assert.equal(controller.snapshot().count, 2);

  const pending = controller.confirm();

  assert.deepEqual(pending, { txId: "bulk-tx-1" });
  assert.equal(submissions.length, 1);
  const submitted = submissions[0].blocks;
  assert.deepEqual(submitted.map(key), ["0,10,0", "1,10,0", "0,11,0", "0,12,0"]);
  assert.deepEqual(submissions[0].options.collapseBlocks.map(key), ["0,11,0", "0,12,0"]);
  assert.equal(controller.snapshot().phase, "idle");
});

test("the clicked corner block always leads the merged submission", () => {
  const world = new Map([
    ["0,10,0", BLOCK_ID.dirt],
    ["1,10,0", BLOCK_ID.dirt],
  ]);
  const submissions = [];
  const controller = createBulkMiningController({
    chunks: chunkStore(world),
    blockDef,
    isFluidBlock,
    isMineableBlock,
    planSubmission: (blocks) => plannerFor(world).forSelection(blocks),
    submitBlocks(blocks) {
      submissions.push(blocks);
      return { txId: "bulk-tx-2" };
    },
  });

  controller.setEnabled(true, { quiet: true });
  controller.selectAtHit(hit(1, 10, 0));
  controller.selectAtHit(hit(0, 10, 0));
  controller.confirm();

  assert.equal(submissions.length, 1);
  assert.deepEqual(submissions[0].map(key), ["1,10,0", "0,10,0"]);
});

test("collapse blocks are batched by adjacency to the committed blocks", () => {
  const world = new Map([
    ["0,10,0", BLOCK_ID.dirt],
    ["0,11,0", BLOCK_ID.gravel],
    ["0,12,0", BLOCK_ID.gravel],
    ["0,13,0", BLOCK_ID.gravel],
  ]);
  const plan = plannerFor(world).forSelection([selectionBlock(0, 10, 0, BLOCK_ID.dirt)]);

  assert.equal(plan.kind, "support-collapse");
  assert.deepEqual(plan.blocks.map(key), ["0,10,0", "0,11,0", "0,12,0", "0,13,0"]);
  assert.equal(plan.collapseBatches.length, 3);
  assert.deepEqual(plan.collapseBatches[0].blocks.map(key), ["0,11,0"]);
  assert.equal(plan.collapseBatches[0].supportAnchor.worldY, 10);
  assert.deepEqual(plan.collapseBatches[1].blocks.map(key), ["0,12,0"]);
  assert.equal(plan.collapseBatches[1].supportAnchor.worldY, 11);
  assert.deepEqual(plan.collapseBatches[2].blocks.map(key), ["0,13,0"]);
  assert.equal(plan.collapseBatches[2].supportAnchor.worldY, 12);

  const committed = new Set([key(plan.blocks[0])]);
  for (const batch of plan.collapseBatches) {
    assert.ok(
      batch.blocks.every((block) => isAdjacentToAny(block, committed)),
      "every batch must touch the already committed blocks",
    );
    for (const block of batch.blocks) committed.add(key(block));
  }
});

test("a collapse over the block limit rejects the whole batch and keeps the selection adjustable", () => {
  const world = new Map([
    ["0,10,0", BLOCK_ID.dirt],
    ["1,10,0", BLOCK_ID.dirt],
    ["2,10,0", BLOCK_ID.dirt],
    ["2,9,0", BLOCK_ID.stone],
    ["0,11,0", BLOCK_ID.gravel],
    ["0,12,0", BLOCK_ID.gravel],
  ]);
  const statuses = [];
  const submissions = [];
  const planner = plannerFor(world, { maxBlocks: 4 });
  const controller = createBulkMiningController({
    chunks: chunkStore(world),
    blockDef,
    isFluidBlock,
    isMineableBlock,
    planSubmission: (blocks) => planner.forSelection(blocks),
    onStatus: (message) => statuses.push(message),
    submitBlocks(blocks) {
      submissions.push(blocks);
      return { txId: `bulk-tx-${submissions.length}` };
    },
  });

  controller.setEnabled(true, { quiet: true });
  controller.selectAtHit(hit(0, 10, 0));
  controller.selectAtHit(hit(2, 10, 0));

  assert.equal(controller.confirm(), null);
  assert.equal(submissions.length, 0, "a blocked plan must not create any pending record");
  assert.match(statuses.at(-1), /exceeds the 4-block/i);
  const rejected = controller.snapshot();
  assert.equal(rejected.phase, "ready");
  assert.equal(rejected.canConfirm, true, "selection stays adjustable after a rejected confirm");

  // Adjust the volume down to two blocks; the smaller plan fits the limit.
  controller.selectAtHit(hit(0, 10, 0));
  controller.selectAtHit(hit(1, 10, 0));
  const pending = controller.confirm();

  assert.deepEqual(pending, { txId: "bulk-tx-1" });
  assert.equal(submissions.length, 1, "the adjusted selection is submitted exactly once");
  assert.deepEqual(submissions[0].map(key), ["0,10,0", "1,10,0", "0,11,0", "0,12,0"]);
});

test("a collapse crossing too many chunks reports the chunk limit distinctly", () => {
  const world = new Map([
    ["0,10,0", BLOCK_ID.dirt],
    ["16,10,0", BLOCK_ID.dirt],
    ["32,10,0", BLOCK_ID.dirt],
    ["48,10,0", BLOCK_ID.dirt],
  ]);
  const statuses = [];
  const submissions = [];
  const controller = createBulkMiningController({
    chunks: chunkStore(world),
    blockDef,
    isFluidBlock,
    isMineableBlock,
    planSubmission: (blocks) => plannerFor(world).forSelection(blocks),
    onStatus: (message) => statuses.push(message),
    submitBlocks(blocks) {
      submissions.push(blocks);
      return { txId: "bulk-tx" };
    },
  });

  controller.setEnabled(true, { quiet: true });
  controller.selectAtHit(hit(0, 10, 0));
  controller.selectAtHit(hit(48, 10, 0));

  assert.equal(controller.confirm(), null);
  assert.equal(submissions.length, 0);
  assert.match(statuses.at(-1), /crosses more than 3 chunks/i);
  assert.doesNotMatch(statuses.at(-1), /block/i);
  assert.equal(controller.snapshot().phase, "ready");
});

test("a rejected submission leaves no stale state and never double-submits", () => {
  const world = new Map([
    ["0,10,0", BLOCK_ID.dirt],
    ["1,10,0", BLOCK_ID.dirt],
  ]);
  const statuses = [];
  const submissions = [];
  let attempts = 0;
  const controller = createBulkMiningController({
    chunks: chunkStore(world),
    blockDef,
    isFluidBlock,
    isMineableBlock,
    planSubmission: (blocks) => plannerFor(world).forSelection(blocks),
    onStatus: (message) => statuses.push(message),
    submitBlocks(blocks) {
      attempts += 1;
      if (attempts === 1) return null;
      submissions.push(blocks);
      return { txId: "bulk-tx-retry" };
    },
  });

  controller.setEnabled(true, { quiet: true });
  controller.selectAtHit(hit(0, 10, 0));
  controller.selectAtHit(hit(1, 10, 0));

  assert.equal(controller.confirm(), null);
  assert.match(statuses.at(-1), /rejected/i);
  const afterFailure = controller.snapshot();
  assert.equal(afterFailure.phase, "ready");
  assert.equal(afterFailure.canConfirm, true);

  const pending = controller.confirm();
  assert.deepEqual(pending, { txId: "bulk-tx-retry" });
  assert.equal(attempts, 2);
  assert.equal(submissions.length, 1, "exactly one submission reaches the pending queue");
  assert.deepEqual(submissions[0].map(key), ["0,10,0", "1,10,0"]);
  assert.equal(controller.snapshot().phase, "idle");
});

test("selection planning cost grows linearly with the block count", () => {
  const measure = (selectionSize) => {
    let reads = 0;
    const world = new Map();
    for (let x = 0; x < selectionSize; x += 1) {
      world.set(`${x},10,0`, BLOCK_ID.dirt);
      world.set(`${x},11,0`, BLOCK_ID.gravel);
    }
    const chunks = {
      chunkSize: 16,
      getBlockAtWorld(x, y, z) {
        reads += 1;
        return world.get(`${x},${y},${z}`) ?? BLOCK_ID.air;
      },
      getDeltaAtWorld() {
        reads += 1;
        return null;
      },
    };
    const planner = createSupportCollapseMiningPlanner({
      chunks,
      blockDef,
      isFluidBlock,
      isMineableBlock,
      blockAirId: BLOCK_ID.air,
      maxBlocks: 100000,
      maxChunks: 1000,
    });
    const selection = [];
    for (let x = 0; x < selectionSize; x += 1) {
      selection.push(selectionBlock(x, 10, 0, BLOCK_ID.dirt));
    }
    const plan = planner.forSelection(selection);
    assert.equal(plan.kind, "support-collapse");
    assert.equal(plan.blocks.length, selectionSize * 2);
    return reads;
  };

  const small = measure(100);
  const large = measure(200);
  assert.ok(
    large < small * 2.6,
    `expected near-linear planning reads, got ${small} -> ${large}`,
  );
});

test("queueBatchMine rejects an oversized merged batch atomically", () => {
  const harness = createMiningHarness({ maxBatchBlocks: 2 });
  const blocks = [
    miningBlock(2, 10, 3, 7),
    miningBlock(3, 10, 3, 8),
    miningBlock(4, 10, 3, 7),
  ];

  const pending = harness.controller.queueBatchMine(blocks, { authorization: "debug" });

  assert.equal(pending, null);
  assert.equal(harness.controller.pendingCount(), 0, "no pending record may survive a rejected batch");
  assert.equal(harness.gameState.playerProfile.minedBlocks, 0);
  assert.match(harness.calls.status.at(-1), /exceeds the 2-block/i);
  assert.equal(harness.blockIdAt(2, 10, 3), 7);
  assert.equal(harness.blockIdAt(3, 10, 3), 8);
  assert.equal(harness.blockIdAt(4, 10, 3), 7);
});

test("a merged bulk pending keeps world, rewards and records consistent", () => {
  const harness = createMiningHarness();
  const selection = [miningBlock(2, 10, 3, 7), miningBlock(3, 10, 3, 8)];
  const collapse = [miningBlock(2, 11, 3, 9), miningBlock(2, 12, 3, 9)];
  const merged = [...selection, ...collapse];

  const pending = harness.controller.queueBatchMine(merged, {
    authorization: "debug",
    collapseBlocks: collapse,
    collapseBatches: [
      { wave: 1, supportAnchor: selection[0], blocks: [collapse[0]] },
      { wave: 2, supportAnchor: collapse[0], blocks: [collapse[1]] },
    ],
    rewardBlocks: [selection[0], collapse[0]],
  });

  assert.equal(pending.miningKind, "debug-bulk");
  assert.equal(pending.minedBlockCount, 4);
  assert.deepEqual(pending.blocks.map(key), merged.map(key));
  assert.deepEqual(pending.collapseBlocks.map(key), collapse.map(key));
  assert.equal(pending.collapseBatches.length, 2);
  assert.deepEqual(pending.collapseBatches[0].blocks.map(key), [key(collapse[0])]);
  assert.equal(pending.collapseBatches[0].supportAnchor.worldY, 10);
  assert.deepEqual(pending.rewardBlocks.map(key), [key(selection[0]), key(collapse[0])]);
  assert.equal(pending.pendingDeltas.length, 4);
  assert.equal(harness.gameState.playerProfile.minedBlocks, 4);

  // Rollback restores every counter and never touches the world.
  harness.controller.rollbackTx(pending.txId);
  assert.equal(harness.controller.pendingCount(), 0);
  assert.equal(harness.gameState.playerProfile.minedBlocks, 0);
  for (const block of merged) {
    assert.equal(harness.blockIdAt(block.worldX, block.worldY, block.worldZ), block.blockId);
  }

  // Re-submission after the rollback is a fresh single pending record.
  const retry = harness.controller.queueBatchMine(merged, {
    authorization: "debug",
    collapseBlocks: collapse,
  });
  assert.equal(harness.controller.pendingCount(), 1);
  harness.controller.confirmTx(retry.txId);
  assert.equal(harness.controller.pendingCount(), 0);
  for (const block of merged) {
    assert.equal(harness.blockIdAt(block.worldX, block.worldY, block.worldZ), 0);
  }
  assert.equal(harness.gameState.playerProfile.confirmedMines, 4);
});

function plannerFor(world, options = {}) {
  return createSupportCollapseMiningPlanner({
    chunks: chunkStore(world),
    blockDef,
    isFluidBlock,
    isMineableBlock,
    blockAirId: BLOCK_ID.air,
    ...options,
  });
}

function chunkStore(world) {
  return {
    chunkSize: 16,
    getBlockAtWorld(x, y, z) {
      return world.get(`${x},${y},${z}`) ?? BLOCK_ID.air;
    },
    getDeltaAtWorld() {
      return null;
    },
  };
}

function hit(worldX, worldY, worldZ) {
  return { hit: true, worldX, worldY, worldZ };
}

function selectionBlock(worldX, worldY, worldZ, blockId) {
  const def = blockDef(blockId);
  return {
    hit: true,
    worldX,
    worldY,
    worldZ,
    blockId,
    resourceId: def.resourceId,
    materialId: def.materialId,
  };
}

function miningBlock(worldX, worldY, worldZ, blockId) {
  return {
    hit: true,
    worldX,
    worldY,
    worldZ,
    chunkX: Math.floor(worldX / 16),
    chunkZ: Math.floor(worldZ / 16),
    localX: ((worldX % 16) + 16) % 16,
    localY: worldY,
    localZ: ((worldZ % 16) + 16) % 16,
    blockId,
    resourceId: blockId * 10,
    materialId: blockId,
    faceX: 0,
    faceY: 1,
    faceZ: 0,
  };
}

function createMiningHarness({ maxBatchBlocks } = {}) {
  const blocks = new Map();
  const calls = { status: [], apply: [], confirm: [], rollback: [] };
  const gameState = {
    hotbarSlots: [{
      itemId: "forged_item",
      kind: "forged",
      durability: 20,
      maxDurability: 20,
      custodySource: "equipment",
      equipmentSlot: 0,
      itemPda: "11111111111111111111111111111112",
    }],
    selectedToolIndex: 0,
    playerProfile: { minedBlocks: 0, confirmedMines: 0, resourcesCollected: 0, rolledBackMines: 0 },
    getSelectedToolSlot() {
      return { index: this.selectedToolIndex, slot: this.hotbarSlots[this.selectedToolIndex] };
    },
    isUsableMiningToolSlot: (slot) => Boolean(slot?.durability > 0),
    saveHotbarSlots() {},
    savePlayerProfile() {},
  };
  const chunks = {
    getBlockAtWorld(x, y, z) {
      return blocks.get(`${x},${y},${z}`) ?? 0;
    },
    applyPendingDelta(deltas, txId) {
      calls.apply.push({ txId, deltas });
      for (const delta of deltas) blocks.set(key(delta), delta.blockId);
    },
    confirmPendingDelta(txId) {
      calls.confirm.push(txId);
    },
    rollbackPendingDelta(txId) {
      calls.rollback.push(txId);
    },
  };
  const controller = createMiningController({
    gameState,
    chunks,
    getHit: () => ({ hit: false }),
    blockDef: (blockId) => ({ name: `Block ${blockId}`, hardness: 1, resourceId: blockId * 10, materialId: blockId }),
    isFluidBlock: () => false,
    isMineableBlock: (blockId) => blockId !== 0,
    blockAirId: 0,
    canMine: () => true,
    onStatus: (message) => calls.status.push(message),
    ...(maxBatchBlocks ? { maxBatchBlocks } : {}),
  });
  const seed = (...entries) => {
    for (const entry of entries) blocks.set(key(entry), entry.blockId);
  };
  seed(
    miningBlock(2, 10, 3, 7),
    miningBlock(3, 10, 3, 8),
    miningBlock(4, 10, 3, 7),
    miningBlock(2, 11, 3, 9),
    miningBlock(2, 12, 3, 9),
  );
  return {
    controller,
    chunks,
    calls,
    gameState,
    blockIdAt: (x, y, z) => blocks.get(`${x},${y},${z}`) ?? 0,
  };
}

function isAdjacentToAny(block, committedKeys) {
  const offsets = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  return offsets.some(([dx, dy, dz]) => committedKeys.has(`${block.worldX + dx},${block.worldY + dy},${block.worldZ + dz}`));
}

function key(block) {
  return `${Math.trunc(block.worldX)},${Math.trunc(block.worldY)},${Math.trunc(block.worldZ)}`;
}

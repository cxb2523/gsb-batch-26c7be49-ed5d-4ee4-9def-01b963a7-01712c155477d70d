/**
 * Acceptance scenarios for the road-frontage consistency task (A1–A6).
 *
 * These tests exercise the SAME paths the player uses and the SAME pure
 * judgments the simulation uses:
 *   - road add/remove through `executeClick` (ROAD / BULLDOZE tools) → applyCommands,
 *     including cost, dirty-marking and eager utility/coverage recompute;
 *   - month-scale advancement through `World.tick` (1 tick = 1 day, 30 days/month);
 *   - the growth/merge gates (`hasFrontageRoadAccess`) and the empty-zone cue
 *     (`classifyEmptyZoneSpawnBlock`) fed by the REAL PowerMap;
 *   - month-to-month verdict stability and tick-cost boundedness under churn.
 *
 * Each describe block is tagged with its acceptance id (A1..A6) so a slice can
 * be run with `npx vitest run game/core/frontageConsistency.acceptance.test.ts -t A1`.
 */
import { describe, it, expect } from 'vitest';
import {
  World,
  ZONE_GROWTH_INTERVAL,
  ZONE_MAX_LEVEL,
  DAYS_PER_MONTH,
} from './World';
import { TileType, createTile } from './Tile';
import {
  classifyEmptyZoneSpawnBlock,
  hasFrontageRoadAccess,
  maxDensityForLot,
  getBuildingFrontageStatus,
} from './zoneGrowth';
import { inspectTile } from '../engine/inspectTile';
import { executeClick } from '../engine/CommandDispatcher';
import { Tool } from '../tools/Tool';
import { GROWTH_COOLDOWN_INTERVALS } from './growthConstants';
import { FUNDING_FULL_PER_MILLE } from './serviceFunding';
import { buildingCapacity } from './buildingCapacity';
import type { Frontage } from './buildingFootprint';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function flatWorld(w = 20, h = 12): World {
  // regenerate:false installs the flat default Terrain (buildable, non-water),
  // the same fixture every World.spawn test uses.
  return new World(w, h, { regenerate: false });
}

/** Advance exactly `n` ticks (days). */
function advanceTicks(world: World, n: number): void {
  for (let i = 0; i < n; i++) world.tick();
}

/**
 * Advance until `n` growth passes have completed — a growth pass is the tick
 * whose post-increment tickCount is a multiple of ZONE_GROWTH_INTERVAL.
 * Robust to whatever tick count the world currently sits at.
 */
function advanceGrowthPasses(world: World, n: number): void {
  for (let i = 0; i < n; i++) {
    do {
      world.tick();
    } while (world.getTick() % ZONE_GROWTH_INTERVAL !== 0);
  }
}

function setTile(world: World, x: number, y: number, type: TileType): void {
  world.getMap().setTile(x, y, createTile(x, y, type));
}

type StructureType =
  | 'power_plant'
  | 'water_tower'
  | 'police_station'
  | 'fire_station'
  | 'hospital'
  | 'school'
  | 'park';

function addStructure(
  world: World,
  type: StructureType,
  ax: number,
  ay: number,
  w: number,
  h: number,
): void {
  const footprint: Array<{ x: number; y: number }> = [];
  for (let y = ay; y < ay + h; y++) {
    for (let x = ax; x < ax + w; x++) footprint.push({ x, y });
  }
  const added = world.getStructureMap().addStructure({ type, anchor: { x: ax, y: ay }, footprint });
  expect(added).not.toBeNull();
}

/** Recompute every derived map the tick would resolve, for test fixtures. */
function recomputeAllDerived(world: World): void {
  world.markPowerDirty();
  world.markWaterDirty();
  world.markServiceDirty();
  world.markFireDirty();
  world.markHospitalDirty();
  world.markSchoolDirty();
  world.recomputePower();
  world.recomputeWater();
  world.recomputeService();
  world.recomputeFire();
  world.recomputeHospital();
  world.recomputeSchool();
  world.markLandValueDirty();
  world.recomputeLandValue();
  world.markDemandDirty();
  world.recomputeLabor();
}

/** Click a tile with a tool through the real dispatcher path. */
function clickTool(world: World, tool: Tool, x: number, y: number): void {
  const result = executeClick(tool, { x, y }, world);
  // Every scenario click must actually land a command (funds are topped up).
  expect(result.changedTiles.length).toBeGreaterThan(0);
}

/** Add a 1×1 blocker building on a zone cell (the cue classifier treats it as occupied). */
function addBlocker(world: World, c: { x: number; y: number }): void {
  const added = world.getMap().getBuildings().addBuilding({
    type: 'residential',
    footprint: [{ x: c.x, y: c.y }],
    anchor: { x: c.x, y: c.y },
    level: 1,
    density: 0,
    age: 0,
    abandoned: false,
    frontage: 'S',
    structureRect: { x: c.x, y: c.y, w: 1, h: 1 },
  });
  expect(added).not.toBeNull();
}

const allPowered = () => true;

// ---------------------------------------------------------------------------
// A1 — existing road-fronting buildings stop on road loss and resume on restore
// ---------------------------------------------------------------------------

describe('A1 — frontage loss freezes growth/merge; reconnect restores', () => {
  /**
   * One level-1 R parcel at (7,4) fronting S onto the critical road (7,5),
   * inside a fully provisioned cluster (power, water, four coverages, park,
   * and static C job bank so R demand stays strictly above the growth threshold).
   */
  function setupGrowthWorld(): World {
    const world = flatWorld(20, 12);
    world.setMoney(1_000_000);
    const map = world.getMap();

    // Road row y=5, x=0..15; the R's critical frontage tile is (7,5).
    for (let x = 0; x <= 15; x++) setTile(world, x, 5, TileType.ROAD);

    // The growing R parcel (id 0 → stagger(0) = 0).
    setTile(world, 7, 4, TileType.ZONE_RESIDENTIAL);
    expect(map.getBuildings().addExistingBuilding({
      id: 0,
      type: 'residential',
      footprint: [{ x: 7, y: 4 }],
      anchor: { x: 7, y: 4 },
      level: 1,
      density: 0,
      age: GROWTH_COOLDOWN_INTERVALS + 6,
      abandoned: false,
      frontage: 'S',
      structureRect: { x: 7, y: 4, w: 1, h: 1 },
    })).toBe(true);

    // Park directly north of the anchor for the land-value amenity term.
    addStructure(world, 'park', 7, 3, 1, 1);

    // Utilities + four services, all hung off the road row from the south.
    addStructure(world, 'power_plant', 0, 6, 2, 2); // (0,6) adj road (0,5)
    addStructure(world, 'water_tower', 2, 6, 1, 1); // (2,6) adj road (2,5)
    addStructure(world, 'police_station', 4, 6, 2, 2);
    addStructure(world, 'fire_station', 7, 6, 2, 2);
    addStructure(world, 'hospital', 10, 6, 2, 2);
    addStructure(world, 'school', 12, 6, 2, 2);

    // Static C job bank on GRASS (the zone loop never visits GRASS tiles),
    // frontage N onto the same road row: 3 × level-3 1×3 structures = 135 jobs.
    for (const x of [8, 10, 14]) {
      map.getBuildings().addExistingBuilding({
        id: 100 + x,
        type: 'commercial',
        footprint: [{ x, y: 6 }, { x, y: 7 }, { x, y: 8 }],
        anchor: { x, y: 6 },
        level: 3,
        density: 0,
        age: 0,
        abandoned: false,
        frontage: 'N',
        structureRect: { x, y: 6, w: 1, h: 3 },
      });
    }

    recomputeAllDerived(world);

    const b = map.getBuildings().getBuilding(0)!;
    expect(hasFrontageRoadAccess(b, world)).toBe(true);
    expect(world.getLandValue().getValue(7, 4)).toBeGreaterThanOrEqual(0.45);
    expect(world.getDemand().residential).toBeGreaterThan(0);
    return world;
  }

  it('A1a: demolishing the frontage road freezes level/structure/density; restoring it resumes growth', () => {
    const world = setupGrowthWorld();
    const map = world.getMap();

    // Sanity: with the road present the fixture is growth-ready — one growth
    // pass levels the parcel 1 → 2 (proves the harness observes growth at all).
    advanceGrowthPasses(world, 1);
    expect(map.getBuildings().getBuilding(0)!.level).toBe(2);
    const frozenSnapshot = {
      level: map.getBuildings().getBuilding(0)!.level,
      density: map.getBuildings().getBuilding(0)!.density,
      structureRect: { ...map.getBuildings().getBuilding(0)!.structureRect },
      age: map.getBuildings().getBuilding(0)!.age,
    };

    // Player demolishes the ONE road tile the building fronts.
    clickTool(world, Tool.BULLDOZE, 7, 5);
    expect(map.getTile(7, 5)?.type).toBe(TileType.DIRT);
    expect(hasFrontageRoadAccess(map.getBuildings().getBuilding(0)!, world)).toBe(false);

    // Advance THREE months (90 days ≈ 11 growth passes). The DIRT scar heals
    // to grass on the first tick; the road stays absent.
    advanceTicks(world, DAYS_PER_MONTH * 3);

    const frozen = map.getBuildings().getBuilding(0)!;
    expect(frozen.level).toBe(frozenSnapshot.level);
    expect(frozen.density).toBe(frozenSnapshot.density);
    expect(frozen.structureRect).toEqual(frozenSnapshot.structureRect);
    // The frontage gate `continue`s before age++ while road access is gone.
    expect(frozen.age).toBe(frozenSnapshot.age);
    expect(hasFrontageRoadAccess(frozen, world)).toBe(false);
    // The month settlements kept full funding (treasury topped up), so the
    // freeze is attributable to frontage, not budget.
    expect(world.getServiceFundingPerMille()).toBe(FUNDING_FULL_PER_MILLE);

    // Player lays the road back IN PLACE through the road tool.
    clickTool(world, Tool.ROAD, 7, 5);
    expect(map.getTile(7, 5)?.type).toBe(TileType.ROAD);
    expect(hasFrontageRoadAccess(map.getBuildings().getBuilding(0)!, world)).toBe(true);

    // The level-up reset age to 0; id 0's cooldown is 8 growth opportunities
    // (stagger(0)=0). Ten passes clear it and the next level-up fires.
    advanceGrowthPasses(world, 10);
    const resumed = map.getBuildings().getBuilding(0)!;
    expect(resumed.level).toBeGreaterThan(frozenSnapshot.level);
  });

  it('A1b: a built-out merge pair does not merge while its frontage road is gone and merges after restore', () => {
    // Compact copy of the proven World.merge strip geometry: two built-out R
    // parcels at (8,1)/(9,1), frontage S onto road row y=2, with the full
    // utility/service/job-bank fixture so the pair is merge-eligible.
    const W = 24;
    const H = 8;
    const ROAD_Y = 2;
    const R_Y = 1;
    const X0 = 8;
    const world = flatWorld(W, H);
    world.setMoney(1_000_000);
    const map = world.getMap();

    for (let x = 0; x < W; x++) setTile(world, x, ROAD_Y, TileType.ROAD);
    for (let i = 0; i < 2; i++) {
      const x = X0 + i;
      setTile(world, x, R_Y, TileType.ZONE_RESIDENTIAL);
      addStructure(world, 'park', x, 0, 1, 1);
      expect(map.getBuildings().addExistingBuilding({
        id: i,
        type: 'residential',
        footprint: [{ x, y: R_Y }],
        anchor: { x, y: R_Y },
        level: ZONE_MAX_LEVEL,
        density: maxDensityForLot({ x, y: R_Y, w: 1, h: 1 }, 'S' as Frontage),
        age: GROWTH_COOLDOWN_INTERVALS + 6,
        abandoned: false,
        frontage: 'S',
        structureRect: { x, y: R_Y, w: 1, h: 1 },
      })).toBe(true);
    }
    addStructure(world, 'power_plant', 0, 3, 2, 2);
    addStructure(world, 'hospital', 4, 3, 2, 2);
    addStructure(world, 'police_station', 6, 3, 2, 2);
    addStructure(world, 'fire_station', 13, 3, 2, 2);
    addStructure(world, 'school', 15, 3, 2, 2);
    addStructure(world, 'water_tower', 23, 3, 1, 1);
    for (const x of [2, 3, 8, 9, 10, 11, 12, 17, 18, 19, 20, 21, 22]) {
      map.getBuildings().addExistingBuilding({
        id: 100 + x,
        type: 'commercial',
        footprint: [{ x, y: 3 }, { x, y: 4 }, { x, y: 5 }],
        anchor: { x, y: 3 },
        level: 3,
        density: 0,
        age: 0,
        abandoned: false,
        frontage: 'N',
        structureRect: { x, y: 3, w: 1, h: 3 },
      });
    }
    recomputeAllDerived(world);
    expect(world.getDemand().residential).toBeGreaterThan(0);
    expect(buildingCapacity(map.getBuildings().getBuilding(0)!)).toBe(35);

    // Remove exactly the two road tiles the pair fronts.
    clickTool(world, Tool.BULLDOZE, X0, ROAD_Y);
    clickTool(world, Tool.BULLDOZE, X0 + 1, ROAD_Y);
    expect(hasFrontageRoadAccess(map.getBuildings().getBuilding(0)!, world)).toBe(false);
    expect(hasFrontageRoadAccess(map.getBuildings().getBuilding(1)!, world)).toBe(false);

    // Three growth passes (~24 days) with the road absent: no consolidation.
    advanceGrowthPasses(world, 3);
    expect(map.getBuildings().getBuilding(0)).not.toBeNull();
    expect(map.getBuildings().getBuilding(1)).not.toBeNull();
    expect([...map.getBuildings().iterBuildings()].filter((b) => b.type === 'residential')).toHaveLength(2);

    // Restore both frontage tiles in place.
    clickTool(world, Tool.ROAD, X0, ROAD_Y);
    clickTool(world, Tool.ROAD, X0 + 1, ROAD_Y);
    expect(hasFrontageRoadAccess(map.getBuildings().getBuilding(0)!, world)).toBe(true);
    expect(hasFrontageRoadAccess(map.getBuildings().getBuilding(1)!, world)).toBe(true);

    // The pair merges on a subsequent growth pass (the first post-restore pass
    // already clears the seeded cooldown; allow slack for settlement ordering).
    let merged = false;
    for (let g = 0; g < 5 && !merged; g++) {
      advanceGrowthPasses(world, 1);
      const r = [...map.getBuildings().iterBuildings()].filter((b) => b.type === 'residential');
      if (r.length === 1) {
        merged = true;
        expect(r[0].footprint).toHaveLength(2);
        expect(r[0].frontage).toBe('S');
      }
    }
    expect(merged).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// A2 — empty-zone road/power cues match actual spawn reachability
// ---------------------------------------------------------------------------

describe('A2 — empty-zone cues agree with spawnability', () => {
  const powerPredicate = (world: World) => {
    const pw = world.getPowerMap();
    return (x: number, y: number) => pw.isPowered(x, y);
  };

  it('A2a: a tile walled off by an occupied frontage cell reports road even with power everywhere', () => {
    const world = flatWorld(10, 10);
    // Vertical R strip (2,0)..(2,3), road at (2,4); the frontage cell (2,3)
    // already holds a building, so no lot can reach the back tile (2,2).
    for (let y = 0; y <= 3; y++) setTile(world, 2, y, TileType.ZONE_RESIDENTIAL);
    setTile(world, 2, 4, TileType.ROAD);
    addStructure(world, 'power_plant', 3, 4, 2, 2); // (3,4) adj road (2,4)
    world.recomputePower();
    expect(world.getPowerMap().isPowered(2, 4)).toBe(true);

    addBlocker(world, { x: 2, y: 3 });
    expect(classifyEmptyZoneSpawnBlock({ x: 2, y: 2 }, world, allPowered)).toBe('road');
    // The real-power predicate agrees with the all-powered injection here.
    expect(classifyEmptyZoneSpawnBlock({ x: 2, y: 2 }, world, powerPredicate(world))).toBe('road');
  });

  it('A2b: a cell beyond LOT_MAX_DEPTH reports road even when every seed is powered', () => {
    const world = flatWorld(10, 10);
    // 1×5 strip (2,0)..(2,4), road at (2,5). The lot depth cap is 4 cells
    // total, so the farthest cell (2,0) is unreachable; (2,1) (depth 3) is covered.
    for (let y = 0; y <= 4; y++) setTile(world, 2, y, TileType.ZONE_RESIDENTIAL);
    setTile(world, 2, 5, TileType.ROAD);
    addStructure(world, 'power_plant', 3, 5, 2, 2);
    world.recomputePower();

    expect(classifyEmptyZoneSpawnBlock({ x: 2, y: 0 }, world, allPowered)).toBe('road');
    expect(classifyEmptyZoneSpawnBlock({ x: 2, y: 1 }, world, allPowered)).toBeNull();
  });

  it('A2c: a road-fronted but unpowered tile reports power; powering the road clears the cue and spawns', () => {
    const world = flatWorld(10, 10);
    setTile(world, 4, 4, TileType.ZONE_RESIDENTIAL);
    setTile(world, 4, 5, TileType.ROAD);
    world.recomputePower(); // no plant → the real PowerMap is all-zero
    expect(world.getPowerMap().isPowered(4, 5)).toBe(false);
    expect(classifyEmptyZoneSpawnBlock({ x: 4, y: 4 }, world, powerPredicate(world))).toBe('power');

    // Connect a plant next to the road through the real structure path.
    addStructure(world, 'power_plant', 5, 5, 2, 2); // (5,5) adj road (4,5)
    world.markPowerDirty();
    world.recomputePower();
    expect(world.getPowerMap().isPowered(4, 4)).toBe(true); // halo around powered road
    expect(classifyEmptyZoneSpawnBlock({ x: 4, y: 4 }, world, powerPredicate(world))).toBeNull();

    // The simulation actually spawns a building there on the next growth pass.
    advanceGrowthPasses(world, 1);
    expect(world.getMap().getBuildings().getBuildingAt(4, 4)).not.toBeNull();
  });

  it('A2d: classifier verdicts predict the real first growth pass across mixed districts', () => {
    const world = flatWorld(24, 12);
    const map = world.getMap();

    // District 1 at x=2: zone (2,2), road (2,3), plant at (3,3) → powered → spawn.
    setTile(world, 2, 2, TileType.ZONE_RESIDENTIAL);
    setTile(world, 2, 3, TileType.ROAD);
    addStructure(world, 'power_plant', 3, 3, 2, 2);

    // District 2 at x=8: zone (8,2), road (8,3), NO plant → power-blocked.
    setTile(world, 8, 2, TileType.ZONE_RESIDENTIAL);
    setTile(world, 8, 3, TileType.ROAD);

    // District 3 at x=14: strip (14,0)..(14,3), road (14,4), blocker at (14,3).
    for (let y = 0; y <= 3; y++) setTile(world, 14, y, TileType.ZONE_RESIDENTIAL);
    setTile(world, 14, 4, TileType.ROAD);
    addStructure(world, 'power_plant', 15, 4, 2, 2);
    addBlocker(world, { x: 14, y: 3 });
    // A small level-1 C job source keeps citywide R demand positive despite the
    // blocker's workforce (the empty-city bootstrap only applies with zero
    // buildings; the blocker is itself a residential building). Level 1 is the
    // abandonment floor, so the bare spur cannot condemn this job source.
    setTile(world, 14, 5, TileType.ROAD); // spur connected to (14,4)
    map.getBuildings().addExistingBuilding({
      id: 900,
      type: 'commercial',
      footprint: [{ x: 14, y: 6 }, { x: 14, y: 7 }, { x: 14, y: 8 }],
      anchor: { x: 14, y: 6 },
      level: 1,
      density: 0,
      age: 0,
      abandoned: false,
      frontage: 'N',
      structureRect: { x: 14, y: 6, w: 1, h: 1 },
    });

    world.markPowerDirty();
    world.recomputePower();
    world.markDemandDirty();
    world.recomputeLabor();

    const pw = powerPredicate(world);
    expect(classifyEmptyZoneSpawnBlock({ x: 2, y: 2 }, world, pw)).toBeNull();
    expect(classifyEmptyZoneSpawnBlock({ x: 8, y: 2 }, world, pw)).toBe('power');
    expect(classifyEmptyZoneSpawnBlock({ x: 14, y: 2 }, world, pw)).toBe('road');

    advanceGrowthPasses(world, 1);

    expect(map.getBuildings().getBuildingAt(2, 2)).not.toBeNull(); // ready spawned
    expect(map.getBuildings().getBuildingAt(8, 2)).toBeNull(); // power-blocked
    expect(map.getBuildings().getBuildingAt(14, 2)).toBeNull(); // road-blocked
    expect(map.getBuildings().getBuildingAt(14, 3)).not.toBeNull(); // the blocker itself
  });
});

// ---------------------------------------------------------------------------
// A3 — verdicts are stable across months when the road network is unchanged
// ---------------------------------------------------------------------------

describe('A3 — frontage/hint verdicts do not drift month to month', () => {
  it('A3: monthly snapshots of the gate and every empty-zone cue are identical over 6 months', () => {
    const world = setupStabilityWorld();
    const map = world.getMap();

    const snapshot = () => ({
      roads: [...map.iterateTiles()]
        .filter((t) => t.type === TileType.ROAD)
        .map((t) => `${t.x},${t.y}`)
        .sort(),
      gates: [...map.getBuildings().iterBuildings()]
        .map((b) => ({ id: b.id, frontage: b.frontage, has: hasFrontageRoadAccess(b, world) }))
        .sort((a, b) => a.id - b.id),
      cues: [...map.iterateTiles()]
        .filter((t) => isZone(t.type))
        .filter((t) => map.getBuildings().getBuildingAt(t.x, t.y) === null)
        .map((t) => {
          const block = classifyEmptyZoneSpawnBlock(
            { x: t.x, y: t.y },
            world,
            (x, y) => world.getPowerMap().isPowered(x, y),
          );
          return `${t.x},${t.y}:${String(block)}`;
        })
        .sort(),
    });

    const month0 = JSON.stringify(snapshot());
    const series = [month0];
    for (let m = 1; m <= 6; m++) {
      advanceTicks(world, DAYS_PER_MONTH); // 30 days = one month
      const snap = JSON.stringify(snapshot());
      series.push(snap);
      expect(snap).toBe(month0); // no drift / jitter while roads are untouched
    }
    expect(world.getTick()).toBe(180);
    expect(new Set(series).size).toBe(1);
  });
});

function isZone(type: TileType): boolean {
  return type === TileType.ZONE_RESIDENTIAL || type === TileType.ZONE_COMMERCIAL || type === TileType.ZONE_INDUSTRIAL;
}

/**
 * Fixed city for A3: one powered road row with an R building (no job source →
 * demand stays zero, so the month run does not spawn/merge and perturb the
 * measured verdict set), plus empty tiles covering null/'power'/'road' cues.
 */
function setupStabilityWorld(): World {
  const world = flatWorld(16, 10);
  world.setMoney(1_000_000);
  const map = world.getMap();

  // Main powered road row y=5, x=0..15 (plant at (0,6)).
  for (let x = 0; x < 16; x++) setTile(world, x, 5, TileType.ROAD);
  addStructure(world, 'power_plant', 0, 6, 2, 2);

  // Active R building at (4,4) fronting S onto (4,5).
  setTile(world, 4, 4, TileType.ZONE_RESIDENTIAL);
  expect(map.getBuildings().addExistingBuilding({
    id: 0,
    type: 'residential',
    footprint: [{ x: 4, y: 4 }],
    anchor: { x: 4, y: 4 },
    level: 1,
    density: 0,
    age: 0,
    abandoned: false,
    frontage: 'S',
    structureRect: { x: 4, y: 4, w: 1, h: 1 },
  })).toBe(true);

  // Null cue: powered adjacent R at (8,4) (the whole row is powered).
  setTile(world, 8, 4, TileType.ZONE_RESIDENTIAL);

  // 'power' cue: isolated road (1,1) with R tile (1,0), no plant connected.
  setTile(world, 1, 0, TileType.ZONE_RESIDENTIAL);
  setTile(world, 1, 1, TileType.ROAD);

  // 'road' cue: strip (10,0)..(10,2), road (10,3), blocker on the frontage cell.
  for (let y = 0; y <= 2; y++) setTile(world, 10, y, TileType.ZONE_RESIDENTIAL);
  setTile(world, 10, 3, TileType.ROAD);
  addBlocker(world, { x: 10, y: 2 });

  // 'road' cue for the farthest cell of a 1×5 R strip ending on the main row.
  for (let y = 0; y <= 4; y++) setTile(world, 15, y, TileType.ZONE_RESIDENTIAL);
  // (15,5) is already the main road row; (15,0) is depth 4 beyond LOT_MAX_DEPTH.

  world.markPowerDirty();
  world.recomputePower();
  world.markDemandDirty();
  world.recomputeLabor();
  return world;
}

// ---------------------------------------------------------------------------
// A4 — per-tick cost stays bounded under repeated road churn (no history growth)
// ---------------------------------------------------------------------------

describe('A4 — tick cost does not grow with the number of historical edits', () => {
  it('A4: churn cycles keep growth-block time flat across 16 add/remove cycles on a dense map', () => {
    const W = 48;
    const H = 48;
    const world = flatWorld(W, H);
    world.setMoney(1_000_000_000);
    const map = world.getMap();

    // Dense road grid: horizontal rows every 4 tiles; vertical columns every 4.
    const roadTiles: Array<{ x: number; y: number }> = [];
    for (let y = 0; y < H; y += 4) {
      for (let x = 0; x < W; x++) {
        setTile(world, x, y, TileType.ROAD);
        roadTiles.push({ x, y });
      }
    }
    for (let x = 0; x < W; x += 4) {
      for (let y = 0; y < H; y++) {
        if (map.getTile(x, y)?.type !== TileType.ROAD) {
          setTile(world, x, y, TileType.ROAD);
          roadTiles.push({ x, y });
        }
      }
    }

    // ~576 pre-existing 1×1 R buildings on odd/odd cells, each stored with the
    // first road neighbor in the canonical S>E>W>N tie-break order.
    let seeded = 0;
    const roadNeighborFrontage = (x: number, y: number): Frontage => {
      const probes: Array<[Frontage, number, number]> = [
        ['S', 0, 1],
        ['E', 1, 0],
        ['W', -1, 0],
        ['N', 0, -1],
      ];
      for (const [f, dx, dy] of probes) {
        if (map.getTile(x + dx, y + dy)?.type === TileType.ROAD) return f;
      }
      return 'S';
    };
    for (let y = 1; y < H; y += 2) {
      for (let x = 1; x < W; x += 2) {
        // Skip cells that are themselves road (odd coords never hit the 4-grid,
        // but stay defensive).
        if (map.getTile(x, y)?.type === TileType.ROAD) continue;
        setTile(world, x, y, TileType.ZONE_RESIDENTIAL);
        const frontage = roadNeighborFrontage(x, y);
        map.getBuildings().addExistingBuilding({
          id: 1000 + seeded,
          type: 'residential',
          footprint: [{ x, y }],
          anchor: { x, y },
          level: 1,
          density: 0,
          age: 0,
          abandoned: false,
          frontage,
          structureRect: { x, y, w: 1, h: 1 },
        });
        seeded++;
      }
    }
    expect(seeded).toBeGreaterThan(500);

    // Fixed churn window: 16 contiguous tiles of the y=20 horizontal road row.
    const churn = Array.from({ length: 16 }, (_, i) => ({ x: 20 + i, y: 20 }));
    for (const t of churn) expect(map.getTile(t.x, t.y)?.type).toBe(TileType.ROAD);

    const cycleMs: number[] = [];
    const CYCLES = 16;
    for (let c = 0; c < CYCLES; c++) {
      // Toggle even tiles off then on (with heal ticks between so the road tool
      // accepts the regrown grass), then odd tiles the same way. Every cycle
      // accumulates 32 player edit operations but returns the map to its shape.
      for (let i = 0; i < churn.length; i += 2) clickTool(world, Tool.BULLDOZE, churn[i].x, churn[i].y);
      advanceTicks(world, 2);
      for (let i = 0; i < churn.length; i += 2) clickTool(world, Tool.ROAD, churn[i].x, churn[i].y);

      for (let i = 1; i < churn.length; i += 2) clickTool(world, Tool.BULLDOZE, churn[i].x, churn[i].y);
      advanceTicks(world, 2);
      for (let i = 1; i < churn.length; i += 2) clickTool(world, Tool.ROAD, churn[i].x, churn[i].y);

      // Time an 8-tick block: any 8 consecutive ticks contain exactly one growth
      // pass (the full per-building frontage scan) plus dirty-map resolution.
      const t0 = performance.now();
      advanceTicks(world, ZONE_GROWTH_INTERVAL);
      cycleMs.push(performance.now() - t0);
    }

    // The map returned to its original shape and the building set is intact.
    const roadCount = [...map.iterateTiles()].filter((t) => t.type === TileType.ROAD).length;
    expect(roadCount).toBe(roadTiles.length);
    expect([...map.getBuildings().iterBuildings()]).toHaveLength(seeded);

    const median = (xs: number[]): number => {
      const s = [...xs].sort((a, b) => a - b);
      return s[Math.floor(s.length / 2)];
    };
    const early = median(cycleMs.slice(0, 4));
    const late = median(cycleMs.slice(-4));
    // Generous regression guard against O(history) accumulation: late cycles
    // must not blow up relative to early ones. The full series is logged as the
    // evidence record; the assertion only catches a real monotonic blow-up.
    console.log(`[A4] 8-tick block ms per churn cycle: ${cycleMs.map((m) => m.toFixed(2)).join(', ')}`);
    console.log(`[A4] median early=${early.toFixed(2)}ms late=${late.toFixed(2)}ms buildings=${seeded} roads=${roadCount}`);
    expect(late).toBeLessThan(Math.max(100, early * 5));
  }, 180_000);
});

// ---------------------------------------------------------------------------
// A6 — boundary / occupancy / discontinuity edge cases
// ---------------------------------------------------------------------------

describe('A6 — boundary, occupancy and discontinuity never create false reach', () => {
  it('A6a: out-of-bounds faces never count as road and never crash', () => {
    const world = flatWorld(5, 5);
    // Building pinned at the NW corner with stored frontage N (face is row -1 OOB).
    setTile(world, 0, 0, TileType.ZONE_RESIDENTIAL);
    expect(world.getMap().getBuildings().addExistingBuilding({
      id: 0,
      type: 'residential',
      footprint: [{ x: 0, y: 0 }],
      anchor: { x: 0, y: 0 },
      level: 1,
      density: 0,
      age: 0,
      abandoned: false,
      frontage: 'N',
      structureRect: { x: 0, y: 0, w: 1, h: 1 },
    })).toBe(true);
    expect(hasFrontageRoadAccess(world.getMap().getBuildings().getBuilding(0)!, world)).toBe(false);
    // An empty far-corner zone tile with no in-bounds road reports road even
    // under an all-powered predicate (power cannot manufacture frontage).
    setTile(world, 4, 4, TileType.ZONE_RESIDENTIAL);
    expect(classifyEmptyZoneSpawnBlock({ x: 4, y: 4 }, world, allPowered)).toBe('road');
  });

  it('A6b: a type discontinuity (R gap filled by C) breaks the coverage run → road', () => {
    const world = flatWorld(10, 10);
    // R at (2,0) and (2,2), C at the gap (2,1), road south of (2,2) at (2,3).
    setTile(world, 2, 0, TileType.ZONE_RESIDENTIAL);
    setTile(world, 2, 1, TileType.ZONE_COMMERCIAL);
    setTile(world, 2, 2, TileType.ZONE_RESIDENTIAL);
    setTile(world, 2, 3, TileType.ROAD);
    // The far R cell (2,0) cannot form a contiguous R lot to the road.
    expect(classifyEmptyZoneSpawnBlock({ x: 2, y: 0 }, world, allPowered)).toBe('road');
    // The road-adjacent R seed (2,2) itself is reachable and powered → no cue.
    expect(classifyEmptyZoneSpawnBlock({ x: 2, y: 2 }, world, allPowered)).toBeNull();
  });

  it('A6c: an occupied cell on every approach yields road for the center tile', () => {
    const world = flatWorld(12, 12);
    // Cross around Q=(6,6); each arm has a blocker building before its road.
    setTile(world, 6, 6, TileType.ZONE_RESIDENTIAL);
    const arms: Array<{ bx: number; by: number; rx: number; ry: number }> = [
      { bx: 6, by: 5, rx: 6, ry: 4 }, // N
      { bx: 6, by: 7, rx: 6, ry: 8 }, // S
      { bx: 5, by: 6, rx: 4, ry: 6 }, // W
      { bx: 7, by: 6, rx: 8, ry: 6 }, // E
    ];
    for (const a of arms) {
      setTile(world, a.bx, a.by, TileType.ZONE_RESIDENTIAL);
      setTile(world, a.rx, a.ry, TileType.ROAD);
      addBlocker(world, { x: a.bx, y: a.by });
    }
    expect(classifyEmptyZoneSpawnBlock({ x: 6, y: 6 }, world, allPowered)).toBe('road');
  });

  it('A6d: a building with no road on ANY face is never gate-accessible and never mutates', () => {
    const world = flatWorld(8, 8);
    setTile(world, 3, 3, TileType.ZONE_INDUSTRIAL);
    expect(world.getMap().getBuildings().addExistingBuilding({
      id: 0,
      type: 'industrial',
      footprint: [{ x: 3, y: 3 }],
      anchor: { x: 3, y: 3 },
      level: 2,
      density: 0,
      age: 100,
      abandoned: false,
      frontage: 'E',
      structureRect: { x: 3, y: 3, w: 1, h: 1 },
    })).toBe(true);
    expect(hasFrontageRoadAccess(world.getMap().getBuildings().getBuilding(0)!, world)).toBe(false);

    // A plant exists but there is no road, so power cannot reach the building
    // through the road network either; regardless, the frontage gate is first.
    addStructure(world, 'power_plant', 0, 0, 2, 2);
    world.recomputePower();

    const before = { level: world.getMap().getBuildings().getBuilding(0)!.level, age: world.getMap().getBuildings().getBuilding(0)!.age };
    advanceTicks(world, DAYS_PER_MONTH * 2);
    const after = world.getMap().getBuildings().getBuilding(0)!;
    expect(after.level).toBe(before.level);
    expect(after.age).toBe(before.age);
  });
});

// ---------------------------------------------------------------------------
// Shared verdict surface — the inspector must report the SAME gate/cue
// ---------------------------------------------------------------------------

describe('shared frontage status + inspector consistency', () => {
  it('getBuildingFrontageStatus separates the stored gate from the any-face reroute state', () => {
    // Same geometry as zoneGrowth.validate.test.ts side-road scenario.
    const world = flatWorld(6, 6);
    setTile(world, 2, 2, TileType.ZONE_RESIDENTIAL);
    setTile(world, 2, 3, TileType.ROAD); // stored S frontage
    setTile(world, 3, 2, TileType.ROAD); // side E road
    const b = world.getMap().getBuildings().addBuilding({
      type: 'residential',
      footprint: [{ x: 2, y: 2 }],
      anchor: { x: 2, y: 2 },
      level: 1,
      density: 0,
      age: 0,
      abandoned: false,
      frontage: 'S',
      structureRect: { x: 2, y: 2, w: 1, h: 1 },
    })!;

    const active = getBuildingFrontageStatus(b, world);
    expect(active.frontage).toBe('S');
    expect(active.frontageActive).toBe(true);
    expect(active.anyRoadAccess).toBe(true);
    // One road cell on S and one on E → canonical tie-break S > E.
    expect(active.currentFrontage).toBe('S');
    expect(hasFrontageRoadAccess(b, world)).toBe(true);

    // Remove the stored-face road but leave the side road (a reroute).
    setTile(world, 2, 3, TileType.GRASS);
    const rerouted = getBuildingFrontageStatus(b, world);
    expect(rerouted.frontageActive).toBe(false); // growth/merge gate now closed
    expect(hasFrontageRoadAccess(b, world)).toBe(false);
    expect(rerouted.anyRoadAccess).toBe(true); // display can still see the E road
    expect(rerouted.currentFrontage).toBe('E');
  });

  it('inspectTile exposes the gate verdict on buildings and the classifier cue on empty zones', () => {
    const world = flatWorld(10, 10);

    // Occupied building with an active S frontage.
    setTile(world, 3, 3, TileType.ZONE_RESIDENTIAL);
    setTile(world, 3, 4, TileType.ROAD);
    expect(world.getMap().getBuildings().addExistingBuilding({
      id: 0,
      type: 'residential',
      footprint: [{ x: 3, y: 3 }],
      anchor: { x: 3, y: 3 },
      level: 2,
      density: 0,
      age: 0,
      abandoned: false,
      frontage: 'S',
      structureRect: { x: 3, y: 3, w: 1, h: 1 },
    })).toBe(true);
    const buildingInfo = inspectTile(world, { x: 3, y: 3 })!;
    expect(buildingInfo.building).not.toBeNull();
    expect(buildingInfo.building!.frontage).toBe('S');
    expect(buildingInfo.building!.frontageActive).toBe(true);
    expect(buildingInfo.building!.currentFrontage).toBe('S');
    expect(buildingInfo.zoneCue).toBeNull();

    // Empty road-fronted zone with no power source → the panel shows 'power',
    // exactly what the overlay bolt glyph and the spawn gate conclude.
    setTile(world, 5, 5, TileType.ZONE_RESIDENTIAL);
    setTile(world, 5, 6, TileType.ROAD);
    world.recomputePower();
    const powerInfo = inspectTile(world, { x: 5, y: 5 })!;
    expect(powerInfo.building).toBeNull();
    expect(powerInfo.zoneCue).toBe('power');

    // Roadless empty zone → 'road' regardless of the (zero) power map.
    setTile(world, 7, 7, TileType.ZONE_RESIDENTIAL);
    const roadInfo = inspectTile(world, { x: 7, y: 7 })!;
    expect(roadInfo.zoneCue).toBe('road');
  });
});

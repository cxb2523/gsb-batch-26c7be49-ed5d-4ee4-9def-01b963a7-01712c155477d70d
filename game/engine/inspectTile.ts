/**
 * Tile inspector for the SELECT-tool info panel.
 *
 * Gathers a one-shot snapshot of everything the UI shows about a tile by
 * reading core maps. Lives in engine because it reads across several core
 * maps (tiles, power, water, service coverage, fire coverage, hospital coverage,
 * school coverage, land value, buildings, structures) — the same downward read direction the
 * dispatcher uses.
 *
 * Land value is recomputed lazily (dirtied on edits, drained on the next
 * tick), so a fresh edit while paused would otherwise read a stale value.
 * We drain the dirty cache before snapshotting so the panel always reflects
 * the current map — power, water, and service coverage are already drained
 * eagerly by the dispatcher.
 */

import type { World } from '../core/World';
import type { GameMap } from '../core/Map';
import type { TileCoord } from '../types/coordinates';
import { TileType, isZoneType } from '../core/Tile';
import type { Building, BuildingType } from '../core/Building';
import type { Structure, StructureType } from '../core/StructureMap';
import { isBuildingPowered, isStructurePowered, type PowerMap } from '../core/PowerMap';
import { isBuildingWatered, isStructureWatered, type WaterMap } from '../core/WaterMap';
import { SERVICE_COVERAGE_THRESHOLD_RAW } from '../core/ServiceCoverageMap';
import { buildingCapacity } from '../core/buildingCapacity';
import { lotBboxOf } from '../core/buildingFootprint';
import type { Frontage } from '../core/buildingFootprint';
import {
  lotWidthAlongFrontage,
  maxDensityForLot,
  getBuildingFrontageStatus,
  classifyEmptyZoneSpawnBlock,
} from '../core/zoneGrowth';

export interface TileBuildingInfo {
  readonly type: BuildingType;
  readonly level: number;
  readonly density: 0 | 1 | 2;
  readonly age: number;
  readonly abandoned: boolean;
  /** Workforce/population units this building contributes — buildingCapacity(b), pure geometry. */
  readonly capacity: number;
  /** Lot width along the frontage axis — the same measure maxDensityForLot/structureDepthCap gate on. */
  readonly lotWidth: number;
  /** Highest density tier this lot's width allows (1 unmerged, 2 once assembled >=2 wide). */
  readonly maxDensity: 1 | 2;
  /** The building's stable stored frontage direction (its lot identity, carried through merges). */
  readonly frontage: Frontage;
  /** True iff the STORED frontage face currently touches a road — the exact growth/merge gate. */
  readonly frontageActive: boolean;
  /** Canonical current best road face on the whole perimeter (display only; may differ after a reroute). */
  readonly currentFrontage: Frontage | null;
}

/**
 * Why an EMPTY zone tile is not spawning, using the same coverage classifier as
 * the UtilityStatusOverlay road/bolt glyphs. `null` means no road/power block is
 * fixable by those utilities (a powered covering seed will spawn, or only
 * terrain/demand blocks it) → the panel shows no growth-cue row.
 */
export type ZoneSpawnCue = 'road' | 'power' | null;

/**
 * One-shot readout for the SELECT-tool panel.
 *
 * WHICH CELL a field describes depends on its kind, mirroring the split World.tick gates on.
 * The GRADED fields (`landValue`, `congestionPenalty`, and the four `*Coverage` / `*Covered`
 * pairs) are read at the building ANCHOR when a building occupies the tile, because that is
 * the cell the growth gates evaluate, and at the clicked cell otherwise — including on a
 * structure. `powered` / `watered` do NOT follow that rule: they are reported at the entity
 * level throughout (structure source/connectivity, any footprint cell for a building, the raw
 * cell for bare land) — see the readout comments below.
 */
export interface TileInfo {
  readonly x: number;
  readonly y: number;
  readonly type: TileType;
  /** Zone growth level for zone tiles; 0 otherwise. */
  readonly level: number;
  readonly powered: boolean;
  readonly watered: boolean;
  /** Police-service coverage in [0, 1]. */
  readonly coverage: number;
  /** True when the raw coverage meets the simulation gate threshold (same gate as growth). */
  readonly serviceCovered: boolean;
  /** True when this tile's structure is a police station (the coverage source). */
  readonly isServiceSource: boolean;
  /** Fire-service coverage in [0, 1]. */
  readonly fireCoverage: number;
  /** True when the raw fire coverage meets the simulation gate threshold (same gate as growth). */
  readonly fireServiceCovered: boolean;
  /** True when this tile's structure is a fire station (the fire coverage source). */
  readonly isFireSource: boolean;
  /** Hospital-service coverage in [0, 1]. */
  readonly hospitalCoverage: number;
  /** True when the raw hospital coverage meets the simulation gate threshold (same gate as growth). */
  readonly hospitalServiceCovered: boolean;
  /** True when this tile's structure is a hospital (the hospital coverage source). */
  readonly isHospitalSource: boolean;
  /** School-service coverage in [0, 1]. */
  readonly schoolCoverage: number;
  /** True when the raw school coverage meets the simulation gate threshold (same gate as growth). */
  readonly schoolServiceCovered: boolean;
  /** True when this tile's structure is a school (the school coverage source). */
  readonly isSchoolSource: boolean;
  /** Land value in [0, 1] — compared against LEVEL_THRESHOLDS by the growth gates. */
  readonly landValue: number;
  /** Applied land-value penalty from road congestion, in [0, 1] — same unit as `landValue`. */
  readonly congestionPenalty: number;
  /** Grown building occupying this tile, if any. */
  readonly building: TileBuildingInfo | null;
  /** Player-placed structure (e.g. power plant) occupying this tile, if any. */
  readonly structure: { readonly type: StructureType } | null;
  /**
   * Empty-zone spawn blocker cue from the SAME classifier the overlay glyphs use.
   * Always null for occupied/non-zone tiles and for tiles with no road/power
   * blocker. Lets the SELECT panel agree with the on-map road/bolt hints.
   */
  readonly zoneCue: ZoneSpawnCue;
}

/**
 * Power readout for a structure. A power plant is the source (always powered);
 * a water tower sits off the power grid (never powered); every other service
 * structure is a consumer reported by grid connectivity.
 */
function structurePowered(structure: Structure, power: PowerMap, map: GameMap): boolean {
  if (structure.type === 'power_plant') return true;
  if (structure.type === 'water_tower') return false;
  return isStructurePowered(structure, power, map);
}

/**
 * Water readout for a structure — mirror of {@link structurePowered}. A water
 * tower is the source; a power plant sits off the water grid; every other
 * service structure is reported by grid connectivity.
 */
function structureWatered(structure: Structure, water: WaterMap, map: GameMap): boolean {
  if (structure.type === 'water_tower') return true;
  if (structure.type === 'power_plant') return false;
  return isStructureWatered(structure, water, map);
}

/**
 * Building readout. Pulled out of the return-object ternary because `lot`
 * (lotBboxOf(building.footprint)) is shared by two fields (lotWidth,
 * maxDensity) but only exists inside the nullable `building` branch — a
 * helper avoids an IIFE or a hoisted `const lot` plus a non-null assertion.
 * The frontage fields come from the shared current-network status helper so
 * the panel reports exactly the verdict the growth/merge gates evaluate.
 */
function buildingInfo(building: Building, world: World): TileBuildingInfo {
  const lot = lotBboxOf(building.footprint);
  const frontageStatus = getBuildingFrontageStatus(building, world);
  return {
    type: building.type,
    level: building.level,
    density: building.density,
    age: building.age,
    abandoned: building.abandoned,
    capacity: buildingCapacity(building),
    lotWidth: lotWidthAlongFrontage(lot, building.frontage),
    maxDensity: maxDensityForLot(lot, building.frontage),
    frontage: frontageStatus.frontage,
    frontageActive: frontageStatus.frontageActive,
    currentFrontage: frontageStatus.currentFrontage,
  };
}

/**
 * Snapshot the inspectable state of a single tile. Returns null for
 * out-of-bounds coordinates (no tile exists there).
 */
export function inspectTile(world: World, coord: TileCoord): TileInfo | null {
  const tile = world.getMap().getTile(coord.x, coord.y);
  if (tile === null) return null;

  // Drain the lazily-recomputed land-value cache so an edit made while paused
  // is reflected immediately instead of showing the pre-edit value.
  world.recomputeLandValueIfDirty();

  const map = world.getMap();
  const building = map.getBuildings().getBuildingAt(coord.x, coord.y);
  const structure = world.getStructureMap().getStructureAt(coord.x, coord.y);
  const power = world.getPowerMap();
  const water = world.getWaterMap();
  const svc = world.getServiceCoverageMap();
  const fire = world.getFireCoverageMap();
  const hospital = world.getHospitalCoverageMap();
  const school = world.getSchoolCoverageMap();

  // Report each utility at the entity level, not the raw cell, to match how the
  // simulation reasons about it:
  //  - A structure is a SOURCE for exactly one utility (a power plant for power, a
  //    water tower for water): show its source utility active and the OTHER inactive
  //    (it does not sit on that network). Every OTHER structure (police, fire, hospital,
  //    school, park) reports grid CONNECTIVITY: powered/watered iff orthogonally adjacent
  //    to a powered/watered ROAD — requiring a road (not just any powered cell) avoids the
  //    1-tile grass-halo false positive — so a station wired next to a powered road reads
  //    "Powered", not "No Power". (Services don't strictly consume power in the sim today;
  //    this readout is informational. Parks report connectivity the same way.)
  //  - A building counts as served if ANY footprint cell is (isBuildingPowered /
  //    isBuildingWatered) — the predicate growth uses; per-cell would falsely show
  //    interior tiles as unserved even though the building is served.
  //  - A bare tile reports its own cell.
  const powered = structure
    ? structurePowered(structure, power, map)
    : building
      ? isBuildingPowered(building, power)
      : power.isPowered(coord.x, coord.y);
  const watered = structure
    ? structureWatered(structure, water, map)
    : building
      ? isBuildingWatered(building, water)
      : water.isWatered(coord.x, coord.y);

  // GRADED readouts — land value, its congestion penalty, and the four service coverages —
  // resolve at the building ANCHOR. World.tick states the split this mirrors: "Graded fields
  // (land value, coverage) gate at the ANCHOR; binary fields (power, water) scan the
  // FOOTPRINT." Power and water above are that binary half and correctly scan the footprint.
  // Reporting a graded field at the clicked cell would show a threshold as cleared that the
  // deciding cell has not — these fields step across a lot at a park or coverage edge — so a
  // player would read an open gate and wait for growth that cannot fire.
  const gradedCoord = building ? building.anchor : coord;

  // Police coverage: a police_station tile is the source — its footprint cells
  // are excluded from the coverage sweep, so we report coverage 0/false for it
  // (matching the power_plant/water_tower source exclusion pattern). All other
  // tiles read the raw cell value and apply the same raw threshold as the gate.
  const isServiceSource = structure !== null && structure.type === 'police_station';
  const coverageRaw = isServiceSource ? 0 : svc.getCoverage(gradedCoord.x, gradedCoord.y);
  const coverage = coverageRaw / 255;
  const serviceCovered = isServiceSource ? false : coverageRaw >= SERVICE_COVERAGE_THRESHOLD_RAW;

  // Fire coverage: a fire_station tile is the source — same source-exclusion
  // pattern as the police readout above.
  const isFireSource = structure !== null && structure.type === 'fire_station';
  const fireRaw = isFireSource ? 0 : fire.getCoverage(gradedCoord.x, gradedCoord.y);
  const fireCoverage = fireRaw / 255;
  const fireServiceCovered = isFireSource ? false : fireRaw >= SERVICE_COVERAGE_THRESHOLD_RAW;

  // Hospital coverage: a hospital tile is the source — same source-exclusion
  // pattern as the police/fire readout above.
  const isHospitalSource = structure !== null && structure.type === 'hospital';
  const hospitalRaw = isHospitalSource ? 0 : hospital.getCoverage(gradedCoord.x, gradedCoord.y);
  const hospitalCoverage = hospitalRaw / 255;
  const hospitalServiceCovered = isHospitalSource ? false : hospitalRaw >= SERVICE_COVERAGE_THRESHOLD_RAW;

  // School coverage: a school tile is the source — same source-exclusion
  // pattern as the police/fire/hospital readout above.
  const isSchoolSource = structure !== null && structure.type === 'school';
  const schoolRaw = isSchoolSource ? 0 : school.getCoverage(gradedCoord.x, gradedCoord.y);
  const schoolCoverage = schoolRaw / 255;
  const schoolServiceCovered = isSchoolSource ? false : schoolRaw >= SERVICE_COVERAGE_THRESHOLD_RAW;

  // Empty-zone cue from the SAME classifier the on-map overlay glyphs use, so
  // the SELECT panel and the floating road/bolt hints can never disagree.
  const zoneCue: ZoneSpawnCue =
    building === null && isZoneType(tile.type)
      ? classifyEmptyZoneSpawnBlock(coord, world, (px, py) => power.isPowered(px, py))
      : null;

  return {
    x: coord.x,
    y: coord.y,
    type: tile.type,
    level: tile.level,
    powered,
    watered,
    coverage,
    serviceCovered,
    isServiceSource,
    fireCoverage,
    fireServiceCovered,
    isFireSource,
    hospitalCoverage,
    hospitalServiceCovered,
    isHospitalSource,
    schoolCoverage,
    schoolServiceCovered,
    isSchoolSource,
    landValue: world.getLandValue().getValue(gradedCoord.x, gradedCoord.y),
    congestionPenalty: world.getLandValue().getCongestionPenalty(gradedCoord.x, gradedCoord.y),
    building: building ? buildingInfo(building, world) : null,
    structure: structure ? { type: structure.type } : null,
    zoneCue,
  };
}

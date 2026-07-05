// =============================================================================
// js/spatialGrid.js
// -----------------------------------------------------------------------------
// A uniform spatial hash grid over 2D world space.
//
// WHY THIS EXISTS
// Both the force simulation (“which other posters are near me, so I can push
// them away?”) and pointer hit-testing (“which poster is under the mouse?”)
// are the same underlying question: nearest-neighbor search. Done naively
// that's O(n) per query, O(n^2) per simulation tick — fine for a hundred
// nodes, unusable for a few thousand. A uniform grid turns it into
// effectively O(1) per query by only ever looking at a handful of nearby
// buckets instead of every node in the scene.
//
// HOW IT WORKS
// World space is divided into square cells of side `cellSize`. Every node is
// dropped into the cell its (x, y) falls into. To find neighbors of a point,
// we only need to look at that point's cell and its immediate ring of
// neighboring cells — anything farther away can't be within a reasonable
// search radius anyway (as long as `cellSize` is chosen to roughly match the
// typical spacing between nodes, which config.js does based on node count).
//
// This exact data structure is reused, unmodified, for the GPU-side Voronoi
// lookup: js/voronoiRenderer.js uploads the same bucket layout as a texture
// so the fragment shader can do the identical "check my cell + 8 neighbors"
// search per-pixel on the GPU. CPU and GPU are answering the same question
// with the same trick.
// =============================================================================

export class SpatialGrid {
  /**
   * @param {number} cellSize - world-space side length of one grid cell.
   *   Pick this close to the average distance between nodes; too small and
   *   you need to search many rings, too large and each cell holds too many
   *   nodes and you lose the speed benefit.
   * @param {number} maxPerCell - safety cap on how many indices we keep per
   *   cell. If more than this land in one cell in a single tick (temporary
   *   overlap right after nodes are added), the extras are simply skipped
   *   for that tick's queries — self-corrects as repulsion spreads them out.
   */
  constructor(cellSize, maxPerCell = 8) {
    this.cellSize = cellSize;
    this.maxPerCell = maxPerCell;
    /** @type {Map<string, number[]>} */
    this.buckets = new Map();
    // Bounding box (in cell coordinates) of everything currently inserted.
    // nearest() uses this to derive a search cap that's *guaranteed* to
    // reach an existing point no matter how sparse the grid is, instead of
    // relying on a fixed ring limit that can silently under-search (see the
    // "single isolated point in a large world" case caught in testing).
    this._minCx = Infinity;
    this._maxCx = -Infinity;
    this._minCy = Infinity;
    this._maxCy = -Infinity;
  }

  _key(cx, cy) {
    // Simple string key. For the sizes this app deals with (a few thousand
    // nodes, grids of maybe 100x100 cells) this is plenty fast; a numeric
    // hash (cx * 73856093 ^ cy * 19349663) would shave a bit more if a
    // profiler ever flags this — noted in the README's improvement list.
    return cx + "," + cy;
  }

  _cellOf(x, y) {
    return [Math.floor(x / this.cellSize), Math.floor(y / this.cellSize)];
  }

  /** Empties the grid. Call this once per tick before re-inserting. */
  clear() {
    this.buckets.clear();
    this._minCx = Infinity;
    this._maxCx = -Infinity;
    this._minCy = Infinity;
    this._maxCy = -Infinity;
  }

  /** Places node `index` (any identifier) at world position (x, y). */
  insert(index, x, y) {
    const [cx, cy] = this._cellOf(x, y);
    const key = this._key(cx, cy);
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = [];
      this.buckets.set(key, bucket);
    }
    if (bucket.length < this.maxPerCell) bucket.push(index);
    if (cx < this._minCx) this._minCx = cx;
    if (cx > this._maxCx) this._maxCx = cx;
    if (cy < this._minCy) this._minCy = cy;
    if (cy > this._maxCy) this._maxCy = cy;
  }

  /**
   * Calls `callback(index)` for every node that shares a cell with (x, y) or
   * sits in one of the 8 surrounding cells (a 3x3 neighborhood). The caller
   * is responsible for the exact-distance check — this only narrows the
   * candidate set cheaply.
   */
  forEachNear(x, y, callback) {
    const [cx, cy] = this._cellOf(x, y);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = this.buckets.get(this._key(cx + dx, cy + dy));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) callback(bucket[i]);
      }
    }
  }

  /**
   * Finds the single closest node to (x, y) given a positions accessor.
   * Used for click/tap hit-testing. Searches an expanding ring of cells so
   * it still works correctly even in sparse areas (e.g. right after a
   * resize, or near the edge of the loaded set) where the immediate 3x3
   * neighborhood might be empty.
   *
   * @param {number} x
   * @param {number} y
   * @param {(index: number) => [number, number]} getXY - returns a node's
   *   current [x, y] given its index.
   * @param {number} [maxRings] - optional hard cap on how far outward we
   *   search, mainly useful to bail out early on purpose (e.g. "only select
   *   something within roughly a screen's width of the tap"). When omitted,
   *   the cap is derived from the grid's populated bounding box, which
   *   guarantees the true nearest point is always found as long as the
   *   grid isn't empty.
   */
  nearest(x, y, getXY, maxRings) {
    if (this.buckets.size === 0) return { index: -1, distSq: Infinity };

    const [cx, cy] = this._cellOf(x, y);
    // The farthest a search could ever need to reach is the distance (in
    // rings) from this query cell to the far corner of everything we've
    // inserted — nothing exists beyond that, so it's a safe, always-
    // sufficient upper bound. Chebyshev distance (max of dx, dy) matches
    // how rings are defined below.
    const boundCap =
      Math.max(
        Math.abs(cx - this._minCx),
        Math.abs(cx - this._maxCx),
        Math.abs(cy - this._minCy),
        Math.abs(cy - this._maxCy),
      ) + 1;
    const ringCap = maxRings != null ? Math.min(maxRings, boundCap) : boundCap;

    let best = -1;
    let bestDist = Infinity;

    for (let ring = 0; ring <= ringCap; ring++) {
      for (let dx = -ring; dx <= ring; dx++) {
        for (let dy = -ring; dy <= ring; dy++) {
          // Only visit the *new* outer ring, not cells we already checked.
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
          const bucket = this.buckets.get(this._key(cx + dx, cy + dy));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const idx = bucket[i];
            const [nx, ny] = getXY(idx);
            const d = (nx - x) * (nx - x) + (ny - y) * (ny - y);
            if (d < bestDist) {
              bestDist = d;
              best = idx;
            }
          }
        }
      }
      // Correct stopping rule for expanding-ring search: a cell in ring
      // (ring + 1) can never contain a point closer than `ring * cellSize`
      // to (x, y) — that's the smallest gap possible between our current
      // cell and the next ring out. So once our best candidate is already
      // at or inside that distance, no further ring can possibly improve
      // on it and we can stop early. Stopping after a fixed "+1 ring" (as
      // an earlier version of this function did) is NOT sufficient: in a
      // sparse area the true nearest point can legitimately sit two or
      // more rings out even after a farther candidate was already found
      // nearby-ish, which produced real mismatches against brute force in
      // testing. This distance-based bound is what guarantees correctness.
      if (best !== -1 && Math.sqrt(bestDist) <= ring * this.cellSize) break;
    }
    return { index: best, distSq: bestDist };
  }
}

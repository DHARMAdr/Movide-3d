// =============================================================================
// js/forceSim.js
// -----------------------------------------------------------------------------
// The physics behind the wall. Every poster is a node with a position and
// velocity. Every tick, four forces are summed and integrated:
//
//   1. REPULSION   - nearby nodes push each other apart (nobody overlaps)
//   2. CLUSTER PULL - each node is gently pulled toward its genre's centroid
//                     (this is what makes "related movies feel clustered")
//   3. CENTER PULL  - a very weak pull toward the whole world's center
//                     (keeps the layout from drifting off into space)
//   4. POINTER      - the cursor locally pushes nodes aside ("parting" the
//                     wall as you move over it)
//
// This is intentionally a simple, hand-rolled simulation rather than a
// physics library — the whole point of this file is that you can read every
// line and know exactly why a poster is where it is. See the README's
// "How it works" section for the bird's-eye view and "How to improve" for
// where this is deliberately simplified.
// =============================================================================

import { SpatialGrid } from "./spatialGrid.js";

export class ForceSim {
  /**
   * @param {Array<{id:string|number, clusterKey:string, radius:number}>} items
   *   One entry per poster. `clusterKey` groups related items (this app uses
   *   primary genre) — everything sharing a clusterKey is pulled toward the
   *   same centroid. `radius` is the node's approximate on-screen half-size
   *   in world units, used to bias repulsion strength so big posters don't
   *   get crushed by small ones.
   * @param {object} simConfig - see CONFIG.sim in config.js
   */
  constructor(items, simConfig) {
    this.cfg = simConfig;
    this.count = items.length;

    // Struct-of-arrays instead of an array of node objects. For a few
    // thousand nodes updated 60 times a second, this avoids allocating and
    // GC-ing thousands of small objects per second and keeps memory access
    // patterns tight (see README improvement notes for a further step:
    // moving these into a single shared ArrayBuffer/Float32Array so the
    // exact same memory can be handed to a Web Worker with zero copying).
    this.x = new Float32Array(this.count);
    this.y = new Float32Array(this.count);
    this.vx = new Float32Array(this.count);
    this.vy = new Float32Array(this.count);
    this.radius = new Float32Array(this.count);
    this.clusterIndex = new Int32Array(this.count);

    // World size scales with node count so density stays roughly constant
    // whether there are 300 posters or 4000. Without this, a fixed-size
    // world would look empty at low counts or catastrophically crowded at
    // high counts.
    const avgCellArea = items.reduce((a, it) => a + it.radius * it.radius * 4, 0) / this.count;
    this.worldSize = Math.sqrt(this.count * avgCellArea) * (simConfig.worldPadding ?? 1.15);

    // Build the cluster list and give each one a centroid arranged evenly
    // around the center using a sunflower (Fibonacci spiral) point set. This
    // was originally a simple ring (every centroid at the same radius), but
    // a headless-browser test of the actual rendered output caught a real
    // problem with that: it leaves an empty "donut hole" in the exact
    // middle of the world — precisely where the camera starts centered and
    // where a first click naturally lands. A sunflower distribution spaces
    // centroids evenly across the *whole* disk (some near the middle, some
    // toward the edge, spiraling outward) instead of only on its rim, so
    // the initial view is full of posters right from the center out.
    const clusterKeys = Array.from(new Set(items.map((it) => it.clusterKey)));
    const goldenAngle = Math.PI * (3 - Math.sqrt(5)); // ≈2.39996 rad
    const maxClusterRadius = this.worldSize * 0.34;
    this.clusterCentroids = clusterKeys.map((_, i) => {
      // sqrt spacing keeps point *density* uniform across the disk's area,
      // rather than bunching points near the center (plain linear spacing
      // would do that instead).
      const r = maxClusterRadius * Math.sqrt((i + 0.5) / clusterKeys.length);
      const angle = i * goldenAngle;
      return [Math.cos(angle) * r, Math.sin(angle) * r];
    });
    const clusterKeyToIndex = new Map(clusterKeys.map((k, i) => [k, i]));

    // Seed initial positions in a jittered ring around each node's cluster
    // centroid rather than fully at random — the simulation still has to
    // do work to resolve overlaps, but it starts from a layout that's
    // already "roughly right", so it visibly settles in a second or two
    // instead of needing many seconds to untangle a pure-random scatter.
    items.forEach((it, i) => {
      const ci = clusterKeyToIndex.get(it.clusterKey);
      this.clusterIndex[i] = ci;
      const [cx, cy] = this.clusterCentroids[ci];
      const spread = this.worldSize * 0.16;
      const angle = Math.random() * Math.PI * 2;
      const dist = Math.sqrt(Math.random()) * spread;
      this.x[i] = cx + Math.cos(angle) * dist;
      this.y[i] = cy + Math.sin(angle) * dist;
      this.vx[i] = 0;
      this.vy[i] = 0;
      this.radius[i] = it.radius;
    });

    // Grid cell size: roughly the average node diameter times a small
    // safety factor, so most cells hold ~0-2 nodes once settled. Rebuilt
    // from scratch every tick in `tick()` since positions change constantly
    // (rebuilding is O(n) and cheap; there's no meaningful "incremental
    // update" win here at these node counts).
    const avgRadius = items.reduce((a, it) => a + it.radius, 0) / this.count;
    this.grid = new SpatialGrid(Math.max(avgRadius * 2.2, 1));

    this.pointerX = null;
    this.pointerY = null;
    this.pointerActive = false;

    // Exposed so the renderer/UI can show a subtle "settling down" cue and
    // so the main loop can throttle tick rate once motion is negligible
    // (see CONFIG.render.settleThreshold).
    this.avgSpeed = Infinity;
  }

  /** World-space pointer position, or null to disable the pointer force. */
  setPointer(x, y) {
    this.pointerActive = x != null;
    this.pointerX = x;
    this.pointerY = y;
  }

  /**
   * Advances the simulation by one step. `dt` is in seconds but this sim is
   * tuned for a nominal 1/60s step — passing a wildly different dt (e.g.
   * after a dropped-frame stall) is clamped by the caller (see main.js)
   * rather than here, so a single slow frame can't fling every node across
   * the screen.
   */
  tick(dt) {
    const { x, y, vx, vy, radius, clusterIndex, count, grid, cfg } = this;

    grid.clear();
    for (let i = 0; i < count; i++) grid.insert(i, x[i], y[i]);

    const fx = this._fx || (this._fx = new Float32Array(count));
    const fy = this._fy || (this._fy = new Float32Array(count));
    fx.fill(0);
    fy.fill(0);

    // --- 1. Repulsion -------------------------------------------------
    // For each node, look only at neighbors in nearby grid cells (not the
    // whole set) and push away from anything closer than the sum of their
    // radii. Force falls off with 1/distance so it's strong when
    // overlapping and fades quickly once clear — a soft "no overlap"
    // constraint rather than a hard one, which is what keeps the whole
    // thing looking organic instead of rigidly gridded.
    for (let i = 0; i < count; i++) {
      const xi = x[i];
      const yi = y[i];
      const ri = radius[i];
      grid.forEachNear(xi, yi, (j) => {
        if (j <= i) return; // each pair only once; also skips self (j === i)
        const dx = xi - x[j];
        const dy = yi - y[j];
        let distSq = dx * dx + dy * dy;
        if (distSq < 0.0001) distSq = 0.0001; // avoid divide-by-zero when two nodes coincide
        const minDist = ri + radius[j];
        if (distSq >= minDist * minDist) return; // far enough apart, no force
        const dist = Math.sqrt(distSq);
        const overlap = (minDist - dist) / minDist; // 0..1, how badly they overlap
        const strength = (cfg.repulsion * overlap) / dist;
        const nx = dx / dist;
        const ny = dy / dist;
        fx[i] += nx * strength;
        fy[i] += ny * strength;
        fx[j] -= nx * strength;
        fy[j] -= ny * strength;
      });
    }

    // --- 2. Cluster pull -----------------------------------------------
    // A gentle spring toward the node's genre centroid. Deliberately weak
    // relative to repulsion: repulsion wins locally (so posters don't
    // stack), cluster pull wins globally (so genres still separate into
    // visible neighborhoods over the full canvas).
    for (let i = 0; i < count; i++) {
      const [cx, cy] = this.clusterCentroids[clusterIndex[i]];
      fx[i] += (cx - x[i]) * cfg.clusterPull;
      fy[i] += (cy - y[i]) * cfg.clusterPull;
    }

    // --- 3. Whole-world centering --------------------------------------
    // Extremely weak pull toward the origin so floating-point drift (or an
    // asymmetric cluster layout) can't slowly carry the whole wall off
    // toward one corner over a long session.
    for (let i = 0; i < count; i++) {
      fx[i] += -x[i] * cfg.centerPull;
      fy[i] += -y[i] * cfg.centerPull;
    }

    // --- 4. Pointer interaction -----------------------------------------
    if (this.pointerActive) {
      const px = this.pointerX;
      const py = this.pointerY;
      const R = cfg.pointerRadius;
      grid.forEachNear(px, py, (i) => {
        const dx = x[i] - px;
        const dy = y[i] - py;
        const distSq = dx * dx + dy * dy;
        if (distSq >= R * R) return;
        const dist = Math.max(Math.sqrt(distSq), 0.001);
        const falloff = 1 - dist / R; // 1 at the cursor, 0 at the edge of influence
        const strength = (cfg.pointerForce * falloff) / dist;
        fx[i] += (dx / dist) * strength;
        fy[i] += (dy / dist) * strength;
      });
    }

    // --- Integrate -------------------------------------------------------
    // Semi-implicit (symplectic) Euler: update velocity first, then use the
    // *new* velocity to update position. More stable than plain Euler for
    // spring-like systems, at negligible extra cost — a one-line difference
    // that avoids a whole class of "the simulation explodes" bugs.
    let speedSum = 0;
    for (let i = 0; i < count; i++) {
      vx[i] = (vx[i] + fx[i] * dt) * cfg.damping;
      vy[i] = (vy[i] + fy[i] * dt) * cfg.damping;
      const speed = Math.hypot(vx[i], vy[i]);
      if (speed > cfg.maxSpeed) {
        const s = cfg.maxSpeed / speed;
        vx[i] *= s;
        vy[i] *= s;
      }
      x[i] += vx[i] * dt;
      y[i] += vy[i] * dt;
      speedSum += speed;
    }
    this.avgSpeed = speedSum / count;
  }
}

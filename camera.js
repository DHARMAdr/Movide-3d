// =============================================================================
// js/camera.js
// -----------------------------------------------------------------------------
// Pure camera math: converting between screen (physical pixel) coordinates
// and world coordinates, zooming toward a specific point (so the poster
// under your cursor stays under your cursor as you scroll), and smoothly
// easing toward a target when focusing a poster in preview mode.
//
// This deliberately duplicates the screen<->world formula that lives in the
// fragment shader (js/shaders.js's screenToWorld). They must always agree —
// if they drift apart, clicking a poster will select a different one than
// what's visually under the cursor. Rather than trying to share code across
// the JS/GLSL boundary (not really possible), both sides are kept as short
// and literal as possible and cross-checked in this project's dev tests.
// =============================================================================

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

export class Camera {
  constructor(cameraConfig) {
    this.pan = { x: 0, y: 0 };
    this.zoom = 1;
    this.cfg = cameraConfig;

    // Animation target; when set, main.js's tick eases pan/zoom toward it
    // every frame instead of jumping instantly (see step()).
    this._anim = null;
  }

  /**
   * @param {number} physicalX - pointer position in physical pixels,
   *   relative to the canvas's top-left corner (DOM clientX/clientY minus
   *   the canvas's bounding-rect origin, times devicePixelRatio).
   * @param {number} physicalY
   * @param {number} resW - canvas.width (physical pixels)
   * @param {number} resH - canvas.height (physical pixels)
   */
  screenToWorld(physicalX, physicalY, resW, resH) {
    const worldX = (physicalX - resW / 2) / this.zoom + this.pan.x;
    const worldY = (physicalY - resH / 2) / this.zoom + this.pan.y;
    return [worldX, worldY];
  }

  worldToScreen(worldX, worldY, resW, resH) {
    const physicalX = (worldX - this.pan.x) * this.zoom + resW / 2;
    const physicalY = (worldY - this.pan.y) * this.zoom + resH / 2;
    return [physicalX, physicalY];
  }

  /** Pans by a physical-pixel drag delta (e.g. straight from a pointermove event). */
  panByScreenDelta(dxPhysical, dyPhysical) {
    this.pan.x -= dxPhysical / this.zoom;
    this.pan.y -= dyPhysical / this.zoom;
    this._anim = null; // manual interaction cancels any in-flight animation (see zoomAt)
  }

  /** Zooms by `factor` while keeping the world point under (physicalX, physicalY) fixed on screen. */
  zoomAt(physicalX, physicalY, resW, resH, factor) {
    const [worldX, worldY] = this.screenToWorld(physicalX, physicalY, resW, resH);
    this.zoom = clamp(this.zoom * factor, this.cfg.minZoom, this.cfg.maxZoom);
    this.pan.x = worldX - (physicalX - resW / 2) / this.zoom;
    this.pan.y = worldY - (physicalY - resH / 2) / this.zoom;
    this._anim = null; // manual interaction cancels any in-flight animation
  }

  /** Begins a smooth ease toward a target pan/zoom (e.g. focusing a poster). */
  animateTo(targetX, targetY, targetZoom, durationMs = 650) {
    this._anim = {
      fromX: this.pan.x,
      fromY: this.pan.y,
      fromZoom: this.zoom,
      toX: targetX,
      toY: targetY,
      toZoom: clamp(targetZoom, this.cfg.minZoom, this.cfg.maxZoom),
      start: performance.now(),
      duration: durationMs,
    };
  }

  /** Call once per frame; advances any in-flight animateTo(). */
  step() {
    if (!this._anim) return;
    const a = this._anim;
    const t = clamp((performance.now() - a.start) / a.duration, 0, 1);
    const e = easeOutCubic(t);
    this.pan.x = a.fromX + (a.toX - a.fromX) * e;
    this.pan.y = a.fromY + (a.toY - a.fromY) * e;
    this.zoom = a.fromZoom + (a.toZoom - a.fromZoom) * e;
    if (t >= 1) this._anim = null;
  }

  get isAnimating() {
    return this._anim !== null;
  }
}

function easeOutCubic(t) {
  const p = t - 1;
  return p * p * p + 1;
}

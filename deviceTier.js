// =============================================================================
// js/deviceTier.js
// -----------------------------------------------------------------------------
// Picks one of config.js's `tiers` (low/mid/high/ultra) based on rough
// device capability signals, so a phone gets a few hundred posters at a
// small thumbnail size while a desktop gets a few thousand at a larger one.
//
// This is a heuristic, not a benchmark. `navigator.deviceMemory` and
// `navigator.hardwareConcurrency` are coarse and not available on every
// browser (notably Safari exposes neither), so this leans on several weak
// signals together rather than trusting any single one. The real
// nothing-to-watch site uses the "detect-gpu" package, which runs an actual
// classification benchmark against a large device database — swapping that
// in is the natural next step if this heuristic misjudges a particular
// device; see README "How to improve".
//
// The decision itself (`pickTier`) is a pure function of plain data so it
// can be unit-tested without a browser; `detectDeviceTier()` is the thin
// wrapper that actually reads `navigator`/`matchMedia` and is only usable
// in a real browser.
// =============================================================================

/**
 * @param {{cores:number, memoryGB:number|null, isTouchPrimary:boolean,
 *   isSmallViewport:boolean, prefersReducedMotion:boolean}} signals
 * @returns {'low'|'mid'|'high'|'ultra'}
 */
export function pickTier(signals) {
  const { cores, memoryGB, isTouchPrimary, isSmallViewport, prefersReducedMotion } = signals;

  // A concrete request for reduced motion is treated as a hard cap: even
  // otherwise-powerful hardware gets the calmest, lightest setting (fewer
  // moving nodes, less to visually track), rather than tiering purely on
  // capability. This isn't a substitute for a full reduced-motion mode
  // (see README improvements) but it's a meaningfully lighter default.
  if (prefersReducedMotion) return "low";

  // Score-based rather than a rigid decision tree, so no single weak
  // signal (e.g. memoryGB being unavailable and defaulting to null) can
  // single-handedly force a low tier on a device that's otherwise clearly
  // capable.
  let score = 0;
  score += Math.min(cores || 4, 16) / 2; // 2..8
  if (memoryGB != null) score += Math.min(memoryGB, 16) / 2; // 0..8 (omitted entirely if unknown)
  if (isTouchPrimary) score -= 2.5;
  if (isSmallViewport) score -= 2.5;

  if (score >= 9) return "ultra";
  if (score >= 6) return "high";
  if (score >= 3) return "mid";
  return "low";
}

/** Reads real browser signals and returns the chosen tier name. Browser-only. */
export function detectDeviceTier() {
  const cores = navigator.hardwareConcurrency || 4;
  const memoryGB = "deviceMemory" in navigator ? navigator.deviceMemory : null;
  const isTouchPrimary = matchMedia("(pointer: coarse)").matches;
  const isSmallViewport = matchMedia("(max-width: 768px)").matches;
  const prefersReducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  return pickTier({ cores, memoryGB, isTouchPrimary, isSmallViewport, prefersReducedMotion });
}

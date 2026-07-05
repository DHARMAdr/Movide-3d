// =============================================================================
// js/main.js
// -----------------------------------------------------------------------------
// Entry point. Loads movie data, builds the simulation and WebGL renderer,
// wires up pointer/wheel/keyboard interaction, and drives the render loop.
// Everything else in js/ is a focused module; this file's only job is
// connecting them in the right order.
//
// BOOT SEQUENCE
//   1. Pick a device tier (js/deviceTier.js) -> how many posters, what size
//   2. Fetch movie metadata (TMDB if configured, otherwise placeholder data)
//      -- this happens immediately, in parallel with the intro card showing,
//      so the loading time is hidden behind the natural few seconds someone
//      spends reading the intro rather than a separate blocking spinner
//   3. Build the force simulation from that metadata
//   4. Build the WebGL renderer + poster atlas, start streaming real poster
//      images into the atlas in the background
//   5. Start the render loop and wire up input
// =============================================================================

import { CONFIG } from "../config.js";
import { detectDeviceTier } from "./deviceTier.js";
import { fetchGenreMap, fetchMovieSet, hasApiKey, posterUrl } from "./tmdb.js";
import { generatePlaceholderMovies } from "./placeholderData.js";
import { ForceSim } from "./forceSim.js";
import { VoronoiRenderer } from "./voronoiRenderer.js";
import { PosterAtlas, streamPostersIntoAtlas } from "./atlas.js";
import { Camera } from "./camera.js";
import { createStore } from "./store.js";
import { initUI } from "./ui.js";

const THEMES = {
  dark: { border: [0.0, 0.0, 0.0], background: [0.03, 0.03, 0.035] },
  light: { border: [0.88, 0.87, 0.84], background: [0.93, 0.92, 0.89] },
};

async function loadMovies(tier, onProgress) {
  if (hasApiKey()) {
    try {
      const genreMap = await fetchGenreMap();
      const movies = await fetchMovieSet(genreMap, onProgress);
      if (movies.length > 0) return { movies: shuffle(movies), source: "tmdb" };
      console.warn("TMDB returned zero usable results; falling back to demo data.");
    } catch (err) {
      console.warn("TMDB load failed, falling back to demo data:", err.message);
    }
  }
  return { movies: generatePlaceholderMovies(CONFIG.demoMovieCount), source: "demo" };
}

function shuffle(arr) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function radiusFor(movie) {
  const popularity = Math.min((movie.voteCount || 0) / 500, 1);
  return CONFIG.sim.baseRadius * (0.82 + popularity * 0.4);
}

async function boot() {
  const canvas = document.getElementById("scene");
  const tierName = detectDeviceTier();
  const tier = CONFIG.tiers[tierName];
  console.info(`[nothing-to-watch] device tier: ${tierName}`, tier);

  const store = createStore({
    mode: "intro",
    theme: matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark",
    loading: { loaded: 0, total: 0 },
    movieCount: 0,
    selectedMovie: null,
  });

  const camera = new Camera(CONFIG.camera);

  // --- Load metadata (parallel with the intro card being shown) -----------
  const { movies: allMovies, source } = await loadMovies(tier, (loaded, total) =>
    store.setState({ loading: { loaded, total } }),
  );
  const movies = allMovies.slice(0, tier.maxMovies);
  console.info(`[nothing-to-watch] loaded ${movies.length} titles from ${source}`);
  store.setState({ movieCount: movies.length, loading: { loaded: 0, total: 0 } });

  // --- Simulation -----------------------------------------------------------
  const sim = new ForceSim(
    movies.map((m) => ({ id: m.id, clusterKey: m.clusterKey, radius: radiusFor(m) })),
    CONFIG.sim,
  );

  // --- Renderer + atlas -------------------------------------------------------
  const renderer = new VoronoiRenderer(canvas, sim);
  renderer.setTheme(THEMES[store.getState().theme]);
  const atlas = new PosterAtlas(renderer.gl, tier.thumbW, tier.thumbH, movies.length);
  renderer.setAtlas(atlas);

  streamPostersIntoAtlas(
    atlas,
    movies,
    (path) => posterUrl(path),
    (loaded, total) => store.setState({ loading: { loaded, total } }),
  );

  // --- Sizing -----------------------------------------------------------------
  function applySize() {
    const dpr = Math.min(window.devicePixelRatio || 1, tier.dprCap);
    renderer.resize(window.innerWidth, window.innerHeight, dpr);
  }
  applySize();
  window.addEventListener("resize", applySize);

  // --- Hit testing --------------------------------------------------------------
  function pointerToWorld(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const dpr = renderer.canvas.width / rect.width;
    const physicalX = (clientX - rect.left) * dpr;
    const physicalY = (clientY - rect.top) * dpr;
    return {
      world: camera.screenToWorld(physicalX, physicalY, renderer.canvas.width, renderer.canvas.height),
      physicalX,
      physicalY,
    };
  }

  function nearestMovieAt(worldX, worldY) {
    const { index, distSq } = sim.grid.nearest(worldX, worldY, (i) => [sim.x[i], sim.y[i]]);
    if (index < 0) return null;
    // Ignore hits that are clearly past the edge of any real cell (e.g. a
    // click way out in mostly-empty space while heavily zoomed out) rather
    // than always snapping to *something*, however far away.
    const maxDist = sim.radius[index] * 6;
    if (Math.sqrt(distSq) > maxDist) return null;
    return index;
  }

  // --- Pointer interaction (mouse + touch + pen, unified) --------------------
  const activePointers = new Map();
  let dragStart = null;
  let lastPointerWorld = null;
  let pinchStartDist = null;
  let pinchStartZoom = null;

  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePointers.size === 1) {
      dragStart = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false };
    } else if (activePointers.size === 2) {
      const pts = Array.from(activePointers.values());
      pinchStartDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      pinchStartZoom = camera.zoom;
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    const { world } = pointerToWorld(e.clientX, e.clientY);
    lastPointerWorld = world;
    if (store.getState().mode === "browse") sim.setPointer(world[0], world[1]);

    if (!activePointers.has(e.pointerId)) return;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size >= 2) {
      const pts = Array.from(activePointers.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      if (pinchStartDist) {
        const factor = dist / pinchStartDist;
        camera.zoom = clampZoom(pinchStartZoom * factor);
      }
      const { physicalX, physicalY } = pointerToWorld(midX, midY);
      void physicalX;
      void physicalY; // midpoint panning kept simple: zoom-in-place is the primary pinch gesture
    } else if (dragStart) {
      const dx = e.clientX - dragStart.x;
      const dy = e.clientY - dragStart.y;
      if (Math.hypot(dx, dy) > 4) dragStart.moved = true;
      const dpr = renderer.canvas.width / canvas.getBoundingClientRect().width;
      camera.panByScreenDelta(
        (e.clientX - (dragStart.lastX ?? dragStart.x)) * dpr,
        (e.clientY - (dragStart.lastY ?? dragStart.y)) * dpr,
      );
      dragStart.lastX = e.clientX;
      dragStart.lastY = e.clientY;
    }
  });

  function clampZoom(z) {
    return Math.min(CONFIG.camera.maxZoom, Math.max(CONFIG.camera.minZoom, z));
  }

  function endPointer(e) {
    const wasSingleTap =
      activePointers.size === 1 &&
      dragStart &&
      !dragStart.moved &&
      performance.now() - dragStart.t < 400;

    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) {
      pinchStartDist = null;
      pinchStartZoom = null;
    }

    if (wasSingleTap && store.getState().mode === "browse") {
      const { world } = pointerToWorld(e.clientX, e.clientY);
      const hit = nearestMovieAt(world[0], world[1]);
      if (hit != null) selectMovie(hit);
    }
    dragStart = null;
  }
  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);
  canvas.addEventListener("pointerleave", () => sim.setPointer(null, null));

  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const { physicalX, physicalY } = pointerToWorld(e.clientX, e.clientY);
      const factor = Math.exp(-e.deltaY * CONFIG.camera.zoomSpeed);
      camera.zoomAt(physicalX, physicalY, renderer.canvas.width, renderer.canvas.height, factor);
    },
    { passive: false },
  );

  // --- Mode transitions --------------------------------------------------------
  function selectMovie(index) {
    renderer.selectedIndex = index;
    const [wx, wy] = [sim.x[index], sim.y[index]];
    camera.animateTo(wx, wy, CONFIG.camera.previewZoom);
    store.setState({ mode: "preview", selectedMovie: movies[index] });
  }

  function closePreview() {
    renderer.selectedIndex = -1;
    store.setState({ mode: "browse", selectedMovie: null });
  }

  function dismissIntro() {
    if (store.getState().mode !== "intro") return;
    store.setState({ mode: "browse" });
  }

  function toggleTheme() {
    const next = store.getState().theme === "dark" ? "light" : "dark";
    renderer.setTheme(THEMES[next]);
    store.setState({ theme: next });
  }

  function onSearch(query) {
    const q = query.trim().toLowerCase();
    if (!q) {
      renderer.hoveredIndex = -1;
      return;
    }
    const idx = movies.findIndex((m) => m.title.toLowerCase().includes(q));
    if (idx >= 0) {
      renderer.hoveredIndex = idx;
      camera.animateTo(sim.x[idx], sim.y[idx], Math.max(camera.zoom, 1.4), 500);
    } else {
      renderer.hoveredIndex = -1;
    }
  }

  initUI({
    store,
    onDismissIntro: dismissIntro,
    onThemeToggle: toggleTheme,
    onSearch,
    onClosePreview: closePreview,
  });

  // Intentional debug hook, not test-only scaffolding: with everything
  // closed over inside boot()'s local scope, there'd otherwise be no way to
  // inspect a running instance from the browser console at all. Handy for
  // tuning CONFIG.sim values live, e.g. `__ntw.sim.cfg.repulsion = 8000`.
  window.__ntw = { sim, renderer, camera, store, movies };

  // --- Render loop ---------------------------------------------------------------
  // Once the layout has settled (average node speed below
  // CONFIG.render.settleThreshold for a sustained stretch), physics ticks
  // are halved rather than stopped outright — new posters streaming into
  // the atlas or a pointer-force nudge should still integrate promptly, so
  // this throttles rather than freezes. Camera and drawing always run at
  // full frame rate regardless, so panning/zooming/hover response is never
  // affected by this — only the comparatively expensive repulsion pass is.
  let settledFrames = 0;
  let frameParity = 0;
  let lastTime = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    if (document.visibilityState !== "visible") {
      lastTime = now;
      return;
    }
    // Clamp dt so a dropped-frame stall (tab backgrounded, GC pause, a
    // debugger breakpoint) can't be interpreted as "12 real seconds
    // passed" and fling every node across the screen in one step.
    const dt = Math.min((now - lastTime) / 1000, 1 / 30);
    lastTime = now;

    const isSettled = sim.avgSpeed < CONFIG.render.settleThreshold;
    settledFrames = isSettled ? settledFrames + 1 : 0;
    const throttled = settledFrames > 90; // ~1.5s of near-stillness at 60fps
    frameParity ^= 1;

    if (!throttled || frameParity === 0) {
      for (let i = 0; i < CONFIG.sim.ticksPerFrame; i++) sim.tick(dt);
    }
    camera.step();
    renderer.pan = camera.pan;
    renderer.zoom = camera.zoom;
    renderer.draw(CONFIG.render);
  }
  requestAnimationFrame(frame);
}

boot().catch((err) => {
  console.error("Failed to start nothing-to-watch clone:", err);
  const root = document.getElementById("ui-root");
  if (root) {
    root.innerHTML = `
      <div class="fatal-error">
        <h1>Something didn't load</h1>
        <p>${escapeHtml(err.message)}</p>
        <p>Check the browser console for details.</p>
      </div>
    `;
  }
});

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

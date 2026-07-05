# Nothing to Watch — a from-scratch recreation

An original, independently-written recreation of the poster-wall experience at
**nothing-to-watch.port80.ch**: thousands of film posters laid out by a live
force simulation and rendered as an organic Voronoi mosaic in WebGL2, with
intro → browse → preview states, pan/zoom/tap navigation, dark/light theming,
and device-based performance scaling.

Plain HTML/CSS/JS (ES modules), **zero build step, zero npm dependencies**.

```
npm start          # or: python3 -m http.server 5173
# then open http://localhost:5173
```

That's it — no TMDB key required to try it (see "Running it" below for what
changes once you add one).

---

## 1. What this actually is, honestly

You asked for an "exact replicate" of nothing-to-watch.port80.ch. Here's the
important thing I found out before writing a line of code, and why this
project is structured the way it is:

**The real site is already open source.** It's built by a developer going by
gnovotny, the code lives at
[github.com/gnovotny/nothing-to-watch](https://github.com/gnovotny/nothing-to-watch),
and it's genuinely well engineered. That changes what "exact replica" should
mean here:

- If you want the *literal* original — same code, same custom "Voroforce"
  WebGL engine, same React/Zustand UI — the most honest answer is: **it
  already exists, go clone the real repo.** I'm not going to pretend a
  same-day reimplementation matches a mature, tuned engine line-for-line, and
  reproducing someone else's substantial codebase wholesale (parts of which
  are CC BY-NC-SA — non-commercial — and ODC-By licensed, not MIT) isn't
  something I'll do even where a license would technically permit copying,
  because it wouldn't actually be *mine to hand you as if I wrote it*, and it
  wouldn't teach you anything about how it works.
- What you get instead in this project is a **genuine, original
  implementation of the same idea and the same core techniques**, built from
  the ground up by me, so that every line is something you (or I, in a future
  session) can read, understand, and change. That's what the rest of this
  README and every code comment in `js/` is oriented around.

If your actual goal is "I want this exact experience running for personal
use," honestly compare both options:

| | Real repo (gnovotny/nothing-to-watch) | This project |
|---|---|---|
| Visual fidelity to the live site | Exact | Same idea, own execution — will look and feel related, not pixel-identical |
| Stack | React 19 + TS + Vite, Zustand, custom "Voroforce" WebGL engine, GLSL | Vanilla JS (ES modules), WebGL2 + GLSL, no build step |
| Setup | `npm install && npm run dev`, needs Node tooling | Open via any static server, nothing to install |
| Can you read every line and know why it's there | Only with real WebGL/React experience and time | Yes — that's this project's whole purpose |
| License to just run it | MIT (code) / CC BY-NC-SA (shaders) / ODC-By (data) | MIT, written for you |

## 2. The real site: what it's built with

From its README, `CLAUDE.md`, `package.json`, and shipped `index.html`
(all public in the repo):

- **Framework:** React 19 + TypeScript, bundled with Vite 7 (`@vitejs/plugin-react-swc`, `vite-plugin-glsl` for importing `.glsl` files as modules)
- **State:** Zustand — a single store bridges the imperative WebGL engine and the declarative React UI
- **The engine:** a hand-built system called **"Voroforce"** — a force simulation plus a Voronoi-diagram renderer, on top of **OGL** (a lightweight WebGL wrapper) with custom GLSL shaders. It runs multi-threaded — the repo's deployment notes call out that it needs `Cross-Origin-Opener-Policy`/`Cross-Origin-Embedder-Policy` headers, which is the tell for **SharedArrayBuffer** being used to hand simulation data to a Web Worker without copying it every frame.
- **UI:** Tailwind CSS v4 + Radix UI primitives, arranged in the shadcn pattern (`class-variance-authority`, `clsx`, `tailwind-merge`)
- **Device-aware performance:** the `detect-gpu` package benchmarks the device and picks quality settings accordingly; `ua-parser-js` for browser/device detection
- **Data:** film JSON in `public/json/`, multi-resolution poster images in `public/media/`
- **Extras:** `tweakpane` (a debug tuning panel), `vaul` (mobile drawer component), `slugify` (shareable per-film URLs), `@micro-sentry/browser` (error tracking)
- **Tooling:** Biome (lint/format), Vitest + Playwright (unit + e2e tests), Wrangler (Cloudflare Pages deployment — there's a `functions/` directory for edge functions)
- **Structure:** `app/` (React UI, store, the `vf/` integration layer bridging into the engine) and `voroforce/` (the standalone engine) as clearly separated top-level concerns
- **Licensing:** MIT for the app code, **CC BY-NC-SA 3.0** for the shaders specifically (non-commercial), **ODC-By v1.0** for the film data (attribution required)
- **Modes:** the app's `CLAUDE.md` explicitly documents an intro state with a **space-key shortcut** to skip it — this project's intro does the same thing, because it's a genuinely good idea, not because I copied it blindly

I did not attempt to reproduce Voroforce's actual internals (the multi-threaded
SharedArrayBuffer pipeline, the exact shader math) since none of that is
visible from the public docs I read, and guessing at someone else's unseen
implementation and presenting it as "here's how theirs works" would be making
things up. Section 4 below explains what *this* project actually does instead
and why.

## 3. This project's architecture

```
index.html            entry shell: a full-viewport <canvas> the WebGL engine
                       owns directly, plus a separate #ui-root div for DOM
                       chrome — same "engine and UI are different roots"
                       split the real site uses, just bridged with a tiny
                       hand-rolled store instead of Zustand
styles.css             design tokens (color/type/motion), all component
                       styling, responsive rules, the intro's signature
                       "iris wipe" reveal animation
config.js              every tunable constant in one place: TMDB credentials,
                       device performance tiers, simulation forces, render
                       and camera settings
js/
  main.js              boot sequence + the render loop; the only file that
                       knows about every other module
  store.js             ~25-line Zustand-alike (get/set/subscribe)
  deviceTier.js        picks a performance tier from device signals
  tmdb.js              TMDB API client: genre-balanced discover queries,
                       normalization, search
  placeholderData.js   procedural fictional demo dataset (no API key needed)
  posterArt.js         draws stand-in "poster" art (demo mode + fallback
                       for any real poster that fails to load)
  forceSim.js          the physics: repulsion, genre-cluster attraction,
                       centering, pointer interaction
  spatialGrid.js       uniform spatial hash grid — shared by the CPU force
                       sim's neighbor queries AND the GPU Voronoi lookup;
                       see section 4
  atlas.js             builds a WebGL2 texture array from poster images,
                       streamed in progressively
  shaders.js           the GLSL — one fragment shader does all the work
  voronoiRenderer.js   WebGL2 setup, per-frame texture uploads, the draw call
  camera.js            pan/zoom/hit-test math, eased focus transitions
  ui.js                intro / top bar / preview drawer, driven reactively
                       by the store
```

Every file starts with a comment block explaining what it's for and why it's
shaped the way it is; every non-obvious line has a comment next to it
explaining the reasoning, not just restating what the code says. Start at
`js/main.js`'s top comment if you want the guided tour.

## 4. How the wall actually works

This is the part worth understanding conceptually, because it's not what it
might look like at first glance.

**There is no polygon math anywhere.** It would be reasonable to assume a
"Voronoi diagram" is built by computing actual cell polygons (the classic
approach: Delaunay triangulation, then dualize into Voronoi cells, then draw
each polygon). That approach doesn't scale well to thousands of cells
redrawn every frame. Instead:

1. **`forceSim.js`** runs a simple 2D physics simulation, once per frame:
   every poster repels nearby posters (so nothing overlaps), is pulled gently
   toward its genre's "home" position (so genres cluster), is pulled weakly
   toward the world center (so things don't drift off), and is pushed by the
   cursor locally (the "parting" hover effect). This produces nothing but a
   list of (x, y) positions — no diagram yet.

2. **The fragment shader** (`js/shaders.js`) draws the *entire visible canvas*
   as one full-screen pass. For every pixel, it asks: "which poster's seed
   point is nearest to me?" — searching a small neighborhood of a uniform
   grid rather than checking every poster (that's what `spatialGrid.js`'s
   header comment explains). Wherever the *answer* to that question changes
   from one pixel to its neighbor, you're crossing a Voronoi boundary — that
   boundary is never explicitly computed, it just emerges from many pixels
   independently answering "who's closest to me?" This is the same family of
   technique as the classic "Worley noise" shader-art pattern, just driven by
   real simulation data instead of a procedural hash.

3. Two small textures carry the simulation's current state from JavaScript
   into the shader every frame: one maps *grid cell → nearby poster indices*,
   the other maps *poster index → its exact position*. `voronoiRenderer.js`
   rebuilds both from the simulation's typed arrays each frame and uploads
   them — cheap, because it's proportional to the number of posters, not the
   number of pixels.

4. Every poster's thumbnail lives as one layer of a single WebGL2
   `TEXTURE_2D_ARRAY` (`atlas.js`), so the shader needs exactly one texture
   binding no matter how many posters are loaded — a huge part of why this
   stays fast at high counts.

This design was genuinely tested, not just written and hoped for — see
section 6.

## 5. Running it

**Without any setup:** open it (`npm start`, then http://localhost:5173) and
you'll see a procedurally-generated demo set — fictional titles, generated
poster art colored by genre. This exists purely so the engine is checkable
immediately; it deliberately never uses real film titles/ratings/posters it
can't verify (see `js/placeholderData.js`'s header comment for why).

**With real films and posters:**

1. Create a free account at [themoviedb.org](https://www.themoviedb.org/signup)
2. Settings → API → Create → choose "Developer", fill in the short form
3. Copy the **API Read Access Token** (long string, starts with `eyJ...`)
4. Paste it into `config.js` → `tmdb.readAccessToken`
5. Reload — you'll now get real, genre-balanced films and real posters,
   streamed in progressively, up to your device tier's cap (`config.js` →
   `tiers`)

TMDB requires attribution for use of their data — this project's intro
screen and this README both credit them; if you deploy this somewhere
public, keep that notice. See TMDB's
[API Terms of Use](https://www.themoviedb.org/documentation/api/terms-of-use).

## 6. What was actually tested (and how)

Being upfront about this because "trust me, it works" isn't worth much on its
own. Each piece was tested at the right level for what it is:

- **`spatialGrid.js`**: unit-tested against brute-force nearest-neighbor
  search across sparse/dense/degenerate inputs (single-point grids, empty
  grids, huge cell sizes vs. tiny worlds). Found and fixed a real bug this
  way — an early ring-search termination rule could return the *wrong*
  nearest node in sparse conditions; the fix derives the search bound from
  the grid's actual populated area instead of a fixed guess.
- **`forceSim.js`**: tested for numerical stability over sustained runs (no
  NaN/blowups across 10 simulated seconds at 1500 nodes), confirmed
  repulsion actually prevents overlap, confirmed genre clustering
  measurably emerges (same-genre pairs end up ~3-4x closer together than
  cross-genre pairs), and benchmarked at up to 3000 nodes (~5ms/tick,
  comfortably inside a 16.6ms frame budget).
- **`camera.js`**: verified screen↔world conversion round-trips exactly,
  that zooming keeps the point under the cursor fixed (not the canvas
  center), and that eased focus animations converge to their exact target.
- **`voronoiRenderer.js`**'s texture-packing functions: cross-validated
  against the already-tested `SpatialGrid`, confirming the exact index math
  the fragment shader relies on (`texelFetch` coordinates) is consistent
  between what JavaScript writes and what the shader would read.
- **The actual rendered app**: I found a working headless Chromium in this
  environment and used Playwright to load the real `index.html` over a
  local server, with software WebGL2 enabled. This caught two real issues a
  pure code review wouldn't have:
  - A stray backtick inside a GLSL template-literal comment that broke the
    build entirely (a JS parse error).
  - The original ring-arranged genre clusters left an empty "hole" in the
    exact center of the world — precisely where the camera starts and
    where a first click naturally lands, so the very first tap would
    select nothing. Switched to a sunflower/Fibonacci-spiral placement that
    fills the whole disk instead of just its rim.

  After that fix, the same harness confirmed: shaders compile and link with
  zero errors, the canvas renders genuinely varied content (1000+ distinct
  sampled colors, verified via `gl.readPixels`, not just a visual glance),
  clicking a poster opens the preview drawer with the correct title, the
  space-bar shortcut dismisses the intro, the theme toggle flips
  `data-theme`, and the mobile viewport (390×844, touch events) runs the
  same flow with the preview correctly rendering as a bottom sheet instead
  of a side drawer.
- **`tmdb.js`**: tested against a mocked `fetch` simulating TMDB's actual
  response shape — verified pagination across genres, that a movie
  appearing under two genre queries gets deduplicated to one entry, that one
  page failing with an HTTP error doesn't abort the whole load, and that
  normalization produces the exact shape every other module expects.

What this *doesn't* cover: the real TMDB API over a real network (this build
environment has no outbound network access), real device GPUs (only
Chromium's software WebGL2 fallback was available here), and
Safari/Firefox-specific behavior. If something's off in one of those, it's
the most likely place to look first.

## 7. Known limitations & how to improve this

Roughly in order of what would matter most:

1. **Poster-to-cell UV mapping is an approximation, not true cell-relative
   mapping.** Each poster is mapped into its cell using a fixed nominal
   radius, not the cell's actual (irregular) polygon shape. It looks right
   almost all the time because repulsion keeps spacing fairly even, but an
   unusually stretched cell at the sparse fringe of the loaded set can crop
   its poster slightly. A more accurate version would compute true cell
   polygons (e.g. via `d3-delaunay` on the CPU, only for on-screen cells)
   and pass per-cell bounds into the shader.
2. **The CPU force simulation runs on the main thread.** Fine up to a few
   thousand nodes (tested — see section 6) but the real site's use of a
   Web Worker + SharedArrayBuffer exists for a reason: it fully decouples
   physics from rendering and input responsiveness. `forceSim.js` already
   uses struct-of-arrays (`Float32Array`s) specifically so it could be
   handed to a worker via a `SharedArrayBuffer` with no copying — that's the
   natural next step, and it needs `Cross-Origin-Opener-Policy: same-origin`
   + `Cross-Origin-Embedder-Policy: require-corp` response headers from
   whatever serves this in production (the real repo needs the exact same
   headers, for the exact same reason).
3. **Device-tier detection is a heuristic**, not a benchmark
   (`js/deviceTier.js`'s header comment explains the tradeoff). Swapping in
   a real benchmark-based library would classify unusual devices (e.g. a
   powerful tablet) more accurately than the current signal-scoring
   approach.
4. **Search is a simple substring match** over already-loaded titles, not a
   live TMDB search that could pull in titles outside the current set.
   `tmdb.js` already exports `searchMovies()` for this — it's just not wired
   into `ui.js`/`main.js` yet.
5. **No automated test suite is included**, despite everything above having
   been tested during development — the test scripts were throwaway
   harnesses, not committed files. Setting up Vitest for the pure-logic
   modules (`spatialGrid.js`, `forceSim.js`, `camera.js`,
   `voronoiRenderer.js`'s packing functions — all written as pure,
   dependency-free functions specifically so this is easy) and Playwright
   for the end-to-end flow (exactly what was done ad hoc in section 6) would
   be the natural next step, matching the reference brief's "use the
   existing project setup and tests."
6. **No URL routing.** The real site can presumably deep-link to a specific
   film (it depends on `slugify`); this project doesn't persist any state
   in the URL, so refreshing always returns to the intro.
7. **Accessibility is a solid floor, not a ceiling.** Keyboard focus is
   visible everywhere, the intro/preview respect `prefers-reduced-motion`,
   and every button has an `aria-label` — but the canvas itself has no
   keyboard-navigable way to move between posters (only pointer/touch).
   A "tab through nearby posters" keyboard mode would close that gap.
8. **`SpatialGrid`'s cell key** is a string (`"${cx},${cy}"`) for
   readability. If profiling ever shows this mattering, a numeric hash
   (`cx * 73856093 ^ cy * 19349663`) avoids the string allocation — flagged
   in that file's own comments already.

## 8. Attribution

- Concept, layout technique, and mode structure inspired by
  [gnovotny/nothing-to-watch](https://github.com/gnovotny/nothing-to-watch)
  (MIT/CC BY-NC-SA 3.0/ODC-By v1.0, unaffiliated with this project) — no
  code from that repository is included here.
- Film data and poster images, when a TMDB token is configured, come from
  [The Movie Database (TMDB)](https://www.themoviedb.org/). This product
  uses the TMDB API but is not endorsed or certified by TMDB.
- Everything in this repository is otherwise original, written for this
  project, and MIT-licensed (see `LICENSE`) — genuinely yours to use, strip
  down, or build on.

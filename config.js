// =============================================================================
// config.js
// -----------------------------------------------------------------------------
// Single source of truth for every "magic number" in the app. Every other
// module imports from here instead of hard-coding values, so tuning the whole
// experience (how many posters load, how strong the layout forces are, which
// TMDB account to use) means editing ONE file.
// =============================================================================

export const CONFIG = {
  // ---------------------------------------------------------------------------
  // TMDB API access
  // ---------------------------------------------------------------------------
  // TMDB (The Movie Database) is a free, community-maintained movie database.
  // 1. Create an account at https://www.themoviedb.org/signup
  // 2. Go to Settings -> API -> Create -> choose "Developer"
  // 3. Copy the "API Read Access Token" (a long string starting with "eyJ...")
  //    That is a v4 bearer token and also works against every v3 endpoint,
  //    which is what this app uses.
  // 4. Paste it below. Never commit a real key to a public repo — in a real
  //    deployment this belongs in an untracked .env file, not in source.
  tmdb: {
    readAccessToken: "", // <-- paste your TMDB API Read Access Token here
    apiBase: "https://api.themoviedb.org/3",
    imageBase: "https://image.tmdb.org/t/p", // + "/w342/xyz.jpg" etc.
    posterSize: "w342", // fetch size for the source images we downscale into the atlas
    // How many pages of /discover/movie to pull per genre bucket. TMDB caps
    // discover at 500 pages * 20 results = 10,000 results per query, so this
    // is the main knob for "how many movies do I actually load".
    pagesPerGenre: 3,
    language: "en-US",
  },

  // ---------------------------------------------------------------------------
  // Device-based performance tiers
  // ---------------------------------------------------------------------------
  // Mirrors the "detect-gpu"-style tiering the real site uses: rather than one
  // fixed poster count, we pick a budget based on the device so a phone
  // doesn't choke and a desktop doesn't get starved. `pickTier()` in
  // js/deviceTier.js decides which of these to use at boot.
  tiers: {
    low: { maxMovies: 300, thumbW: 48, thumbH: 72, dprCap: 1.5 },
    mid: { maxMovies: 900, thumbW: 64, thumbH: 96, dprCap: 2 },
    high: { maxMovies: 2000, thumbW: 96, thumbH: 144, dprCap: 2 },
    ultra: { maxMovies: 4000, thumbW: 96, thumbH: 144, dprCap: 2 },
  },

  // ---------------------------------------------------------------------------
  // Force simulation
  // ---------------------------------------------------------------------------
  sim: {
    baseRadius: 26, // nominal world-space poster half-size before per-movie popularity scaling
    worldPadding: 1.15, // world-space size = sqrt(N) * cellSize * this
    repulsion: 5200, // how hard nearby posters push each other apart
    clusterPull: 0.028, // how hard a poster is pulled to its genre's centroid
    centerPull: 0.0009, // gentle pull toward the whole-world center (keeps things from drifting off)
    damping: 0.86, // velocity multiplier per tick (energy loss / "friction")
    maxSpeed: 38, // clamp so a big overlap resolution doesn't launch a node
    pointerForce: 2600, // strength of the cursor's local repulsion ("parting" effect)
    pointerRadius: 260, // world-space radius of the cursor's influence
    ticksPerFrame: 1, // physics steps per rendered frame (raise for a "snappier" settle)
  },

  // ---------------------------------------------------------------------------
  // Voronoi / rendering
  // ---------------------------------------------------------------------------
  render: {
    cellPadding: 0.86, // shrink factor so posters don't perfectly touch (visible gutters)
    borderSoftness: 1.4, // world units of antialiasing on cell borders
    settleThreshold: 0.05, // avg node speed below which we throttle to a slow "idle" tick rate
  },

  // ---------------------------------------------------------------------------
  // Camera
  // ---------------------------------------------------------------------------
  camera: {
    minZoom: 0.35,
    maxZoom: 6,
    zoomSpeed: 0.0018, // per wheel-delta-pixel
    previewZoom: 2.6, // zoom level to animate to when focusing a poster
    panInertia: 0.9,
  },

  // Fallback data used only when no TMDB token is configured, so the project
  // still runs and looks reasonable straight out of the box. See
  // js/placeholderData.js — this is intentionally fictional (not real film
  // data) so it can never misrepresent an actual title, rating, or poster.
  demoMovieCount: 240,
};

// =============================================================================
// js/placeholderData.js
// -----------------------------------------------------------------------------
// Zero-setup demo data. If config.js has no TMDB token pasted in yet, the app
// falls back to this instead of a blank screen or a hard error.
//
// This is 100% procedurally generated fiction — invented titles built from
// word banks, invented ratings, invented years. Deliberately NOT a hand-typed
// list of real movies with guessed-at TMDB ids/ratings/poster paths, because
// this file ships in the repo and any real-looking-but-wrong data (a slightly
// off rating, a mismatched year) would be a small but real inaccuracy baked
// into the project. The real 250,000+ title catalog lives on TMDB — point
// config.js at it for the actual experience; this is purely a "does the
// engine work" smoke test.
//
// The generator is seeded (mulberry32, a tiny public-domain PRNG) so the demo
// wall looks the same across reloads instead of reshuffling every time,
// which made it easier to eyeball during development.
// =============================================================================

function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ADJECTIVES = [
  "Velvet", "Midnight", "Glass", "Silent", "Crimson", "Neon", "Hollow",
  "Static", "Paper", "Distant", "Broken", "Electric", "Quiet", "Golden",
  "Feral", "Marble", "Faded", "Endless", "Bitter", "Radiant", "Lonesome",
  "Wandering", "Concrete", "Ashen", "Vivid",
];
const NOUNS = [
  "Horizon", "Orbit", "Static", "Harbor", "Signal", "Machine", "Garden",
  "Tide", "Engine", "Archive", "Mirage", "Current", "Compass", "Ledger",
  "Ember", "Frequency", "Passage", "Threshold", "Cascade", "Lantern",
  "Circuit", "Meridian", "Chorus", "Wildfire", "Atlas",
];
// Kept parallel to TMDB's own genre list (names only) so a demo run and a
// real API run cluster the same way and the code path is identical either
// way — only the source of the records changes.
export const DEMO_GENRES = [
  "Action", "Adventure", "Animation", "Comedy", "Crime", "Documentary",
  "Drama", "Family", "Fantasy", "History", "Horror", "Music", "Mystery",
  "Romance", "Science Fiction", "Thriller", "War", "Western",
];

function titleCase(rand) {
  const useThe = rand() < 0.4;
  const a = ADJECTIVES[Math.floor(rand() * ADJECTIVES.length)];
  const n = NOUNS[Math.floor(rand() * NOUNS.length)];
  return useThe ? `The ${a} ${n}` : `${a} ${n}`;
}

/**
 * @param {number} count
 * @param {number} [seed]
 * @returns {Array} records shaped identically to js/tmdb.js's normalize()
 *   output, so every downstream module (force sim, atlas, UI) can treat demo
 *   data and real TMDB data identically.
 */
export function generatePlaceholderMovies(count, seed = 20260705) {
  const rand = mulberry32(seed);
  const used = new Set();
  const out = [];

  for (let i = 0; i < count; i++) {
    let title = titleCase(rand);
    // Keep titles unique-ish; if we collide, just append a numeral rather
    // than looping forever hunting for a fresh combination.
    if (used.has(title)) title = `${title} II`;
    used.add(title);

    const genreCount = 1 + Math.floor(rand() * 2);
    const genres = [];
    while (genres.length < genreCount) {
      const g = DEMO_GENRES[Math.floor(rand() * DEMO_GENRES.length)];
      if (!genres.includes(g)) genres.push(g);
    }

    out.push({
      id: `demo-${i}`,
      title,
      year: 1970 + Math.floor(rand() * 56),
      overview:
        "This is placeholder demo data, not a real film — add a free TMDB API token in config.js to load real titles, posters, and ratings.",
      rating: Math.round((5 + rand() * 4.5) * 10) / 10,
      voteCount: Math.floor(rand() * 5000),
      genres,
      clusterKey: genres[0],
      posterPath: null, // signals atlas.js to draw generated art instead of fetching an image
    });
  }
  return out;
}

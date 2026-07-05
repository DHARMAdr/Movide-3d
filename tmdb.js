// =============================================================================
// js/tmdb.js
// -----------------------------------------------------------------------------
// Talks to TMDB (The Movie Database, themoviedb.org) — a free, community-run
// movie database. This is the "free data source" the film metadata comes
// from; poster *images* come straight from TMDB's public image CDN
// (image.tmdb.org), which needs no key at all.
//
// WHY QUERY PER-GENRE INSTEAD OF ONE BIG "MOST POPULAR" LIST
// TMDB's /discover/movie sorted by popularity is dominated by whatever is
// culturally big right now — mostly recent action/drama blockbusters. If we
// only pulled from that single ranking, nearly every genre *cluster* in the
// force simulation would end up starved (a two-movie "Documentary" cluster
// next to an eight-hundred-movie "Action" cluster), which defeats the whole
// point of a layout organized by relatedness. Instead we issue one
// /discover query *per genre* and merge the results — every genre is
// guaranteed a reasonable population, so every cluster actually reads as a
// cluster.
//
// All requests use the modern v4 "API Read Access Token" as a Bearer token,
// which TMDB's own docs show working transparently against every v3
// endpoint (see developer.themoviedb.org) — no separate v3 "api_key" query
// param needed.
// =============================================================================

import { CONFIG } from "../config.js";

const { apiBase, imageBase, posterSize, readAccessToken, language } = CONFIG.tmdb;

function authHeaders() {
  return {
    accept: "application/json",
    Authorization: `Bearer ${readAccessToken}`,
  };
}

/** True once a token has actually been pasted into config.js. */
export function hasApiKey() {
  return Boolean(readAccessToken && readAccessToken.trim().length > 0);
}

async function tmdbGet(path, params = {}) {
  const url = new URL(apiBase + path);
  url.searchParams.set("language", language);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  const res = await fetch(url, { headers: authHeaders() });
  if (!res.ok) {
    // 401 almost always means an empty/invalid token — surface a message
    // that points straight at the fix instead of a bare "HTTP 401".
    if (res.status === 401) {
      throw new Error(
        "TMDB rejected the request (401). Check config.js -> tmdb.readAccessToken.",
      );
    }
    throw new Error(`TMDB request failed: ${res.status} ${res.statusText} (${path})`);
  }
  return res.json();
}

/** Builds a full poster image URL from the path TMDB returns (e.g. "/abc.jpg"). */
export function posterUrl(posterPath, size = posterSize) {
  if (!posterPath) return null;
  return `${imageBase}/${size}${posterPath}`;
}

/** { 28: "Action", 12: "Adventure", ... } */
export async function fetchGenreMap() {
  const data = await tmdbGet("/genre/movie/list");
  const map = new Map();
  for (const g of data.genres) map.set(g.id, g.name);
  return map;
}

function normalize(raw, genreMap) {
  const year = raw.release_date ? Number(raw.release_date.slice(0, 4)) : null;
  const genreNames = (raw.genre_ids || [])
    .map((id) => genreMap.get(id))
    .filter(Boolean);
  return {
    id: raw.id,
    title: raw.title || raw.original_title || "Untitled",
    year,
    overview: raw.overview || "",
    rating: typeof raw.vote_average === "number" ? raw.vote_average : null,
    voteCount: raw.vote_count || 0,
    genres: genreNames,
    // The primary cluster key drives which centroid this movie's force-sim
    // node is pulled toward. Falling back to "Other" means a movie with no
    // genre data still gets a stable home instead of crashing the layout.
    clusterKey: genreNames[0] || "Other",
    posterPath: raw.poster_path,
  };
}

/**
 * Pulls a genre-balanced set of movies.
 *
 * @param {Map<number,string>} genreMap
 * @param {(loaded: number, target: number) => void} [onProgress] - called
 *   after each page comes in, so the UI can show real loading progress
 *   instead of an indeterminate spinner.
 * @returns {Promise<Array>} deduplicated, normalized movie records
 */
export async function fetchMovieSet(genreMap, onProgress) {
  if (!hasApiKey()) {
    throw new Error("No TMDB token configured — see config.js");
  }

  const genreIds = Array.from(genreMap.keys());
  const pagesPerGenre = CONFIG.tmdb.pagesPerGenre;
  const totalRequests = genreIds.length * pagesPerGenre;
  let completed = 0;

  const byId = new Map(); // dedupe: a movie can carry several genres

  // Sequential-ish but bounded concurrency: fire a handful of requests at
  // once rather than all of them simultaneously (polite to the API and to
  // the browser's per-host connection limit) or one at a time (slow).
  const CONCURRENCY = 6;
  const jobs = [];
  for (const genreId of genreIds) {
    for (let page = 1; page <= pagesPerGenre; page++) {
      jobs.push({ genreId, page });
    }
  }

  let cursor = 0;
  async function worker() {
    while (cursor < jobs.length) {
      const { genreId, page } = jobs[cursor++];
      try {
        const data = await tmdbGet("/discover/movie", {
          with_genres: genreId,
          sort_by: "popularity.desc",
          "vote_count.gte": 25, // filters out near-empty/placeholder entries
          include_adult: false,
          page,
        });
        for (const raw of data.results) {
          if (!raw.poster_path) continue; // nothing to show for it visually
          if (!byId.has(raw.id)) byId.set(raw.id, normalize(raw, genreMap));
        }
      } catch (err) {
        // One bad page (e.g. a transient network hiccup) shouldn't abort
        // the whole load — log and move on. See README improvements for
        // adding retry-with-backoff here.
        console.warn("TMDB page failed, skipping:", genreId, page, err.message);
      }
      completed++;
      onProgress?.(completed, totalRequests);
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return Array.from(byId.values());
}

/** Free-text title search, used by the UI's search box. */
export async function searchMovies(query, genreMap) {
  if (!hasApiKey() || !query.trim()) return [];
  const data = await tmdbGet("/search/movie", { query, include_adult: false });
  return data.results.filter((r) => r.poster_path).map((r) => normalize(r, genreMap));
}

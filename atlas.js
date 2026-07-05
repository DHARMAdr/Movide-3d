// =============================================================================
// js/atlas.js
// -----------------------------------------------------------------------------
// Turns a list of movie records into ONE GPU-resident texture: a
// TEXTURE_2D_ARRAY where layer `i` holds poster `i`'s thumbnail. The
// renderer's fragment shader then needs only a single sampler and a layer
// index per node — no per-poster texture binding, no draw-call-per-poster.
// That's the difference between "a few thousand images" being one texture
// upload plus one draw call, versus thousands of individual ones; it's the
// single biggest reason this can stay smooth at high node counts.
//
// WHY A TEXTURE ARRAY AND NOT A CLASSIC PACKED ATLAS (one big image with a
// UV rect per sprite):
// A packed atlas needs bin-packing logic and, worse, mipmapping bleeds
// neighboring sprites into each other at the edges unless you add manual
// padding per cell. A texture array gives every poster its own fully
// isolated mip chain for free, at the cost of every layer being the same
// fixed size (which is fine — we're already downscaling every poster to a
// uniform thumbnail size for performance, see config.js's `tiers`).
//
// LOADING STRATEGY
// Metadata (title/genre/year) arrives first and instantly (see tmdb.js), so
// the simulation and Voronoi layout can start running immediately with
// placeholder-art "posters" (js/posterArt.js). Real images then stream in
// through a small concurrent batch queue, each one replacing its layer in
// place — posters visibly "develop" onto the wall rather than the whole
// thing appearing at once after a long blocking wait.
// =============================================================================

import { drawPlaceholderPoster } from "./posterArt.js";

export class PosterAtlas {
  /**
   * @param {WebGL2RenderingContext} gl
   * @param {number} thumbW
   * @param {number} thumbH
   * @param {number} layerCount - allocated depth of the array texture. Must
   *   be decided up front: WebGL2 has no "resize a texture array" operation,
   *   only recreate-from-scratch, so this should be `min(movies.length,
   *   deviceTier.maxMovies, gl limit)` computed once before this class is
   *   constructed.
   */
  constructor(gl, thumbW, thumbH, layerCount) {
    this.gl = gl;
    this.thumbW = thumbW;
    this.thumbH = thumbH;

    const maxLayers = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS);
    this.layerCount = Math.min(layerCount, maxLayers);

    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.texture);
    // Allocate the full array up front (immutable storage). texSubImage3D
    // below then fills in one layer at a time without ever reallocating.
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, thumbW, thumbH, this.layerCount);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // Scratch 2D canvas reused for every thumbnail draw so we're not
    // allocating a new canvas per poster.
    this._canvas = document.createElement("canvas");
    this._canvas.width = thumbW;
    this._canvas.height = thumbH;
    this._ctx = this._canvas.getContext("2d", { willReadFrequently: false });

    this.loadedCount = 0;
    this._mipsDirty = false;
  }

  /** Fills one layer with whatever's currently drawn on the scratch canvas. */
  _uploadLayer(layerIndex) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.texture);
    gl.texSubImage3D(
      gl.TEXTURE_2D_ARRAY,
      0,
      0,
      0,
      layerIndex,
      this.thumbW,
      this.thumbH,
      1,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      this._canvas,
    );
    this._mipsDirty = true;
  }

  /** Draws placeholder art directly into layer `i` (synchronous, no fetch). */
  fillPlaceholder(layerIndex, movie) {
    drawPlaceholderPoster(this._ctx, this.thumbW, this.thumbH, movie);
    this._uploadLayer(layerIndex);
  }

  /**
   * Loads a real poster image into layer `i`. Falls back to placeholder art
   * on any failure (bad path, offline, blocked) so a network hiccup never
   * leaves a blank cell.
   */
  async loadReal(layerIndex, movie, imageUrl) {
    try {
      const bitmap = await loadImageBitmap(imageUrl, this.thumbW, this.thumbH);
      this._ctx.clearRect(0, 0, this.thumbW, this.thumbH);
      this._ctx.drawImage(bitmap, 0, 0, this.thumbW, this.thumbH);
      bitmap.close?.();
      this._uploadLayer(layerIndex);
    } catch {
      this.fillPlaceholder(layerIndex, movie);
    }
    this.loadedCount++;
  }

  /** Regenerates mipmaps — call periodically while streaming, not per-image. */
  refreshMips() {
    if (!this._mipsDirty) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.texture);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    this._mipsDirty = false;
  }

  dispose() {
    this.gl.deleteTexture(this.texture);
  }
}

function loadImageBitmap(url, targetW, targetH) {
  // createImageBitmap can downscale during decode on most browsers, which
  // is both faster and lower-memory than decoding full-size then scaling
  // with drawImage. Falls back to a plain <img> for browsers/situations
  // where createImageBitmap with resize options isn't available.
  if (typeof createImageBitmap === "function") {
    return fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`image fetch failed: ${r.status}`);
        return r.blob();
      })
      .then((blob) =>
        createImageBitmap(blob, {
          resizeWidth: targetW,
          resizeHeight: targetH,
          resizeQuality: "medium",
        }),
      );
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

/**
 * Streams every movie's poster into the atlas with bounded concurrency, in
 * shuffled order so the wall fills in evenly across all clusters rather than
 * genre-by-genre (which would otherwise "paint" onto the wall in visible
 * stripes as each discover query's results resolve in turn).
 *
 * @param {PosterAtlas} atlas
 * @param {Array} movies - normalized movie records, index-aligned with the
 *   atlas layers (movies[i] -> layer i).
 * @param {(url:string, size?:string)=>string|null} posterUrlFn
 * @param {(loaded:number, total:number)=>void} [onProgress]
 */
export async function streamPostersIntoAtlas(atlas, movies, posterUrlFn, onProgress) {
  const order = shuffledIndices(movies.length);
  const CONCURRENCY = 8;
  let cursor = 0;
  let sinceLastMipRefresh = 0;

  async function worker() {
    while (cursor < order.length) {
      const i = order[cursor++];
      const movie = movies[i];
      const url = movie.posterPath ? posterUrlFn(movie.posterPath) : null;
      if (url) {
        await atlas.loadReal(i, movie, url);
      } else {
        atlas.fillPlaceholder(i, movie);
      }
      sinceLastMipRefresh++;
      if (sinceLastMipRefresh >= 40) {
        atlas.refreshMips();
        sinceLastMipRefresh = 0;
      }
      onProgress?.(atlas.loadedCount, movies.length);
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  atlas.refreshMips();
}

function shuffledIndices(n) {
  const arr = Array.from({ length: n }, (_, i) => i);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

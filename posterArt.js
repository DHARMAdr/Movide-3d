// =============================================================================
// js/posterArt.js
// -----------------------------------------------------------------------------
// Draws a stand-in "poster" on a <canvas> for two situations: demo-mode
// entries (which have no real image at all) and any real TMDB poster that
// fails to load (dead link, offline, rate limited). Rather than leaving a
// gap in the wall, every node always has *something* to show.
//
// The color is derived deterministically from the movie's primary genre, so
// even placeholder art reinforces the "related things look related" idea —
// a wall of demo Horror entries all lean into the same moody hue family.
// =============================================================================

// A small, hand-picked palette rather than deriving hue purely from a hash —
// a hash-based rainbow looks noisy; naming actual colors per genre family
// keeps related genres (Horror/Thriller, Romance/Drama) visually adjacent
// in *color* as well as in cluster position.
const GENRE_PALETTE = {
  Action: ["#7a1f1f", "#2a0d0d"],
  Adventure: ["#8a5a1f", "#2a1a0a"],
  Animation: ["#1f6f8a", "#0a2a33"],
  Comedy: ["#8a7a1f", "#332c0a"],
  Crime: ["#3a3a3a", "#0d0d0d"],
  Documentary: ["#3f6b4f", "#0f1f16"],
  Drama: ["#4a2f5a", "#1a0f22"],
  Family: ["#1f8a6f", "#0a3329"],
  Fantasy: ["#5a2f8a", "#1f0a33"],
  History: ["#6b5a3f", "#241d14"],
  Horror: ["#4a0d0d", "#120303"],
  Music: ["#8a1f6f", "#330a29"],
  Mystery: ["#1f2f5a", "#0a1022"],
  Romance: ["#8a2f5a", "#330f1f"],
  "Science Fiction": ["#1f5a8a", "#0a2033"],
  Thriller: ["#2a2a3a", "#0a0a12"],
  War: ["#4f4a2a", "#1a1810"],
  Western: ["#6b4a2a", "#241a0d"],
  Other: ["#333333", "#0d0d0d"],
};

/** Small deterministic string hash (djb2), used only to pick word-wrap /
 * grain-seed variation — not for color, so unknown genres still degrade
 * gracefully to the "Other" palette instead of a random one. */
function hash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = (h * 33) ^ str.charCodeAt(i);
  return h >>> 0;
}

function wrapText(ctx, text, maxWidth) {
  const words = text.split(" ");
  const lines = [];
  let line = "";
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Draws a placeholder poster into a canvas 2D context, filling the entire
 * canvas (caller sizes the canvas to the atlas thumbnail dimensions first).
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} w
 * @param {number} h
 * @param {{title:string, year:number|null, clusterKey:string}} movie
 */
export function drawPlaceholderPoster(ctx, w, h, movie) {
  const [top, bottom] = GENRE_PALETTE[movie.clusterKey] || GENRE_PALETTE.Other;
  const seed = hash(movie.title);

  // Background: vertical gradient, subtly tilted per-title so a whole wall
  // of same-genre placeholders isn't perfectly uniform.
  const tilt = ((seed % 40) - 20) * 0.01 * w;
  const grad = ctx.createLinearGradient(tilt, 0, w - tilt, h);
  grad.addColorStop(0, top);
  grad.addColorStop(1, bottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Poster "frame": a thin inset border, like a printed one-sheet's edge.
  ctx.strokeStyle = "rgba(255,255,255,0.18)";
  ctx.lineWidth = Math.max(1, w * 0.012);
  ctx.strokeRect(ctx.lineWidth, ctx.lineWidth, w - ctx.lineWidth * 2, h - ctx.lineWidth * 2);

  // Title, word-wrapped and vertically centered in the upper 2/3 (leaving
  // room for the year footer, like a real poster's billing block).
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const fontSize = Math.max(9, Math.round(h * 0.09));
  ctx.font = `700 ${fontSize}px Georgia, 'Times New Roman', serif`;
  const lines = wrapText(ctx, movie.title, w * 0.82);
  const lineHeight = fontSize * 1.15;
  const startY = h * 0.42 - ((lines.length - 1) * lineHeight) / 2;
  lines.forEach((line, i) => {
    ctx.fillText(line, w / 2, startY + i * lineHeight);
  });

  // Year footer, monospace to read as "technical data" rather than title.
  if (movie.year) {
    ctx.font = `${Math.max(8, Math.round(h * 0.05))}px 'Courier New', monospace`;
    ctx.fillStyle = "rgba(255,255,255,0.55)";
    ctx.fillText(String(movie.year), w / 2, h * 0.88);
  }

  // Faint grain: a scattering of low-alpha dots. Cheap and seeded per-title
  // so it's stable across redraws instead of flickering.
  ctx.fillStyle = "rgba(255,255,255,0.04)";
  let s = seed || 1;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  for (let i = 0; i < 60; i++) {
    ctx.fillRect(rand() * w, rand() * h, 1, 1);
  }
}

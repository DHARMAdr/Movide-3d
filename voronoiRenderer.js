// =============================================================================
// js/voronoiRenderer.js
// -----------------------------------------------------------------------------
// Owns the WebGL2 context and everything GPU-side: compiling js/shaders.js,
// keeping the node-position and spatial-grid textures in sync with
// js/forceSim.js every frame, binding the poster texture array from
// js/atlas.js, and issuing the single draw call that paints the whole wall.
//
// Two small typed-array "packing" functions here (buildNodeTextureData,
// buildGridTextureData) are the bridge between the CPU simulation's plain
// numbers and the exact texel layout the fragment shader expects. They're
// written as pure functions (sim in, typed array out) specifically so they
// can be unit-tested without a real WebGL context — see the test file used
// during development for how the indexing was cross-checked against the
// shader's `nodeTexel()` / grid math by hand.
// =============================================================================

import { VERTEX_SHADER, FRAGMENT_SHADER } from "./shaders.js";

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    const kind = type === gl.VERTEX_SHADER ? "vertex" : "fragment";
    throw new Error(`${kind} shader failed to compile:\n${info}`);
  }
  return shader;
}

function linkProgram(gl, vsSource, fsSource) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program);
    throw new Error(`Shader program failed to link:\n${info}`);
  }
  // Shaders are only needed at link time; the compiled program keeps its
  // own copy once linked.
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return program;
}

/**
 * Packs every node's (x, y, radius) into the RGBA32F texture the shader
 * reads via `nodeTexel(index)`. Exported standalone so it can be tested
 * with a plain fake `sim` object with no WebGL involved at all.
 */
export function buildNodeTextureData(sim, texWidth, texHeight, out) {
  const { x, y, radius, count } = sim;
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    out[o] = x[i];
    out[o + 1] = y[i];
    out[o + 2] = radius[i];
    out[o + 3] = 0;
  }
  // Any unused trailing texels (texWidth*texHeight can exceed count) are
  // left as whatever `out` was initialized to — they're never addressed by
  // a valid node index, so their contents don't matter.
  return out;
}

/**
 * Buckets every node into the flattened (gridDim*slots) x gridDim texture
 * the shader searches via `uGridTex`. Mirrors js/spatialGrid.js's bucketing
 * rule (same cell size, same "drop extras beyond the slot cap" behavior)
 * but writes directly into a dense typed array laid out exactly the way
 * the shader's texel math expects, instead of a Map.
 */
export function buildGridTextureData(sim, gridRadius, slots, out) {
  const gridDim = gridRadius * 2 + 1;
  const width = gridDim * slots;
  out.fill(-1);
  const counts = new Int16Array(gridDim * gridDim);
  const cellSize = sim.grid.cellSize;

  for (let i = 0; i < sim.count; i++) {
    const texCx = Math.floor(sim.x[i] / cellSize) + gridRadius;
    const texCy = Math.floor(sim.y[i] / cellSize) + gridRadius;
    if (texCx < 0 || texCx >= gridDim || texCy < 0 || texCy >= gridDim) continue;
    const cellLinear = texCy * gridDim + texCx;
    const slot = counts[cellLinear];
    if (slot >= slots) continue; // more nodes than slots landed in one cell this frame; rare, self-corrects
    counts[cellLinear] = slot + 1;
    const outX = texCx * slots + slot;
    out[texCy * width + outX] = i;
  }
  return out;
}

export class VoronoiRenderer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {import('./forceSim.js').ForceSim} sim
   * @param {number} gridSlots - K, must match what js/forceSim.js's grid
   *   would tolerate per cell; 4 is a safe default (see config.js).
   */
  constructor(canvas, sim, gridSlots = 4) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false, // we do our own analytic edge antialiasing in-shader
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });
    if (!gl) {
      throw new Error(
        "WebGL2 is not available in this browser. This project needs a modern " +
          "browser with WebGL2 support (recent Chrome, Firefox, Safari, or Edge).",
      );
    }
    this.gl = gl;
    this.canvas = canvas;
    this.sim = sim;
    this.gridSlots = gridSlots;

    this.program = linkProgram(gl, VERTEX_SHADER, FRAGMENT_SHADER);
    this.uniforms = this._locateUniforms();

    // WebGL2 requires a bound VAO for drawArrays even with zero vertex
    // attributes; an empty one is enough since the vertex shader derives
    // its 3 positions purely from gl_VertexID.
    this.vao = gl.createVertexArray();

    // -- Node position texture -----------------------------------------
    const maxTexSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.nodeTexWidth = Math.min(sim.count, maxTexSize);
    this.nodeTexHeight = Math.ceil(sim.count / this.nodeTexWidth);
    this.nodeTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.nodeTexture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, this.nodeTexWidth, this.nodeTexHeight);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this._nodeTexData = new Float32Array(this.nodeTexWidth * this.nodeTexHeight * 4);

    // -- Spatial grid texture --------------------------------------------
    // Sized generously (0.6 x world half-extent beyond the typical node
    // spread) so nodes pushed briefly outward by simulation transients
    // still land inside the allocated range instead of being dropped.
    this.gridRadius = Math.max(4, Math.ceil((sim.worldSize * 0.6) / sim.grid.cellSize));
    const gridDim = this.gridRadius * 2 + 1;
    this.gridTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.gridTexture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32I, gridDim * gridSlots, gridDim);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this._gridTexData = new Int32Array(gridDim * gridSlots * gridDim);

    // Camera + UI state the draw loop reads every frame; main.js/camera.js
    // mutate these directly rather than going through setter methods,
    // since they change every frame and a setter would add nothing.
    this.pan = { x: 0, y: 0 };
    this.zoom = 1;
    this.selectedIndex = -1;
    this.hoveredIndex = -1;
    this.theme = {
      border: [0, 0, 0],
      background: [0.02, 0.02, 0.03],
    };

    this.posterAtlas = null; // set via setAtlas() once js/atlas.js has built it
  }

  _locateUniforms() {
    const gl = this.gl;
    const names = [
      "uResolution", "uPan", "uZoom", "uCellSize", "uGridRadius", "uGridSlots",
      "uNodeTexWidth", "uGridTex", "uNodeTex", "uPosterTex", "uCellFill",
      "uBorderSoftness", "uBorderColor", "uBackgroundColor", "uSelectedIndex",
      "uHoveredIndex",
    ];
    const out = {};
    for (const name of names) out[name] = gl.getUniformLocation(this.program, name);
    return out;
  }

  setAtlas(posterAtlas) {
    this.posterAtlas = posterAtlas;
  }

  /** Call on init and on every resize; `cssWidth/cssHeight` are CSS pixels. */
  resize(cssWidth, cssHeight, dpr) {
    const gl = this.gl;
    const w = Math.max(1, Math.round(cssWidth * dpr));
    const h = Math.max(1, Math.round(cssHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
  }

  setTheme({ border, background }) {
    this.theme.border = border;
    this.theme.background = background;
  }

  /** Renders one frame from the simulation's *current* positions. */
  draw(renderConfig) {
    const gl = this.gl;
    const sim = this.sim;

    buildNodeTextureData(sim, this.nodeTexWidth, this.nodeTexHeight, this._nodeTexData);
    gl.bindTexture(gl.TEXTURE_2D, this.nodeTexture);
    gl.texSubImage2D(
      gl.TEXTURE_2D, 0, 0, 0, this.nodeTexWidth, this.nodeTexHeight,
      gl.RGBA, gl.FLOAT, this._nodeTexData,
    );

    buildGridTextureData(sim, this.gridRadius, this.gridSlots, this._gridTexData);
    const gridDim = this.gridRadius * 2 + 1;
    gl.bindTexture(gl.TEXTURE_2D, this.gridTexture);
    gl.texSubImage2D(
      gl.TEXTURE_2D, 0, 0, 0, gridDim * this.gridSlots, gridDim,
      gl.RED_INTEGER, gl.INT, this._gridTexData,
    );

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    const u = this.uniforms;
    gl.uniform2f(u.uResolution, this.canvas.width, this.canvas.height);
    gl.uniform2f(u.uPan, this.pan.x, this.pan.y);
    gl.uniform1f(u.uZoom, this.zoom);
    gl.uniform1f(u.uCellSize, sim.grid.cellSize);
    gl.uniform1i(u.uGridRadius, this.gridRadius);
    gl.uniform1i(u.uGridSlots, this.gridSlots);
    gl.uniform1i(u.uNodeTexWidth, this.nodeTexWidth);
    gl.uniform1f(u.uCellFill, renderConfig.cellPadding);
    gl.uniform1f(u.uBorderSoftness, renderConfig.borderSoftness);
    gl.uniform3fv(u.uBorderColor, this.theme.border);
    gl.uniform3fv(u.uBackgroundColor, this.theme.background);
    gl.uniform1f(u.uSelectedIndex, this.selectedIndex);
    gl.uniform1f(u.uHoveredIndex, this.hoveredIndex);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.gridTexture);
    gl.uniform1i(u.uGridTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.nodeTexture);
    gl.uniform1i(u.uNodeTex, 1);

    if (this.posterAtlas) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.posterAtlas.texture);
      gl.uniform1i(u.uPosterTex, 2);
    }

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose() {
    const gl = this.gl;
    gl.deleteTexture(this.nodeTexture);
    gl.deleteTexture(this.gridTexture);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }
}

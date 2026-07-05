// =============================================================================
// js/shaders.js
// -----------------------------------------------------------------------------
// The whole visual is one full-screen fragment shader. For every pixel it
// asks "which poster's seed point is closest to me?" and colors the pixel
// from that poster's texture. Do this for every pixel and the boundaries
// between differently-answered regions ARE the Voronoi diagram — no polygon
// math, no per-cell draw calls, just a nearest-neighbor search repeated a
// few million times a frame on the GPU, where that kind of embarrassingly
// parallel work is nearly free.
//
// This is the same family of technique as the classic "Worley noise" /
// "cellular noise" shader-art pattern (searching a 3x3 neighborhood of a
// uniform grid for the nearest of one-random-point-per-cell). The twist
// here is that instead of a procedural per-cell hash, the seed points are
// real, moving data: this frame's positions from js/forceSim.js. Two
// textures carry that data in from JavaScript each frame:
//
//   uGridTex  - "which node(s) live in grid cell (cx, cy)?"     (spatial index)
//   uNodeTex  - "where exactly is node i, and how big is it?"   (positions)
//
// See js/voronoiRenderer.js for how these are built and uploaded, and
// js/spatialGrid.js's header comment for why a grid search is the right
// tool here at all.
// =============================================================================

export const VERTEX_SHADER = /* glsl */ `#version 300 es
// Draws one large triangle that fully covers the screen, rather than a quad
// made of two triangles. Three vertices, no vertex buffer needed at all —
// gl_VertexID alone determines each corner. This avoids both the extra
// diagonal seam of a two-triangle quad and the bookkeeping of a VBO for
// something that never changes.
void main() {
  vec2 pos = vec2(
    (gl_VertexID == 2) ? 3.0 : -1.0,
    (gl_VertexID == 1) ? 3.0 : -1.0
  );
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

export const FRAGMENT_SHADER = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp isampler2D;
precision highp sampler2DArray;

uniform vec2 uResolution;        // canvas size in physical (device) pixels
uniform vec2 uPan;               // world-space point currently at screen center
uniform float uZoom;             // screen pixels per world unit
uniform float uCellSize;         // spatial grid cell size, world units (must match forceSim's grid)
uniform int uGridRadius;         // grid texture spans cells [-uGridRadius, +uGridRadius] on each axis
uniform int uGridSlots;          // max node indices stored per grid cell (K)
uniform int uNodeTexWidth;       // row width of uNodeTex, for index -> texel mapping
uniform highp isampler2D uGridTex;   // cell coordinate -> up to K node indices (-1 = empty slot)
uniform sampler2D uNodeTex;          // node index -> (x, y, radius, 0), world space, one texel per node
uniform mediump sampler2DArray uPosterTex; // node index -> its poster thumbnail (one array layer per node)
uniform float uCellFill;         // >1 = posters overfill their nominal cell slightly before clamping
uniform float uBorderSoftness;   // world units of antialiasing across a cell border
uniform vec3 uBorderColor;
uniform vec3 uBackgroundColor;
uniform float uSelectedIndex;    // -1 when nothing is focused
uniform float uHoveredIndex;     // -1 when nothing is hovered

out vec4 fragColor;

// Converts a window-space fragment coordinate to this app's world space.
// gl_FragCoord.y is bottom-up per WebGL/OpenGL convention; flipping it here
// keeps every OTHER piece of coordinate math in the app (DOM pointer events,
// the CPU force sim, js/camera.js) in the same top-down convention, so a
// screen pixel always maps to the same world point on the CPU and the GPU.
vec2 screenToWorld(vec2 fragCoord) {
  vec2 topDown = vec2(fragCoord.x, uResolution.y - fragCoord.y);
  return (topDown - uResolution * 0.5) / uZoom + uPan;
}

ivec2 nodeTexel(int index) {
  return ivec2(index % uNodeTexWidth, index / uNodeTexWidth);
}

void main() {
  vec2 world = screenToWorld(gl_FragCoord.xy);
  ivec2 cell = ivec2(floor(world / uCellSize));

  float bestDist = 1.0e20;
  float secondDist = 1.0e20;
  int bestIndex = -1;

  // 3x3 neighborhood search. This is sufficient because the force
  // simulation's repulsion keeps roughly one node per grid cell once
  // settled (uCellSize is chosen from the same average spacing) — the
  // same assumption the classic single-point-per-cell Worley noise
  // technique relies on. If you push node density much higher relative to
  // uCellSize, or see stray hard edges while the simulation is still
  // settling right after a big layout change, widen this to a 5x5 search
  // (change both loop bounds to -2..2) at some extra cost per pixel.
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 texCell = cell + ivec2(dx, dy) + ivec2(uGridRadius);
      int gridSize = uGridRadius * 2 + 1;
      if (texCell.x < 0 || texCell.x >= gridSize || texCell.y < 0 || texCell.y >= gridSize) {
        continue; // past the edge of the allocated grid texture
      }

      for (int slot = 0; slot < uGridSlots; slot++) {
        int nodeIndex = texelFetch(uGridTex, ivec2(texCell.x * uGridSlots + slot, texCell.y), 0).r;
        if (nodeIndex < 0) continue; // empty slot

        vec4 node = texelFetch(uNodeTex, nodeTexel(nodeIndex), 0);
        float d = distance(world, node.xy);

        if (d < bestDist) {
          secondDist = bestDist;
          bestDist = d;
          bestIndex = nodeIndex;
        } else if (d < secondDist) {
          secondDist = d;
        }
      }
    }
  }

  if (bestIndex < 0) {
    // Only reachable this far from every loaded poster that it fell fully
    // outside the grid's allocated radius — effectively "deep background".
    fragColor = vec4(uBackgroundColor, 1.0);
    return;
  }

  vec4 node = texelFetch(uNodeTex, nodeTexel(bestIndex), 0);
  vec2 nodePos = node.xy;
  float nodeRadius = node.z;

  // Map the pixel's offset from the seed point into 0..1 texture space.
  // uCellFill controls how tightly the poster image is cropped to its
  // Voronoi cell: since repulsion settles nodes at spacing close to
  // (radius_a + radius_b), the true cell boundary sits close to
  // nodeRadius away from the seed in most directions, which is what this
  // is scaled against. Values are clamped rather than wrapped so an
  // unusually stretched cell (rare — mostly at the sparse fringe of the
  // loaded set) shows a stretched edge pixel instead of a repeating tile.
  vec2 uv = clamp((world - nodePos) / (nodeRadius * uCellFill) * 0.5 + 0.5, 0.001, 0.999);
  vec3 posterColor = texture(uPosterTex, vec3(uv, float(bestIndex))).rgb;

  // "edge" is exactly zero on the true Voronoi boundary (equidistant from
  // the two nearest seeds) and grows the deeper into a cell's interior you
  // are — smoothstep turns that into a soft antialiased seam instead of a
  // jagged one-pixel-wide hard edge.
  float edge = secondDist - bestDist;
  float edgeFactor = smoothstep(0.0, uBorderSoftness, edge);
  vec3 color = mix(uBorderColor, posterColor, edgeFactor);

  float focus = 0.0;
  if (bestIndex == int(uSelectedIndex)) focus = 1.0;
  else if (bestIndex == int(uHoveredIndex)) focus = 0.5;
  if (focus > 0.0) {
    float ring = 1.0 - smoothstep(0.0, uBorderSoftness * 3.0, edge);
    color = mix(color, vec3(1.0), ring * focus * 0.5);
  }

  fragColor = vec4(color, 1.0);
}
`;

/**
 * GLSL for the stage curtain.
 *
 *  CLOTH  turns the coarse simulation into pleated velvet
 *  STAGE  shades the page behind the opening
 *  FABRIC bakes two tiling textures once at start-up: the pile, and the nap
 *         (the soft light and dark patches velvet shows where it has been brushed)
 */

/** CSS px covered by one repeat of the pile texture. */
export const PILE_TILE = 384;

const HASH = /* glsl */ `
float hash(ivec2 p) {
  uvec2 q = uvec2(p) * uvec2(1597334673u, 3812015801u);
  uint n = (q.x ^ q.y) * 1597334673u;
  return float(n >> 8) * (1.0 / 16777215.0);
}
`;

export const CLOTH_VERT = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

layout(location = 0) in vec2 a_uv; // across from the leading edge, down from the track

uniform sampler2D u_sim;      // outward shift, lift, depth, compression
uniform sampler2D u_printSim; // the same, frozen when the word was printed on
uniform ivec2 u_grid;         // columns and rows per half
uniform int u_half;           // 0 left (in front), 1 right (behind)
uniform vec4 u_cloth;         // leading edge x, length, track y, drop
uniform vec4 u_rig;           // flybar y, overlap, where the haul rope lands, stack height
uniform float u_frontLead;    // leading edge x of the front half
uniform float u_pull;         // rope taken up, 0 closed
uniform vec2 u_view;
uniform float u_pitch;
uniform float u_camera;
uniform float u_printed;

out vec3 v_pos;
out vec3 v_normal;
out vec3 v_tangent;
out vec2 v_cloth;  // px along the fabric, so texture stays glued to it
out vec2 v_print;
out vec4 v_fold;   // openness to ambient light, key-light shadow, squeeze, ridge height
out float v_seam;  // shade the front half drops on the one behind
out float v_rise;

const float TAU = 6.28318530718;
/** Fabric gathered into each pleat, relative to the width it hangs in. */
const float FULLNESS = 1.8;
/** Sideways over forward reach of the key light: decides which flanks go dark. */
const float KEY_SLANT = 0.85;
${HASH}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  ivec2 k = ivec2(i);
  return mix(
    mix(hash(k), hash(k + ivec2(1, 0)), f.x),
    mix(hash(k + ivec2(0, 1)), hash(k + ivec2(1, 1)), f.x), f.y) * 2.0 - 1.0;
}

vec4 spline(float f) {
  float g = 1.0 - f;
  float f2 = f * f;
  float f3 = f2 * f;
  return vec4(g * g * g, 3.0 * f3 - 6.0 * f2 + 4.0, -3.0 * f3 + 3.0 * f2 + 3.0 * f + 1.0, f3) / 6.0;
}

vec4 splineSlope(float f) {
  float g = 1.0 - f;
  return vec4(-g * g, 3.0 * f * f - 4.0 * f, -3.0 * f * f + 2.0 * f + 1.0, f * f) * 0.5;
}

vec4 node(sampler2D sim, int col, int row) {
  int y = clamp(row, 0, u_grid.y - 1) + u_half * u_grid.y;
  int last = u_grid.x - 1;
  // Continue in a straight line past the borders so the edges keep their slope.
  if (col < 0) return 2.0 * texelFetch(sim, ivec2(0, y), 0) - texelFetch(sim, ivec2(1, y), 0);
  if (col > last) return 2.0 * texelFetch(sim, ivec2(last, y), 0) - texelFetch(sim, ivec2(last - 1, y), 0);
  return texelFetch(sim, ivec2(col, y), 0);
}

/** Smooth read of the simulation, with its slope across (per px) and down (per unit). */
void readSim(sampler2D sim, out vec4 value, out vec4 across, out vec4 down) {
  vec2 g = a_uv * vec2(u_grid - 1);
  vec2 cell = min(floor(g), vec2(u_grid - 2));
  vec2 f = g - cell;
  vec4 wx = spline(f.x);
  vec4 wy = spline(f.y);
  vec4 sx = splineSlope(f.x);
  vec4 sy = splineSlope(f.y);
  value = vec4(0.0);
  across = vec4(0.0);
  down = vec4(0.0);
  for (int j = 0; j < 4; j++) {
    vec4 line = vec4(0.0);
    vec4 slope = vec4(0.0);
    for (int i = 0; i < 4; i++) {
      vec4 s = node(sim, int(cell.x) + i - 1, int(cell.y) + j - 1);
      line += wx[i] * s;
      slope += sx[i] * s;
    }
    value += wy[j] * line;
    across += wy[j] * slope;
    down += sy[j] * line;
  }
  across *= float(u_grid.x - 1) / u_cloth.y;
  down *= float(u_grid.y - 1);
}

struct Pleat {
  vec3 pos;
  float phase;
  vec4 bend;   // Bessel coefficients of the current fold
  float reach; // px per radian of fabric
  float width; // current pleat spacing in px
};

/**
 * Cloth does not stretch, so a pleat is a curve of fixed length whose sides swing
 * further round the tighter it is squeezed. The curve that does this with the least
 * bending is a meander, and these are the first terms of its Fourier series.
 */
vec4 bendFor(float width, float arc) {
  float swing = sqrt(8.0 * (1.0 - sqrt(clamp(width / arc, 0.09, 0.97))));
  float h = 0.5 * swing;
  float q = h * h;
  return vec4(
    h * (1.0 - q / 2.0 + q * q / 12.0 - q * q * q / 144.0),
    q * (1.0 / 2.0 - q / 6.0 + q * q / 48.0 - q * q * q / 720.0),
    h * q * (1.0 / 6.0 - q / 24.0 + q * q / 240.0),
    q * q * (1.0 / 24.0 - q / 120.0 + q * q / 1440.0));
}

/** Sideways and forward offset of a fold, with its ridge at phase 0. */
vec2 fold(float phase, vec4 bend) {
  return vec2(
    bend.y * sin(2.0 * phase) + 0.5 * bend.w * sin(4.0 * phase) + 0.12 * sin(phase),
    2.0 * bend.x * cos(phase) + (2.0 / 3.0) * bend.z * cos(3.0 * phase));
}

Pleat pleatAt(float u, float v, vec4 s) {
  float side = u_half == 0 ? -1.0 : 1.0;
  float seed = float(u_half) * 41.0;
  float n = u / u_pitch;
  float loose = smoothstep(0.0, 0.9, v); // heading tape keeps the top regular
  float riseY = v_rise;

  float drift = 0.40 * noise(vec2(n * 0.43 + seed, 3.7))
              + 0.42 * loose * noise(vec2(n * 0.37 + seed, v * 1.9 + 9.0));

  Pleat p;
  p.phase = TAU * (n + drift) - 1.75;
  p.width = clamp(s.w, 0.13, 1.7) * u_pitch;

  // Some pleats were given a little more fabric than their neighbours.
  float arc = FULLNESS * u_pitch * (1.0 + 0.20 * noise(vec2(n * 0.57 + seed, v * 1.2 + 21.0)));
  p.bend = bendFor(p.width, arc);
  p.reach = arc / TAU;
  vec2 f = fold(p.phase, p.bend) * p.reach;

  // Heavy cloth lets neighbouring pleats lean together as it falls.
  float merge = 0.50 * loose * noise(vec2(n * 0.23 + seed, v * 0.9 + 33.0));
  float z = f.y + p.reach * merge * cos(p.phase * 0.5 + 0.6);
  float wander = u_pitch * 0.16 * loose * noise(vec2(n * 0.31 + seed, v * 2.3 + 51.0));

  p.pos = vec3(
    u_cloth.x + side * (u + s.x + f.x + wander),
    u_cloth.z + v * u_cloth.w - s.y - riseY,
    z + s.z + (u_half == 0 ? u_pitch * 0.34 : -u_pitch * 0.34));
  return p;
}

vec4 project(vec3 p) {
  vec2 c = (p.xy - 0.5 * u_view) / (0.5 * u_view);
  float w = 1.0 - p.z / u_camera;
  return vec4(c.x, -c.y, -p.z / 2000.0 * w, w);
}

void main() {
  float side = u_half == 0 ? -1.0 : 1.0;
  float u = a_uv.x * u_cloth.y;
  float v = a_uv.y;

  vec4 s, sx, sy;
  readSim(u_sim, s, sx, sy);
  v_rise = s.y;
  Pleat p = pleatAt(u, v, s);

  float du = u_pitch * 0.018;
  float dv = 0.004;
  vec3 across = pleatAt(u + du, v, s + sx * du).pos - pleatAt(u - du, v, s - sx * du).pos;
  vec3 down = pleatAt(u, v + dv, s + sy * dv).pos - pleatAt(u, v - dv, s - sy * dv).pos;
  v_normal = side * normalize(cross(across, down));
  v_tangent = side * normalize(across);

  // How much sky a point can see from inside its fold.
  vec2 here = fold(p.phase, p.bend) * p.reach;
  vec2 crest = fold(0.0, p.bend) * p.reach;
  float ridge = clamp(0.5 + 0.5 * here.y / crest.y, 0.0, 1.0);
  float sunk = crest.y - here.y;
  float opening = 0.5 * p.width;
  float sky = opening / sqrt(opening * opening + sunk * sunk);

  // Does the next ridge towards the key light (upper left) block it?
  float turn = mod(side * p.phase, TAU);
  float gone = p.width * turn / TAU + fold(turn, p.bend).x * p.reach;
  float climb = sunk / max(gone, 0.5);
  float lit = 1.0 - smoothstep(0.70 / KEY_SLANT, 1.7 / KEY_SLANT, climb);

  v_fold = vec4(sky, lit, clamp(1.0 - s.w, 0.0, 1.0), ridge);
  v_cloth = vec2(u, v * u_cloth.w);
  v_pos = p.pos;

  v_seam = 0.0;
  if (u_half == 1) {
    float row = v * float(u_grid.y - 1);
    int r = int(min(floor(row), float(u_grid.y - 2)));
    float shift = mix(texelFetch(u_sim, ivec2(0, r), 0).x, texelFetch(u_sim, ivec2(0, r + 1), 0).x, row - float(r));
    float past = p.pos.x - (u_frontLead - shift);
    v_seam = 1.0 - smoothstep(0.0, u_pitch * 0.62, past);
  }

  v_print = vec2(-1.0);
  if (u_printed > 0.5) {
    // The ink is where the DOM text was: same cloth position, but no rise.
    vec4 q, qx, qy;
    readSim(u_printSim, q, qx, qy);
    float keep = v_rise;
    v_rise = 0.0;
    vec4 at = project(pleatAt(u, v, q).pos);
    v_rise = keep;
    v_print = at.xy / at.w * 0.5 + 0.5;
  }

  gl_Position = project(p.pos);
}
`;

export const CLOTH_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

in vec3 v_pos;
in vec3 v_normal;
in vec3 v_tangent;
in vec2 v_cloth;
in vec2 v_print;
in vec4 v_fold;
in float v_seam;

uniform sampler2D u_pile;  // height, lean across, lean down, lint
uniform sampler2D u_nap;   // lean across, lean down, shade, crease
uniform sampler2D u_print; // the finished word, premultiplied
uniform int u_half;
uniform vec2 u_view;
uniform float u_camera;
uniform float u_seamX;
uniform float u_lights;   // house lights coming up, 0-1
uniform float u_glow;     // light thrown by the filling word, 0-1
uniform float u_open;     // 0 closed, 1 open
uniform float u_printed;
uniform float u_printLit; // 0 flat like the DOM text, 1 fully shaded by the folds
uniform vec4 u_word;      // centre x, centre y, half width, half height
uniform vec4 u_lamp;      // x, y, radius and strength of the emblem's warm light
uniform vec4 u_rig;       // flybar y, overlap, where the haul rope lands, stack height
uniform float u_pull;     // rope taken up, 0 closed

out vec4 o_color;

const float PI = 3.14159265359;

// Midnight velvet: nearly black facing you, blue-grey where the pile catches light.
const vec3 DYE = vec3(0.0052, 0.0064, 0.0104);
const vec3 SHEEN = vec3(0.056, 0.068, 0.102);
const vec3 MINT = vec3(0.479, 0.888, 0.672);
const vec3 AMBER = vec3(1.0, 0.36, 0.07);
${HASH}
/** Inverted-gaussian sheen (Estevez & Kulla): fibres glow at grazing angles. */
float fuzz(float noh, float roughness) {
  float inv = 1.0 / roughness;
  float sin2 = max(1.0 - noh * noh, 0.0078);
  return (2.0 + inv) * pow(sin2, inv * 0.5) / (2.0 * PI);
}

struct Cloth {
  vec3 normal;
  vec3 pile;
  vec3 view;
  float sheen;
};

/** Capped at the edge-on end, where slivers a pixel wide would otherwise sparkle. */
float facing(Cloth c) {
  return clamp(dot(c.pile, c.view), 0.24, 1.0);
}

vec3 shade(Cloth c, vec3 toLight, vec3 color) {
  vec3 l = normalize(toLight);
  float wrap = clamp((dot(c.normal, l) + 0.08) / 1.08, 0.0, 1.0);
  wrap *= wrap * (3.0 - 2.0 * wrap);
  float nl = clamp(dot(c.pile, l), 0.0, 1.0);
  float nv = facing(c);
  float nh = clamp(dot(c.pile, normalize(l + c.view)), 0.0, 1.0);
  float fibre = fuzz(nh, 0.36) * nl / (4.0 * (nl + nv - nl * nv) + 0.02);
  return color * (DYE * wrap + SHEEN * fibre * c.sheen);
}

vec3 toDisplay(vec3 x) {
  x = clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  return pow(x, vec3(1.0 / 2.2));
}

void main() {
  float sky = v_fold.x;
  float lit = v_fold.y;
  float squeeze = v_fold.z;
  float ridge = v_fold.w;

  vec3 n = normalize(v_normal);
  vec3 view = normalize(vec3(0.5 * u_view, u_camera) - v_pos);
  // The reverse of the cloth only shows where a fold curls past edge-on: keep it in shade.
  bool reverse = dot(n, view) < 0.0;
  if (reverse) n = -n;
  vec3 t = normalize(v_tangent - n * dot(n, v_tangent));
  vec3 b = cross(n, t);

  float offset = float(u_half) * 0.37;
  vec4 pile = texture(u_pile, v_cloth / ${PILE_TILE.toFixed(1)});
  vec4 broad = texture(u_nap, v_cloth * vec2(1.0 / 560.0, 1.0 / 1900.0) + offset);
  vec4 close = texture(u_nap, v_cloth * vec2(1.0 / 170.0, 1.0 / 720.0) + offset + 0.31);

  vec2 fibre = pile.gb * 2.0 - 1.0;
  vec2 brushed = (broad.rg * 2.0 - 1.0) * 0.62 + (close.rg * 2.0 - 1.0) * 0.38;

  Cloth c;
  c.view = view;
  c.normal = normalize(n + t * fibre.x * 0.15 + b * fibre.y * 0.10);
  // The pile leans down the drop; brushing tips it one way or the other.
  c.pile = normalize(c.normal + t * brushed.x * 0.34 + b * (0.10 + brushed.y * 0.34));
  c.sheen = (0.66 + 0.68 * pile.r) * (0.58 + 0.84 * broad.b);

  float size = max(u_view.x, u_view.y);
  vec3 col = vec3(0.0);

  // Key: a warm follow-spot from the upper left, pooled on the word.
  vec2 pool = (v_pos.xy - vec2(0.47, 0.42) * u_view) / (vec2(0.60, 0.66) * u_view);
  float spot = exp(-dot(pool, pool) * 0.95);
  vec3 key = vec3(-0.42 * u_view.x, -0.40 * u_view.y, 0.74 * size) - v_pos;
  col += shade(c, key, vec3(1.0, 0.955, 0.90) * 7.4 * spot) * lit * mix(0.18, 1.0, sky);

  // Cool light raking in from the wings picks out the far flank of every fold.
  col += shade(c, vec3(0.86, -0.30, 0.30), vec3(0.52, 0.66, 1.0) * 1.25) * sky * sky * mix(1.0, 0.5, lit);
  col += shade(c, vec3(-0.90, -0.12, 0.34), vec3(0.60, 0.70, 1.0) * 0.6) * sky;

  // Ambient, plus the halo velvet shows edge-on.
  float edge = pow(1.0 - facing(c), 3.0);
  col += (DYE * 0.55 + SHEEN * edge * 0.20 * c.sheen) * sky * sky;

  // The word lights the cloth around it as it fills.
  vec2 nearest = vec2(clamp(v_pos.x, u_word.x - u_word.z, u_word.x + u_word.z), clamp(v_pos.y, u_word.y - u_word.w * 0.5, u_word.y + u_word.w * 0.5));
  vec2 away = nearest - v_pos.xy;
  float fall = 1.0 / (1.0 + dot(away, away) / (u_word.w * u_word.w * 1.7));
  col += shade(c, vec3(away, u_word.w * 0.9), MINT * 2.3 * u_glow * fall) * sky;

  // And the emblem throws a little amber.
  vec2 lamp = u_lamp.xy - v_pos.xy;
  float warm = 1.0 / (1.0 + dot(lamp, lamp) / (u_lamp.z * u_lamp.z * 1.5));
  col += shade(c, vec3(lamp, u_lamp.z * 0.8), AMBER * 3.4 * u_lamp.w * warm * warm) * sky;

  // Fibre-scale occlusion, creases, and the seam of the hem turned back along the edge.
  col *= 0.80 + 0.40 * pile.r;
  col *= 1.0 - 0.18 * smoothstep(0.56, 0.95, broad.a) * (1.0 - squeeze);
  col += SHEEN * pile.a * 0.32 * ridge * spot;

  // Cloth turns in the breeze and its sheen with it; the underside stays in shade.
  col *= 0.90 + 0.20 * v_fold.z;
  col *= 1.0 - 0.22 * smoothstep(3.0, 0.0, abs(v_cloth.x - 17.0));

  // House darkness above and at the wings; the front half shades the one behind it.
  vec2 at = v_pos.xy / u_view;
  col *= mix(0.30, 1.0, smoothstep(-0.03, 0.34, at.y));
  col *= mix(0.55, 1.0, smoothstep(1.06, 0.70, at.y));
  col *= 1.0 - 0.82 * v_seam;
  if (reverse) col *= 0.12;
  col *= u_lights;

  // Light from the page behind spills round the leading folds as they part.
  float gap = u_half == 0 ? 1.0 : -1.0;
  float spill = exp(-v_cloth.x / (u_view.x * 0.030)) * smoothstep(0.0, 0.12, u_open);
  col += shade(c, vec3(gap, -0.05, -0.12), MINT * 15.0 * spill) * (0.4 + 0.6 * sky);

  vec3 rgb = toDisplay(col);

  if (u_printed > 0.5) {
    vec4 ink = texture(u_print, v_print);
    // Each half only carries its own letters, even where the two overlap.
    float px = v_print.x * u_view.x;
    ink *= u_half == 0 ? step(px, u_seamX) : step(u_seamX, px);
    ink *= step(0.0, v_print.x);
    float shadeOn = clamp((0.20 + 0.95 * lit * (0.35 + 0.65 * max(dot(n, normalize(key)), 0.0))) * mix(0.30, 1.0, sky), 0.0, 1.06);
    shadeOn *= 0.90 + 0.18 * pile.r;
    rgb = rgb * (1.0 - ink.a) + ink.rgb * mix(1.0, shadeOn, u_printLit);
  }

  // Half a step of noise hides banding in the darks.
  rgb += (hash(ivec2(gl_FragCoord.xy)) - 0.5) / 255.0;
  o_color = vec4(rgb, 1.0);
}
`;

const FULLSCREEN_VERT = /* glsl */ `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.999, 1.0);
}
`;

export const STAGE_VERT = FULLSCREEN_VERT;
export const FABRIC_VERT = FULLSCREEN_VERT;

// ---------------------------------------------------------------------------
// The theatre's flybar, its rope, and the stack of fabric gathered at the sides.
// ---------------------------------------------------------------------------
export const RIG_VERT = FULLSCREEN_VERT;

export const RIG_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

in vec2 v_uv;

uniform sampler2D u_pile;
uniform vec4 u_rig;   // flybar y, overlap, where the haul rope lands, stack height
uniform float u_pull; // rope taken up, 0 closed
uniform vec2 u_view;
uniform vec2 u_hem;   // hem y of each half

out vec4 o_color;
${HASH}

void main() {
  vec2 px = vec2(v_uv.x, 1.0 - v_uv.y) * u_view;
  float barTop = u_view.y * 0.012;
  float barH = u_view.y * 0.052;
  float barY = u_view.y * 0.008 - u_pull * 0.5;

  // The bar: a span of the same cloth on a metal rail, with its edge lit.
  float inBar = step(barY, px.y) * step(px.y, barY + barH);
  float pile = texture(u_pile, px * vec2(1.0 / 384.0, 1.0 / 96.0)).r;
  vec3 bar = mix(vec3(0.006, 0.007, 0.010), vec3(0.05, 0.056, 0.08), pile);
  bar *= 0.5 + 0.7 * smoothstep(barY + barH, barY, px.y);
  float rope = smoothstep(1.6, 0.0, abs(px.y - (barY + barH * 0.94)));
  bar = mix(bar, vec3(0.16, 0.15, 0.11), rope * 0.5);

  // The gathered stack hanging from the bar, a bulge per half.
  float side = px.x < u_view.x * 0.5 ? 0.0 : 1.0;
  float hemY = side < 0.5 ? u_hem.x : u_hem.y;
  float stackH = u_view.y * (0.07 + u_rig.w * 0.16);
  vec2 q = vec2(side < 0.5 ? px.x - u_view.x * 0.16 : px.x - u_view.x * 0.84, px.y - (barY + barH));
  float stack = smoothstep(1.0, 0.2, length(q / vec2(u_view.x * 0.2, stackH)));
  stack *= step(0.0, q.y) * step(px.y, hemY + u_view.y * 0.01);
  vec3 stackCol = mix(vec3(0.004, 0.005, 0.008), vec3(0.028, 0.032, 0.05), pile) * (0.5 + 0.6 * smoothstep(stackH, 0.0, q.y));

  vec3 rgb = vec3(0.0);
  float a = 0.0;
  rgb = max(rgb, bar * inBar); a = max(a, inBar);
  rgb = max(rgb, stackCol * stack); a = max(a, stack);
  rgb += (hash(ivec2(gl_FragCoord.xy)) - 0.5) / 255.0;
  o_color = vec4(rgb, a);
}
`;
export const STAGE_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 v_uv;

uniform sampler2D u_sim;
uniform ivec2 u_grid;
uniform vec2 u_view;
uniform vec4 u_edges; // leading edge x (left, right), track y, drop
uniform vec4 u_rig;   // flybar y, overlap, where the haul rope lands, stack height
uniform float u_pull; // rope taken up, 0 closed
uniform float u_open;

out vec4 o_color;

float shiftAt(int half_, float row) {
  int r = int(clamp(floor(row), 0.0, float(u_grid.y - 2)));
  float a = texelFetch(u_sim, ivec2(0, r + half_ * u_grid.y), 0).x;
  float b = texelFetch(u_sim, ivec2(0, r + 1 + half_ * u_grid.y), 0).x;
  return mix(a, b, clamp(row - float(r), 0.0, 1.0));
}

/** Where the flybar's rope leaves the cloth, rising as the bar is hauled up. */
float leadAt(int half_, float y) {
  float row = (y - u_edges.z) / u_edges.w * float(u_grid.y - 1);
  float edge = half_ == 0 ? u_edges.x : u_edges.y;
  return edge + (half_ == 0 ? -1.0 : 1.0) * shiftAt(half_, row);
}

void main() {
  vec2 px = vec2(v_uv.x, 1.0 - v_uv.y) * u_view;
  float left = leadAt(0, px.y);
  float right = leadAt(1, px.y);

  // Folds shade the page beside them, softening as the gap widens.
  float soft = u_view.x * mix(0.018, 0.075, smoothstep(0.0, 0.5, u_open));
  float fallen = exp(-max(px.x - left, 0.0) / soft) + exp(-max(right - px.x, 0.0) / soft);
  float shadow = clamp(fallen * 0.52, 0.0, 0.86);

  // Stage lights come up behind the curtain as it parts.
  float dim = 0.62 * (1.0 - smoothstep(0.02, 0.62, u_open));
  float a = 1.0 - (1.0 - dim) * (1.0 - shadow);
  o_color = vec4(vec3(0.010, 0.030, 0.024) * a, a);
}
`;

export const FABRIC_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

in vec2 v_uv;
uniform int u_kind; // 0 pile, 1 nap
uniform float u_texel;
out vec4 o_color;

const float TAU = 6.28318530718;
${HASH}
/** Value noise that repeats exactly once per tile. */
float tiled(vec2 uv, ivec2 cells, int seed) {
  vec2 p = uv * vec2(cells);
  vec2 i = floor(p);
  vec2 f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  ivec2 k = ivec2(i);
  ivec2 off = ivec2(seed * 131, seed * 57);
  ivec2 a = ((k % cells) + cells) % cells;
  ivec2 b = ((k + 1) % cells + cells) % cells;
  return mix(
    mix(hash(a + off), hash(ivec2(b.x, a.y) + off), f.x),
    mix(hash(ivec2(a.x, b.y) + off), hash(b + off), f.x), f.y);
}

float pileHeight(vec2 uv) {
  // Rows of tufts, short fibres longer down the drop than across, and stray slubs.
  float sway = tiled(uv, ivec2(18, 7), 4);
  float rows = 0.5 + 0.5 * cos(TAU * (uv.x * 128.0 + sway * 0.8));
  float tufts = tiled(uv, ivec2(290, 118), 1);
  float grain = tiled(uv, ivec2(310, 260), 2);
  float slub = tiled(uv, ivec2(170, 6), 3);
  return 0.16 * rows + 0.38 * tufts + 0.22 * grain + 0.24 * slub;
}

float napShade(vec2 uv, int seed) {
  return 0.50 * tiled(uv, ivec2(4, 4), seed)
       + 0.27 * tiled(uv, ivec2(9, 8), seed + 1)
       + 0.15 * tiled(uv, ivec2(19, 17), seed + 2)
       + 0.08 * tiled(uv, ivec2(41, 37), seed + 3);
}

void main() {
  float e = u_texel;
  if (u_kind == 0) {
    float h = pileHeight(v_uv);
    float dx = pileHeight(v_uv + vec2(e, 0.0)) - pileHeight(v_uv - vec2(e, 0.0));
    float dy = pileHeight(v_uv + vec2(0.0, e)) - pileHeight(v_uv - vec2(0.0, e));
    float lint = smoothstep(0.965, 1.0, tiled(v_uv, ivec2(190, 120), 9));
    o_color = vec4(
      smoothstep(0.18, 0.82, h),
      clamp(vec2(-dx, -dy) * vec2(1.9, 2.6) + 0.5, 0.0, 1.0),
      lint);
    return;
  }
  float h = napShade(v_uv, 20);
  float dx = napShade(v_uv + vec2(e, 0.0), 20) - napShade(v_uv - vec2(e, 0.0), 20);
  float dy = napShade(v_uv + vec2(0.0, e), 20) - napShade(v_uv - vec2(0.0, e), 20);
  float crease = 1.0 - abs(napShade(v_uv, 40) * 2.0 - 1.0) * 2.4;
  o_color = vec4(
    clamp(vec2(-dx, -dy) * 9.0 + 0.5, 0.0, 1.0),
    smoothstep(0.24, 0.76, h),
    clamp(crease, 0.0, 1.0));
}
`;

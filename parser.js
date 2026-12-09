/** @module parser */

/** GLSL 3 preprocessor version string */
export const GLSL3 = "#version 300 es";

/**
 * Format an object of extension names as key and extension behaviosr
 * (enable/require/warn/disable) as value
 *
 * @param {object} [extensions={}]
 * @returns {string}
 */
export function formatExtensions(extensions = {}) {
  return Object.entries(extensions)
    .map(([name, behavior]) => `#extension ${name} : ${behavior}`)
    .join("\n");
}

/**
 * Format an array of define keys
 *
 * @param {string[]} [defines=[]]
 * @returns {string}
 */
export function formatDefines(defines = []) {
  return defines.map((flag) => `#define ${flag}`).join("\n");
}

/**
 * Add version string and format a list of defines for a shader source
 *
 * @param {ctx} ctx
 * @param {string} src
 * @param {string[]} [defines=[]]
 * @param {object} [extensions={}]
 * @returns {string}
 */
export function build(ctx, src, defines = [], extensions = {}) {
  return `${ctx.capabilities.isWebGL2 ? GLSL3 : ""}
${formatExtensions(extensions)}
${formatDefines(defines)}
${src}`;
}

/**
 * Monkey patch a shader string for ES300 by replacing builtin keywords and
 * un-necessary extensions, and adding the version preprocessor string
 *
 * @param {string} src
 * @param {"vertex" | "fragment"} stage
 * @returns {string}
 */
export function patchES300(src, stage = "vertex") {
  src = src
    .replace(/texture2D/g, "texture")
    .replace(/textureCube/g, "texture")
    .replace(/texture2DProj/g, "textureProj")
    .replace("mat4 transpose(mat4 m) {", "mat4 transposeOld(mat4 m) {")
    .replace("mat3 transpose(mat3 m) {", "mat3 transposeOld(mat3 m) {")
    .replace("mat4 inverse(mat4 m) {", "mat4 inverseOld(mat4 m) {");

  if (stage === "vertex") {
    if (src.startsWith("#version")) src = src.split("\n").slice(1).join("\n");
    src = src.replace(/attribute/g, "in").replace(/varying/g, "out");
  } else if (stage === "fragment") {
    src = src
      .split("\n")
      .map((line) => {
        const trimmedLine = line.trim();
        if (
          [
            "#version",
            "#extension GL_OES_standard_derivatives",
            "#extension GL_EXT_shader_texture_lod",
            "#extension GL_EXT_draw_buffers",
            "#extension GL_EXT_frag_depth",
          ].some((extension) => trimmedLine.startsWith(extension))
        ) {
          return false;
        }
        return trimmedLine.startsWith("precision ")
          ? trimmedLine.replace(
              /;/,
              `;\nlayout (location = 0) out vec4 outColor;
layout (location = 1) out vec4 outNormal;
layout (location = 2) out vec4 outEmissive;`,
            )
          : line;
      })
      .map((line) => line || "")
      .join("\n")
      .replace(/varying/g, "in")
      .replace(/texture2DLodEXT/g, "textureLod")
      .replace(/texture2DProjLodEXT/g, "textureProjLod")
      .replace(/textureCubeLodEXT/g, "textureLod")
      .replace(/texture2DGradEXT/g, "textureGrad")
      .replace(/texture2DProjGradEXT/g, "textureProjGrad")
      .replace(/textureCubeGradEXT/g, "textureGrad")
      .replace(/gl_FragData\[0\]/g, "outColor")
      .replace(/gl_FragColor/g, "outColor")
      .replace(/gl_FragData\[1\]/g, "outNormal")
      .replace(/gl_FragData\[2\]/g, "outEmissive");
  }

  return `${GLSL3}\n${src}`;
}

/**
 * Light types handled by the standard pipeline together with the count
 * macro each one uses in the GLSL sources.
 *
 * @type {Array<{ key: string, macro: string }>}
 */
const LIGHT_TYPES = [
  { key: "ambient", macro: "NUM_AMBIENT_LIGHTS" },
  { key: "directional", macro: "NUM_DIRECTIONAL_LIGHTS" },
  { key: "point", macro: "NUM_POINT_LIGHTS" },
  { key: "spot", macro: "NUM_SPOT_LIGHTS" },
  { key: "area", macro: "NUM_AREA_LIGHTS" },
];

/**
 * Resolve the current number of lights of every type from the `options`
 * object accepted by {@link replaceStrings}.
 *
 * Both calling conventions are supported:
 * - arrays of light entities (pex-renderer contract):
 *   `{ directionalLights: [light, light] }` -> 2
 * - plain counts (README example): `{ directionalLights: 3 }` -> 3
 *
 * Missing, `null` or otherwise empty values resolve to `0`, so a removed
 * light type can never keep contributing stale loop iterations.
 *
 * @param {object} [options={}]
 * @returns {Record<string, number>} counts keyed by both the option key
 *   (e.g. `directional`) and the GLSL macro name (`NUM_DIRECTIONAL_LIGHTS`)
 */
export function resolveLightCounts(options = {}) {
  const opts = options ?? {};
  const counts = {};

  for (const { key, macro } of LIGHT_TYPES) {
    const value = opts[`${key}Lights`];
    let count = 0;

    if (Array.isArray(value)) {
      count = value.length;
    } else if (typeof value === "number" && Number.isFinite(value)) {
      count = value;
    } else if (value != null && typeof value.length === "number") {
      // Array-like collections (e.g. objects exposing a numeric `length`).
      count = value.length;
    }

    count = Math.max(0, Math.trunc(count));
    counts[key] = count;
    counts[macro] = count;
  }

  return counts;
}

/**
 * Unroll loops (looped preceded by "#pragma unroll_loop") for lights and
 * replace their constant iterators with the current light counts.
 *
 * The transformation is a pure function of `src` and `options`: the input
 * template string is never mutated and no state is kept between calls.
 * Generating a new source per frame therefore cannot carry loop bodies or
 * shadow-map indices from a previous light combination.
 *
 * Beyond unrolling the `#pragma` loops, every remaining `NUM_*_LIGHTS`
 * macro use in the shader body (the `#if` guards, light uniform arrays and
 * shadow-map arrays) is synchronized to the same resolved count. Lines
 * that *define* the macros (the header prepended by {@link build}) are
 * preserved, so the result is valid whether or not the caller supplied
 * matching `NUM_*_LIGHTS` defines.
 *
 * @param {string} src
 * @param {object} [options={}]
 * @returns {string}
 */
export function replaceStrings(src, options = {}) {
  const counts = resolveLightCounts(options ?? {});

  // Unroll loop
  const unrollLoopPattern =
    /#pragma unroll_loop\s+for\s*\(\s*int\s+([A-Za-z_]\w*)\s*=\s*(\d+)\s*;\s*\1\s*<\s*([^;]+?)\s*;\s*\1\s*\+\+\s*\)\s*\{([\s\S]+?)(?=\})\}/g;

  src = src.replace(
    unrollLoopPattern,
    (match, indexVar, start, bound, snippet) => {
      const boundText = bound.trim();
      let end;

      const macroMatch = /^NUM_([A-Z_]+)_LIGHTS$/.exec(boundText);
      if (macroMatch) {
        end = counts[`NUM_${macroMatch[1]}_LIGHTS`] ?? 0;
      } else if (/^\d+$/.test(boundText)) {
        end = Number.parseInt(boundText, 10);
      } else {
        // Unrecognized bound expression: leave the original loop untouched
        // instead of risk emitting an incorrect unroll.
        return match;
      }

      let unroll = "";
      const indexPattern = new RegExp(`\\[${indexVar}\\]`, "g");

      for (let i = Number.parseInt(start, 10); i < end; i++) {
        unroll += snippet.replace(indexPattern, `[${i}]`);
      }

      return unroll;
    },
  );

  // Synchronize the count macros still referenced by guards and array
  // declarations (light arrays AND their shadow-map arrays) with the exact
  // counts used to unroll the evaluation loops. `#define` lines coming from
  // parser.build are left as-is.
  const countMacroPattern = /NUM_(AMBIENT|DIRECTIONAL|POINT|SPOT|AREA)_LIGHTS/g;

  src = src
    .split("\n")
    .map((line) => {
      if (/^\s*#\s*define\b/.test(line)) return line;
      return line.replace(countMacroPattern, (macro) =>
        String(counts[macro] ?? 0),
      );
    })
    .join("\n");

  return src;
}

/**
 * Get a formatted error pointing at the issue line
 *
 * @param {Error} error
 * @param {object} options
 * @param {string} options.vert
 * @param {string} options.frag
 * @param {number} [options.count=5]
 * @returns {string}
 */
export function getFormattedError(error, { vert, frag, count = 5 }) {
  const lines = (error.message.match(/Vertex/) ? vert : frag).split("\n");
  const lineNo = parseInt(error.message.match(/ERROR: ([\d]+):([\d]+)/)[2]);
  const startIndex = Math.max(lineNo - count, 0);
  return lines
    .slice(startIndex, Math.min(lineNo + count, lines.length - 1))
    .map((line, i) =>
      startIndex + i == lineNo - 1 ? `--> ${line}` : `    ${line}`,
    )
    .join("\n");
}

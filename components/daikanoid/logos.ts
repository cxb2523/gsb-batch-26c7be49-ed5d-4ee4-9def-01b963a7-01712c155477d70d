import { getLogoMarkSVG } from "@/components/logo";

import { LOGO_COLUMNS, LOGO_ROWS } from "./constants";
import { FALLBACK_LOGO_PATTERN } from "./pattern";

const sampleLogo = async () => {
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    getLogoMarkSVG("#000000")
  )}`;
  await image.decode();

  const sample = document.createElement("canvas");
  sample.width = LOGO_COLUMNS;
  sample.height = LOGO_ROWS;

  const context = sample.getContext("2d", { willReadFrequently: true });
  if (!context) {
    return FALLBACK_LOGO_PATTERN;
  }

  context.drawImage(image, 0, 0, LOGO_COLUMNS, LOGO_ROWS);
  const pixels = context.getImageData(0, 0, LOGO_COLUMNS, LOGO_ROWS).data;

  return Array.from({ length: LOGO_ROWS }, (_rowValue, row) =>
    Array.from({ length: LOGO_COLUMNS }, (_columnValue, column) => {
      const alpha = pixels[(row * LOGO_COLUMNS + column) * 4 + 3];
      return alpha > 48 ? "X" : ".";
    }).join("")
  );
};

const resolvePattern = async () => {
  try {
    const pattern = await sampleLogo();
    const brickCount = pattern.join("").replaceAll(".", "").length;
    return brickCount > 20 ? pattern : FALLBACK_LOGO_PATTERN;
  } catch {
    return FALLBACK_LOGO_PATTERN;
  }
};

let cachedPattern: string[] | undefined;
let pendingPattern: Promise<string[]> | undefined;

/**
 * Samples the logo once per session. The resolved pattern is cached so that
 * every subsequent restart rebuilds the exact same layout without re-decoding
 * the SVG, and without an async window in which two restarts could interleave.
 */
export const loadLogoPattern = async () => {
  if (cachedPattern) {
    return cachedPattern;
  }

  // Share the in-flight sampling across concurrent callers so restarts cannot
  // decode the SVG twice.
  pendingPattern ??= resolvePattern();
  const pattern = await pendingPattern;
  cachedPattern = pattern;
  return pattern;
};

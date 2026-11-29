import { BrowserInvalidInputError } from "./errors.mjs";

export const VIEWPORT_PRESETS = Object.freeze(
  Object.fromEntries(
    Object.entries({
      desktop: [1120, 740],
      "iphone-se": [375, 667],
      "iphone-14-pro-max": [430, 932],
      "pixel-7": [412, 915],
      "ipad-mini": [768, 1024],
      "ipad-pro": [1024, 1366],
    }).map(([key, [width, height]]) => [key, Object.freeze({ width, height })]),
  ),
);

export function resolveViewport(size = {}) {
  if (typeof size === "string") size = { preset: size };
  const { preset = "desktop", orientation } = size;
  if (!Object.hasOwn(VIEWPORT_PRESETS, preset))
    throw new BrowserInvalidInputError("Unknown viewport preset");
  let {
    width = VIEWPORT_PRESETS[preset].width,
    height = VIEWPORT_PRESETS[preset].height,
  } = size;
  if (![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 16384))
    throw new BrowserInvalidInputError(
      "Viewport dimensions must be integers between 1 and 16384",
    );
  if (orientation !== undefined) {
    if (!["portrait", "landscape"].includes(orientation))
      throw new BrowserInvalidInputError("Invalid orientation");
    if ((orientation === "portrait") === width > height)
      [width, height] = [height, width];
  }
  return { width, height };
}

/**
 * Fonts that come with one system and no other, among those `collectFonts` looks for. Office
 * installs Calibri and Consolas on Macs, so a system's own fonts count, never the others alone.
 */
export const SYSTEM_FONTS: Record<"windows" | "mac" | "linux", readonly string[]> = {
  windows: ["Segoe UI", "Calibri", "Consolas", "Cambria", "Candara"],
  mac: ["Helvetica Neue", "Menlo", "Geneva", "Lucida Grande", "Optima", "Gill Sans", "Futura"],
  linux: ["DejaVu Sans", "Liberation Sans", "Ubuntu"],
};

import { SYSTEM_FONTS } from "../src/score/fonts";
import type { NotabotSignals } from "../src/signals/types";

/**
 * What identifies the capturing machine without feeding a rule goes before a capture is
 * committed: fingerprint hashes, and font names (their count is kept, and the fonts that come
 * with a system: a rule compares them with the user agent's).
 */
export function redact(signals: NotabotSignals): NotabotSignals {
  const h = signals.hardware;
  if (h.canvas) h.canvas = { ...h.canvas, hash: "redacted" };
  if (h.audio) h.audio = { hash: "redacted", sum: 0 };
  if (h.webgl) h.webgl = { ...h.webgl, sceneHash: "redacted" };
  const system = new Set(Object.values(SYSTEM_FONTS).flat());
  h.fonts = h.fonts.map((name, i) => (system.has(name) ? name : `font-${i + 1}`));
  return signals;
}

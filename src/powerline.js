// Powerline glyphs (U+E0A0–U+E0C6), separate from the Nerd Font icon map.
// Patched fonts ship them, but users toggle them independently because some
// fonts have one set and not the other.
export const POWERLINE = {
  branch: "\ue0a0",
  line: "\ue0a1",
  lock: "\ue0a2",
  column: "\ue0a3",
  right: "\ue0b0",
  rightThin: "\ue0b1",
  left: "\ue0b2",
  leftThin: "\ue0b3",
  rightRound: "\ue0b4",
  rightRoundThin: "\ue0b5",
  leftRound: "\ue0b6",
  leftRoundThin: "\ue0b7",
  rightSlant: "\ue0b8",
  rightSlantThin: "\ue0b9",
  leftSlant: "\ue0ba",
  leftSlantThin: "\ue0bb",
  rightSlantAlt: "\ue0bc",
  rightSlantAltThin: "\ue0bd",
  leftSlantAlt: "\ue0be",
  leftSlantAltThin: "\ue0bf",
  rightFlame: "\ue0c0",
  rightFlameThin: "\ue0c1",
  leftFlame: "\ue0c2",
  leftFlameThin: "\ue0c3",
  rightPixel: "\ue0c6",
  rightPixelThin: "\ue0c6",
  flame: "\ue0c0",
  pixel: "\ue0c6",
};

// Right-pointing separators and right end caps for the bar styles
// (powerline-extra-symbols and tmux-powerkit conventions). Flat draws straight
// block edges instead.
export const POWERLINE_STYLES = {
  flat: { glyph: "", thin: "" },
  angled: { glyph: "\ue0b0", thin: "\ue0b1" },
  round: { glyph: "\ue0b4", thin: "\ue0b5" },
  slant: { glyph: "\ue0b8", thin: "\ue0b9" },
  "slant-alt": { glyph: "\ue0bc", thin: "\ue0bd" },
  flame: { glyph: "\ue0c0", thin: "\ue0c1" },
  pixel: { glyph: "\ue0c6", thin: "\ue0c6" },
};

export const POWERLINE_STYLE_NAMES = Object.keys(POWERLINE_STYLES);
export const POWERLINE_CAP_NAMES = ["match", ...POWERLINE_STYLE_NAMES];

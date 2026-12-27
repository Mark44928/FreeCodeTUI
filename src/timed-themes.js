// Timed themes: a customizable schedule that maps time-of-day bands to themes.
// Pure module (no TUI imports) so it unit-tests under plain node. A "band" is
// { hour: 0-23 (int), theme: string }. Resolution wraps across midnight: the
// active band is the latest band whose hour has passed, or the last band when
// the clock is earlier than every band (so a 21:00 night band also covers
// 00:00-04:59).

export const MAX_BANDS = 12;

// Clock display layouts for band times. "24h" → 06:00 / 21:00;
// "12h" → 6:00 AM / 9:00 PM.
export const CLOCK_FORMATS = ["24h", "12h"];
export function normalizeClock(v) {
  return v === "12h" ? "12h" : "24h";
}

// Presets are convenience starting points; every band stays editable after
// applying one. Theme ids are the TUI's THEME_NAMES (light → dark).
export const PRESETS = {
  "Day & night": [
    { hour: 6, theme: "paper" },
    { hour: 19, theme: "midnight" },
  ],
  Classic: [
    { hour: 5, theme: "solar" },
    { hour: 12, theme: "paper" },
    { hour: 18, theme: "gruvbox" },
    { hour: 21, theme: "midnight" },
  ],
  Detailed: [
    { hour: 5, theme: "solar" },
    { hour: 9, theme: "paper" },
    { hour: 12, theme: "solar" },
    { hour: 16, theme: "gruvbox" },
    { hour: 19, theme: "nord" },
    { hour: 22, theme: "midnight" },
  ],
};

export const PRESET_NAMES = Object.keys(PRESETS);

// Out-of-box schedule: warm morning light, clean midday, evening cooldown,
// dark night. Off until the user enables it.
export const DEFAULT_BANDS = PRESETS.Classic.map((b) => ({ ...b }));

export function clampHour(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 0;
  return ((n % 24) + 24) % 24;
}

export function isValidBand(band) {
  return (
    !!band &&
    typeof band === "object" &&
    Number.isFinite(Number(band.hour)) &&
    typeof band.theme === "string" &&
    band.theme.length > 0
  );
}

// Validate + normalise a band list: drop malformed bands and any whose theme
// fails `isTheme`, clamp hours to 0-23, sort by hour, and cap at MAX_BANDS.
export function normalizeBands(bands, isTheme) {
  if (!Array.isArray(bands)) return [];
  const out = [];
  for (const band of bands) {
    if (!isValidBand(band)) continue;
    if (typeof isTheme === "function" && !isTheme(band.theme)) continue;
    out.push({ hour: clampHour(band.hour), theme: band.theme });
    if (out.length >= MAX_BANDS) break;
  }
  out.sort((a, b) => a.hour - b.hour);
  return out;
}

// The band active at `date` (defaults to now). Wraps across midnight.
export function resolveBand(bands, date = new Date()) {
  if (!Array.isArray(bands) || bands.length === 0) return null;
  const sorted = [...bands].sort((a, b) => a.hour - b.hour);
  const hour = clampHour(date instanceof Date ? date.getHours() : Number(date));
  let active = sorted[sorted.length - 1];
  for (const band of sorted) {
    if (band.hour <= hour) active = band;
    else break;
  }
  return active;
}

export function resolveTheme(bands, date = new Date(), isTheme) {
  const band = resolveBand(bands, date);
  if (!band) return null;
  if (typeof isTheme === "function" && !isTheme(band.theme)) return null;
  return band.theme;
}

// Stable identity of the active band. The ticker re-applies only when this
// changes, so a manual theme pick survives until the next band boundary.
export function activeBandKey(bands, date = new Date()) {
  const band = resolveBand(bands, date);
  return band ? `${band.hour}:${band.theme}` : "";
}

export function serialize(config) {
  return JSON.stringify({
    enabled: !!(config && config.enabled),
    bands: normalizeBands(config && config.bands),
    clock: normalizeClock(config && config.clock),
  });
}

// Parse a stored blob defensively: anything malformed degrades to "off, empty".
export function parse(raw, isTheme) {
  let data = null;
  try {
    data = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    data = null;
  }
  if (!data || typeof data !== "object") return { enabled: false, bands: [], clock: "24h" };
  return {
    enabled: data.enabled === true,
    bands: normalizeBands(data.bands, isTheme),
    clock: normalizeClock(data.clock),
  };
}

// Format a band hour for display: "06:00" (24h) or "6:00 AM" (12h).
export function hourLabel(hour, clock12 = false) {
  const h = clampHour(hour);
  if (!clock12) return `${String(h).padStart(2, "0")}:00`;
  const suffix = h < 12 ? "AM" : "PM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:00 ${suffix}`;
}
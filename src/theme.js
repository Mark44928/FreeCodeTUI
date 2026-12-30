// Terminal theme engine: the FreeChat web palette tokens, ported per theme.
// Roles live on the mutable T object so applyTheme(name) re-styles every
// component on the next render without rebuilding the widget tree.

import { styleText, getTerminalColorMode, parseColor, visibleWidth } from "@earendil-works/pi-tui";
import { ICONS } from "./icons.js";
import { POWERLINE, POWERLINE_STYLES, POWERLINE_CAP_NAMES } from "./powerline.js";
import { highlightLines } from "./highlight.js";

// Tokens copied from FreeChat's css/styles.css [data-theme] blocks. Dark
// themes brighten ok/warn/err a little for terminal contrast; light themes
// use the web values as-is.
const PALETTES = {
  paper: {
    paper: "#fcfaf4", surface: "#fffdf9", line: "#e4ddcd", lineStrong: "#cbc0a8",
    ink: "#26221a", inkSoft: "#4f4a3e", muted: "#8a8271", accent: "#9a3b1f",
    ok: "#3f7a4e", warn: "#a86f12", err: "#b3261e", userCard: "#f1ead9",
  },
  midnight: {
    paper: "#14161c", surface: "#1d2029", line: "#2e3342", lineStrong: "#3d4457",
    ink: "#ece7db", inkSoft: "#c9c3b2", muted: "#8d94a6", accent: "#d97a4e",
    ok: "#7fc98f", warn: "#e0b256", err: "#f28b82", userCard: "#2a2f3c",
  },
  solar: {
    paper: "#fdf6e3", surface: "#fffdf4", line: "#e8dcc0", lineStrong: "#d3be8e",
    ink: "#3b3325", inkSoft: "#5f543f", muted: "#97896b", accent: "#b58900",
    ok: "#4a7a3f", warn: "#a86f12", err: "#b3261e", userCard: "#f1e7c4",
  },
  nord: {
    paper: "#2e3440", surface: "#3b4252", line: "#4c566a", lineStrong: "#616e88",
    ink: "#eceff4", inkSoft: "#d8dee9", muted: "#9aa6bb", accent: "#88c0d0",
    ok: "#a3be8c", warn: "#ebcb8b", err: "#bf616a", userCard: "#3f4b66",
  },
  dracula: {
    paper: "#282a36", surface: "#343746", line: "#44475a", lineStrong: "#565a73",
    ink: "#f8f8f2", inkSoft: "#e2e2d8", muted: "#a8abc0", accent: "#bd93f9",
    ok: "#50fa7b", warn: "#f1fa8c", err: "#ff5555", userCard: "#3a3d55",
  },
  gruvbox: {
    paper: "#282828", surface: "#3c3836", line: "#504945", lineStrong: "#665c54",
    ink: "#ebdbb2", inkSoft: "#d5c4a1", muted: "#a89a7e", accent: "#fabd2f",
    ok: "#b8bb26", warn: "#fabd2f", err: "#fb4934", userCard: "#423d33",
  },
  tokyonight: {
    paper: "#1a1b26", surface: "#24283b", line: "#2f3549", lineStrong: "#414868",
    ink: "#c0caf5", inkSoft: "#a9b1d6", muted: "#565f89", accent: "#7aa2f7",
    ok: "#9ece6a", warn: "#e0af68", err: "#f7768e", userCard: "#24283b",
  },
  "catppuccin-mocha": {
    paper: "#1e1e2e", surface: "#313244", line: "#45475a", lineStrong: "#585b70",
    ink: "#cdd6f4", inkSoft: "#bac2de", muted: "#7f849c", accent: "#cba6f7",
    ok: "#a6e3a1", warn: "#f9e2af", err: "#f38ba8", userCard: "#313244",
  },
  "night-owl": {
    paper: "#011627", surface: "#0b253f", line: "#1d3b53", lineStrong: "#2a4a63",
    ink: "#d6deeb", inkSoft: "#a5b6cf", muted: "#5f7a9e", accent: "#82aaff",
    ok: "#addcaa", warn: "#ecc48d", err: "#ef5350", userCard: "#0b253f",
  },
  "rose-pine": {
    paper: "#191724", surface: "#26233a", line: "#403d52", lineStrong: "#524f67",
    ink: "#e0def4", inkSoft: "#908caa", muted: "#6e6a86", accent: "#c4a7e7",
    ok: "#9ccfd8", warn: "#f6c177", err: "#eb6f92", userCard: "#26233a",
  },
  oled: {
    paper: "#000000", surface: "#0a0a0a", line: "#1f1f1f", lineStrong: "#2e2e2e",
    ink: "#ffffff", inkSoft: "#d4d4d4", muted: "#8a8a8a", accent: "#22d3ee",
    ok: "#6ee7b7", warn: "#fcd34d", err: "#f87171", userCard: "#111111",
  },
  mono: {
    paper: "#0e0e0e", surface: "#171717", line: "#2b2b2b", lineStrong: "#3d3d3d",
    ink: "#eaeaea", inkSoft: "#cfcfcf", muted: "#969696", accent: "#e8e8e8",
    ok: "#e8e8e8", warn: "#e8e8e8", err: "#e8e8e8", userCard: "#242424",
  },
  "gruvbox-light": {
    paper: "#fbf1c7", surface: "#ebdbb2", line: "#d5c4a1", lineStrong: "#bdae93",
    ink: "#282828", inkSoft: "#3c3836", muted: "#7c6f64", accent: "#b57614",
    ok: "#3f7a4e", warn: "#a86f12", err: "#b3261e", userCard: "#ebdbb2",
  },
  "catppuccin-latte": {
    paper: "#eff1f5", surface: "#ffffff", line: "#bcc0cc", lineStrong: "#acb0be",
    ink: "#4c4f69", inkSoft: "#5c5f77", muted: "#8c8fa1", accent: "#1e66f5",
    ok: "#40a02b", warn: "#df8e1d", err: "#d20f39", userCard: "#e6e9ef",
  },
  "ayu-dark": {
    paper: "#10141c", surface: "#1f2430", line: "#2d333d", lineStrong: "#3d4552",
    ink: "#bfbdb6", inkSoft: "#cccac2", muted: "#8a9199", accent: "#e6b450",
    ok: "#aad94c", warn: "#e6b450", err: "#f07178", userCard: "#1f2430",
  },
  "material-dark": {
    paper: "#1c1b1f", surface: "#211f26", line: "#49454f", lineStrong: "#938f99",
    ink: "#e6e0e9", inkSoft: "#cac4d0", muted: "#938f99", accent: "#d0bcff",
    ok: "#a5d6a7", warn: "#ffd18c", err: "#ffb4ab", userCard: "#4a4458",
  },
  "solar-dark": {
    paper: "#002b36", surface: "#073642", line: "#164149", lineStrong: "#6b6146",
    ink: "#e6dab6", inkSoft: "#c2b58e", muted: "#97896b", accent: "#b58900",
    ok: "#7fc98f", warn: "#e0b256", err: "#f28b82", userCard: "#322e18",
  },
  "mono-light": {
    paper: "#f1f1f1", surface: "#e8e8e8", line: "#d4d4d4", lineStrong: "#c2c2c2",
    ink: "#151515", inkSoft: "#303030", muted: "#696969", accent: "#171717",
    ok: "#3f7a4e", warn: "#a86f12", err: "#b3261e", userCard: "#dbdbdb",
  },
  "rose-pine-dawn": {
    paper: "#faf4ed", surface: "#fffaf3", line: "#dfdad9", lineStrong: "#cecacd",
    ink: "#464261", inkSoft: "#797593", muted: "#9893a5", accent: "#907aa9",
    ok: "#3f7a4e", warn: "#a86f12", err: "#b3261e", userCard: "#f2e9e1",
  },
  "tokyo-night-day": {
    paper: "#e1e2e7", surface: "#d0d5e3", line: "#c4c8da", lineStrong: "#a8aecb",
    ink: "#3760bf", inkSoft: "#6172b0", muted: "#848cb5", accent: "#2e7de9",
    ok: "#3f7a4e", warn: "#a86f12", err: "#b3261e", userCard: "#d3ddf1",
  },
  "ayu-light": {
    paper: "#fcfcfc", surface: "#ffffff", line: "#e4e4e4", lineStrong: "#cccccc",
    ink: "#5c6166", inkSoft: "#6b7075", muted: "#9a9fa5", accent: "#f29718",
    ok: "#3f7a4e", warn: "#a86f12", err: "#b3261e", userCard: "#f5f5f5",
  },
  "night-owl-light": {
    paper: "#fbfbfb", surface: "#f0f0f0", line: "#d9d9d9", lineStrong: "#93a1a1",
    ink: "#403f53", inkSoft: "#5c5b72", muted: "#989fb1", accent: "#4876d6",
    ok: "#3f7a4e", warn: "#a86f12", err: "#b3261e", userCard: "#e6eefa",
  },
  "palenight": {
    paper: "#292d3e", surface: "#32374d", line: "#3a3f57", lineStrong: "#4a5068",
    ink: "#bfc7d5", inkSoft: "#a6accd", muted: "#707a8c", accent: "#c792ea",
    ok: "#7fc98f", warn: "#e0b256", err: "#f28b82", userCard: "#32374d",
  },
  "one-dark": {
    paper: "#282c34", surface: "#2d323c", line: "#3e4452", lineStrong: "#565f89",
    ink: "#abb2bf", inkSoft: "#c8ccd4", muted: "#7f848e", accent: "#61afef",
    ok: "#7fc98f", warn: "#e0b256", err: "#f28b82", userCard: "#2d323c",
  },
  "one-light": {
    paper: "#fafafa", surface: "#f0f0f1", line: "#e0e0e2", lineStrong: "#a0a1a7",
    ink: "#383a42", inkSoft: "#494b53", muted: "#74767e", accent: "#0184bc",
    ok: "#3f7a4e", warn: "#a86f12", err: "#b3261e", userCard: "#eef2f5",
  },
  "flat": {
    paper: "#ffffff", surface: "#ffffff", line: "#d9d9d9", lineStrong: "#b3b3b3",
    ink: "#111111", inkSoft: "#333333", muted: "#6b6b6b", accent: "#2563eb",
    ok: "#3f7a4e", warn: "#a86f12", err: "#b3261e", userCard: "#eef2ff",
  },
  "flat-dark": {
    paper: "#000000", surface: "#111111", line: "#262626", lineStrong: "#333333",
    ink: "#ededed", inkSoft: "#d4d4d4", muted: "#9a9a9a", accent: "#5b8cff",
    ok: "#7fc98f", warn: "#e0b256", err: "#f28b82", userCard: "#141414",
  },
  "old-computer": {
    paper: "#0a0e0a", surface: "#101710", line: "#1e9944", lineStrong: "#2fbf5f",
    ink: "#33ff66", inkSoft: "#7ee2a0", muted: "#4da868", accent: "#ffb000",
    ok: "#7fc98f", warn: "#e0b256", err: "#f28b82", userCard: "#101710",
  },
  "material": {
    paper: "#fffbfe", surface: "#f3edf7", line: "#cac4d0", lineStrong: "#79747e",
    ink: "#1c1b1f", inkSoft: "#49454f", muted: "#79747e", accent: "#6750a4",
    ok: "#3f7a4e", warn: "#a86f12", err: "#b3261e", userCard: "#e8def8",
  },
  "material-you": {
    paper: "#fafdfd", surface: "#e9f1f0", line: "#bfc8c8", lineStrong: "#707777",
    ink: "#191c1c", inkSoft: "#404848", muted: "#707777", accent: "#006a6a",
    ok: "#3f7a4e", warn: "#a86f12", err: "#b3261e", userCard: "#cde8e7",
  },
  "material-you-dark": {
    paper: "#191c1c", surface: "#222626", line: "#3f4848", lineStrong: "#6f7979",
    ink: "#e0e3e2", inkSoft: "#bec8c8", muted: "#8f9999", accent: "#4ddada",
    ok: "#7fc98f", warn: "#e0b256", err: "#f28b82", userCard: "#00504a",
  },
  cyberpunk: {
    paper: "#0d0d12", surface: "#16161f", line: "#1e1e2e", lineStrong: "#2a2a3e",
    ink: "#e6e6f0", inkSoft: "#b8b8c8", muted: "#6b7280", accent: "#00f0ff",
    ok: "#00ff41", warn: "#ffaa00", err: "#ff0055", userCard: "#1a1a2e",
  },
  winter: {
    paper: "#f0f8ff", surface: "#e6f3ff", line: "#b8d4ff", lineStrong: "#9cb8e6",
    ink: "#1a3a5c", inkSoft: "#4a6fa5", muted: "#8aa0b8", accent: "#4a90e2",
    ok: "#4ade80", warn: "#fbbf24", err: "#f87171", userCard: "#dbeafe",
  },
  fall: {
    paper: "#fdf5e3", surface: "#f3e5c9", line: "#e2c99b", lineStrong: "#d4b47f",
    ink: "#4a2c1a", inkSoft: "#6b4f36", muted: "#8c6d4a", accent: "#c15a1e",
    ok: "#65a30d", warn: "#d97706", err: "#dc2626", userCard: "#f3e5c9",
  },
  summer: {
    paper: "#fffdf0", surface: "#fff3cc", line: "#ffe08a", lineStrong: "#ffd25a",
    ink: "#3a2e1a", inkSoft: "#5c4e2e", muted: "#8c7a4a", accent: "#ffaa00",
    ok: "#22c55e", warn: "#f59e0b", err: "#ef4444", userCard: "#fff3cc",
  },
  kanagawa: {
    paper: "#1f1f28", surface: "#2a2a37", line: "#363646", lineStrong: "#54546d",
    ink: "#dcd7ba", inkSoft: "#c8c093", muted: "#727169", accent: "#7e9cd8",
    ok: "#98bb6c", warn: "#e6c384", err: "#e46876", userCard: "#2d2d3d",
  },
  everforest: {
    paper: "#2d353b", surface: "#343f44", line: "#475258", lineStrong: "#5c6a72",
    ink: "#d3c6aa", inkSoft: "#c0b89f", muted: "#859289", accent: "#a7c080",
    ok: "#a7c080", warn: "#dbbc7f", err: "#e67e80", userCard: "#3a464c",
  },
  "catppuccin-frappe": {
    paper: "#303446", surface: "#414559", line: "#51576d", lineStrong: "#626880",
    ink: "#c6d0f5", inkSoft: "#b5bfe2", muted: "#838ba7", accent: "#ca9ee6",
    ok: "#a6d189", warn: "#e5c890", err: "#e78284", userCard: "#414559",
  },
  "ayu-mirage": {
    paper: "#1f2430", surface: "#232834", line: "#353b4a", lineStrong: "#454b5a",
    ink: "#cbccc6", inkSoft: "#b8bcc4", muted: "#707a8c", accent: "#ffcc66",
    ok: "#bae67e", warn: "#ffd580", err: "#f28779", userCard: "#2a3140",
  },
  "rose-pine-moon": {
    paper: "#232136", surface: "#2a273f", line: "#393552", lineStrong: "#524f67",
    ink: "#e0def4", inkSoft: "#b4b0cc", muted: "#6e6a86", accent: "#c4a7e7",
    ok: "#9ccfd8", warn: "#f6c177", err: "#eb6f92", userCard: "#2a273f",
  },
  "github-light": {
    paper: "#ffffff", surface: "#f6f8fa", line: "#d0d7de", lineStrong: "#afb8c1",
    ink: "#1f2328", inkSoft: "#424a53", muted: "#656d76", accent: "#0969da",
    ok: "#1a7f37", warn: "#9a6700", err: "#cf222e", userCard: "#f6f8fa",
  },
};

export const THEME_NAMES = Object.keys(PALETTES);

// Syntax-highlight colors per theme (comment / keyword / string / number /
// function). Chosen to read on each theme's own background; "mono" stays
// monochrome by design.
const SYN = {
  paper: { com: "#8a8271", kw: "#9a3b1f", str: "#3f7a4e", num: "#a86f12", fn: "#1f5f8b" },
  midnight: { com: "#8d94a6", kw: "#d97a4e", str: "#7fc98f", num: "#e0b256", fn: "#82aaff" },
  solar: { com: "#97896b", kw: "#b58900", str: "#4a7a3f", num: "#a86f12", fn: "#268bd2" },
  nord: { com: "#616e88", kw: "#81a1c1", str: "#a3be8c", num: "#b48ead", fn: "#88c0d0" },
  dracula: { com: "#6272a4", kw: "#ff79c6", str: "#f1fa8c", num: "#bd93f9", fn: "#8be9fd" },
  gruvbox: { com: "#928374", kw: "#fb4934", str: "#b8bb26", num: "#d3869b", fn: "#83a598" },
  tokyonight: { com: "#565f89", kw: "#bb9af7", str: "#9ece6a", num: "#ff9e64", fn: "#7aa2f7" },
  "catppuccin-mocha": { com: "#7f849c", kw: "#cba6f7", str: "#a6e3a1", num: "#fab387", fn: "#89b4fa" },
  "night-owl": { com: "#5f7a9e", kw: "#82aaff", str: "#addcaa", num: "#f78c6c", fn: "#7fdbca" },
  "rose-pine": { com: "#6e6a86", kw: "#c4a7e7", str: "#9ccfd8", num: "#f6c177", fn: "#ebbcba" },
  oled: { com: "#8a8a8a", kw: "#22d3ee", str: "#6ee7b7", num: "#fcd34d", fn: "#67e8f9" },
  mono: { com: "#969696", kw: "#eaeaea", str: "#eaeaea", num: "#eaeaea", fn: "#eaeaea" },
  "gruvbox-light": { com: "#928374", kw: "#9d0006", str: "#79740e", num: "#b57614", fn: "#076678" },
  "catppuccin-latte": { com: "#9ca0b0", kw: "#8839ef", str: "#40a02b", num: "#fe640b", fn: "#1e66f5" },
  "ayu-dark": { com: "#626a73", kw: "#ff8f40", str: "#aad94c", num: "#d2a6ff", fn: "#ffb454" },
  "material-dark": { com: "#938f99", kw: "#d0bcff", str: "#9bd7a8", num: "#ffd18c", fn: "#82d3e0" },
  "solar-dark": { com: "#97896b", kw: "#b58900", str: "#7fc98f", num: "#e0b256", fn: "#82aaff" },
  "mono-light": { com: "#696969", kw: "#171717", str: "#3f7a4e", num: "#a86f12", fn: "#1f5f8b" },
  "rose-pine-dawn": { com: "#9893a5", kw: "#907aa9", str: "#3f7a4e", num: "#a86f12", fn: "#1f5f8b" },
  "tokyo-night-day": { com: "#848cb5", kw: "#2e7de9", str: "#3f7a4e", num: "#a86f12", fn: "#1f5f8b" },
  "ayu-light": { com: "#9a9fa5", kw: "#f29718", str: "#3f7a4e", num: "#a86f12", fn: "#1f5f8b" },
  "night-owl-light": { com: "#989fb1", kw: "#4876d6", str: "#3f7a4e", num: "#a86f12", fn: "#1f5f8b" },
  "palenight": { com: "#707a8c", kw: "#c792ea", str: "#7fc98f", num: "#e0b256", fn: "#82aaff" },
  "one-dark": { com: "#7f848e", kw: "#61afef", str: "#7fc98f", num: "#e0b256", fn: "#82aaff" },
  "one-light": { com: "#74767e", kw: "#0184bc", str: "#3f7a4e", num: "#a86f12", fn: "#1f5f8b" },
  "flat": { com: "#6b6b6b", kw: "#2563eb", str: "#3f7a4e", num: "#a86f12", fn: "#1f5f8b" },
  "flat-dark": { com: "#9a9a9a", kw: "#5b8cff", str: "#7fc98f", num: "#e0b256", fn: "#82aaff" },
  "old-computer": { com: "#4da868", kw: "#ffb000", str: "#7fc98f", num: "#e0b256", fn: "#82aaff" },
  "material": { com: "#79747e", kw: "#6750a4", str: "#3f7a4e", num: "#a86f12", fn: "#1f5f8b" },
  "material-you": { com: "#707777", kw: "#006a6a", str: "#3f7a4e", num: "#a86f12", fn: "#1f5f8b" },
  "material-you-dark": { com: "#8f9999", kw: "#4ddada", str: "#7fc98f", num: "#e0b256", fn: "#82aaff" },
  cyberpunk: { com: "#6b7280", kw: "#00f0ff", str: "#00ff41", num: "#ffaa00", fn: "#ff2bd6" },
  winter: { com: "#8aa0b8", kw: "#4a90e2", str: "#4ade80", num: "#fbbf24", fn: "#40c4ff" },
  fall: { com: "#8c6d4a", kw: "#c15a1e", str: "#65a30d", num: "#d97706", fn: "#d4b47f" },
  summer: { com: "#8c7a4a", kw: "#ffaa00", str: "#22c55e", num: "#f59e0b", fn: "#ffd25a" },
  kanagawa: { com: "#727169", kw: "#7e9cd8", str: "#98bb6c", num: "#e6c384", fn: "#7fb4ca" },
  everforest: { com: "#859289", kw: "#e67e80", str: "#a7c080", num: "#dbbc7f", fn: "#7fbbb3" },
  "catppuccin-frappe": { com: "#838ba7", kw: "#ca9ee6", str: "#a6d189", num: "#ef9f76", fn: "#8caaee" },
  "ayu-mirage": { com: "#707a8c", kw: "#ffcc66", str: "#bae67e", num: "#d4bfff", fn: "#5ccfe6" },
  "rose-pine-moon": { com: "#6e6a86", kw: "#c4a7e7", str: "#9ccfd8", num: "#f6c177", fn: "#ebbcba" },
  "github-light": { com: "#6e7781", kw: "#cf222e", str: "#116329", num: "#0550ae", fn: "#8250df" },
};

// Fenced-code-block surface, per theme — a tint set slightly apart from the
// page so a code block reads as its own block (the web's .code-block surface).
const CODEBG = {
  paper: "#f2ecdf",
  midnight: "#1b1f29",
  solar: "#f6eeda",
  nord: "#353c4d",
  dracula: "#2d303e",
  gruvbox: "#32302f",
  tokyonight: "#1f2130",
  "catppuccin-mocha": "#26263a",
  "night-owl": "#042a45",
  "rose-pine": "#1f1d2e",
  oled: "#0c0c0c",
  mono: "#161616",
  "gruvbox-light": "#f2e5bc",
  "catppuccin-latte": "#e6e9ef",
  "ayu-dark": "#1a1f29",
  "material-dark": "#211f26",
  "solar-dark": "#073642",
  "mono-light": "#e8e8e8",
  "rose-pine-dawn": "#fffaf3",
  "tokyo-night-day": "#d0d5e3",
  "ayu-light": "#ffffff",
  "night-owl-light": "#f0f0f0",
  "palenight": "#32374d",
  "one-dark": "#2d323c",
  "one-light": "#f0f0f1",
  "flat": "#ffffff",
  "flat-dark": "#111111",
  "old-computer": "#101710",
  "material": "#f3edf7",
  "material-you": "#e9f1f0",
  "material-you-dark": "#222626",
  cyberpunk: "#14141f",
  winter: "#e6f3ff",
  fall: "#f3e5c9",
  summer: "#fff3cc",
  kanagawa: "#16161d",
  everforest: "#272e33",
  "catppuccin-frappe": "#292c3c",
  "ayu-mirage": "#1a1f29",
  "rose-pine-moon": "#1e1c30",
  "github-light": "#f3f4f6",
};

export const T = {};
let currentPalette = PALETTES.midnight;
let iconsEnabled = true;
let powerlineEnabled = true;
let activePowerlineStyle = "angled";
let activePowerlineCap = "match";

export function setIcons(on) {
  iconsEnabled = on !== false;
}
export function iconsOn() {
  return iconsEnabled;
}
export function setPowerline(on) {
  powerlineEnabled = on !== false;
}
export function powerlineOn() {
  return powerlineEnabled;
}
export function setPowerlineStyle(style) {
  const next = String(style || "").toLowerCase();
  activePowerlineStyle = POWERLINE_STYLES[next] ? next : "angled";
  return activePowerlineStyle;
}
export function powerlineStyle() {
  return activePowerlineStyle;
}
export function setPowerlineCap(cap) {
  const next = String(cap || "").toLowerCase();
  activePowerlineCap = POWERLINE_CAP_NAMES.includes(next) ? next : "match";
  return activePowerlineCap;
}
export function powerlineCap() {
  return activePowerlineCap;
}

function st(text, opts) {
  return styleText(text, opts, getTerminalColorMode());
}

export function applyTheme(name) {
  const p = PALETTES[name] || PALETTES.midnight;
  currentPalette = p;
  const fg = (hex, extra = {}) => ({ fg: parseColor(hex), ...extra });
  T.accent = (s) => st(s, fg(p.accent, { bold: true }));
  T.user = (s) => st(s, fg(p.ink, { bold: true }));
  T.assistant = (s) => st(s, fg(p.accent, { bold: true }));
  T.ink = (s) => st(s, fg(p.ink));
  T.inkSoft = (s) => st(s, fg(p.inkSoft));
  T.muted = (s) => st(s, fg(p.muted));
  T.ok = (s) => st(s, fg(p.ok, { bold: true }));
  T.warn = (s) => st(s, fg(p.warn, { bold: true }));
  T.err = (s) => st(s, fg(p.err, { bold: true }));
  T.reasoning = (s) => st(s, fg(p.inkSoft, { dim: true }));
  T.code = (s) => st(s, fg(p.accent));
  T.link = (s) => st(s, fg(p.accent, { underline: true }));
  T.border = (s) => st(s, fg(p.lineStrong));
  T.bold = (s) => st(s, { bold: true });
  T.dim = (s) => st(s, { dim: true });
  T.italic = (s) => st(s, { italic: true });
  T.underline = (s) => st(s, { underline: true });
  T.strike = (s) => st(s, { strikethrough: true });
  T.inverse = (s) => st(s, { inverse: true });
  // Card + panel backgrounds (the web's user-card / surface tokens).
  T.card = (s) => st(s, { bg: parseColor(p.userCard) });
  T.panelBg = (s) => st(s, { bg: parseColor(p.surface) });
  T.codeBlock = (s) => st(s, { bg: parseColor(CODEBG[name] || p.surface) });
  // Syntax-highlight roles for fenced code blocks.
  const syn = SYN[name] || SYN.midnight;
  T.com = (s) => st(s, fg(syn.com, { dim: true, italic: true }));
  T.kw = (s) => st(s, fg(syn.kw, { bold: true }));
  T.str = (s) => st(s, fg(syn.str));
  T.num = (s) => st(s, fg(syn.num));
  T.fn = (s) => st(s, fg(syn.fn));
  // Powerline glyphs (U+E0B0 arrows and friends) are their own set, toggled
  // separately from Nerd Font icons. A bar renders colored labels joined by
  // seamless arrows; with powerline off it falls back to colored middot text.
  const tones = {
    accent: { bg: p.accent, fg: p.paper },
    surface: { bg: p.surface, fg: p.ink },
    card: { bg: p.userCard, fg: p.ink },
    ok: { bg: p.ok, fg: p.paper },
    warn: { bg: p.warn, fg: p.paper },
    err: { bg: p.err, fg: p.paper },
    muted: { bg: p.line, fg: p.inkSoft },
  };
  const plain = {
    accent: T.accent,
    surface: T.ink,
    card: T.ink,
    ok: T.ok,
    warn: T.warn,
    err: T.err,
    muted: T.muted,
  };
  T.powerline = (name, color) => {
    if (!powerlineEnabled) return "";
    const glyph = POWERLINE[name] || "";
    return glyph && color ? color(glyph) : glyph;
  };
  T.powerlineBar = (segments) => {
    const list = (segments || []).filter((s) => s && s.text);
    if (!list.length) return "";
    if (!powerlineEnabled) {
      return list.map((s) => (plain[s.tone] || T.ink)(s.text)).join(T.muted(" · "));
    }
    const style = POWERLINE_STYLES[activePowerlineStyle] || POWERLINE_STYLES.angled;
    const capStyle = activePowerlineCap === "match" ? style : POWERLINE_STYLES[activePowerlineCap] || style;
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const seg = list[i];
      const cur = tones[seg.tone] || tones.surface;
      const next = list[i + 1] ? tones[list[i + 1].tone] || tones.surface : null;
      out.push(
        st(" " + seg.text + " ", {
          fg: parseColor(cur.fg),
          bg: parseColor(cur.bg),
          bold: seg.bold !== false,
        })
      );
      if (!next) {
        if (capStyle.glyph) out.push(st(capStyle.glyph, { fg: parseColor(cur.bg) }));
      } else if (next.bg === cur.bg) {
        if (style.thin) out.push(st(style.thin, { fg: parseColor(cur.fg), bg: parseColor(cur.bg) }));
      } else if (style.glyph) {
        out.push(st(style.glyph, { fg: parseColor(cur.bg), bg: parseColor(next.bg) }));
      }
    }
    return out.join("");
  };
  // Nerd Font glyphs live in the Private Use Area; without a patched font they
  // render as boxes, so omit them entirely when icons are off. Standard Unicode
  // (chevron ▾, caret ▌, bar ▏, bullets) needs no nerd font and always stays.
  T.icon = (name) => {
    const glyph = ICONS[name] || "";
    if (!glyph) return "";
    const cp = glyph.codePointAt(0);
    if (!iconsEnabled && cp >= 0xe000 && cp <= 0xf8ff) return "";
    return glyph;
  };
  T.iconOf = (name, color) => {
    const glyph = T.icon(name);
    if (!glyph) return "";
    return color ? color(glyph) : glyph;
  };
  // Icon plus its trailing space, but nothing at all when icons are off — so
  // omitting a glyph never leaves a stray or doubled space behind.
  T.iconGap = (name, color) => {
    const g = T.iconOf(name, color);
    return g ? g + " " : "";
  };
}

applyTheme("midnight");

export function editorTheme() {
  return {
    borderColor: (s) => T.border(s),
    selectList: selectListTheme(),
  };
}

export function selectListTheme() {
  return {
    selectedPrefix: (s) => T.accent(s),
    selectedText: (s) => T.bold(T.accent(s)),
    description: (s) => T.muted(s),
    scrollInfo: (s) => T.muted(s),
    noMatch: (s) => T.muted(s),
  };
}

export function settingsListTheme() {
  return {
    label: (s) => T.bold(s),
    value: (s) => T.accent(s),
    description: (s) => T.muted(s),
    cursor: "› ",
    hint: (s) => T.muted(s),
  };
}

export function markdownTheme() {
  return {
    heading: (s) => T.bold(T.accent(s)),
    link: (s) => T.link(s),
    linkUrl: (s) => T.muted(s),
    code: (s) => T.code(s),
    codeBlock: (s) => s,
    // Opening fence becomes a language header on the code surface; the closing
    // fence a thin surface bar, so the block reads as one tinted region.
    codeBlockBorder: (s) => {
      const m = /^```(\S*)/.exec(String(s || ""));
      const lang = m && m[1] ? m[1] : "";
      return T.codeBlock(lang ? " " + T.muted(lang.toUpperCase()) + " " : " ");
    },
    codeBlockIndent: "  ",
    highlightCode: (code, lang) => {
      const lines = highlightLines(code, lang, { com: T.com, kw: T.kw, str: T.str, num: T.num, fn: T.fn });
      const w = lines.reduce((a, l) => Math.max(a, visibleWidth(l)), 0);
      return lines.map((l) => T.codeBlock(l + " ".repeat(Math.max(0, w - visibleWidth(l)))));
    },
    quote: (s) => T.italic(s),
    quoteBorder: (s) => T.muted(s),
    hr: (s) => T.muted(s),
    listBullet: (s) => T.accent(s),
    bold: (s) => T.bold(s),
    italic: (s) => T.italic(s),
    strikethrough: (s) => T.strike(s),
    underline: (s) => T.underline(s),
  };
}

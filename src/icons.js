// Nerd Font icon set for the TUI, referenced by codepoint (escape form) so
// the source stays ASCII-safe. Rendered as glyphs when the terminal font has
// them; the Settings → Icons toggle swaps them for plain text when it does not.
export const ICONS = {
  wordmark: "\uf0e6", // nf-fa-comment-dots — app header
  user: "\uf007", // nf-fa-user — your messages
  robot: "\uf544", // nf-fa-robot — assistant messages
  clock: "\uf017", // nf-fa-clock — timestamps
  bolt: "\uf0e7", // nf-fa-bolt — streaming / effort
  search: "\uf002", // nf-fa-search — searches
  cube: "\uf1b2", // nf-fa-cube — model
  comments: "\uf086", // nf-fa-comments — chats
  cog: "\uf085", // nf-fa-cogs — settings
  star: "\uf005", // nf-fa-star — free / pinned
  dollar: "\uf155", // nf-fa-dollar — paid
  terminal: "\uf120", // nf-fa-terminal — command palette
  attach: "\uf0c6", // nf-fa-paperclip — attachments
  file: "\uf15b", // nf-fa-file — binary-ish file
  fileText: "\uf15c", // nf-fa-file-text — text attachment
  image: "\uf03e", // nf-fa-image — image attachment
  link: "\uf0c1", // nf-fa-link — sources
  github: "\uf09b", // nf-fa-github — GitHub MCP
  key: "\uf084", // nf-fa-key — API keys
  globe: "\uf0ac", // nf-fa-globe — custom endpoint
  refresh: "\uf021", // nf-fa-refresh — refresh catalogs
  undo: "\uf0e2", // nf-fa-undo — undo
  plus: "\uf067", // nf-fa-plus — new
  trash: "\uf1f8", // nf-fa-trash — delete
  pencil: "\uf040", // nf-fa-pencil — edit / rename
  copy: "\uf0c5", // nf-fa-copy — duplicate / copy
  download: "\uf019", // nf-fa-download — export
  upload: "\uf093", // nf-fa-upload — import
  power: "\uf011", // nf-fa-power — quit
  info: "\uf05a", // nf-fa-info-circle — help / info
  bulb: "\uf0eb", // nf-fa-lightbulb — reasoning
  paint: "\uf1fc", // nf-fa-paint-brush — theme
  branch: "\uf126", // nf-fa-code-branch — fork
  db: "\uf1c0", // nf-fa-database — token budget
  tools: "\uf0ad", // nf-fa-wrench — tool activity
  check: "\uf00c", // nf-fa-check — ok
  err: "\uf057", // nf-fa-times-circle — error
  warn: "\uf071", // nf-fa-exclamation-triangle — warning
  chevron: "▾", // unicode chevron — think block
  caret: "▌", // unicode block caret — streaming end
  bullet: "•", // unicode bullet
  dot: "·", // unicode middle dot
  bar: "▏", // unicode left bar — think block rule
  arrow: "›", // unicode guillemet — selected row
};

export const ICON_FALLBACKS = {
  wordmark: "FC",
  user: "You",
  robot: "FC",
  clock: "",
  bolt: "!",
  search: "?",
  cube: "M",
  comments: "C",
  cog: "S",
  star: "*",
  dollar: "$",
  terminal: ">",
  attach: "+",
  file: "f",
  fileText: "t",
  image: "i",
  link: "@",
  github: "G",
  key: "k",
  globe: "g",
  refresh: "r",
  undo: "u",
  plus: "+",
  trash: "x",
  pencil: "~",
  copy: "c",
  download: "v",
  upload: "^",
  power: "q",
  info: "i",
  bulb: "*",
  paint: "T",
  branch: ">",
  db: "t",
  tools: "w",
  check: "v",
  err: "x",
  warn: "!",
  chevron: "v",
  caret: "|",
  bullet: "*",
  dot: "-",
  bar: "|",
  arrow: ">",
};

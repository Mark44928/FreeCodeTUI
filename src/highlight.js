// Syntax highlighting via highlight.js — the most popular JS syntax highlighter
// (~256M npm downloads/mo, 193 languages, zero dependencies, pure JS so it runs
// headless on Termux with no WASM). highlight.js does ALL the tokenizing; this
// file only walks its balanced <span class="hljs-*"> output and maps those
// classes onto the theme's ANSI colors. Unknown languages fall back to
// highlight.js auto-detection, and any error degrades to plain text — never a
// crash, never a wrong-color cascade.

import hljs from "highlight.js/lib/common";

// hljs span class -> theme role, checked in priority order so a span carrying
// several classes (e.g. "title function_") resolves to the strongest signal.
const ROLE_PRIORITY = [
  [["comment", "quote"], "com"],
  [["string", "regexp", "link", "symbol"], "str"],
  [["number"], "num"],
  [["title", "function", "function_", "type", "class", "class_", "built_in"], "fn"],
  [["keyword", "doctype", "selector-tag", "meta"], "kw"],
];
const ROLE_OF = {};
for (const [classes, role] of ROLE_PRIORITY) for (const c of classes) ROLE_OF[c] = role;

function roleForClass(classAttr) {
  const classes = String(classAttr || "")
    .split(/\s+/)
    .map((c) => c.replace(/^hljs-/, ""));
  for (const [priority, role] of ROLE_PRIORITY) {
    for (const c of priority) if (classes.includes(c)) return role;
  }
  return null;
}

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'" };
function decodeEntities(s) {
  return s.replace(/&(#\d+|#x[0-9a-fA-F]+|[a-z]+);/gi, (m, ent) => {
    if (ent[0] === "#") {
      const code = ent[1] === "x" || ent[1] === "X" ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    const key = ent.toLowerCase();
    return key in NAMED ? NAMED[key] : m;
  });
}

// Walk highlight.js's balanced span output with a style stack (so nested spans
// color correctly) and split on newlines into one styled string per line.
function htmlToAnsiLines(html, colors) {
  const out = [];
  let cur = [];
  const stack = [];
  const styleAt = () => (stack.length ? stack[stack.length - 1] : null);
  const emit = (text) => {
    if (!text) return;
    const parts = text.split("\n");
    for (let k = 0; k < parts.length; k++) {
      if (k > 0) {
        out.push(cur.join(""));
        cur = [];
      }
      if (parts[k]) {
        const s = styleAt();
        cur.push(s ? s(parts[k]) : parts[k]);
      }
    }
  };
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      emit(decodeEntities(html.slice(i)));
      break;
    }
    if (lt > i) emit(decodeEntities(html.slice(i, lt)));
    const gt = html.indexOf(">", lt);
    if (gt === -1) {
      emit(decodeEntities(html.slice(lt)));
      break;
    }
    const tag = html.slice(lt + 1, gt);
    if (tag[0] === "/") {
      stack.pop();
    } else if (!tag.endsWith("/")) {
      const m = /class="([^"]*)"/.exec(tag);
      const role = m ? roleForClass(m[1]) : null;
      stack.push(role && colors[role] ? colors[role] : null);
    }
    i = gt + 1;
  }
  out.push(cur.join(""));
  return out.length ? out : [""];
}

export function highlightLines(code, lang, colors) {
  const text = String(code ?? "");
  try {
    const l = String(lang || "").trim();
    const html =
      l && hljs.getLanguage(l)
        ? hljs.highlight(text, { language: l, ignoreIllegals: true }).value
        : hljs.highlightAuto(text).value;
    return htmlToAnsiLines(html, colors);
  } catch {
    return text.split("\n");
  }
}

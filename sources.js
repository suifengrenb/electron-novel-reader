"use strict";
/* ============================================================
 * 书源引擎 + 内置书源
 * 内置书源仅收录公有领域（公版）内容的正规来源：
 *   1. 维基文库 —— 章节式在线阅读（古籍、公版现代文）
 *   2. 古腾堡计划 —— 整本下载（世界公版文学）
 * 其他来源可通过「书源管理 → 导入书源」添加。
 *
 * 书源格式（自定义书源规则为字符串形式的 async 函数）：
 * {
 *   "name": "书源名称",
 *   "type": "chaptered" | "whole",
 *   "search":   "async (key, h) => [{ name, author, url }]",
 *   "download": "async (book, h) => '全书纯文本'",          // whole 型必须
 *   "toc":      "async (bookUrl, h) => [{ title, url }]",  // chaptered 型必须
 *   "content":  "async (chapterUrl, h) => '章节纯文本'"      // chaptered 型必须
 * }
 * 辅助对象 h：fetchText / fetchJson / fetchDoc / parseHTML / parseXML / abs
 * ============================================================ */

const BUILTIN_SOURCES = [
  {
    id: "builtin-wikisource",
    name: "维基文库 · 公版书（需国际网络）",
    homeUrl: "https://zh.wikisource.org",
    type: "chaptered",
    builtin: true,
    search: async (key, h) => {
      const url = "https://zh.wikisource.org/w/api.php?action=query&list=search&srsearch="
        + encodeURIComponent(key) + "&srlimit=20&format=json";
      const data = await h.fetchJson(url);
      return (data.query && data.query.search || []).map(s => ({
        name: s.title,
        author: "维基文库",
        url: s.title          // bookUrl = 页面标题
      }));
    },
    toc: async (bookUrl, h) => {
      const api = "https://zh.wikisource.org/w/api.php";
      // 查询该作品下的子页（如 紅樓夢/第一回）
      const sub = await h.fetchJson(api + "?action=query&list=allpages&apprefix="
        + encodeURIComponent(bookUrl + "/") + "&aplimit=500&format=json");
      const subs = ((sub.query && sub.query.allpages) || []).map(p => ({
        title: p.title.split("/").slice(-1)[0],
        url: p.title
      }));
      if (subs.length) return subs;
      // 无子页：整页作为单章
      return [{ title: bookUrl, url: bookUrl }];
    },
    content: async (chapterUrl, h) => {
      const api = "https://zh.wikisource.org/w/api.php?action=parse&page="
        + encodeURIComponent(chapterUrl) + "&prop=text&format=json&redirects=1";
      const data = await h.fetchJson(api);
      const html = data.parse && data.parse.text && data.parse.text["*"];
      if (!html) throw new Error("未获取到正文");
      const doc = h.parseHTML(html);
      const root = doc.querySelector(".mw-parser-output") || doc.body;
      root.querySelectorAll(".licenseContainer,.noprint,table,script,style," +
        ".mw-editsection,.mw-references-wrap,.header_notes,.sideBox").forEach(e => e.remove());
      const parts = Array.from(root.querySelectorAll("p"))
        .map(p => p.textContent.trim()).filter(t => t);
      let text = parts.join("\n\n");
      if (!text) text = (root.textContent || "").trim();
      return text.replace(/\[\d+\]/g, "").replace(/\s*編輯\s*$/gm, "");
    }
  },
  {
    id: "builtin-gutenberg",
    name: "古腾堡计划 · 公版书（整本下载）",
    homeUrl: "https://www.gutenberg.org",
    type: "whole",
    builtin: true,
    search: async (key, h) => {
      // 使用古腾堡官方 OPDS 目录接口
      const xml = await h.fetchText("https://www.gutenberg.org/ebooks/search.opds/?query="
        + encodeURIComponent(key));
      const doc = h.parseXML(xml);
      return Array.from(doc.querySelectorAll("entry")).map(e => {
        const idRaw = (e.querySelector("id") || { textContent: "" }).textContent || "";
        const m = idRaw.match(/ebooks\/(\d+)/);
        if (!m) return null;
        const title = ((e.querySelector("title") || { textContent: "" }).textContent || "")
          .replace(/\s*\((?:Chinese|中文[^)]*|English[^)]*)\)\s*$/, "").trim();
        const authorEl = e.querySelector("author name");
        const author = (authorEl && authorEl.textContent.trim())
          || ((e.querySelector("content") || { textContent: "" }).textContent || "").trim()
          || "佚名";
        return { name: title, author: author, url: m[1] };
      }).filter(Boolean);
    },
    download: async (book, h) => {
      const id = book.url;
      const urls = [
        "https://www.gutenberg.org/ebooks/" + id + ".txt.utf-8",
        "https://www.gutenberg.org/cache/epub/" + id + "/pg" + id + ".txt"
      ];
      let lastErr = null;
      for (const url of urls) {
        try {
          const text = await h.fetchText(url);
          if (text && text.length > 200) return text;
          lastErr = new Error("下载内容为空");
        } catch (e) { lastErr = e; }
      }
      throw lastErr || new Error("下载失败");
    }
  }
];

/* ===== 辅助抓取对象（传给书源规则） ===== */
const HELPERS = {
  fetchText: async (url, opt) => {
    const r = await httpFetch(url, opt);
    if (!r.ok) throw new Error("HTTP " + r.status + "：" + url);
    return r.text;
  },
  fetchJson: async (url, opt) => JSON.parse(await HELPERS.fetchText(url, opt)),
  fetchDoc: async (url, opt) => {
    const r = await httpFetch(url, opt);
    if (!r.ok) throw new Error("HTTP " + r.status + "：" + url);
    return new DOMParser().parseFromString(r.text, "text/html");
  },
  parseHTML: html => new DOMParser().parseFromString(html, "text/html"),
  parseXML: xml => new DOMParser().parseFromString(xml, "text/xml"),
  abs: (base, rel) => { try { return new URL(rel, base).href; } catch { return rel; } }
};

/* 规则可以是函数（内置源）或字符串（导入源） */
function compileRule(rule) {
  if (typeof rule === "function") return rule;
  // eslint-disable-next-line no-eval
  return eval("(" + rule + ")");
}
async function runSearch(source, key) { return await compileRule(source.search)(key, HELPERS); }
async function runToc(source, bookUrl) { return await compileRule(source.toc)(bookUrl, HELPERS); }
async function runContent(source, chapterUrl) { return await compileRule(source.content)(chapterUrl, HELPERS); }
async function runDownload(source, book) { return await compileRule(source.download)(book, HELPERS); }

/* ===== 自定义书源存取 ===== */
/* 经实测可用的 Legado 书源与已验证的网络订阅，首次启动时作为用户自定义书源初始化 */
const DEFAULT_LEGADO_SOURCES = [{
  bookSourceName: "⌨52书库(po5)",
  bookSourceUrl: "https://www.po5.net",
  bookSourceType: 0,
  searchUrl: "/so/search.php?q={{key}}&m=&f=_all&s=&p={{page}}",
  ruleSearch: {
    bookList: ".excerpt",
    name: "h2@text##_.*|^\\d+\\.",
    author: "h2@text##.*_|【.*】",
    bookUrl: "a@href"
  },
  ruleToc: { chapterList: ".mulu a", chapterName: "text", chapterUrl: "href" },
  ruleContent: { content: "#nr1@p@html" }
}];
const DEFAULT_SUBSCRIPTIONS = [
  "https://legado.aoaostar.com/sources/2a1f129b.json",
  "https://legado.aoaostar.com/sources/71e56d4f.json",
  "https://legado.aoaostar.com/sources/4dc410d1.json",
  "https://legado.aoaostar.com/sources/e3e5d620.json",
  "https://gitee.com/YiJieSS/Yuedu/raw/master/bookSource.json",
  "https://yuedu.xiu2.xyz/shuyuan"
];
function getCustomSources() {
  try {
    const raw = localStorage.getItem("book-sources");
    if (raw === null) {
      const init = DEFAULT_LEGADO_SOURCES.map((item, i) => ({
        id: "default_legado_" + (i + 1), name: item.bookSourceName, homeUrl: item.bookSourceUrl,
        type: "chaptered", format: "legado", raw: item, enabled: true, builtin: false
      }));
      saveCustomSources(init);
      return init;
    }
    return JSON.parse(raw);
  } catch { return []; }
}
function saveCustomSources(list) { localStorage.setItem("book-sources", JSON.stringify(list)); }
function getDisabledBuiltins() {
  try { return JSON.parse(localStorage.getItem("source-disabled") || "[]"); } catch { return []; }
}
function saveDisabledBuiltins(list) { localStorage.setItem("source-disabled", JSON.stringify(list)); }

function getAllSources() {
  const disabled = getDisabledBuiltins();
  const builtin = BUILTIN_SOURCES.map(s => Object.assign({}, s, { enabled: !disabled.includes(s.id) }));
  const custom = getCustomSources().map(s => hydrateSource(Object.assign({ enabled: true }, s, { builtin: false })));
  return builtin.concat(custom);
}
function getSourceById(id) { return getAllSources().find(s => s.id === id) || null; }

/* ===== Legado（阅读 App）书源规则兼容层 ===== */
function isLegadoSource(obj) {
  return !!(obj && typeof obj === "object" &&
    (obj.bookSourceName || obj.bookSourceUrl || obj.ruleSearch || obj.ruleToc || obj.ruleContent || obj.searchUrl));
}
function legadoType(obj) {
  return (obj.bookSourceType === 1 || obj.bookSourceType === "whole" || obj.type === "whole") ? "whole" : "chaptered";
}
function splitRuleAlternatives(rule) {
  return String(rule || "").split("||").map(s => s.trim()).filter(Boolean);
}
const RULE_ATTRS = /^(text|textContent|html|innerHTML|outerHTML|href|src|value|title)$/i;
function parseRuleParts(rule) {
  let s = String(rule || "").trim();
  let clean = null;
  const ci = s.indexOf("##");
  if (ci >= 0) { clean = s.slice(ci + 2).replace(/##$/, ""); s = s.slice(0, ci).trim(); }
  let attr = "";
  if (RULE_ATTRS.test(s)) { attr = s.toLowerCase(); s = ""; }
  else if (s.startsWith("@")) { attr = s.slice(1).trim(); s = ""; }
  else if (!s.startsWith("//") && !/^\/(\\.|[^/])+\/[gimsuy]*$/.test(s) && !s.startsWith("$.")) {
    const segs = s.split("@");
    if (segs.length > 1 && RULE_ATTRS.test(segs[segs.length - 1].trim())) {
      attr = segs.pop().trim().toLowerCase();
      s = segs.join("@").trim();
    }
  }
  return { selector: s, attr, clean };
}
function applyClean(text, clean) {
  if (!clean) return text;
  const parts = clean.split("##");
  try {
    return parts.length >= 2
      ? text.replace(new RegExp(parts[0], "g"), parts[1] || "")
      : text.replace(new RegExp(parts[0], "g"), "");
  } catch { return text; }
}
function nodeValue(node, attr) {
  if (!node) return "";
  if (node.nodeType === 2) return String(node.nodeValue || "").trim();
  if (!attr || attr === "text" || attr === "textContent") return String(node.textContent || "").trim();
  if (attr === "html" || attr === "innerHTML") return String(node.innerHTML || "").trim();
  if (node.getAttribute) return String(node.getAttribute(attr) || "").trim();
  return String(node.textContent || "").trim();
}
function selectNodesSimple(doc, selector) {
  try {
    if (selector.startsWith("//")) {
      const res = doc.evaluate(selector, doc, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      return Array.from({ length: res.snapshotLength }, (_, i) => res.snapshotItem(i));
    }
    const reMatch = selector.match(/^\/(\\.|[^/])+\/([gimsuy]*)$/);
    if (reMatch) {
      const m = String(doc.body ? doc.body.textContent : "").match(new RegExp(reMatch[1], reMatch[2].replace("g", "")));
      return m ? [{ nodeType: 3, textContent: m[1] || m[0] }] : [];
    }
    return Array.from(doc.querySelectorAll(selector));
  } catch { return []; }
}
function legadoSegToCss(seg) {
  let s = String(seg || "").trim();
  const idx = s.match(/^(class|tag|id)\.([A-Za-z0-9_\-]+)(?:\.(\d+))?$/i);
  if (idx) {
    const css = idx[1].toLowerCase() === "class" ? "." + idx[2]
      : idx[1].toLowerCase() === "id" ? "#" + idx[2] : idx[2];
    return idx[3] ? css + ":nth-of-type(" + (Number(idx[3]) + 1) + ")" : css;
  }
  return s;
}
function selectNodes(doc, selector, attr) {
  if (!selector) return [];
  if (selector.includes("@")) {
    const segs = selector.split("@").map(s => s.trim()).filter(Boolean);
    let nodes = selectNodesSimple(doc, segs[0]);
    for (let i = 1; i < segs.length; i++) {
      const seg = segs[i];
      if (/^\d+$/.test(seg)) { const n = nodes[Number(seg)]; nodes = n ? [n] : []; continue; }
      const css = legadoSegToCss(seg);
      if (!css) return [];
      const next = [];
      for (const n of nodes) {
        if (n.querySelectorAll) {
          try { next.push(...Array.from(n.querySelectorAll(css))); } catch {}
        }
      }
      nodes = next;
      if (!nodes.length) break;
    }
    return nodes;
  }
  return selectNodesSimple(doc, selector);
}
function jsonPathText(data, path) {
  try {
    let cur = data;
    for (const seg of path.replace(/^\$\.?/, "").split(".")) {
      if (!seg) continue;
      if (seg.endsWith("[*]")) cur = cur[seg.slice(0, -3)];
      else cur = cur[seg];
      if (cur === undefined || cur === null) return "";
    }
    if (Array.isArray(cur)) return cur.map(v => typeof v === "object" ? JSON.stringify(v) : String(v)).join("\n");
    return typeof cur === "object" ? JSON.stringify(cur) : String(cur);
  } catch { return ""; }
}
function evalRuleOnNode(node, rule, baseUrl) {
  for (const alt of splitRuleAlternatives(rule)) {
    const parts = parseRuleParts(alt);
    let val = "";
    if (!parts.selector) val = nodeValue(node, parts.attr);
    else {
      const found = selectNodes(node, parts.selector, parts.attr);
      if (found.length) val = nodeValue(found[0], parts.attr);
    }
    val = applyClean(val, parts.clean);
    if ((parts.attr === "href" || parts.attr === "src" || parts.attr === "url") && val && baseUrl) val = HELPERS.abs(baseUrl, val);
    if (val) return val;
  }
  return "";
}
function evalRuleOnDoc(doc, rule, baseUrl) {
  for (const alt of splitRuleAlternatives(rule)) {
    const parts = parseRuleParts(alt);
    let val = "";
    if (parts.selector.startsWith("$.")) val = jsonPathText(doc.__json, parts.selector);
    else if (!parts.selector) val = nodeValue(doc.body, parts.attr);
    else {
      const found = selectNodes(doc, parts.selector, parts.attr);
      if (found.length) val = found.map(n => nodeValue(n, parts.attr)).filter(Boolean).join("\n");
    }
    if ((parts.attr === "html" || parts.attr === "innerHTML") && val) {
      val = val.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h[1-6])>/gi, "\n\n").replace(/<[^>]+>/g, "");
    }
    val = applyClean(val, parts.clean);
    if ((parts.attr === "href" || parts.attr === "src" || parts.attr === "url") && val && baseUrl) val = HELPERS.abs(baseUrl, val);
    if (val) return val;
  }
  return "";
}
function evalRuleList(doc, rule) {
  for (const alt of splitRuleAlternatives(rule)) {
    const parts = parseRuleParts(alt);
    if (parts.selector.startsWith("$.")) {
      const val = jsonPathText(doc.__json, parts.selector);
      if (val) return val.split("\n").map(t => ({ nodeType: 3, textContent: t }));
    } else if (!parts.selector) {
      return [doc.body];
    } else {
      const found = selectNodes(doc, parts.selector, parts.attr);
      if (found.length) return found;
    }
  }
  return [];
}
function fillTemplate(tpl, vars) {
  return String(tpl || "").replace(/\{\{(\w+)\}\}/g, (_, k) => {
    const v = vars[k] !== undefined ? vars[k] : "";
    return (k === "key" || k === "name" || k === "author") ? encodeURIComponent(v) : v;
  });
}
/* 解析 Legado 请求规则：<js>URL,{选项}</js> / URL,{选项} / 相对路径 */
function tryParseOptions(text) {
  let s = String(text || "").trim();
  const end = s.lastIndexOf("}");
  if (end >= 0) s = s.slice(0, end + 1);
  try { return JSON.parse(s.replace(/'/g, '"').replace(/,\s*}/g, "}")); }
  catch { return undefined; }
}
function parseRequestRule(rule, vars) {
  let r = String(rule || "").trim();
  let options;
  const jsMatch = r.match(/^<js>([\s\S]*?)<\/js>$/i);
  if (jsMatch) {
    const first = jsMatch[1].split(";")[0].trim();
    const comma = first.indexOf(",{");
    if (comma > 0) {
      r = first.slice(0, comma).trim();
      options = tryParseOptions(first.slice(comma + 1));
    } else {
      r = first.replace(/;result=.*$/, "").trim();
    }
  } else {
    const comma = r.indexOf(",{");
    if (comma > 0 && (/^https?:\/\//i.test(r) || r.startsWith("/"))) {
      const parsed = tryParseOptions(r.slice(comma + 1));
      if (parsed) { r = r.slice(0, comma).trim(); options = parsed; }
    }
  }
  if (!/^https?:\/\//i.test(r) && vars.baseUrl) r = HELPERS.abs(vars.baseUrl, r);
  r = fillTemplate(r, vars);
  if (options) {
    if (options.body) options.body = fillTemplate(String(options.body), vars);
    if (options.headers) {
      for (const k of Object.keys(options.headers)) {
        options.headers[k] = fillTemplate(String(options.headers[k]), vars);
      }
    }
  }
  return { url: r, options };
}
async function fetchParsed(url, h, options) {
  const text = await h.fetchText(url, options);
  const t = text.trim();
  if (t.startsWith("{") || t.startsWith("[")) {
    try { return Object.assign(h.parseHTML("<body></body>"), { __json: JSON.parse(text) }); }
    catch {}
  }
  return h.parseHTML(text);
}
function legadoToSource(raw, id) {
  const rs = raw.ruleSearch || {}, rt = raw.ruleToc || {}, rc = raw.ruleContent || {};
  const type = legadoType(raw);
  const searchUrl = raw.searchUrl || "";
  const searchList = rs.bookList || rs.searchList || parseRuleParts(rs.name || "").selector;
  const searchName = (rs.name && rs.name !== searchList) ? rs.name : "@text";
  const searchAuthor = rs.author || "";
  const searchBookUrl = rs.bookUrl || "@href";
  const tocList = rt.chapterList || "";
  const tocName = rt.chapterName || "@text";
  const tocUrl = rt.chapterUrl || "@href";
  const contentRule = typeof rc === "string" ? rc : (rc.content || "");
  const src = {
    id: id || "src_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8),
    name: raw.bookSourceName || raw.name || "未命名书源",
    homeUrl: raw.bookSourceUrl || raw.homeUrl || "",
    type, builtin: false, format: "legado",
    search: async (key, h) => {
      if (!searchUrl) return [];
      const req = parseRequestRule(searchUrl, { key, page: 1, baseUrl: raw.bookSourceUrl });
      const doc = await fetchParsed(req.url, h, req.options);
      return evalRuleList(doc, searchList).map(n => ({
        name: evalRuleOnNode(n, searchName, req.url),
        author: searchAuthor ? evalRuleOnNode(n, searchAuthor, req.url) : "",
        url: evalRuleOnNode(n, searchBookUrl, req.url)
      })).filter(b => b.name && b.url);
    }
  };
  if (type === "chaptered") {
    src.toc = async (bookUrl, h) => {
      const url = HELPERS.abs(raw.bookSourceUrl || "", bookUrl);
      const doc = await fetchParsed(url, h);
      return evalRuleList(doc, tocList).map(n => ({
        title: evalRuleOnNode(n, tocName, url),
        url: evalRuleOnNode(n, tocUrl, url)
      })).filter(c => c.title && c.url);
    };
    src.content = async (chapterUrl, h) => {
      const url = HELPERS.abs(raw.bookSourceUrl || "", chapterUrl);
      const doc = await fetchParsed(url, h);
      return evalRuleOnDoc(doc, contentRule, url);
    };
  } else {
    src.download = async (book, h) => {
      const req = parseRequestRule(raw.downloadUrl || book.url, { key: book.name, name: book.name, baseUrl: raw.bookSourceUrl });
      const doc = await fetchParsed(req.url, h, req.options);
      return evalRuleOnDoc(doc, contentRule, req.url);
    };
  }
  return src;
}
function hydrateSource(rec) {
  if (rec.format === "legado" && rec.raw) {
    const compiled = legadoToSource(rec.raw, rec.id);
    return Object.assign({}, compiled, { id: rec.id, enabled: rec.enabled !== false, builtin: false, format: "legado", raw: rec.raw });
  }
  return rec;
}

function validateSource(obj) {
  if (!obj || typeof obj !== "object") return "书源必须是一个对象";
  if (isLegadoSource(obj)) {
    if (!obj.bookSourceName) return "缺少 bookSourceName 字段";
    if (!obj.searchUrl) return "缺少 searchUrl 字段";
    if (!obj.ruleContent) return "缺少 ruleContent 正文规则";
    if (legadoType(obj) === "chaptered" && !obj.ruleToc) return "chaptered 类型书源必须有 ruleToc 目录规则";
    return null;
  }
  if (!obj.name) return "缺少 name 字段";
  if (obj.type !== "whole" && obj.type !== "chaptered") return "type 必须是 whole 或 chaptered";
  if (typeof obj.search !== "string" && typeof obj.search !== "function") return "缺少 search 规则";
  if (obj.type === "whole" && !obj.download) return "whole 类型书源必须有 download 规则";
  if (obj.type === "chaptered" && (!obj.toc || !obj.content)) return "chaptered 类型书源必须有 toc 和 content 规则";
  return null;
}
function normalizeImportedSource(item, existIdx) {
  const id = existIdx >= 0 ? getCustomSources()[existIdx].id
    : "src_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
  if (isLegadoSource(item)) {
    return { id, name: item.bookSourceName, homeUrl: item.bookSourceUrl || "",
      type: legadoType(item), format: "legado", raw: item, enabled: true, builtin: false };
  }
  return {
    id, name: item.name, homeUrl: item.homeUrl || "", type: item.type, format: "native",
    search: item.search, download: item.download, toc: item.toc, content: item.content,
    enabled: true, builtin: false
  };
}
/* 导入预览：返回每条书源的识别格式与校验结果 */
function parseSourcePayload(jsonText) {
  let parsed;
  try { parsed = JSON.parse(jsonText); } catch (e) { throw new Error("JSON 解析失败：" + e.message); }
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === "object") {
    // 常见订阅包裹结构：{ sources: [...] } / { data: [...] } / { bookSources: [...] }
    for (const key of ["sources", "bookSources", "data", "items", "list"]) {
      if (Array.isArray(parsed[key])) return parsed[key];
    }
    return [parsed];
  }
  throw new Error("书源内容必须是 JSON 对象或数组");
}
function inspectSources(jsonText) {
  const arr = parseSourcePayload(jsonText);
  return arr.map((item, i) => ({
    index: i,
    name: (item && (item.bookSourceName || item.name)) || "未命名书源",
    format: isLegadoSource(item) ? "Legado" : "原生",
    type: isLegadoSource(item) ? legadoType(item) : (item && item.type),
    error: validateSource(item)
  }));
}
/* 导入书源：接受单个对象或数组（原生格式或 Legado 格式），容错跳过无效条目 */
function importSources(jsonText) {
  const arr = parseSourcePayload(jsonText);
  const list = getCustomSources();
  const errors = [];
  let count = 0;
  for (const item of arr) {
    const err = validateSource(item);
    if (err) {
      errors.push("「" + ((item && (item.bookSourceName || item.name)) || "未命名") + "」：" + err);
      continue;
    }
    const name = item.bookSourceName || item.name;
    const existIdx = list.findIndex(s => s.name === name);
    const record = normalizeImportedSource(item, existIdx);
    if (existIdx >= 0) list[existIdx] = record; else list.push(record);
    count++;
  }
  if (count) saveCustomSources(list);
  return { count, skipped: errors.length, errors };
}

/* ===== 书源订阅管理 ===== */
const SUBSCRIPTION_KEY = "source-subscriptions";
function getSubscriptions() {
  try {
    const raw = localStorage.getItem(SUBSCRIPTION_KEY);
    if (raw === null) {
      const init = DEFAULT_SUBSCRIPTIONS.map(url => ({ url, count: 0, lastUpdate: 0 }));
      saveSubscriptions(init);
      return init;
    }
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}
function saveSubscriptions(list) { localStorage.setItem(SUBSCRIPTION_KEY, JSON.stringify(list)); }
async function fetchSubscriptionText(url) {
  const r = await httpFetch(url);
  if (!r.ok) throw new Error("HTTP " + r.status + "：" + url);
  return r.text;
}

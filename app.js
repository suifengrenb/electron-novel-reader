"use strict";

/* ============================================================
 * 小说阅读器 v2.0 — 核心逻辑
 * ============================================================ */

/* ---------- 网络层 ---------- */
async function httpFetch(url, opt) {
  if (window.electronAPI) return await window.electronAPI.fetchUrl(url, opt);
  const resp = await fetch(url);
  return { ok: resp.ok, status: resp.status, text: await resp.text() };
}

/* ---------- 数据存储 ---------- */
const DB_NAME = "novel-reader-db", DB_STORE = "books";
let db = null;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(DB_STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function dbPut(book) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readwrite");
    tx.objectStore(DB_STORE).put(book);
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  });
}
function dbGet(id) {
  return new Promise((resolve, reject) => {
    const req = db.transaction(DB_STORE).objectStore(DB_STORE).get(id);
    req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
  });
}
function dbDelete(id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readwrite");
    tx.objectStore(DB_STORE).delete(id);
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  });
}

function getJSON(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
  catch { return fallback; }
}
function setJSON(key, val) { localStorage.setItem(key, JSON.stringify(val)); }

const getShelfIndex = () => getJSON("shelf-index", []);
const saveShelfIndex = list => setJSON("shelf-index", list);
const getProgress = id => getJSON("progress-" + id, null);
const saveProgress = (id, chapterIdx, scrollTop, pageIdx) =>
  setJSON("progress-" + id, Object.assign({ chapterIdx, scrollTop: scrollTop || 0, time: Date.now() },
    pageIdx !== undefined ? { pageIdx } : {}));
const getBookmarks = id => getJSON("bookmarks-" + id, []);
const saveBookmarks = (id, list) => setJSON("bookmarks-" + id, list);
const getReadChapters = id => getJSON("read-chapters-" + id, []);
const getStats = () => getJSON("read-stats", { totalSeconds: 0, daily: {} });
const saveStats = s => setJSON("read-stats", s);
const todayKey = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };

const READ_MODES = ["scroll", "page-x", "dual", "triptych"];
const PAGE_ANIMS = ["slide", "fade", "none"];
const settings = Object.assign(
  { theme: "cyber", fontSize: 18, lineHeight: 1.9, fontFamily: "body", pageWidth: 720, scrollSpeed: 60,
    readMode: "scroll", pageAnim: "slide", tapZones: true },
  getJSON("reader-settings", {})
);
if (!READ_MODES.includes(settings.readMode)) settings.readMode = "scroll";
if (!PAGE_ANIMS.includes(settings.pageAnim)) settings.pageAnim = "slide";
if (typeof settings.tapZones !== "boolean") settings.tapZones = true;
const isPagedMode = () => settings.readMode === "page-x" || settings.readMode === "dual";
const isTriptych = () => settings.readMode === "triptych";
const THEME_ALIAS = {
  default: "classic-white", light: "classic-white", white: "classic-white",
  paper: "classic-beige", green: "classic-green", dark: "classic-dark"
};
if (!settings.theme) settings.theme = "classic-white";
else if (THEME_ALIAS[settings.theme]) settings.theme = THEME_ALIAS[settings.theme];
// 一次性迁移：旧版默认深空科技 → 主流经典白；之后用户主动选择仍会保留
if (settings.theme === "cyber" && !localStorage.getItem("theme-migrated-v3")) {
  settings.theme = "classic-white";
  localStorage.setItem("theme-migrated-v3", "1");
}
function saveSettings() { setJSON("reader-settings", settings); }

/* ---------- 实用工具 ---------- */
function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function showToast(msg, isErr) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.toggle("err", !!isErr);
  t.classList.add("show");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => t.classList.remove("show"), 2800);
}
function closeModal(id) { document.getElementById(id).classList.remove("show"); }
function closeAllModals() { document.querySelectorAll(".modal-mask.show").forEach(m => m.classList.remove("show")); }
function formatTime(sec) {
  if (sec < 60) return sec + " 秒";
  const m = Math.floor(sec / 60);
  if (m < 60) return m + " 分钟";
  return Math.floor(m / 60) + " 小时 " + (m % 60) + " 分";
}
const COVER_GRADIENTS = [
  "linear-gradient(135deg,#0ea5e9,#6366f1)", "linear-gradient(135deg,#8b5cf6,#ec4899)",
  "linear-gradient(135deg,#14b8a6,#0ea5e9)", "linear-gradient(135deg,#f59e0b,#ef4444)",
  "linear-gradient(135deg,#10b981,#3b82f6)", "linear-gradient(135deg,#a855f7,#06b6d4)",
  "linear-gradient(135deg,#f97316,#eab308)", "linear-gradient(135deg,#3b82f6,#8b5cf6)"
];

/* ---------- 科技背景粒子 ---------- */
(function initParticles() {
  const canvas = document.getElementById("particle-canvas");
  const ctx = canvas.getContext("2d");
  let w = 0, h = 0, points = [], raf = null;
  function resize() {
    w = canvas.width = window.innerWidth; h = canvas.height = window.innerHeight;
    const n = Math.min(60, Math.floor(w * h / 22000));
    points = Array.from({ length: n }, () => ({
      x: Math.random() * w, y: Math.random() * h,
      vx: (Math.random() - .5) * .35, vy: (Math.random() - .5) * .35,
      r: Math.random() * 1.6 + .7
    }));
  }
  function draw() {
    if (document.hidden) { raf = requestAnimationFrame(draw); return; }
    ctx.clearRect(0, 0, w, h);
    const t = document.documentElement.getAttribute("data-theme");
    const dark = ["cyber", "dark", "classic-dark", "classic-brown"].includes(t);
    const line = dark ? "56,232,255" : "14,116,144";
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      p.x += p.vx; p.y += p.vy;
      if (p.x < 0 || p.x > w) p.vx *= -1;
      if (p.y < 0 || p.y > h) p.vy *= -1;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(" + line + ",.55)"; ctx.fill();
      for (let j = i + 1; j < points.length; j++) {
        const q = points[j], d = Math.hypot(p.x - q.x, p.y - q.y);
        if (d < 140) {
          ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y);
          ctx.strokeStyle = "rgba(" + line + "," + (0.12 * (1 - d / 140)).toFixed(3) + ")";
          ctx.lineWidth = .7; ctx.stroke();
        }
      }
    }
    raf = requestAnimationFrame(draw);
  }
  window.addEventListener("resize", resize);
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    canvas.style.display = "none";
    return;
  }
  resize(); draw();
})();

/* ---------- 章节解析 ---------- */
const CHAPTER_RE = /^\s*(第\s*[0-9零一二三四五六七八九十百千万两]+\s*[章节卷回部集][^\n]{0,40}|Chapter\s+\d+[^\n]{0,40}|序章|楔子|引子|前言|后记|尾声|终章)\s*$/gm;

function parseChapters(text) {
  text = text.replace(/\r\n?/g, "\n");
  const matches = [];
  CHAPTER_RE.lastIndex = 0;
  let m;
  while ((m = CHAPTER_RE.exec(text)) !== null) matches.push({ title: m[0].trim(), start: m.index, end: m.index + m[0].length });
  const chapters = [];
  if (matches.length === 0) {
    const CHUNK = 6000;
    const total = Math.ceil(text.length / CHUNK);
    for (let i = 0; i < total; i++) chapters.push({ title: "第 " + (i + 1) + " 节", content: text.slice(i * CHUNK, (i + 1) * CHUNK) });
    if (!chapters.length) chapters.push({ title: "正文", content: text });
    return chapters;
  }
  for (let i = 0; i < matches.length; i++) {
    const contentStart = matches[i].end;
    const contentEnd = (i + 1 < matches.length) ? matches[i + 1].start : text.length;
    const body = text.slice(contentStart, contentEnd).trim();
    const before = text.slice(0, matches[i].start).trim();
    if (i === 0 && before) chapters.push({ title: "前言", content: before });
    chapters.push({ title: matches[i].title, content: body || "（本章内容为空）" });
  }
  return chapters;
}

/* ---------- 仪表盘与书架 ---------- */
function updateDashboard() {
  const shelf = getShelfIndex();
  const stats = getStats();
  let readCh = 0;
  shelf.forEach(b => { readCh += getReadChapters(b.id).length; });
  let bmCount = 0;
  shelf.forEach(b => { bmCount += getBookmarks(b.id).length; });
  document.getElementById("stat-books").innerHTML = shelf.length + "<small>本</small>";
  document.getElementById("stat-chapters").innerHTML = readCh + "<small>章</small>";
  document.getElementById("stat-time").innerHTML = Math.round(stats.totalSeconds / 60) + "<small>分钟</small>";
  document.getElementById("stat-bookmarks").innerHTML = bmCount + "<small>条</small>";
}

function refreshShelf() {
  const kw = (document.getElementById("shelf-search").value || "").trim().toLowerCase();
  const sort = document.getElementById("shelf-sort").value;
  let list = getShelfIndex();
  if (kw) list = list.filter(b => (b.title + " " + (b.author || "")).toLowerCase().includes(kw));
  list.sort((a, b) => {
    if (sort === "recent") return (b.lastRead || b.addTime || 0) - (a.lastRead || a.addTime || 0);
    if (sort === "added") return (b.addTime || 0) - (a.addTime || 0);
    return a.title.localeCompare(b.title, "zh-CN");
  });
  const grid = document.getElementById("book-grid");
  const tip = document.getElementById("empty-tip");
  grid.innerHTML = "";
  tip.style.display = list.length ? "none" : "block";
  updateDashboard();

  list.forEach((item, idx) => {
    const prog = getProgress(item.id);
    const pct = prog && item.chapterCount ? Math.min(100, Math.round((prog.chapterIdx + 1) / item.chapterCount * 100)) : 0;
    const grad = COVER_GRADIENTS[item.id.charCodeAt(item.id.length - 1) % COVER_GRADIENTS.length];
    const tag = item.kind === "web" ? "ONLINE" : "TXT";
    const meta = item.kind === "web" ? (item.author || "在线书籍") : (item.fileName || "本地书籍");
    const card = document.createElement("div");
    card.className = "book-card";
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", "打开《" + item.title + "》");
    card.style.animationDelay = Math.min(idx * 35, 350) + "ms";
    card.innerHTML =
      '<div class="book-delete" title="删除">✕</div>' +
      '<div class="book-cover" style="background:' + grad + '">' +
        '<span class="cover-tag">' + tag + '</span>' + escapeHtml(item.title.charAt(0)) +
      '</div>' +
      '<div class="book-title">' + escapeHtml(item.title) + '</div>' +
      '<div class="book-meta">' + escapeHtml(meta) + '</div>' +
      '<div class="book-progress-text">' + (prog ? "进度 " + pct + "% · " + (prog.chapterIdx + 1) + "/" + item.chapterCount + " 章" : "未开始阅读") + '</div>' +
      '<div class="mini-bar"><i style="width:' + pct + '%"></i></div>';
    card.onclick = e => { if (!e.target.classList.contains("book-delete")) openBook(item.id); };
    card.addEventListener("keydown", e => {
      if (e.target !== card) return;
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openBook(item.id); }
    });
    card.querySelector(".book-delete").onclick = e => { e.stopPropagation(); deleteBook(item.id, item.title); };
    grid.appendChild(card);
  });
}

async function importFiles(files) {
  if (!db) { showToast("本地数据库未就绪，请重启应用", true); return; }
  for (const file of files) {
    try {
      const buf = await file.arrayBuffer();
      let text;
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(buf); }
      catch { text = new TextDecoder("gbk").decode(buf); }
      if (!text.trim()) { showToast("「" + file.name + "」内容为空，已跳过"); continue; }
      const chapters = parseChapters(text);
      const id = "bk_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
      const title = file.name.replace(/\.txt$/i, "");
      await dbPut({ id, title, kind: "local", fileName: file.name, chapters, addTime: Date.now() });
      const index = getShelfIndex();
      index.push({ id, title, kind: "local", fileName: file.name, chapterCount: chapters.length, addTime: Date.now() });
      saveShelfIndex(index);
      showToast("已导入《" + title + "》，共 " + chapters.length + " 章");
    } catch (err) {
      showToast("导入失败：" + file.name, true);
      console.error(err);
    }
  }
  refreshShelf();
}

function deleteBook(id, title) {
  if (!confirm("确定删除《" + title + "》吗？此操作不可恢复。")) return;
  dbDelete(id).then(() => {
    saveShelfIndex(getShelfIndex().filter(b => b.id !== id));
    localStorage.removeItem("progress-" + id);
    localStorage.removeItem("bookmarks-" + id);
    localStorage.removeItem("read-chapters-" + id);
    refreshShelf();
    showToast("已删除《" + title + "》");
  });
}

/* ---------- 阅读核心 ---------- */
let currentBook = null;
let currentChapter = 0;
let activeHighlight = "";
let scrollRestorePending = false;
let tocMap = [];
let chapterPages = [];
let currentPage = 0;
let pageCols = 1;
let pageCache = new Map();
let tocWasVisible = true;
let immersiveOn = false;
let autoPageTimer = null;
let pageMeasurer = null;

async function openBook(id) {
  const book = await dbGet(id);
  if (!book) { showToast("书籍数据缺失，请重新添加", true); return; }
  currentBook = book;
  const prog = getProgress(id);
  currentChapter = prog ? Math.min(prog.chapterIdx, Math.max(0, book.chapters.length - 1)) : 0;
  currentPage = prog && prog.pageIdx !== undefined ? prog.pageIdx : 0;
  scrollRestorePending = !!(prog && prog.scrollTop);
  pageCache.clear();
  activeHighlight = "";
  document.getElementById("shelf-page").style.display = "none";
  document.getElementById("reader-page").classList.add("active");
  const cleanTitle = book.title.replace(/^[《<【]/, "").replace(/[》>】]$/, "");
  document.getElementById("reader-title").textContent = "《" + cleanTitle + "》" + (book.author ? " · " + book.author : "");
  document.getElementById("reader-subtitle").textContent = resolveTheme() === "cyber"
    ? (book.kind === "web" ? "ONLINE STREAM" : "LOCAL ARCHIVE") + " // " + book.chapters.length + " CHAPTERS"
    : "共 " + book.chapters.length + " 章 · " + (book.kind === "web" ? "在线书源" : "本地书籍");
  document.getElementById("btn-refresh-toc").style.display = (book.kind === "web" && book.bookType === "chaptered") ? "" : "none";
  document.getElementById("btn-clear-cache").style.display = (book.kind === "web" && book.bookType === "chaptered") ? "" : "none";
  renderChapter();
}

function backToShelf() {
  stopAutoScroll();
  immersiveOn = false;
  document.getElementById("reader-page").classList.remove("active", "immersive");
  document.getElementById("shelf-page").style.display = "block";
  closeSettings();
  currentBook = null;
  refreshShelf();
}

async function ensureChapterContent(book, idx) {
  const ch = book.chapters[idx];
  if (ch.content !== undefined) return;
  const source = book.sourceId ? getSourceById(book.sourceId) : null;
  if (!source) { ch.content = "（书源已失效或被删除，无法加载本章内容）"; return; }
  try {
    ch.content = await runContent(source, ch.url);
    if (!ch.content || !ch.content.trim()) ch.content = "（本章内容为空）";
    if (db) await dbPut(book);
  } catch (e) {
    ch.content = "__ERROR__" + (e && e.message || "加载失败");
  }
}

function highlightFragment(text, kw) {
  const frag = document.createDocumentFragment();
  if (!kw) { frag.appendChild(document.createTextNode(text)); return frag; }
  const lower = text.toLowerCase(), key = kw.toLowerCase();
  let pos = 0, found;
  while ((found = lower.indexOf(key, pos)) !== -1) {
    frag.appendChild(document.createTextNode(text.slice(pos, found)));
    const mark = document.createElement("mark");
    mark.textContent = text.slice(found, found + kw.length);
    frag.appendChild(mark);
    pos = found + kw.length;
  }
  frag.appendChild(document.createTextNode(text.slice(pos)));
  return frag;
}

/* ---------- 动态分页引擎（左右翻页 / 双页并排） ---------- */
function getMeasurer(width) {
  if (!pageMeasurer) {
    pageMeasurer = document.createElement("div");
    pageMeasurer.id = "page-measurer";
    pageMeasurer.setAttribute("aria-hidden", "true");
    document.body.appendChild(pageMeasurer);
  }
  const cs = getComputedStyle(document.getElementById("chapter-text"));
  pageMeasurer.style.cssText = "position:fixed;left:-99999px;top:0;visibility:hidden;pointer-events:none;" +
    "font-family:" + cs.fontFamily + ";font-size:" + cs.fontSize + ";line-height:" + cs.lineHeight + ";";
  pageMeasurer.style.width = width + "px";
  return pageMeasurer;
}
function paginateText(content, width, height) {
  const paras = String(content || "").split(/\n+/).filter(p => p.trim()).map(p => p.trim());
  if (!paras.length) return [[{ text: "（本章内容为空）", continued: false }]];
  const m = getMeasurer(width);
  const fontSize = parseFloat(getComputedStyle(document.getElementById("chapter-text")).fontSize) || 18;
  const marginBottom = fontSize; // 与 #chapter-text p { margin-bottom: 1em } 一致
  const measure = (text, continued) => {
    const p = document.createElement("p");
    if (continued) p.className = "continuation";
    p.textContent = text;
    m.appendChild(p);
    const h = p.getBoundingClientRect().height + marginBottom;
    m.removeChild(p);
    return h;
  };
  const binaryCut = (str, avail, continued) => {
    let lo = 1, hi = str.length, best = 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (measure(str.slice(0, mid), continued) <= avail) { best = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return Math.max(1, best);
  };
  const pages = [];
  let cur = [], used = 0;
  for (const para of paras) {
    let rest = para, continued = false;
    while (rest) {
      const h = measure(rest, continued);
      if (used + h <= height) {
        cur.push({ text: rest, continued }); used += h; rest = "";
      } else if (cur.length === 0) {
        const cut = binaryCut(rest, Math.max(40, height), continued);
        cur.push({ text: rest.slice(0, cut), continued });
        pages.push(cur); cur = []; used = 0;
        rest = rest.slice(cut); continued = true;
      } else {
        pages.push(cur); cur = []; used = 0;
      }
    }
  }
  if (cur.length) pages.push(cur);
  return pages;
}

function chapterKickerText() {
  const cyber = resolveTheme() === "cyber";
  const chNo = String(currentChapter + 1).padStart(3, "0");
  if (isPagedMode() && chapterPages.length) {
    const sheets = Math.max(1, Math.ceil(chapterPages.length / pageCols));
    const curSheet = Math.floor(currentPage / pageCols) + 1;
    return cyber
      ? "NEURAL READER // CHAPTER " + chNo + " · " + curSheet + "/" + sheets
      : "第 " + (currentChapter + 1) + " / " + currentBook.chapters.length + " 章 · 第 " + curSheet + " / " + sheets + " 页";
  }
  return cyber ? "NEURAL READER // CHAPTER " + chNo
    : "第 " + (currentChapter + 1) + " / " + currentBook.chapters.length + " 章";
}

function applyPageAnimation(dir) {
  const box = document.getElementById("chapter-text");
  box.classList.remove("anim-slide-next", "anim-slide-prev", "anim-fade");
  if (settings.pageAnim === "none" || !dir) return;
  void box.offsetWidth;
  box.classList.add(settings.pageAnim === "fade" ? "anim-fade" : (dir > 0 ? "anim-slide-next" : "anim-slide-prev"));
}

function renderPagedChapter(dir) {
  const ch = currentBook.chapters[currentChapter];
  const box = document.getElementById("chapter-text");
  box.innerHTML = "";
  const w = box.clientWidth || 600, h = box.clientHeight || 400;
  const cols = settings.readMode === "dual" && w >= 620 ? 2 : 1;
  pageCols = cols;
  const gap = cols === 2 ? 36 : 0;
  const colW = Math.floor((w - gap) / cols);
  const key = [currentBook.id, currentChapter, settings.fontSize, settings.lineHeight, settings.fontFamily,
    settings.pageWidth, colW, h, cols].join("|");
  let pages = pageCache.get(key);
  if (!pages) {
    pages = paginateText(ch.content, colW, h);
    pageCache.set(key, pages);
    if (pageCache.size > 24) pageCache.delete(pageCache.keys().next().value);
  }
  chapterPages = pages;
  const sheets = Math.max(1, Math.ceil(pages.length / cols));
  currentPage = Math.min(Math.max(0, currentPage), (sheets - 1) * cols);
  box.classList.toggle("dual-cols", cols === 2);
  for (let c = 0; c < cols; c++) {
    const col = document.createElement("div");
    col.className = "page-col";
    const page = pages[currentPage + c];
    if (page) page.forEach(seg => {
      const p = document.createElement("p");
      if (seg.continued) p.className = "continuation";
      p.appendChild(highlightFragment(seg.text, activeHighlight));
      col.appendChild(p);
    });
    box.appendChild(col);
  }
  const cleanTitle = (currentBook.title || "").replace(/^[《<【]/, "").replace(/[》>】]$/, "");
  const sheetNo = Math.floor(currentPage / cols) + 1;
  const overall = Math.min(100, Math.round(((currentChapter + (currentPage + cols) / pages.length) / currentBook.chapters.length) * 100));
  document.getElementById("page-footer-book").textContent = "《" + cleanTitle + "》";
  document.getElementById("page-footer-info").textContent = sheetNo + " / " + sheets + " 页 · 全书 " + overall + "%";
  document.getElementById("chapter-kicker").textContent = chapterKickerText();
  applyPageAnimation(dir);
}

function renderChapter(dir) {
  if (!currentBook) return;
  const ch = currentBook.chapters[currentChapter];
  if (!ch) return;
  const area = document.getElementById("content-area");
  area.classList.remove("mode-scroll", "mode-page", "mode-dual");
  area.classList.add(settings.readMode === "page-x" ? "mode-page" : settings.readMode === "dual" ? "mode-dual" : "mode-scroll");
  document.getElementById("reader-page").classList.toggle("mode-triptych", isTriptych());
  document.getElementById("chapter-title").textContent = ch.title;
  document.getElementById("chapter-title").style.display = isPagedMode() ? "none" : "";
  document.getElementById("page-footer").style.display = isPagedMode() ? "flex" : "none";
  document.getElementById("chapter-kicker").textContent = chapterKickerText();
  const box = document.getElementById("chapter-text");

  if (ch.content === undefined) {
    box.innerHTML = '<p class="load-tip">正在加载本章内容…</p>';
    ensureChapterContent(currentBook, currentChapter).then(() => renderChapter(dir));
    updateNavState();
    return;
  }
  if (typeof ch.content === "string" && ch.content.startsWith("__ERROR__")) {
    box.innerHTML = '<p class="load-error">本章加载失败：' + escapeHtml(ch.content.slice(9)) +
      '<br><button id="btn-retry-chapter">重 试</button></p>';
    const retryBtn = document.getElementById("btn-retry-chapter");
    if (retryBtn) retryBtn.addEventListener("click", retryChapter);
    updateNavState();
    return;
  }
  if (isPagedMode()) renderPagedChapter(dir);
  else {
    box.classList.remove("dual-cols");
    box.innerHTML = "";
    ch.content.split(/\n+/).filter(p => p.trim()).forEach(p => {
      const el = document.createElement("p");
      el.appendChild(highlightFragment(p.trim(), activeHighlight));
      box.appendChild(el);
    });
    document.getElementById("chapter-kicker").textContent = chapterKickerText();
  }
  finalizeChapterRender();
}

function finalizeChapterRender() {
  updateNavState();
  // 已读章节记录
  const read = getReadChapters(currentBook.id);
  if (!read.includes(currentChapter)) { read.push(currentChapter); setJSON("read-chapters-" + currentBook.id, read); }
  // 目录高亮
  document.querySelectorAll(".toc-item").forEach((el, i) => el.classList.toggle("current", i === realTocIndex(currentChapter)));
  // 书签状态
  const hasBm = getBookmarks(currentBook.id).some(b => b.chapterIdx === currentChapter);
  const bmBtn = document.getElementById("btn-toggle-bookmark");
  if (bmBtn) { bmBtn.textContent = hasBm ? "★ 书签" : "☆ 书签"; bmBtn.classList.toggle("active", hasBm); }
  // 更新最近阅读时间
  const index = getShelfIndex();
  const item = index.find(b => b.id === currentBook.id);
  if (item) { item.lastRead = Date.now(); saveShelfIndex(index); }
  if (!isPagedMode()) {
    // 恢复滚动位置
    if (scrollRestorePending) {
      const prog = getProgress(currentBook.id);
      if (prog && prog.chapterIdx === currentChapter) {
        requestAnimationFrame(() => { document.getElementById("content-area").scrollTop = prog.scrollTop || 0; });
      }
      scrollRestorePending = false;
    }
    // 高亮定位
    if (activeHighlight) {
      requestAnimationFrame(() => {
        const mark = document.querySelector("#chapter-text mark");
        if (mark) mark.scrollIntoView({ block: "center" });
      });
    }
  }
  if (isTriptych()) renderTriptychRight();
}

function turnPage(delta) {
  if (!currentBook || !isPagedMode()) return;
  const sheets = Math.max(1, Math.ceil(chapterPages.length / pageCols));
  const nextSheet = Math.floor(currentPage / pageCols) + delta;
  if (nextSheet < 0) {
    if (currentChapter > 0) { currentChapter--; currentPage = Number.MAX_SAFE_INTEGER; renderChapter(-1); }
    return;
  }
  if (nextSheet >= sheets) {
    if (currentChapter < currentBook.chapters.length - 1) { currentChapter++; currentPage = 0; renderChapter(1); }
    return;
  }
  currentPage = nextSheet * pageCols;
  renderChapter(delta);
}

function retryChapter() {
  const ch = currentBook.chapters[currentChapter];
  if (ch && typeof ch.content === "string" && ch.content.startsWith("__ERROR__")) {
    ch.content = undefined; renderChapter();
  }
}

function updateNavState() {
  const total = currentBook.chapters.length;
  const range = document.getElementById("chapter-range");
  range.max = total; range.value = currentChapter + 1;
  range.style.setProperty("--pct", ((currentChapter + 1) / total * 100).toFixed(1) + "%");
  const sheets = isPagedMode() ? Math.max(1, Math.ceil(chapterPages.length / pageCols)) : 0;
  document.getElementById("page-progress").textContent = isPagedMode()
    ? (currentChapter + 1) + " / " + total + " 章 · " + (Math.floor(currentPage / pageCols) + 1) + "/" + sheets + " 页"
    : (currentChapter + 1) + " / " + total + " 章";
  document.getElementById("prev-btn").disabled = currentChapter <= 0;
  document.getElementById("next-btn").disabled = currentChapter >= total - 1;
  if (isPagedMode()) saveProgress(currentBook.id, currentChapter, 0, currentPage);
  else { document.getElementById("content-area").scrollTop = 0; saveProgress(currentBook.id, currentChapter, 0); }
  updateGlobalProgress();
}

function updateGlobalProgress() {
  if (!currentBook) return;
  const area = document.getElementById("content-area");
  const ratio = isPagedMode()
    ? (chapterPages.length ? (currentPage + pageCols) / chapterPages.length : 0)
    : (area.scrollHeight > area.clientHeight ? area.scrollTop / (area.scrollHeight - area.clientHeight) : 0);
  const pct = Math.min(100, ((currentChapter + ratio) / currentBook.chapters.length) * 100);
  document.getElementById("global-progress-bar").style.width = pct.toFixed(1) + "%";
}

function prevChapter() { if (currentChapter > 0) { currentChapter--; currentPage = 0; renderChapter(); } }
function nextChapter() { if (currentBook && currentChapter < currentBook.chapters.length - 1) { currentChapter++; currentPage = 0; renderChapter(); } }
function gotoChapter(idx) {
  if (!currentBook || idx < 0 || idx >= currentBook.chapters.length) return;
  currentChapter = idx; currentPage = 0; renderChapter();
  if (window.innerWidth <= 900 && !isTriptych()) document.getElementById("toc-sidebar").classList.add("hidden");
}
function onScrubber(val) { gotoChapter(parseInt(val, 10) - 1); }

/* 阅读区域交互：滚动进度 / 滚轮翻页 / 左中右点击区 / 触屏滑动 */
const contentArea = document.getElementById("content-area");
let lastWheelTurn = 0;
contentArea.addEventListener("scroll", () => {
  if (!currentBook || isPagedMode()) return;
  saveProgress(currentBook.id, currentChapter, Math.round(contentArea.scrollTop));
  updateGlobalProgress();
}, { passive: true });
contentArea.addEventListener("wheel", e => {
  if (isPagedMode()) {
    if (autoScrollOn) stopAutoScroll();
    if (Math.abs(e.deltaY) < 8) return;
    const now = Date.now();
    if (now - lastWheelTurn < 260) return;
    lastWheelTurn = now;
    turnPage(e.deltaY > 0 ? 1 : -1);
  } else if (autoScrollOn) toggleAutoScroll();
}, { passive: true });

let tapStart = null;
contentArea.addEventListener("pointerdown", e => {
  if (!currentBook || !isPagedMode()) return;
  tapStart = { x: e.clientX, y: e.clientY, t: Date.now(), type: e.pointerType };
});
contentArea.addEventListener("pointerup", e => {
  if (!tapStart || !currentBook || !isPagedMode()) return;
  const start = tapStart; tapStart = null;
  const dx = e.clientX - start.x, dy = e.clientY - start.y;
  if (start.type !== "mouse" && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.2) {
    turnPage(dx < 0 ? 1 : -1); return;
  }
  if (Math.abs(dx) > 8 || Math.abs(dy) > 8 || Date.now() - start.t > 500) return;
  if (window.getSelection && String(window.getSelection()).trim()) return;
  if (!settings.tapZones) return;
  const rect = contentArea.getBoundingClientRect();
  const ratio = (e.clientX - rect.left) / rect.width;
  if (ratio < 1 / 3) turnPage(-1);
  else if (ratio > 2 / 3) turnPage(1);
  else toggleImmersive();
});

function toggleImmersive() {
  immersiveOn = !immersiveOn;
  document.getElementById("reader-page").classList.toggle("immersive", immersiveOn);
  if (immersiveOn) closeSettings();
  reflowPaged();
}

let resizeTimer = null;
window.addEventListener("resize", () => {
  if (!currentBook || !isPagedMode()) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(reflowPaged, 160);
});
function reflowPaged() {
  if (!currentBook || !isPagedMode()) return;
  const anchor = chapterPages[currentPage] && chapterPages[currentPage][0] ? chapterPages[currentPage][0].text : "";
  pageCache.clear();
  renderChapter(0);
  const idx = chapterPages.findIndex(p => p.some(s => s.text === anchor));
  if (idx >= 0 && idx !== currentPage) { currentPage = idx; renderChapter(0); }
}

/* ---------- 目录 ---------- */
function toggleToc() {
  const sidebar = document.getElementById("toc-sidebar");
  sidebar.classList.toggle("hidden");
  if (!sidebar.classList.contains("hidden")) renderToc();
}
function realTocIndex(i) { return tocMap[i] !== undefined ? tocMap[i] : i; }
function renderToc() {
  if (!currentBook) return;
  const kw = (document.getElementById("toc-search-input").value || "").trim().toLowerCase();
  const listEl = document.getElementById("toc-list");
  listEl.innerHTML = "";
  tocMap = [];
  currentBook.chapters.forEach((ch, i) => {
    if (kw && !ch.title.toLowerCase().includes(kw)) return;
    tocMap.push(i);
    const el = document.createElement("div");
    el.className = "toc-item" + (i === currentChapter ? " current" : "");
    el.textContent = ch.title;
    el.onclick = () => gotoChapter(i);
    listEl.appendChild(el);
  });
  document.getElementById("toc-count").textContent = tocMap.length + " / " + currentBook.chapters.length;
  if (!tocMap.length) listEl.innerHTML = '<div class="modal-hint" style="text-align:center;">未找到匹配章节</div>';
}

/* ---------- 书签 ---------- */
function jumpToBookmark(bm) {
  currentChapter = bm.chapterIdx;
  currentPage = bm.pageIdx || 0;
  renderChapter();
  if (!isPagedMode() && bm.scrollTop) {
    requestAnimationFrame(() => { document.getElementById("content-area").scrollTop = bm.scrollTop; });
  }
}
function toggleBookmark() {
  if (!currentBook) return;
  const list = getBookmarks(currentBook.id);
  const idx = list.findIndex(b => b.chapterIdx === currentChapter);
  if (idx >= 0) {
    list.splice(idx, 1);
    showToast("已移除本章书签");
  } else {
    const ch = currentBook.chapters[currentChapter];
    const firstP = (ch.content || "").split(/\n+/).find(p => p.trim()) || ch.title;
    list.push({ chapterIdx: currentChapter, scrollTop: isPagedMode() ? 0 : document.getElementById("content-area").scrollTop,
      pageIdx: isPagedMode() ? currentPage : undefined, excerpt: firstP.slice(0, 70), time: Date.now() });
    list.sort((a, b) => a.chapterIdx - b.chapterIdx);
    showToast("已添加书签：" + ch.title);
  }
  saveBookmarks(currentBook.id, list);
  renderChapter();
  updateDashboard();
}
function openBookmarkModal() {
  if (!currentBook) return;
  closeAllModals();
  const list = getBookmarks(currentBook.id);
  const box = document.getElementById("bookmark-list");
  box.innerHTML = "";
  if (!list.length) { box.innerHTML = '<div class="modal-hint" style="text-align:center;padding:30px 0;">暂无书签，阅读时按 B 或点击「☆ 书签」添加</div>'; }
  else list.forEach(bm => {
    const ch = currentBook.chapters[bm.chapterIdx] || { title: "未知章节" };
    const row = document.createElement("div");
    row.className = "bm-row";
    row.innerHTML = '<div class="result-info"><div class="result-name">★ ' + escapeHtml(ch.title) +
      '</div><div class="result-sub">' + escapeHtml(bm.excerpt) + ' · ' + new Date(bm.time).toLocaleString() + '</div></div>' +
      '<button class="mini-btn">跳转</button><button class="mini-btn danger">删除</button>';
    row.querySelectorAll(".mini-btn")[0].onclick = () => { jumpToBookmark(bm); closeModal("bookmark-modal"); };
    row.querySelectorAll(".mini-btn")[1].onclick = () => {
      saveBookmarks(currentBook.id, getBookmarks(currentBook.id).filter(x => x.time !== bm.time));
      openBookmarkModal(); updateDashboard();
    };
    box.appendChild(row);
  });
  document.getElementById("bookmark-modal").classList.add("show");
}

/* ---------- 左中右三栏右栏 ---------- */
function renderTriptychRight() {
  if (!isTriptych() || !currentBook) return;
  const bms = getBookmarks(currentBook.id);
  document.getElementById("tri-bm-count").textContent = bms.length + " 条";
  const box = document.getElementById("tri-bookmarks");
  box.innerHTML = "";
  if (!bms.length) box.innerHTML = '<div class="modal-hint" style="padding:6px 14px;">暂无书签，按 B 或点击「☆ 书签」添加</div>';
  else bms.forEach(bm => {
    const ch = currentBook.chapters[bm.chapterIdx] || { title: "未知章节" };
    const row = document.createElement("div");
    row.className = "tri-bm-row";
    row.innerHTML = '<div class="tri-bm-title">★ ' + escapeHtml(ch.title) + '</div>' +
      '<div class="tri-bm-sub">' + escapeHtml(bm.excerpt || "") + '</div>' +
      '<button class="mini-btn tri-bm-go">跳转</button><button class="mini-btn danger tri-bm-del">删除</button>';
    row.querySelector(".tri-bm-go").addEventListener("click", () => { jumpToBookmark(bm); if (window.innerWidth <= 900) document.getElementById("toc-sidebar").classList.add("hidden"); });
    row.querySelector(".tri-bm-del").addEventListener("click", () => {
      saveBookmarks(currentBook.id, getBookmarks(currentBook.id).filter(x => x.time !== bm.time));
      renderTriptychRight(); updateDashboard();
    });
    box.appendChild(row);
  });
  const stats = getStats();
  const read = getReadChapters(currentBook.id).length;
  const pct = currentBook.chapters.length ? Math.round(((currentChapter + 1) / currentBook.chapters.length) * 100) : 0;
  document.getElementById("tri-info").innerHTML =
    '<div class="tri-info-row"><span>当前章节</span><b>' + (currentChapter + 1) + " / " + currentBook.chapters.length + '</b></div>' +
    '<div class="tri-info-row"><span>已读章节</span><b>' + read + " / " + currentBook.chapters.length + '</b></div>' +
    '<div class="tri-info-row"><span>本书进度</span><b>' + pct + '%</b></div>' +
    '<div class="tri-info-row"><span>累计时长</span><b>' + formatTime(stats.totalSeconds || 0) + '</b></div>' +
    '<div class="tri-info-row"><span>正文排布</span><b>上下滚动 · V 切换</b></div>';
}

/* ---------- 全书检索 ---------- */
function openFindModal() {
  if (!currentBook) return;
  closeAllModals();
  document.getElementById("find-input").value = "";
  document.getElementById("find-results").innerHTML = "";
  document.getElementById("find-modal").classList.add("show");
  document.getElementById("find-input").focus();
}
function doBookSearch() {
  const kw = document.getElementById("find-input").value.trim();
  const box = document.getElementById("find-results");
  if (!kw || !currentBook) { box.innerHTML = '<div class="modal-hint">请输入检索词</div>'; return; }
  const lower = kw.toLowerCase();
  const hits = [];
  currentBook.chapters.forEach((ch, i) => {
    if (hits.length >= 80) return;
    if (ch.title.toLowerCase().includes(lower)) hits.push({ idx: i, text: ch.title, isTitle: true });
    const content = typeof ch.content === "string" && !ch.content.startsWith("__ERROR__") ? ch.content : "";
    const pos = content.toLowerCase().indexOf(lower);
    if (pos !== -1) {
      const start = Math.max(0, pos - 36), end = Math.min(content.length, pos + kw.length + 60);
      hits.push({ idx: i, text: content.slice(start, end).replace(/\n/g, " ") });
    }
  });
  box.innerHTML = "";
  if (!hits.length) { box.innerHTML = '<div class="modal-hint">未找到匹配内容（在线书籍未缓存的章节正文不参与检索）</div>'; return; }
  hits.forEach(h => {
    const row = document.createElement("div");
    row.className = "highlight-row";
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    const ch = currentBook.chapters[h.idx];
    row.innerHTML = '<div class="h-ch">' + escapeHtml(ch.title) + (h.isTitle ? " · 标题命中" : "") + '</div>' +
      '<div class="h-txt">' + escapeHtml(h.text).replace(new RegExp("(" + kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "gi"), "<mark>$1</mark>") + '</div>';
    const jump = () => {
      activeHighlight = kw;
      if (isPagedMode()) {
        currentChapter = h.idx; currentPage = 0; renderChapter();
        const pi = chapterPages.findIndex(p => p.some(s => s.text.toLowerCase().includes(lower)));
        if (pi >= 0) { currentPage = pi; renderChapter(); }
      } else gotoChapter(h.idx);
      closeModal("find-modal");
    };
    row.onclick = jump;
    row.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); jump(); } });
    box.appendChild(row);
  });
  document.getElementById("find-hint").textContent = "共命中 " + hits.length + " 处，点击结果跳转并高亮";
}

/* ---------- 自动阅读（滚动模式自动滚屏 / 翻页模式自动翻页） ---------- */
let autoScrollOn = false, autoRaf = null, lastTick = 0;
function toggleAutoScroll() {
  if (autoScrollOn) { stopAutoScroll(); showToast("自动阅读已暂停"); return; }
  if (!currentBook) return;
  autoScrollOn = true;
  const btn = document.getElementById("auto-btn");
  btn.textContent = "⏸ 暂停"; btn.classList.add("active");
  if (isPagedMode()) {
    const interval = Math.max(600, 3200 - (settings.scrollSpeed || 60) * 20);
    autoPageTimer = setInterval(() => {
      if (!currentBook || !autoScrollOn || document.hidden) return;
      const sheets = Math.max(1, Math.ceil(chapterPages.length / pageCols));
      if (currentChapter >= currentBook.chapters.length - 1 && Math.floor(currentPage / pageCols) >= sheets - 1) {
        stopAutoScroll(); showToast("已读完本书最后一页"); return;
      }
      turnPage(1);
    }, interval);
    return;
  }
  lastTick = performance.now();
  const loop = (now) => {
    if (!autoScrollOn) return;
    const dt = Math.min(100, now - lastTick); lastTick = now;
    const area = document.getElementById("content-area");
    area.scrollTop += settings.scrollSpeed * dt / 1000;
    if (area.scrollTop >= area.scrollHeight - area.clientHeight - 2) {
      if (currentChapter < currentBook.chapters.length - 1) { currentChapter++; currentPage = 0; renderChapter(); }
      else { stopAutoScroll(); showToast("已读完本书最后一章"); return; }
    }
    autoRaf = requestAnimationFrame(loop);
  };
  autoRaf = requestAnimationFrame(loop);
}
function stopAutoScroll() {
  autoScrollOn = false;
  if (autoRaf) cancelAnimationFrame(autoRaf);
  if (autoPageTimer) { clearInterval(autoPageTimer); autoPageTimer = null; }
  const btn = document.getElementById("auto-btn");
  if (btn) { btn.textContent = "▶ 自动"; btn.classList.remove("active"); }
}

/* ---------- 阅读时长统计 ---------- */
setInterval(() => {
  if (!currentBook || document.hidden) return;
  const s = getStats();
  s.totalSeconds = (s.totalSeconds || 0) + 5;
  s.daily = s.daily || {};
  const k = todayKey();
  s.daily[k] = (s.daily[k] || 0) + 5;
  saveStats(s);
}, 5000);

function openStatsModal() {
  const s = getStats();
  const shelf = getShelfIndex();
  let chapters = 0;
  shelf.forEach(b => chapters += getReadChapters(b.id).length);
  const days = Object.entries(s.daily || {}).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 7);
  const max = Math.max(1, ...days.map(d => d[1]));
  const bars = days.length ? days.map(([date, sec]) =>
    '<div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;font-size:12px;">' +
      '<span style="font-family:var(--font-mono);color:var(--text-sub);width:82px;">' + date + '</span>' +
      '<div style="flex:1;height:8px;background:var(--surface);border-radius:5px;overflow:hidden;">' +
        '<div style="height:100%;width:' + (sec / max * 100).toFixed(1) + '%;background:linear-gradient(90deg,var(--accent),var(--accent-2));"></div></div>' +
      '<span style="font-family:var(--font-mono);color:var(--accent);width:60px;text-align:right;">' + Math.round(sec / 60) + ' 分</span></div>'
  ).join("") : '<div class="modal-hint">暂无阅读记录，开始阅读后自动统计</div>';
  document.getElementById("stats-body").innerHTML =
    '<div class="stat-detail-grid">' +
      '<div class="stat-card"><div class="stat-label">TOTAL TIME</div><div class="stat-value">' + formatTime(s.totalSeconds || 0) + '</div></div>' +
      '<div class="stat-card"><div class="stat-label">CHAPTERS</div><div class="stat-value">' + chapters + '<small>章</small></div></div>' +
      '<div class="stat-card"><div class="stat-label">TODAY</div><div class="stat-value">' + Math.round(((s.daily || {})[todayKey()] || 0) / 60) + '<small>分钟</small></div></div>' +
    '</div>' +
    '<div class="hud-label" style="margin-bottom:12px;">RECENT 7 DAYS / 近 7 日阅读</div>' + bars;
  document.getElementById("stats-modal").classList.add("show");
}

/* ---------- 导出 / 缓存管理 / 刷新目录 ---------- */
async function saveTextFile(defaultName, content) {
  if (window.electronAPI && window.electronAPI.saveFile) {
    const r = await window.electronAPI.saveFile(defaultName, content);
    if (r.canceled) return false;
    if (!r.ok) throw new Error(r.error || "保存失败");
    return true;
  }
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = defaultName; a.click();
  URL.revokeObjectURL(a.href);
  return true;
}

async function exportCurrentBook() {
  if (!currentBook) return;
  showToast("正在整理全书内容…");
  const parts = [];
  for (let i = 0; i < currentBook.chapters.length; i++) {
    const ch = currentBook.chapters[i];
    if (ch.content === undefined) await ensureChapterContent(currentBook, i);
    if (typeof ch.content === "string" && ch.content.startsWith("__ERROR__")) {
      parts.push(ch.title + "\n（本章抓取失败：" + ch.content.slice(9) + "）");
    } else {
      parts.push(ch.title + "\n\n" + (ch.content || ""));
    }
  }
  const text = currentBook.title + "\n" + (currentBook.author ? "作者：" + currentBook.author + "\n" : "") + "\n" + parts.join("\n\n");
  try {
    if (await saveTextFile(currentBook.title.replace(/[\\/:*?"<>|]/g, "_") + ".txt", text)) showToast("《" + currentBook.title + "》已导出");
  } catch (e) { showToast("导出失败：" + e.message, true); }
}

function clearOnlineCache() {
  if (!currentBook || currentBook.kind !== "web" || currentBook.bookType !== "chaptered") return;
  if (!confirm("确定清除《" + currentBook.title + "》已缓存的章节正文吗？下次阅读需重新联网获取。")) return;
  currentBook.chapters.forEach(ch => { delete ch.content; });
  dbPut(currentBook).then(() => { renderChapter(); showToast("章节缓存已清除"); });
}

async function refreshWebToc() {
  if (!currentBook || currentBook.kind !== "web" || currentBook.bookType !== "chaptered") return;
  const source = getSourceById(currentBook.sourceId);
  if (!source) { showToast("书源已不存在", true); return; }
  showToast("正在刷新目录…");
  try {
    const old = currentBook.chapters;
    const toc = await runToc(source, currentBook.bookUrl);
    if (!toc || !toc.length) throw new Error("目录为空");
    const cacheByUrl = {};
    old.forEach(c => { if (c.content !== undefined) cacheByUrl[c.url] = c.content; });
    currentBook.chapters = toc.map(t => ({ title: t.title, url: t.url, content: cacheByUrl[t.url] }));
    await dbPut(currentBook);
    currentChapter = Math.min(currentChapter, currentBook.chapters.length - 1);
    renderChapter(); renderToc();
    const index = getShelfIndex();
    const item = index.find(b => b.id === currentBook.id);
    if (item) { item.chapterCount = currentBook.chapters.length; saveShelfIndex(index); }
    showToast("目录已刷新，共 " + currentBook.chapters.length + " 章");
  } catch (e) { showToast("刷新失败：" + e.message, true); }
}

/* ---------- 在线搜书 ---------- */
function openSearchModal() { closeAllModals(); document.getElementById("search-modal").classList.add("show"); document.getElementById("online-search-input").focus(); }
let lastSearchResults = [];

async function doOnlineSearch() {
  const kw = document.getElementById("online-search-input").value.trim();
  const resultsBox = document.getElementById("search-results");
  const hint = document.getElementById("search-hint");
  if (!kw) { showToast("请输入搜索关键词"); return; }
  const sources = getAllSources().filter(s => s.enabled);
  if (!sources.length) { hint.textContent = "没有已启用的书源，请先到「书源管理」启用或导入书源"; hint.classList.add("err"); return; }
  hint.textContent = "正在扫描 " + sources.length + " 个书源…"; hint.classList.remove("err");
  resultsBox.innerHTML = '<div class="modal-hint">◈ 数据链路建立中…</div>';
  lastSearchResults = [];
  const settled = await Promise.all(sources.map(async source => {
    try { return { source, items: (await runSearch(source, kw)) || [] }; }
    catch (e) { return { source, items: [], error: (e && e.message || "搜索失败") }; }
  }));
  let html = "";
  const shelfKeys = getShelfIndex().map(b => b.webKey || b.id);
  settled.forEach(({ source, items, error }) => {
    if (error) html += '<div class="modal-hint err">✕ 「' + escapeHtml(source.name) + '」：' + escapeHtml(error) + '</div>';
    items.slice(0, 20).forEach(item => {
      const key = source.id + "|" + item.url;
      lastSearchResults.push({ key, sourceId: source.id, sourceName: source.name, type: source.type, item });
      const already = shelfKeys.includes(key);
      html += '<div class="result-row"><div class="result-info">' +
        '<div class="result-name">' + escapeHtml(item.name) + '</div>' +
        '<div class="result-sub">' + escapeHtml(item.author || "佚名") + ' · ' + escapeHtml(source.name) +
        (source.type === "whole" ? " · 整本下载" : " · 章节流式") + '</div></div>' +
        '<button class="add-btn' + (already ? " added" : "") + '" data-key="' + escapeHtml(key) + '"' +
        (already ? " disabled" : "") + '>' + (already ? "已在书架" : "＋ 加入书架") + '</button></div>';
    });
  });
  if (!html) html = '<div class="modal-hint">未找到相关书籍，可尝试繁体、简体或英文书名</div>';
  resultsBox.innerHTML = html;
  hint.textContent = "搜索完成 · 共找到 " + lastSearchResults.length + " 条结果";
  resultsBox.querySelectorAll(".add-btn").forEach(btn => { btn.onclick = () => addWebBook(btn.getAttribute("data-key"), btn); });
}

async function addWebBook(key, btn) {
  const rec = lastSearchResults.find(r => r.key === key);
  if (!rec) return;
  if (!db) { showToast("本地数据库未就绪，请重启应用", true); return; }
  const source = getSourceById(rec.sourceId);
  if (!source) { showToast("书源不存在", true); return; }
  btn.disabled = true; btn.textContent = "同步中…";
  const id = "wb_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
  const book = {
    id, kind: "web", sourceId: source.id, bookType: source.type,
    title: rec.item.name, author: rec.item.author || "",
    bookUrl: rec.item.url, extra: rec.item.extra || null, chapters: [], addTime: Date.now()
  };
  try {
    if (source.type === "whole") {
      btn.textContent = "下载正文…";
      book.chapters = parseChapters(await runDownload(source, rec.item));
    } else {
      btn.textContent = "获取目录…";
      const toc = await runToc(source, rec.item.url);
      if (!toc || !toc.length) throw new Error("未获取到任何章节");
      book.chapters = toc.map(t => ({ title: t.title, url: t.url }));
    }
    await dbPut(book);
    const index = getShelfIndex();
    index.push({ id, title: book.title, author: book.author, kind: "web", webKey: key,
      sourceName: source.name, chapterCount: book.chapters.length, addTime: Date.now() });
    saveShelfIndex(index);
    refreshShelf();
    btn.textContent = "✓ 已加入"; btn.classList.add("added");
    showToast("《" + book.title + "》已加入书架，共 " + book.chapters.length + " 章");
  } catch (e) {
    showToast("添加失败：" + (e && e.message || "未知错误"), true);
    btn.disabled = false; btn.textContent = "＋ 加入书架";
  }
}

/* ---------- 书源管理（文件 / 订阅 / 剪贴板 / 粘贴 / 可视化新建） ---------- */
let pendingImport = null;
let editingSourceId = null;
let pendingSubscriptionUrl = null;

function showPanel(id) {
  ["subscription-area", "import-area", "source-editor"].forEach(p => {
    const el = document.getElementById(p);
    if (el) el.style.display = (p === id) ? "block" : "none";
  });
}
function togglePanel(id) {
  const el = document.getElementById(id);
  if (!el) return;
  const willOpen = el.style.display === "none";
  showPanel(willOpen ? id : null);
  if (willOpen && id === "source-editor" && !editingSourceId) resetSourceEditor();
}
function openSourceModal() {
  closeAllModals();
  showPanel(null);
  const pv = document.getElementById("import-preview");
  if (pv) pv.style.display = "none";
  pendingImport = null;
  renderSubscriptionList();
  renderSourceList();
  document.getElementById("source-modal").classList.add("show");
}
function renderSourceList() {
  const box = document.getElementById("source-list");
  const q = ($("source-filter") ? $("source-filter").value : "").trim().toLowerCase();
  let sources = getAllSources();
  if (q) sources = sources.filter(s =>
    String(s.name || "").toLowerCase().includes(q) ||
    String(s.homeUrl || "").toLowerCase().includes(q));
  if (!sources.length) {
    box.innerHTML = '<div class="modal-hint">' + (q ? "没有匹配的书源" : "暂无书源") + '</div>';
    return;
  }
  box.innerHTML = sources.map(s => {
    const fmt = s.builtin ? "内置" : (s.format === "legado" ? "Legado" : "原生");
    const cls = s.builtin ? "src-badge" : (s.format === "legado" ? "src-badge legado" : "src-badge native");
    return '<div class="src-row"><div style="flex:1;min-width:0;">' +
      '<span class="src-name">' + escapeHtml(s.name) + '</span> ' +
      '<span class="' + cls + '">' + fmt + '</span>' +
      '<div class="src-type">' + (s.type === "whole" ? "整本下载" : "章节式在线阅读") +
      (s.homeUrl ? " · " + escapeHtml(s.homeUrl) : "") + '</div></div>' +
      '<button class="mini-btn" data-src-test="' + escapeHtml(s.id) + '">测试</button>' +
      (s.format === "legado" && s.raw ? '<button class="mini-btn" data-src-edit="' + escapeHtml(s.id) + '">编辑</button>' : '') +
      '<label class="switch"><input type="checkbox" data-src-toggle="' + escapeHtml(s.id) + '"' + (s.enabled ? " checked" : "") + '><span class="slider"></span></label>' +
      (s.builtin ? '' : '<button class="mini-btn danger" data-src-del="' + escapeHtml(s.id) + '">删除</button>') +
    '</div>';
  }).join("");
  box.querySelectorAll("[data-src-toggle]").forEach(el => el.addEventListener("change", () => toggleSource(el.getAttribute("data-src-toggle"), el.checked)));
  box.querySelectorAll("[data-src-del]").forEach(el => el.addEventListener("click", () => deleteSource(el.getAttribute("data-src-del"))));
  box.querySelectorAll("[data-src-test]").forEach(el => el.addEventListener("click", () => testSource(el.getAttribute("data-src-test"))));
  box.querySelectorAll("[data-src-edit]").forEach(el => el.addEventListener("click", () => openSourceEditor(el.getAttribute("data-src-edit"))));
}
function renderSubscriptionList() {
  const box = document.getElementById("subscription-list");
  if (!box) return;
  const subs = getSubscriptions();
  if (!subs.length) { box.innerHTML = '<div class="modal-hint">尚未添加订阅链接。添加后可一键导入并定期刷新书源。</div>'; return; }
  box.innerHTML = subs.map((sub, i) =>
    '<div class="sub-item"><div class="sub-info">' +
      '<div class="sub-url" title="' + escapeHtml(sub.url) + '">' + escapeHtml(sub.url) + '</div>' +
      '<div class="sub-meta">' + (sub.count || 0) + ' 个书源 · 更新于 ' +
        (sub.lastUpdate ? new Date(sub.lastUpdate).toLocaleString("zh-CN") : "未导入") + '</div></div>' +
      '<button class="mini-btn" data-sub-refresh="' + i + '">刷新</button>' +
      '<button class="mini-btn danger" data-sub-del="' + i + '">删除</button></div>'
  ).join("");
  box.querySelectorAll("[data-sub-refresh]").forEach(el => el.addEventListener("click", () => refreshSubscription(Number(el.getAttribute("data-sub-refresh")))));
  box.querySelectorAll("[data-sub-del]").forEach(el => el.addEventListener("click", () => {
    const list = getSubscriptions();
    const removed = list.splice(Number(el.getAttribute("data-sub-del")), 1)[0];
    saveSubscriptions(list); renderSubscriptionList();
    showToast("已移除订阅：" + (removed && removed.url || ""));
  }));
}
function showImportPreview(text, label, subscriptionUrl) {
  let rows;
  try { rows = inspectSources(text); }
  catch (e) { showToast(e.message, true); return; }
  const okCount = rows.filter(r => !r.error).length;
  const badCount = rows.length - okCount;
  const body = document.getElementById("import-confirm-body");
  body.innerHTML =
    '<div class="modal-hint">来源：<b>' + escapeHtml(label || "手动导入") + '</b> · 共识别 <b>' + rows.length +
    '</b> 个书源，可导入 <b>' + okCount + '</b> 个' + (badCount ? '，<span style="color:var(--danger)">跳过 ' + badCount + ' 个无效条目</span>' : '') + '</div>' +
    '<div class="modal-hint" style="color:var(--text-sub)">⚠ 自定义书源规则将以 JavaScript 执行，请确认来源可信后再导入。</div>' +
    '<div class="preview-list">' + rows.map(r =>
      '<div class="preview-row ' + (r.error ? "bad" : "ok") + '">' +
        '<span class="preview-state">' + (r.error ? "✕" : "✓") + '</span>' +
        '<span class="preview-name">' + escapeHtml(r.name) + '</span>' +
        '<span class="src-badge">' + escapeHtml(r.format) + '</span>' +
        '<span class="preview-type">' + (r.type === "whole" ? "整本" : "章节式") + '</span>' +
        (r.error ? '<span class="preview-err">' + escapeHtml(r.error) + '</span>' : '') +
      '</div>').join("") + '</div>';
  pendingImport = { text, label, subscriptionUrl };
  document.getElementById("import-confirm-modal").classList.add("show");
}
function doConfirmImport() {
  if (!pendingImport) { closeModal("import-confirm-modal"); return; }
  try {
    const res = importSources(pendingImport.text);
    if (pendingImport.subscriptionUrl) {
      const list = getSubscriptions();
      const sub = list.find(s => s.url === pendingImport.subscriptionUrl);
      if (sub) { sub.count = res.count; sub.lastUpdate = Date.now(); saveSubscriptions(list); }
    }
    renderSourceList(); renderSubscriptionList();
    let msg = "成功导入 " + res.count + " 个书源";
    if (res.skipped) msg += "，跳过 " + res.skipped + " 个无效条目";
    if (!res.count) showToast("未导入任何书源：" + (res.errors[0] || "无有效条目"), true);
    else showToast(msg);
    const paste = $("source-paste");
    if (paste && pendingImport.label === "粘贴 JSON") paste.value = "";
  } catch (e) { showToast("导入失败：" + e.message, true); }
  pendingImport = null;
  closeModal("import-confirm-modal");
}
function parseSubscriptionUrls(raw) {
  return String(raw || "").split(/[\s,;]+/).map(s => s.trim())
    .filter(s => /^https?:\/\//i.test(s));
}
async function addSubscriptions() {
  const input = $("subscription-url");
  const urls = parseSubscriptionUrls(input.value);
  if (!urls.length) { showToast("请输入有效的 http(s) 订阅链接", true); return; }
  const subs = getSubscriptions();
  for (const url of urls) {
    try {
      const text = await fetchSubscriptionText(url);
      parseSourcePayload(text);
      let sub = subs.find(s => s.url === url);
      if (!sub) { sub = { url }; subs.push(sub); }
      saveSubscriptions(subs);
      renderSubscriptionList();
      showImportPreview(text, "订阅 " + url, url);
      input.value = "";
      return;
    } catch (e) { showToast("订阅「" + url + "」读取失败：" + e.message, true); }
  }
}
async function refreshSubscription(index) {
  const subs = getSubscriptions();
  const sub = subs[index];
  if (!sub) return;
  showToast("正在刷新订阅…");
  try {
    const text = await fetchSubscriptionText(sub.url);
    parseSourcePayload(text);
    showImportPreview(text, "订阅 " + sub.url, sub.url);
  } catch (e) { showToast("刷新失败：" + e.message, true); }
}
function handleImportText(text, label) {
  const t = String(text || "").trim();
  if (!t) { showToast("内容为空，请先选择文件或粘贴内容"); return; }
  const urls = parseSubscriptionUrls(t);
  if (urls.length && urls.join("\n") === t.replace(/\r/g, "")) {
    const input = $("subscription-url");
    if (input) input.value = urls.join("\n");
    showPanel("subscription-area");
    addSubscriptions();
    return;
  }
  showImportPreview(t, label);
}
async function importClipboard() {
  if (!window.electronAPI || !window.electronAPI.readClipboard) {
    showToast("当前为浏览器模式，请改用「粘贴 JSON」导入", true);
    showPanel("import-area");
    return;
  }
  try {
    const res = await window.electronAPI.readClipboard();
    if (!res || !res.ok) throw new Error((res && res.error) || "读取剪贴板失败");
    handleImportText(res.text, "剪贴板");
  } catch (e) { showToast("读取剪贴板失败：" + e.message, true); }
}
function previewPaste() {
  const text = $("source-paste").value.trim();
  if (!text) { showToast("请先粘贴书源 JSON 或订阅链接"); return; }
  handleImportText(text, "粘贴 JSON");
}
function savePastedSource() { previewPaste(); }
function resetSourceEditor() {
  editingSourceId = null;
  $("source-editor-title").textContent = "新建书源（基于 Legado 规则）";
  ["ed-name", "ed-home", "ed-search-url", "ed-search-rule", "ed-toc-rule", "ed-content-rule", "ed-download-rule"]
    .forEach(id => { $(id).value = ""; });
  $("ed-type").value = "chaptered";
}
function openSourceEditor(id) {
  const src = getSourceById(id);
  if (!src || !src.raw) { showToast("该书源不支持可视化编辑", true); return; }
  const raw = src.raw;
  editingSourceId = id;
  $("source-editor-title").textContent = "编辑书源：" + (raw.bookSourceName || src.name);
  $("ed-name").value = raw.bookSourceName || src.name || "";
  $("ed-type").value = legadoType(raw);
  $("ed-home").value = raw.bookSourceUrl || "";
  $("ed-search-url").value = raw.searchUrl || "";
  $("ed-search-rule").value = (raw.ruleSearch && (raw.ruleSearch.bookList || raw.ruleSearch.searchList)) || "";
  $("ed-toc-rule").value = (raw.ruleToc && raw.ruleToc.chapterList) || "";
  $("ed-content-rule").value = (raw.ruleContent && (typeof raw.ruleContent === "string" ? raw.ruleContent : raw.ruleContent.content)) || "";
  $("ed-download-rule").value = raw.downloadUrl || "";
  showPanel("source-editor");
}
function saveSourceEditor() {
  const name = $("ed-name").value.trim();
  const type = $("ed-type").value;
  const searchUrl = $("ed-search-url").value.trim();
  const searchRule = $("ed-search-rule").value.trim();
  const tocRule = $("ed-toc-rule").value.trim();
  const contentRule = $("ed-content-rule").value.trim();
  const downloadRule = $("ed-download-rule").value.trim();
  if (!name || !searchUrl || !searchRule || !contentRule || (type === "chaptered" && !tocRule)) {
    showToast("请填写书源名称、搜索地址、搜索列表规则、" + (type === "chaptered" ? "目录列表规则、" : "") + "正文规则", true);
    return;
  }
  const raw = {
    bookSourceName: name,
    bookSourceUrl: $("ed-home").value.trim() || searchUrl,
    bookSourceType: type === "whole" ? 1 : 0,
    searchUrl,
    ruleSearch: { bookList: searchRule, name: "@text", bookUrl: "@href" }
  };
  if (type === "chaptered") raw.ruleToc = { chapterList: tocRule, chapterName: "@text", chapterUrl: "@href" };
  raw.ruleContent = { content: contentRule };
  if (downloadRule) raw.downloadUrl = downloadRule;
  try {
    const json = JSON.stringify(raw);
    const err = inspectSources(json)[0].error;
    if (err) { showToast("书源校验失败：" + err, true); return; }
    const list = getCustomSources().filter(s => s.id !== editingSourceId);
    const existIdx = list.findIndex(s => s.name === name);
    const record = normalizeImportedSource(raw, existIdx);
    if (existIdx >= 0) list[existIdx] = record; else list.push(record);
    saveCustomSources(list);
    renderSourceList();
    showToast((editingSourceId ? "已更新书源：" : "已新建书源：") + name);
    resetSourceEditor();
    showPanel(null);
  } catch (e) { showToast("保存失败：" + e.message, true); }
}
async function testAllSources() {
  const sources = getAllSources().filter(s => s.enabled);
  if (!sources.length) { showToast("没有已启用的书源", true); return; }
  const pv = document.getElementById("import-preview");
  pv.style.display = "block";
  pv.innerHTML = '<div class="modal-hint">正在并发测试 ' + sources.length + ' 个已启用书源…</div>';
  const results = await Promise.all(sources.map(async s => {
    try {
      const items = await runSearch(s, "西游记");
      return { name: s.name, ok: true, msg: "返回 " + (items ? items.length : 0) + " 条结果" };
    } catch (e) { return { name: s.name, ok: false, msg: (e && e.message) || "网络不可达" }; }
  }));
  const okN = results.filter(r => r.ok).length;
  pv.innerHTML = '<div class="modal-hint">测试完成：<b>' + okN + ' / ' + results.length + '</b> 个书源可用</div>' +
    results.map(r => '<div class="preview-row ' + (r.ok ? "ok" : "bad") + '">' +
      '<span class="preview-state">' + (r.ok ? "✓" : "✕") + '</span>' +
      '<span class="preview-name">' + escapeHtml(r.name) + '</span>' +
      '<span class="preview-err">' + escapeHtml(r.msg) + '</span></div>').join("");
  showToast("书源测试完成：" + okN + " / " + results.length + " 可用");
}
async function testSource(id) {
  const src = getSourceById(id);
  if (!src) return;
  showToast("正在测试「" + src.name + "」…");
  try {
    const items = await runSearch(src, "西游记");
    showToast("测试成功：《西游记》返回 " + (items ? items.length : 0) + " 条结果");
  } catch (e) { showToast("测试失败：" + (e && e.message || "网络不可达"), true); }
}
function toggleSource(id, enabled) {
  const src = getSourceById(id); if (!src) return;
  if (src.builtin) {
    const disabled = getDisabledBuiltins().filter(x => x !== id);
    if (!enabled) disabled.push(id);
    saveDisabledBuiltins(disabled);
  } else {
    const list = getCustomSources(); const item = list.find(s => s.id === id);
    if (item) { item.enabled = enabled; saveCustomSources(list); }
  }
  showToast("书源「" + src.name + "」已" + (enabled ? "启用" : "停用"));
}
function deleteSource(id) {
  const src = getCustomSources().find(s => s.id === id); if (!src) return;
  if (!confirm("确定删除书源「" + src.name + "」吗？")) return;
  saveCustomSources(getCustomSources().filter(s => s.id !== id));
  renderSourceList(); showToast("书源已删除");
}
document.getElementById("source-file-input").addEventListener("change", async (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = "";
  if (!files.length) return;
  for (const file of files) {
    try { handleImportText(await file.text(), "文件 " + file.name); }
    catch (err) { showToast("读取「" + file.name + "」失败：" + err.message, true); }
  }
});

/* ---------- 备份与恢复 ---------- */
function openBackupModal() { closeAllModals(); document.getElementById("backup-modal").classList.add("show"); }
function buildBackup() {
  const shelf = getShelfIndex();
  const data = { version: 2, exportedAt: new Date().toISOString(), shelf, settings, stats: getStats(), customSources: getCustomSources(), disabledBuiltins: getDisabledBuiltins() };
  shelf.forEach(b => {
    data["progress-" + b.id] = getProgress(b.id);
    data["bookmarks-" + b.id] = getBookmarks(b.id);
    data["read-chapters-" + b.id] = getReadChapters(b.id);
  });
  return data;
}
async function exportBackup() {
  try {
    if (await saveTextFile("novel-reader-backup-" + todayKey() + ".json", JSON.stringify(buildBackup(), null, 2))) showToast("备份已导出");
  } catch (e) { showToast("导出失败：" + e.message, true); }
}
function applyBackup(data) {
  if (!data || !Array.isArray(data.shelf)) throw new Error("备份格式不正确");
  if (!confirm("恢复备份将覆盖当前书架索引、进度、书签与设置，确定继续吗？")) return;
  // 清理旧键
  Object.keys(localStorage).filter(k => k.startsWith("progress-") || k.startsWith("bookmarks-") || k.startsWith("read-chapters-"))
    .forEach(k => localStorage.removeItem(k));
  saveShelfIndex(data.shelf);
  Object.entries(data).forEach(([k, v]) => {
    if (k.startsWith("progress-") || k.startsWith("bookmarks-") || k.startsWith("read-chapters-")) setJSON(k, v);
  });
  if (data.stats) saveStats(data.stats);
  if (data.settings) Object.assign(settings, data.settings);
  if (Array.isArray(data.customSources)) saveCustomSources(data.customSources);
  if (Array.isArray(data.disabledBuiltins)) saveDisabledBuiltins(data.disabledBuiltins);
  applySettings(); refreshShelf();
  showToast("备份已恢复，共 " + data.shelf.length + " 本书（正文需另行导入）");
}
function restoreFromPaste() {
  const text = document.getElementById("backup-paste").value.trim();
  if (!text) { showToast("请先粘贴备份 JSON"); return; }
  try { applyBackup(JSON.parse(text)); }
  catch (e) { showToast("恢复失败：" + e.message, true); }
}
document.getElementById("backup-file-input").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (file) { try { applyBackup(JSON.parse(await file.text())); } catch (err) { showToast("恢复失败：" + err.message, true); } }
  e.target.value = "";
});

/* ---------- 显示设置 ---------- */
function toggleSettings() {
  const panel = document.getElementById("settings-panel");
  panel.classList.toggle("show"); syncSettingsUI();
}
function closeSettings() { document.getElementById("settings-panel").classList.remove("show"); }
const MODE_LABELS = { scroll: "▤ 滚动", "page-x": "⇄ 翻页", dual: "▥ 双页", triptych: "▦ 三栏" };
const MODE_NAMES = { scroll: "上下滚动", "page-x": "左右翻页", dual: "双页并排", triptych: "左中右三栏" };
function syncSettingsUI() {
  document.getElementById("font-size-value").textContent = settings.fontSize + "px";
  document.getElementById("line-height-value").textContent = settings.lineHeight.toFixed(1);
  document.getElementById("font-family-select").value = settings.fontFamily || "body";
  document.getElementById("page-width-select").value = String(settings.pageWidth || 720);
  document.getElementById("scroll-speed").value = settings.scrollSpeed || 60;
  document.getElementById("scroll-speed-value").textContent = settings.scrollSpeed || 60;
  document.getElementById("read-mode-select").value = settings.readMode;
  document.getElementById("page-anim-select").value = settings.pageAnim;
  document.getElementById("tap-zones-toggle").checked = settings.tapZones;
  document.getElementById("btn-cycle-mode").textContent = MODE_LABELS[settings.readMode] || MODE_LABELS.scroll;
  document.getElementById("btn-cycle-mode").title = "切换阅读方式 (V) · 当前：" + (MODE_NAMES[settings.readMode] || "上下滚动");
  document.querySelectorAll(".theme-dot").forEach(d => d.classList.toggle("active", d.getAttribute("data-theme-pick") === settings.theme));
}
function resolveTheme() {
  if (settings.theme === "auto") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "classic-dark" : "classic-white";
  }
  return settings.theme || "classic-white";
}
function applySettings() {
  document.documentElement.setAttribute("data-theme", resolveTheme());
  const content = document.getElementById("chapter-content");
  content.style.fontSize = settings.fontSize + "px";
  document.getElementById("chapter-text").style.lineHeight = settings.lineHeight;
  const fontMap = {
    body: '"Microsoft YaHei","PingFang SC",system-ui,sans-serif',
    serif: '"SimSun","Songti SC",Georgia,serif',
    kai: '"KaiTi","STKaiti",serif'
  };
  content.style.setProperty("--read-font", fontMap[settings.fontFamily] || fontMap.body);
  content.style.maxWidth = (settings.pageWidth || 720) + "px";
  if (currentBook) document.getElementById("chapter-kicker").textContent = chapterKickerText();
  saveSettings();
}
function setReadMode(mode) {
  if (!READ_MODES.includes(mode)) return;
  const wasPaged = isPagedMode(), wasTri = isTriptych();
  const anchor = (currentBook && wasPaged && chapterPages[currentPage] && chapterPages[currentPage][0])
    ? chapterPages[currentPage][0].text : "";
  settings.readMode = mode;
  const toc = document.getElementById("toc-sidebar"), tri = document.getElementById("triptych-right");
  if (isTriptych()) {
    tocWasVisible = !toc.classList.contains("hidden");
    toc.classList.remove("hidden");
    tri.classList.remove("hidden");
    renderToc();
  } else {
    tri.classList.add("hidden");
    if (wasTri) toc.classList.toggle("hidden", !tocWasVisible);
  }
  if (isPagedMode() && !wasPaged) currentPage = 0;
  pageCache.clear();
  applySettings();
  if (currentBook) {
    renderChapter();
    if (isPagedMode() && anchor) {
      const idx = chapterPages.findIndex(p => p.some(s => s.text === anchor));
      if (idx >= 0 && idx !== currentPage) { currentPage = idx; renderChapter(); }
    }
  }
  renderTriptychRight();
  syncSettingsUI();
}
function cycleReadMode() {
  const next = READ_MODES[(READ_MODES.indexOf(settings.readMode) + 1) % READ_MODES.length];
  setReadMode(next);
  showToast("阅读方式：" + MODE_NAMES[next]);
}
function setPageAnim(v) { settings.pageAnim = v; applySettings(); syncSettingsUI(); }
function setTapZones(on) { settings.tapZones = !!on; applySettings(); syncSettingsUI(); }
function adjustFont(d) { settings.fontSize = Math.min(32, Math.max(12, settings.fontSize + d)); applySettings(); reflowPaged(); syncSettingsUI(); }
function adjustLineHeight(d) { settings.lineHeight = Math.round(Math.min(2.6, Math.max(1.4, settings.lineHeight + d)) * 10) / 10; applySettings(); reflowPaged(); syncSettingsUI(); }
function setFontFamily(v) { settings.fontFamily = v; applySettings(); reflowPaged(); syncSettingsUI(); }
function setPageWidth(v) { settings.pageWidth = parseInt(v, 10); applySettings(); reflowPaged(); syncSettingsUI(); }
function setScrollSpeed(v) { settings.scrollSpeed = parseInt(v, 10); document.getElementById("scroll-speed-value").textContent = v; saveSettings(); }

/* ---------- 快捷键面板 ---------- */
const HOTKEYS = [
  ["V", "循环切换阅读方式"], ["← / →", "翻页（翻页模式）/ 换章"],
  ["Space", "下一页（翻页）/ 自动滚屏"], ["M", "左中右点击区 开/关"],
  ["PageUp / PageDown", "上一章 / 下一章"], ["T", "目录抽屉"],
  ["F", "全书检索"], ["B", "添加/移除书签"],
  ["S", "阅读设置"], ["Esc", "关闭弹窗 / 退出沉浸"],
  ["滚轮 / 左右滑动", "翻页（翻页模式）"], ["点击左 / 中 / 右", "上页 / 菜单 / 下页"]
];
function openShortcutsModal() {
  document.getElementById("kbd-grid").innerHTML = HOTKEYS.map(([k, v]) =>
    '<div class="kbd-row"><span>' + v + '</span><kbd>' + k + '</kbd></div>').join("");
  document.getElementById("shortcuts-modal").classList.add("show");
}

/* ---------- 弹窗焦点管理（WCAG 2.2 2.4.3 / 2.1.2） ---------- */
let lastFocusBeforeModal = null;
const FOCUSABLE = 'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
document.querySelectorAll(".modal-mask").forEach(mask => {
  new MutationObserver(() => {
    if (mask.classList.contains("show")) {
      lastFocusBeforeModal = document.activeElement;
      const first = mask.querySelector(FOCUSABLE);
      if (first) requestAnimationFrame(() => first.focus());
    } else if (lastFocusBeforeModal && document.contains(lastFocusBeforeModal)) {
      lastFocusBeforeModal.focus();
      lastFocusBeforeModal = null;
    }
  }).observe(mask, { attributes: true, attributeFilter: ["class"] });
});
document.addEventListener("keydown", e => {
  if (e.key !== "Tab") return;
  const modal = document.querySelector(".modal-mask.show");
  if (!modal) return;
  const items = Array.from(modal.querySelectorAll(FOCUSABLE)).filter(el => el.offsetParent !== null);
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});

// 跟随系统主题变化
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if (settings.theme === "auto") applySettings();
});

/* ---------- 事件绑定（统一外部绑定，避免 CSP 拦截内联处理器） ---------- */
const $ = id => document.getElementById(id);
function bind(id, type, fn) { const el = $(id); if (el) el.addEventListener(type, fn); }

/* 书架页 */
bind("btn-import-txt", "click", () => $("file-input").click());
bind("btn-open-search", "click", openSearchModal);
bind("btn-open-sources", "click", openSourceModal);
bind("btn-open-backup", "click", openBackupModal);
bind("shelf-search", "input", refreshShelf);
bind("shelf-sort", "change", refreshShelf);
bind("btn-open-stats", "click", openStatsModal);
bind("btn-open-shortcuts-shelf", "click", openShortcutsModal);

/* 阅读页 */
bind("btn-back-shelf", "click", backToShelf);
bind("btn-refresh-toc", "click", refreshWebToc);
bind("btn-toggle-toc", "click", toggleToc);
bind("btn-open-find", "click", openFindModal);
bind("btn-toggle-bookmark", "click", toggleBookmark);
bind("btn-open-shortcuts-reader", "click", openShortcutsModal);
bind("btn-toggle-settings", "click", toggleSettings);
bind("btn-cycle-mode", "click", cycleReadMode);
bind("toc-search-input", "input", renderToc);
bind("prev-btn", "click", prevChapter);
bind("chapter-range", "input", e => onScrubber(e.target.value));
bind("next-btn", "click", nextChapter);
bind("auto-btn", "click", toggleAutoScroll);
bind("btn-open-bookmarks", "click", openBookmarkModal);

/* 显示设置 */
bind("btn-font-dec", "click", () => adjustFont(-1));
bind("btn-font-inc", "click", () => adjustFont(1));
bind("btn-lh-dec", "click", () => adjustLineHeight(-0.1));
bind("btn-lh-inc", "click", () => adjustLineHeight(0.1));
bind("font-family-select", "change", e => setFontFamily(e.target.value));
bind("page-width-select", "change", e => setPageWidth(e.target.value));
bind("read-mode-select", "change", e => setReadMode(e.target.value));
bind("page-anim-select", "change", e => setPageAnim(e.target.value));
bind("tap-zones-toggle", "change", e => setTapZones(e.target.checked));
bind("btn-tri-mode", "click", cycleReadMode);
bind("btn-tri-font-dec", "click", () => adjustFont(-1));
bind("btn-tri-font-inc", "click", () => adjustFont(1));
bind("btn-tri-settings", "click", toggleSettings);
bind("scroll-speed", "input", e => setScrollSpeed(e.target.value));
bind("btn-export-book", "click", exportCurrentBook);
bind("btn-clear-cache", "click", clearOnlineCache);
bind("btn-close-settings", "click", closeSettings);

/* 弹窗关闭 */
document.querySelectorAll("[data-close-modal]").forEach(btn =>
  btn.addEventListener("click", () => closeModal(btn.getAttribute("data-close-modal"))));

/* 在线搜书 / 书源管理 / 全书检索 / 备份 */
bind("online-search-input", "keydown", e => { if (e.key === "Enter") doOnlineSearch(); });
bind("btn-do-online-search", "click", doOnlineSearch);
bind("btn-import-source-file", "click", () => $("source-file-input").click());
bind("btn-open-subscription", "click", () => togglePanel("subscription-area"));
bind("btn-add-subscription", "click", addSubscriptions);
bind("subscription-url", "keydown", e => { if (e.key === "Enter") addSubscriptions(); });
bind("btn-import-clipboard", "click", importClipboard);
bind("btn-toggle-import-area", "click", () => togglePanel("import-area"));
bind("btn-preview-paste", "click", previewPaste);
bind("btn-save-pasted-source", "click", savePastedSource);
bind("btn-new-source", "click", () => { resetSourceEditor(); showPanel("source-editor"); });
bind("btn-cancel-source-editor", "click", () => { resetSourceEditor(); showPanel(null); });
bind("btn-save-source-editor", "click", saveSourceEditor);
bind("source-filter", "input", renderSourceList);
bind("btn-test-all-sources", "click", testAllSources);
bind("btn-confirm-import", "click", doConfirmImport);
bind("btn-cancel-import", "click", () => { pendingImport = null; closeModal("import-confirm-modal"); });
bind("find-input", "keydown", e => { if (e.key === "Enter") doBookSearch(); });
bind("btn-do-book-search", "click", doBookSearch);
bind("btn-export-backup", "click", exportBackup);
bind("btn-restore-file", "click", () => $("backup-file-input").click());
bind("btn-restore-paste", "click", restoreFromPaste);

/* 文件输入 */
document.getElementById("file-input").addEventListener("change", e => { importFiles(Array.from(e.target.files)); e.target.value = ""; });
document.querySelectorAll(".theme-dot").forEach(d => d.addEventListener("click", () => { settings.theme = d.getAttribute("data-theme-pick"); applySettings(); syncSettingsUI(); }));
document.querySelectorAll(".modal-mask").forEach(mask => mask.addEventListener("click", e => { if (e.target === mask) mask.classList.remove("show"); }));
document.getElementById("content-area").addEventListener("click", () => closeSettings());

document.addEventListener("keydown", e => {
  if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT") {
    if (e.key === "Escape") e.target.blur();
    return;
  }
  if (e.key === "Escape") {
    if (immersiveOn) { toggleImmersive(); return; }
    closeSettings(); closeAllModals(); return;
  }
  if (!currentBook) return;
  const k = e.key.toLowerCase();
  if (k === "v") { cycleReadMode(); return; }
  if (k === "m") {
    settings.tapZones = !settings.tapZones; saveSettings(); syncSettingsUI();
    showToast("左中右点击区已" + (settings.tapZones ? "开启" : "关闭")); return;
  }
  if (isPagedMode()) {
    if (e.key === "ArrowLeft" || e.key === "ArrowUp") { turnPage(-1); e.preventDefault(); }
    else if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.code === "Space") { turnPage(1); e.preventDefault(); }
    else if (e.key === "PageUp") { prevChapter(); e.preventDefault(); }
    else if (e.key === "PageDown") { nextChapter(); e.preventDefault(); }
    else if (k === "t") toggleToc();
    else if (k === "f") openFindModal();
    else if (k === "b") toggleBookmark();
    else if (k === "s") toggleSettings();
    else if (e.key === "Home") { currentPage = 0; renderChapter(-1); e.preventDefault(); }
    else if (e.key === "End") { currentPage = Number.MAX_SAFE_INTEGER; renderChapter(1); e.preventDefault(); }
    return;
  }
  if (e.key === "ArrowLeft" || e.key === "PageUp") { prevChapter(); e.preventDefault(); }
  else if (e.key === "ArrowRight" || e.key === "PageDown") { nextChapter(); e.preventDefault(); }
  else if (e.code === "Space") { toggleAutoScroll(); e.preventDefault(); }
  else if (k === "t") toggleToc();
  else if (k === "f") openFindModal();
  else if (k === "b") toggleBookmark();
  else if (k === "s") toggleSettings();
  else if (e.key === "Home") { document.getElementById("content-area").scrollTop = 0; e.preventDefault(); }
  else if (e.key === "End") { const a = document.getElementById("content-area"); a.scrollTop = a.scrollHeight; e.preventDefault(); }
});

/* ---------- 初始化 ---------- */
openDB().then(database => {
  db = database;
  applySettings();
  syncSettingsUI();
  refreshShelf();
  if (!window.electronAPI) showToast("提示：浏览器模式，书源抓取可能受跨域限制；建议使用桌面版");
}).catch(err => {
  applySettings(); syncSettingsUI(); refreshShelf();
  showToast("本地数据库初始化失败：" + (err && err.message || err), true);
  console.error("IndexedDB init failed:", err);
});

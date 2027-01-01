const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("path");
const http = require("http");
const fs = require("fs");

let win = null;
const LOG_FILE = path.join(__dirname, "debug.log");
const LOG_MAX = 200 * 1024;

/* 渲染进程日志：过滤 Electron 固定开发警告，并限制文件大小避免无限膨胀 */
function appendDebugLog(entry) {
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > LOG_MAX) {
      const text = fs.readFileSync(LOG_FILE, "utf8");
      const idx = text.indexOf("\n", Math.floor(text.length / 2));
      fs.writeFileSync(LOG_FILE, idx >= 0 ? text.slice(idx + 1) : text, "utf8");
    }
    fs.appendFileSync(LOG_FILE, entry, "utf8");
  } catch {}
}

/* ===== 内置本地静态服务 =====
 * 使用 http://127.0.0.1 固定端口加载页面：标准安全源下 IndexedDB/localStorage
 * 必定可用（自定义 app:// 协议的存储支持在不同 Electron 版本间不稳定）。
 * 固定端口保证每次启动 origin 一致，书架/进度/书源数据跨启动保留。 */
const APP_PORT = 27118;
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif",
  ".svg": "image/svg+xml", ".ico": "image/x-icon"
};

function startServer() {
  const server = http.createServer((req, res) => {
    try {
      let p = decodeURIComponent((req.url || "/").split("?")[0]);
      if (p === "/" || p === "") p = "/index.html";
      const allowedHost = "127.0.0.1:" + server.address().port;
      if (req.headers.host && req.headers.host !== allowedHost) { res.writeHead(403); return res.end("forbidden"); }
      if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); return res.end("method not allowed"); }
      const filePath = path.normalize(path.join(__dirname, p));
      if (!filePath.startsWith(__dirname)) { res.writeHead(403); return res.end("forbidden"); }
      fs.readFile(filePath, (err, data) => {
        if (err) { res.writeHead(404); return res.end("not found"); }
        res.writeHead(200, { "Content-Type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream" });
        res.end(data);
      });
    } catch (e) {
      res.writeHead(500); res.end("error");
    }
  });
  return new Promise((resolve, reject) => {
    let tried = 0;
    const attempt = (port) => {
      server.once("error", (e) => { tried++; if (tried <= 10) attempt(port + 1); else reject(e); });
      server.listen(port, "127.0.0.1", () => resolve(server.address().port));
    };
    attempt(APP_PORT);
  });
}

function createWindow(port) {
  win = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 800,
    minHeight: 600,
    title: "小说阅读器",
    autoHideMenuBar: true,
    backgroundColor: "#f5f2ea",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });
  win.__port = port;
  // 渲染进程报错写入日志，便于排查（Electron 45 事件对象签名）
  win.webContents.on("console-message", event => {
    const p = event.params || event;
    const level = p.level, message = p.message || "";
    if (level !== "warning" && level !== "error") return;
    // Electron 对 unsafe-eval 的固定开发警告：自定义书源规则所需，非应用错误
    if (message.includes("Electron Security Warning (Insecure Content-Security-Policy)")) return;
    const loc = p.sourceId ? " (" + p.sourceId + ":" + (p.lineNumber || 0) + ")" : "";
    appendDebugLog("[" + new Date().toISOString() + "] " + level + " " + message + loc + "\n");
  });
  win.loadURL("http://127.0.0.1:" + port + "/");
}

app.whenReady().then(async () => {
  try {
    const port = await startServer();
    createWindow(port);
  } catch (e) {
    const { dialog } = require("electron");
    dialog.showErrorBox("启动失败", "本地服务无法启动：" + (e && e.message || e));
    app.quit();
    return;
  }
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0 && win) createWindow(win.__port || APP_PORT);
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

/* ===== 主进程代理网络请求（绕过 CORS，供书源抓取使用） ===== */
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

ipcMain.handle("fetch-url", async (_e, url, options) => {
  try {
    // 仅允许 http/https，阻止自定义书源规则通过 file:// 读取本机文件
    let parsed;
    try { parsed = new URL(url); } catch { return { ok: false, status: 0, error: "无效 URL" }; }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { ok: false, status: 0, error: "仅允许 http/https 协议的网络请求" };
    }
    const { net } = require("electron");
    const resp = await net.fetch(url, {
      method: (options && options.method) || "GET",
      headers: Object.assign({ "User-Agent": UA, "Accept-Language": "zh-CN,zh;q=0.9" }, (options && options.headers) || {}),
      body: options && options.body ? options.body : undefined,
      redirect: "follow"
    });
    const buf = await resp.arrayBuffer();
    const charset = (options && options.charset) || "utf-8";
    let text;
    try { text = new TextDecoder(charset).decode(buf); }
    catch { text = new TextDecoder("utf-8").decode(buf); }
    return { ok: resp.ok, status: resp.status, url: resp.url, text };
  } catch (err) {
    return { ok: false, status: 0, error: String(err && err.message || err) };
  }
});

/* ===== 读取剪贴板（书源一键导入） ===== */
ipcMain.handle("read-clipboard", async () => {
  try {
    // Electron 45 起 clipboard.readText() 返回 Promise<string>，必须等待后再经 IPC 返回
    const text = await require("electron").clipboard.readText();
    return { ok: true, text: String(text || "") };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
});

/* ===== 原生保存对话框（导出 txt / 备份 JSON） ===== */
ipcMain.handle("save-file", async (_e, defaultName, content) => {
  try {
    const { dialog } = require("electron");
    const ext = (defaultName || "").split(".").pop().toLowerCase();
    const filters = ext === "json"
      ? [{ name: "JSON 备份", extensions: ["json"] }]
      : [{ name: "文本文件", extensions: ["txt"] }];
    const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: defaultName || "export.txt", filters });
    if (canceled || !filePath) return { ok: false, canceled: true };
    fs.writeFileSync(filePath, content, "utf-8");
    return { ok: true, path: filePath };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
});

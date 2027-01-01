"use strict";
/* 首帧主题引导：在样式渲染前应用已保存主题，避免深空科技闪现。
 * 与 app.js 中的主题规范化/迁移规则保持一致，仅设置 data-theme。 */
(function () {
  var ALIAS = {
    default: "classic-white", light: "classic-white", white: "classic-white",
    paper: "classic-beige", green: "classic-green", dark: "classic-dark"
  };
  try {
    var saved = JSON.parse(localStorage.getItem("reader-settings") || "{}") || {};
    var theme = saved.theme || "classic-white";
    if (ALIAS[theme]) theme = ALIAS[theme];
    if (theme === "cyber" && !localStorage.getItem("theme-migrated-v3")) {
      theme = "classic-white";
      localStorage.setItem("theme-migrated-v3", "1");
    }
    if (theme === "auto") {
      theme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "classic-dark" : "classic-white";
    }
    document.documentElement.setAttribute("data-theme", theme);
  } catch (_) {
    document.documentElement.setAttribute("data-theme", "classic-white");
  }
})();

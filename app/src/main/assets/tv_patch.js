/* tv_patch.js: TV/遥控器与移动端适配补丁 (在 inject.js 之后注入)
 * 原则: 不改上游 inject.js (与 PC 端保持同源, 便于同步), 全部用 DOM/事件外挂实现。
 * 1. TV: 无面板时上下键自动唤起频道面板 (纯键遥控器没有鼠标 hover)
 * 2. EPG 键盘导航 (原版只有鼠标): 上下行选择, OK 进入, 左右切日期
 * 3. focus 行/频道高亮样式
 */
(function () {
  if (window.__lxTvPatch) return;
  window.__lxTvPatch = true;

  /* 注意: 本文件必须先于 inject.js 注入 —— keydown 监听同为 document capture 阶段,
   * 按注册顺序执行, 先注册者先处理; 我们要抢在 inject.js 之前改写 TV 语义。 */
  function lx() { return window.__lxCctv; }

  /* ---- TV: 无面板/无EPG 时上下键唤起面板 (替代 inject.js 的"上下=切台") ---- */
  document.addEventListener("keydown", function (e) {
    var L = lx();
    if (!L || !L.ui || !L.ui.panel) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (/INPUT|TEXTAREA|SELECT/.test((e.target && e.target.tagName) || "")) return;
    var open = L.ui.panel.classList.contains("open");
    var epgOpen = L.ui.epg && L.ui.epg.classList.contains("open");
    if (!open && !epgOpen && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      e.stopPropagation();
      L.ui.panel.classList.add("open");
      var act = L.ui.panel.querySelector(".lx-ch.active");
      if (act) {
        act.classList.add("focus");
        act.scrollIntoView({ block: "center" });
      }
    }
  }, true);

  /* ---- EPG 键盘导航 (原版只有鼠标): 上下行选择, OK 进入, 左右切日期 ---- */
  document.addEventListener("keydown", function (e) {
    var L = lx();
    if (!L || !L.ui || !L.ui.epg) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (/INPUT|TEXTAREA|SELECT/.test((e.target && e.target.tagName) || "")) return;
    var epgOpen = L.ui.epg.classList.contains("open");
    if (!epgOpen) return;
    var rows = Array.prototype.slice.call(L.ui.epg.querySelectorAll(".lx-epg-row"));
    if (!rows.length) return;
    var k = e.key;
    if (k === "ArrowUp" || k === "ArrowDown") {
      e.preventDefault(); e.stopPropagation();
      var cur = L.ui.epg.querySelector(".lx-epg-row.focus");
      var idx = cur ? rows.indexOf(cur) : -1;
      var next = Math.max(0, Math.min(rows.length - 1, idx + (k === "ArrowDown" ? 1 : -1)));
      rows.forEach(function (r) { r.classList.remove("focus"); });
      rows[next].classList.add("focus");
      rows[next].scrollIntoView({ block: "nearest" });
    } else if (k === "Enter") {
      var sel = L.ui.epg.querySelector(".lx-epg-row.focus");
      if (sel) { e.preventDefault(); e.stopPropagation(); sel.click(); }
    } else if (k === "ArrowLeft" || k === "ArrowRight") {
      e.preventDefault(); e.stopPropagation();
      var tabs = Array.prototype.slice.call(L.ui.epg.querySelectorAll(".lx-epg-tab"));
      if (!tabs.length) return;
      var curTab = L.ui.epg.querySelector(".lx-epg-tab.on");
      var ti = curTab ? tabs.indexOf(curTab) : -1;
      var ni = Math.max(0, Math.min(tabs.length - 1, ti + (k === "ArrowRight" ? 1 : -1)));
      if (ni !== ti) tabs[ni].click();
    }
  }, true);

  /* ---- 兜底: LX 界面激活后, D-pad/数字/Enter 等一律不让官方 SPA 收到 ----
   * (inject.js 只对已处理的键 preventDefault; 无面板时 Enter/数字 会穿透给官方,
   *  触发官方播放器暂停/菜单等不可控行为 —— 这里统一吃掉)。
   * 延迟注册: 同为 document capture, 后注册者后执行 —— 确保 LX 语义先处理完,
   * 我们只拦"没人 preventDefault"的剩饭。 */
  var EAT_KEYS = { ArrowUp:1, ArrowDown:1, ArrowLeft:1, ArrowRight:1, Enter:1, " ":1, Escape:1, PageUp:1, PageDown:1 };
  setTimeout(function () {
    document.addEventListener("keydown", function (e) {
      var L = lx();
      if (!L || !L.ui || !L.ui.panel) return;          // LX 未就绪时不拦 (官方还要正常起播)
      if (/INPUT|TEXTAREA|SELECT/.test((e.target && e.target.tagName) || "")) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (/^[0-9]$/.test(e.key) || EAT_KEYS[e.key]) {
        if (!e.defaultPrevented) { e.preventDefault(); }
        e.stopPropagation();
      }
    }, true);
  }, 2500);

  /* ---- focus 可见样式 (等 LX root 建立后注入) ---- */
  function addStyle() {
    if (!document.getElementById("lx-root")) { setTimeout(addStyle, 300); return; }
    if (document.getElementById("lx-tv-focus-style")) return;
    var st = document.createElement("style");
    st.id = "lx-tv-focus-style";
    st.textContent =
      ".lx-epg-row.focus{background:rgba(79,124,255,.22);outline:2px solid rgba(120,160,255,.7);outline-offset:-2px;}" +
      ".lx-ch.focus{outline:2px solid rgba(160,200,255,.8);outline-offset:-2px;}";
    (document.head || document.documentElement).appendChild(st);
  }
  addStyle();
})();


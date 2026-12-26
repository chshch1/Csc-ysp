/* catchup_crop.js — 回看浮层用的"深度裁剪"脚本
 * 目标: 把央视网直播页裁成 舒畅电视 自己的样子 —— 只留播放器(带时移尺子/控制条)，
 *       页头/页脚/导航/广告/右侧频道列表/分享条/画中画按钮全部去掉，
 *       再用自绘的"节目单"抽屉承接过去的节目(点一下走页面自己的回看逻辑)。
 *
 * 依赖: 页面自己的 jQuery 与 #jiemu 列表(央视网把当日节目单渲染在 #jiemudan .active dd 里)。
 * 注入时机: onPageFinished 之后；本脚本自带定时器 + MutationObserver，页面重建播放器也能跟上。
 */
(function () {
  if (window.__sctvCk) { try { window.__sctvCk.apply(); } catch (e) {} return; }

  var CK = window.__sctvCk = {};

  function q(s) { return document.querySelector(s); }

  /* ---------- 1. 面包屑裁剪: 只保留播放器所在的那条 DOM 链 ---------- */

  function prune() {
    var keep = q(".jiemuguanwang18950_zhibo_ind01");
    if (!keep) return false;
    var set = new Set(), e = keep;
    while (e && e !== document.documentElement) { set.add(e); e = e.parentElement; }
    set.forEach(function (el) {
      var p = el.parentElement;
      if (!p || p === document.documentElement) return;
      Array.prototype.forEach.call(p.children, function (c) {
        if (set.has(c)) return;
        // 自己注入的节点不能被裁掉 (节目单按钮/抽屉)
        if (c.getAttribute && c.getAttribute("data-sctv-own")) return;
        if (c.style.display !== "none") {
          c.style.display = "none";
          c.setAttribute("data-sctv-hid", "1");
        }
      });
    });
    return true;
  }

  /* ---------- 2. 样式: 黑底满屏 + 播放器居中放大 ---------- */

  function style() {
    if (document.getElementById("sctv-crop-css")) return;
    var css = [
      "html,body{background:#000!important;overflow:hidden!important;margin:0!important;padding:0!important}",
      ".jiemuguanwang18950_zhibo_ind01{position:fixed!important;left:0!important;top:0!important;" +
        "width:100vw!important;height:100vh!important;z-index:99999!important;background:#000!important;" +
        "margin:0!important;padding:0!important;border:0!important}",
      ".playingVideo{width:100vw!important;height:100vh!important;display:block!important;" +
        "margin:0!important;padding:0!important}",
      ".video_left{position:fixed!important;left:50%!important;top:50%!important;" +
        "transform:translate(-50%,-50%)!important;width:auto!important;height:auto!important;" +
        "overflow:visible!important;margin:0!important}",
      ".vspace,.video_right,#rightBar,.video_btnBar,.share,.ispcbox,.complete,#pic_in_pic_player{" +
        "display:none!important}",
      "#sctv-ck-btn{position:fixed;right:16px;top:62px;z-index:100002;padding:9px 16px;border-radius:12px;" +
        "background:rgba(20,30,56,.88);color:#9db8ff;font-size:13px;line-height:1;" +
        "border:1px solid rgba(79,124,255,.45);cursor:pointer;user-select:none}",
      "#sctv-ck-btn:active{background:rgba(79,124,255,.35)}",
      "#sctv-ck-panel{position:fixed;right:0;top:0;height:100vh;width:420px;max-width:42vw;z-index:100010;" +
      "width:min(420px,42vw);" +
        "background:rgba(8,12,24,.97);border-left:1px solid rgba(79,124,255,.25);" +
        "box-sizing:border-box;overflow-y:auto;padding:0 10px 16px;font-family:inherit}",
      "#sctv-ck-head{position:sticky;top:0;display:flex;align-items:center;justify-content:space-between;" +
        "height:50px;padding:0 6px;background:rgba(8,12,24,.99);color:#e8eefc;font-size:15px;" +
        "border-bottom:1px solid rgba(79,124,255,.15)}",
      "#sctv-ck-head span.x{padding:6px 12px;color:#9db8ff;font-size:18px;line-height:1}",
      ".sctv-ck-row{display:flex;align-items:center;gap:10px;padding:11px 12px;border-radius:12px;" +
        "margin:6px 0;background:rgba(79,124,255,.10)}",
      ".sctv-ck-row.live{background:linear-gradient(90deg,rgba(255,77,94,.16),rgba(255,77,94,.03))}",
      ".sctv-ck-row .t{color:#7d9bff;font-size:12px;flex:0 0 46px;font-variant-numeric:tabular-nums}",
      ".sctv-ck-row .n{color:#e8eefc;font-size:14px;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      ".sctv-ck-row .b{flex:0 0 auto;color:#9db8ff;font-size:12px;padding:5px 10px;border-radius:9px;" +
        "border:1px solid rgba(79,124,255,.45)}",
      ".sctv-ck-row .b.on{color:#ff8b96;border-color:rgba(255,77,94,.45)}",
      ".sctv-ck-row.cur{background:rgba(79,124,255,.26);box-shadow:inset 0 0 0 1px rgba(125,155,255,.55)}"
    ].join("\n");
    var s = document.createElement("style");
    s.id = "sctv-crop-css";
    s.textContent = css;
    document.head.appendChild(s);
  }

  /* ---------- 3. 播放器按视口等比放大 (zoom 连控制条一起放大) ---------- */

  function fit() {
    var p = q("#player");
    if (!p) return;
    p.style.zoom = "";                       // 归零后量基准尺寸, 避免重复放大
    var w = p.offsetWidth || 940, h = p.offsetHeight || 529;
    var z = Math.min(window.innerWidth / w, window.innerHeight / h);
    if (!isFinite(z) || z <= 0) z = 1;
    p.style.zoom = z.toFixed(4);
  }

  /* ---------- 4. 自绘节目单抽屉 (数据取自页面 #jiemu, 点击触发页面自己的回看) ---------- */

  function closePanel() {
    var p = document.getElementById("sctv-ck-panel");
    if (p) p.remove();
  }

  function openPanel() {
    closePanel();
    var jm = document.getElementById("jiemu");
    if (!jm) return;
    var items = Array.prototype.slice.call(jm.querySelectorAll("li"));
    if (!items.length) return;

    var box = document.createElement("div");
    box.id = "sctv-ck-panel";
    box.setAttribute("data-sctv-own", "1");

    var head = document.createElement("div");
    head.id = "sctv-ck-head";
    head.innerHTML = "<span>节目单 · 回看</span><span class='x'>✕</span>";
    head.querySelector(".x").onclick = closePanel;
    box.appendChild(head);

    items.forEach(function (li) {
      var btn = li.querySelector("a.btn");
      var timeEl = li.querySelector("span");
      var nameEl = li.querySelector("a.txt");
      var isLive = /(^|\s)cur(\s|$)/.test(li.className || "");
      var row = document.createElement("div");
      var tgt = ckTarget();
      var hit = tgt && !isLive && liMm(li) >= 0 && Math.abs(liMm(li) - mmOf(tgt.t0)) <= 1;
      row.className = "sctv-ck-row" + (isLive ? " live" : "") + (hit ? " cur" : "");

      var t = document.createElement("span");
      t.className = "t";
      t.textContent = timeEl ? timeEl.textContent.trim() : "";
      var n = document.createElement("span");
      n.className = "n";
      n.textContent = nameEl ? nameEl.textContent.trim() : (li.textContent || "").trim();
      var b = document.createElement("span");
      b.className = "b" + (isLive ? " on" : "");
      b.textContent = isLive ? "直播中" : "回看";

      row.appendChild(t); row.appendChild(n); row.appendChild(b);
      if (!isLive && btn) {
        row.onclick = function () {
          closePanel();
          try { btn.click(); } catch (e) {}
        };
      }
      box.appendChild(row);
    });

    document.body.appendChild(box);
  }

  /* ---------- 4.5 打开即定位到点开的那一期节目 ----------
   * 央视网的"回看"落地其实是时移播放器, 默认停在直播位置, 用户必须自己在进度条上拖。
   * 原生把节目的开播时间塞在 URL 的 hash 里 (#sctv_t0=秒&sctv_pn=节目名),
   * 这里等页面自己的节目单(#jiemu)渲染出来, 找到时间对得上的那条 li, 点它的"回看"按钮,
   * 页面自己就会跳到这期节目的起点 —— 不猜时移偏移, 也不去动播放器内部。
   */

  function ckTarget() {
    var h = location.hash || "";
    var m = /sctv_t0=(\d+)/.exec(h);
    if (!m) return null;
    var t0 = parseInt(m[1], 10) || 0;
    if (!t0) return null;
    var pn = /sctv_pn=([^&]*)/.exec(h);
    var name = "";
    try { name = pn ? decodeURIComponent(pn[1].replace(/\+/g, " ")) : ""; } catch (e) { name = ""; }
    return { t0: t0, name: name };
  }

  function mmOf(sec) {
    var d = new Date(sec * 1000);
    return d.getHours() * 60 + d.getMinutes();
  }

  function liMm(li) {
    var el = li.querySelector("span");
    var m = /(\d{1,2}):(\d{2})/.exec(el ? (el.textContent || "") : "");
    return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : -1;
  }

  var CKbj = {};
  function findProg(t) {
    var jm = document.getElementById("jiemu");
    if (!jm) return null;
    var items = Array.prototype.slice.call(jm.querySelectorAll("li"));
    if (!items.length) return null;
    var want = mmOf(t.t0), byName = null;
    for (var i = 0; i < items.length; i++) {
      var li = items[i], mm = liMm(li);
      if (mm >= 0 && Math.abs(mm - want) <= 1 && li.querySelector("a.btn")) return li;
      if (!byName && t.name) {
        var te = li.querySelector("a.txt");
        var n = te ? (te.textContent || "").replace(/\s+/g, "") : "";
        if (n && n.indexOf(t.name.replace(/\s+/g, "")) >= 0 && li.querySelector("a.btn")) byName = li;
      }
    }
    return byName;
  }

  CKbj.seeked = false;
  CKbj.tries = 0;
  function autoSeek() {
    var t = ckTarget();
    if (!t || CKbj.seeked) return;
    if (CKbj.tries > 26) {                    // 约 15s 还没匹配上: 摊开节目单让用户自己点
      if (!CKbj.opened) { CKbj.opened = true; openPanel(); }
      return;
    }
    var li = findProg(t);
    if (!li) { CKbj.tries++; setTimeout(autoSeek, 560); return; }
    CKbj.seeked = true;
    try { li.querySelector("a.btn").click(); } catch (e) {}
  }
  window.__sctvCkSeek = function () { CKbj.seeked = false; CKbj.tries = 0; CKbj.opened = false; autoSeek(); };

  function ensureBtn() {
    if (document.getElementById("sctv-ck-btn")) return;
    var b = document.createElement("div");
    b.id = "sctv-ck-btn";
    b.setAttribute("data-sctv-own", "1");
    b.textContent = "节目单";
    b.onclick = function () {
      if (document.getElementById("sctv-ck-panel")) closePanel();
      else openPanel();
    };
    document.body.appendChild(b);
  }

  /* ---------- 5. 统一入口: 定时 + DOM 变化时重放 (播放器切回看会重建) ---------- */

  var fitTimer = null;
  function scheduleFit() {
    clearTimeout(fitTimer);
    fitTimer = setTimeout(fit, 260);
  }

  CK.apply = function () {
    try {
      style();
      prune();
      ensureBtn();
      scheduleFit();
      autoSeek();
    } catch (e) {}
  };

  CK.apply();

  try {
    var host = q(".jiemuguanwang18950_zhibo_ind01") || document.body;
    new MutationObserver(function () { scheduleFit(); })
      .observe(host, { childList: true, subtree: true });
  } catch (e) {}

  window.addEventListener("resize", scheduleFit);
  setInterval(function () { CK.apply(); }, 2500);
})();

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
      ".sctv-ck-row.cur{background:rgba(79,124,255,.26);box-shadow:inset 0 0 0 1px rgba(125,155,255,.55)}",
      ".sctv-ck-tip{color:#7d9bff;font-size:12.5px;padding:18px 10px;text-align:center}"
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

  /* ---------- 4. 自绘节目单抽屉 ----------
   * 页面自己的 #jiemu 只渲染当前几档, 这里改成直接问央视网 EPG 接口要"当天全天节目单"
   * (JSONP, 因为本脚本跑在 tv.cctv.com 里, 跨域只能走 JSONP), 拿不到再退回 #jiemu。
   * 点任意一档: 把开播时间写进页面全局的 playerParas.st, 再调页面自己的 createLivePlayer,
   * 等价于点页面自带的"回看"按钮, 但不受页面只渲染几档的限制。
   */

  function closePanel() {
    var p = document.getElementById("sctv-ck-panel");
    if (p) p.remove();
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  function slugOf() {
    var m = /\/live\/([a-z0-9]+)/i.exec(location.pathname || "");
    return m ? m[1].toLowerCase() : "";
  }

  /* 目标: 原生写进 URL 的 stime(开播秒) 与节目名 */
  function ckTarget() {
    var q = location.search || "";
    var m = /[?&]stime=(\d{6,})/.exec(q);
    if (!m) return null;
    var t0 = parseInt(m[1], 10) || 0;
    if (!t0) return null;
    var pn = /[?&]sctv_pn=([^&]*)/.exec(q);
    var name = "";
    try { name = pn ? decodeURIComponent(pn[1].replace(/\+/g, " ")) : ""; } catch (e) { name = ""; }
    return { t0: t0, name: name };
  }

  function dayOf(sec) {
    var d = new Date((sec || Math.floor(Date.now() / 1000)) * 1000);
    return "" + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate());
  }

  function hhmm(sec) {
    var d = new Date(sec * 1000);
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  /* JSONP: <script src="...&cb=name"> */
  var jpSeq = 0;
  function jsonp(url, cb) {
    var name = "sctvCkCb" + (++jpSeq) + "_" + (Date.now() % 100000);
    var sc = document.createElement("script");
    sc.setAttribute("data-sctv-own", "1");
    var fired = false;
    window[name] = function (data) {
      if (fired) return;
      fired = true;
      try { delete window[name]; } catch (e) { window[name] = void 0; }
      try { sc.remove(); } catch (e) {}
      cb(data);
    };
    sc.onerror = function () {
      if (fired) return;
      fired = true;
      try { sc.remove(); } catch (e) {}
      cb(null);
    };
    sc.src = url + "&cb=" + name;
    document.head.appendChild(sc);
    setTimeout(function () {
      if (fired) return;
      fired = true;
      try { sc.remove(); } catch (e) {}
      cb(null);
    }, 9000);
  }

  function fetchEpg(cb) {
    var slug = slugOf();
    if (!slug) { cb(null); return; }
    var t = ckTarget();
    var day = dayOf(t ? t.t0 : 0);
    jsonp("https://api.cntv.cn/epg/getEpgInfoByChannelNew?c=" + encodeURIComponent(slug) +
      "&serviceId=tvcctv&t=jsonp&d=" + day, function (data) {
        try {
          var list = data && data.data && data.data[slug] && data.data[slug].list;
          if (!list || !list.length) { cb(null); return; }
          var out = list.map(function (o) {
            return {
              s: parseInt(o.startTime, 10) || 0,
              e: parseInt(o.endTime, 10) || 0,
              n: String(o.title || "").trim()
            };
          }).filter(function (o) { return o.s > 0; });
          cb(out.length ? out : null);
        } catch (e) { cb(null); }
      });
  }

  /* 跳到某一档: 走页面自己的播放器参数 + 重建, 等价于点页面的"回看" */
  function jumpTo(sec) {
    var pp = window.playerParas, fn = window.createLivePlayer;
    if (pp && typeof fn === "function") {
      try {
        pp.ruleVisible = true;
        pp.st = String(sec);
        fn(pp);
        return true;
      } catch (e) {}
    }
    return false;                       // 兜底交给 #jiemu 的按钮
  }

  function jumpLive() {
    var pp = window.playerParas, fn = window.createLivePlayer;
    if (!pp || typeof fn !== "function") return false;
    try {
      pp.ruleVisible = true;
      pp.st = "";
      var p = document.getElementById("player");
      if (p) p.innerHTML = "";
      setTimeout(function () { try { fn(pp); } catch (e) {} }, 260);
      return true;
    } catch (e) { return false; }
  }

  function pageLiBySec(sec) {
    var jm = document.getElementById("jiemu");
    if (!jm) return null;
    var items = Array.prototype.slice.call(jm.querySelectorAll("li"));
    for (var i = 0; i < items.length; i++) {
      var b = items[i].querySelector("a.btn");
      var st = b ? parseInt(b.getAttribute("starttime"), 10) : 0;
      if (st && Math.abs(st - sec) <= 90) return items[i];
    }
    return null;
  }

  function mkRow(tText, nText, bText, cls, onclick) {
    var row = document.createElement("div");
    row.className = "sctv-ck-row" + (cls ? " " + cls : "");
    var t = document.createElement("span");
    t.className = "t"; t.textContent = tText;
    var n = document.createElement("span");
    n.className = "n"; n.textContent = nText;
    var b = document.createElement("span");
    b.className = "b" + (cls === "live" ? " on" : "");
    b.textContent = bText;
    row.appendChild(t); row.appendChild(n); row.appendChild(b);
    if (onclick) row.onclick = onclick;
    return row;
  }

  /* 从 #jiemu 兜底渲染 (接口失败 / 频道对不上时) */
  function fillFromPage(box) {
    var jm = document.getElementById("jiemu");
    if (!jm) return false;
    var items = Array.prototype.slice.call(jm.querySelectorAll("li"));
    if (!items.length) return false;
    items.forEach(function (li) {
      var btn = li.querySelector("a.btn");
      var timeEl = li.querySelector("span");
      var nameEl = li.querySelector("a.txt");
      var isLive = /(^|\s)cur(\s|$)/.test(li.className || "");
      var row = mkRow(timeEl ? timeEl.textContent.trim() : "",
        nameEl ? nameEl.textContent.trim() : (li.textContent || "").trim(),
        isLive ? "直播中" : "回看", isLive ? "live" : "", function () {
          closePanel();
          if (isLive) { jumpLive(); return; }
          if (btn) { try { btn.click(); } catch (e) {} }
        });
      box.appendChild(row);
    });
    return true;
  }

  function openPanel() {
    closePanel();
    var box = document.createElement("div");
    box.id = "sctv-ck-panel";
    box.setAttribute("data-sctv-own", "1");

    var head = document.createElement("div");
    head.id = "sctv-ck-head";
    head.innerHTML = "<span>节目单 · 回看</span><span class='x'>✕</span>";
    head.querySelector(".x").onclick = closePanel;
    box.appendChild(head);

    var tip = document.createElement("div");
    tip.className = "sctv-ck-tip";
    tip.textContent = "节目单加载中…";
    box.appendChild(tip);
    document.body.appendChild(box);

    var t = ckTarget();
    fetchEpg(function (list) {
      try { tip.remove(); } catch (e) {}
      if (!list) {
        if (!fillFromPage(box)) {
          var e = document.createElement("div");
          e.className = "sctv-ck-tip";
          e.textContent = "节目单暂不可用";
          box.appendChild(e);
        }
        return;
      }
      var now = Math.floor(Date.now() / 1000);
      var curSec = t ? t.t0 : now;        // "当前正在看的" = 打开时定位到的那一刻
      var curRow = null;
      list.forEach(function (p) {
        var isLive = p.s <= now && (!p.e || now < p.e);
        var isCur = p.s <= curSec && (!p.e || curSec < p.e);
        var future = p.s > now;
        var row = mkRow(hhmm(p.s), p.n,
          isLive ? "直播中" : (future ? "未播" : "回看"),
          (isLive ? "live" : "") + (isCur ? " cur" : ""),
          function () {
            closePanel();
            var ok = jumpTo(p.s);
            if (!ok) {
              var li = pageLiBySec(p.s);
              var b = li && li.querySelector("a.btn");
              if (b) { try { b.click(); } catch (e) {} }
            }
          });
        if (future) { row.style.opacity = ".5"; row.onclick = function () { closePanel(); }; }
        if (isCur) curRow = row;
        box.appendChild(row);
      });
      if (curRow) {
        setTimeout(function () {
          try { box.scrollTop = Math.max(0, curRow.offsetTop - 74); } catch (e) {}
        }, 60);
      }
    });
  }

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

/* mobile.js — 舒畅电视 安卓端移动 UI (覆盖层)
 * 架构与 PC 端 inject.js (D:\OpenCodes\LX CCTV\frontend\inject.js) 同构:
 *   官方页 = 解密引擎 (CMG WASM + MSE), 本文件只做 UI/交互/EPG/收藏/预约。
 * 移动端交互 (三区点击 + 分区竖滑手势, TV 遥控器端手势/听电视/小窗关闭):
 *   - 单击右 1/3 屏 = 频道列表浮窗 (右缘滑入)
 *   - 单击左 1/3 屏 = 频道列表浮窗 (左缘滑入)
 *   - 单击中央 1/3 = 媒体控制浮窗 (顶栏: 锁屏 / 听电视 / 收藏 / 设置)
 *   - 双击左半 = 上一台 · 双击右半 = 下一台 · 双击中央 = 暂停/播放
 *   - 竖滑分区: 左=亮度 · 中=音量(系统) · 右=切台(一次性)
 *   - 两指轻点 = 静音; 屏幕锁: 顶栏 🔒, 双按解锁, BACK 优先解锁
 *   - 返回键: 逐级关闭后弹"听电视/小窗/设置/重启/退出"面板
 *   - 听电视: 顶栏 🎧 → 前台媒体服务 + 系统媒体通知 (切后台续播)
 * 依赖: lx_shim.js 先注入 (window.pywebview.api -> LxBridge)
 */
(function () {
  if (window.__lxMobile) return;
  window.__lxMobile = true;

  /* ================= 配置 & 状态 ================= */

  var DEFAULT_CFG = {
    volume: 1, muted: false, autoHide: 3200,
    fit: "contain", favs: [], lastPid: "",
    resumeLast: true, maxQuality: true,
    chUp: "prev"                  // 上滑/上键切台方向: prev=上一台(默认) next=下一台
  };
  var LS_KEY = "lx.cfg.v3";
  var RES_KEY = "lx.res.v1";

  var cfg = loadCfg();
  function loadCfg() {
    try {
      return Object.assign({}, DEFAULT_CFG, JSON.parse(localStorage.getItem(LS_KEY) || "{}"));
    } catch (e) { return Object.assign({}, DEFAULT_CFG); }
  }
  function saveCfg() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(cfg)); } catch (e) {}
  }

  var Lx = window.__lxCctv = {
    video: null, currentPid: "", channels: [],
    playUrl: "", epg: { cache: {}, _day: 0 },
    catchup: [],        // 可回看的 pid 列表 (原生 CATCHUP_SLUGS, 目前仅央视 18 路)
    dbg: [], darkCount: 0,
    isTV: false,        // UiModeManager TELEVISION (遥控器端: 关手势/听电视/小窗/锁)
    listening: false,   // 听电视中 (MainActivity onStart 回前台时置 false)
    locked: false,      // 屏幕锁
    pip: false,         // 小窗模式
    ckOpen: false,      // 回看浮层打开中: 直播页必须让出音轨 (原生 __lxCatchup 置位)
  };
  function dbg(m) {
    try { Lx.dbg.push(Date.now() % 100000 + " " + m); if (Lx.dbg.length > 40) Lx.dbg.shift(); } catch (e) {}
    try {
      var a = pyApi();
      if (a && a.post_event) a.post_event(JSON.stringify({ ev: "mdbg", msg: String(m) }));
    } catch (e) {}
  }

  /* ---- Python 侧持久化 (shim: window.pywebview.api -> LxBridge) ---- */
  function pyApi() {
    return (window.pywebview && window.pywebview.api) ? window.pywebview.api : null;
  }
  var _statePushT = null, _statePending = null;
  function pyStatePush(patch) {
    _statePending = Object.assign(_statePending || {}, patch);
    clearTimeout(_statePushT);
    _statePushT = setTimeout(function () {
      var p = _statePending; _statePending = null;
      var api = pyApi();
      if (api && api.set_ui_state) {
        try { api.set_ui_state(JSON.stringify(p)); } catch (e) {}
      }
    }, 800);
  }

  /* ================= 启动黑幕 (防闪官方页) ================= */

  function bootmask(chName) {
    var old = document.getElementById("lx-bootmask");
    if (old) {   // 已在幕: 清掉淡出内联样式, 只更新频道文案
      var t0 = old.querySelector(".lx-bmask-txt");
      if (t0 && chName) t0.textContent = chName + " 加载中…";
      old.style.opacity = ""; old.style.transition = "";
      old.classList.toggle("dark", !chName);
      old.classList.remove("stuck");
      old.classList.add("on");
      armBootmaskFailsafe();
      return;
    }
    var st = el("style", { id: "lx-bootmask-style" });
    st.textContent =
      "#lx-bootmask{position:fixed;top:0;left:0;right:0;bottom:0;z-index:2147483003;display:flex;flex-direction:column;" +
      "align-items:center;justify-content:center;gap:18px;" +
      "background:rgba(10,14,26,.55);" +
      "-webkit-backdrop-filter:blur(28px) saturate(1.4) brightness(.85);" +
      "backdrop-filter:blur(28px) saturate(1.4) brightness(.85);" +
      "opacity:0;transition:opacity .3s ease}\n" +
      "#lx-bootmask.dark{background:rgba(3,6,10,.93);-webkit-backdrop-filter:none;backdrop-filter:none}\n" +
      "#lx-bootmask.stuck{pointer-events:none;opacity:.4}\n" +
      "#lx-bootmask.on{opacity:1}\n" +
      "#lx-bootmask .lx-bmask-spin{width:46px;height:46px;border-radius:50%;" +
      "border:3px solid rgba(255,255,255,.15);border-top-color:#4f7cff;" +
      "animation:lxbmaskspin .8s linear infinite}\n" +
      "#lx-bootmask .lx-bmask-txt{font-size:15px;font-weight:600;color:#e8eeff;" +
      "letter-spacing:1px;text-shadow:0 1px 8px rgba(0,0,0,.65)}\n" +
      "@keyframes lxbmaskspin{to{transform:rotate(360deg)}}";
    (document.head || document.documentElement).appendChild(st);
    var m = el("div", { id: "lx-bootmask" });
    if (!chName) m.classList.add("dark");   // 冷启动无频道名: 官方 DOM 未就绪, 纯黑不透白底
    m.appendChild(el("div", { class: "lx-bmask-spin" }));
    m.appendChild(el("div", { class: "lx-bmask-txt",
      text: chName ? chName + " 加载中…" : "正在加载…" }));
    (document.body || document.documentElement).appendChild(m);
    requestAnimationFrame(function () { m.classList.add("on"); });
    armBootmaskFailsafe();
  }
  /** 防护: 幕挂 20s 仍未播 -> 在播则撤幕; 未播则降为不拦截指针 (保 UI 可手动切台, 不永久锁死) */
  function armBootmaskFailsafe() {
    clearTimeout(Lx._bmaskFs);
    Lx._bmaskFs = setTimeout(function () {
      var m = document.getElementById("lx-bootmask");
      if (!m) return;
      var v = Lx.video;
      if (v && v.readyState >= 2 && !v.paused) { removeBootmask(); return; }
      if (!m.classList.contains("stuck")) {
        m.classList.add("stuck");
        dbg("bootmask stuck 20s -> pointer-events none (UI 解锁)");
      }
    }, 20000);
  }
  function removeBootmask() {
    clearTimeout(Lx._bmaskFs);
    clearTimeout(Lx._bmaskGo);
    var m = document.getElementById("lx-bootmask");
    if (!m) return;   // 无幕可撤 -> 连 maskoff 也不发 (防误撤原生黑幕)
    try { m.style.transition = "opacity .5s ease"; m.style.opacity = "0"; } catch (e) {}
    setTimeout(function () { if (m.parentNode) m.parentNode.removeChild(m); }, 550);
    var st = document.getElementById("lx-bootmask-style");
    if (st) setTimeout(function () { if (st.parentNode) st.parentNode.removeChild(st); }, 800);
    // 通知原生壳撤黑幕 (页面加载/兜底导航期间防官方页闪现)
    try {
      var a = pyApi();
      if (a && a.post_event) a.post_event(JSON.stringify({ ev: "maskoff" }));
    } catch (e) {}
  }
  try { bootmask(); } catch (e) {}   // body 未就绪也有 documentElement 兜底; 跳过会让原生幕挂满硬顶

  /* ================= Hook: get_live_info -> playUrl/pid ================= */

  var OrigOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    var u = String(url || "");
    if (u.indexOf("get_live_info") >= 0) {
      this.addEventListener("load", function () {
        try {
          var d = JSON.parse(this.responseText).data;
          if (d && d.iretcode === 0 && d.playurl) onPlayUrl(d.playurl);
        } catch (e) {}
      });
    }
    if (u.indexOf("/api/yspepg/program/") >= 0) {
      this.addEventListener("load", function () {
        try {
          if (this.responseType !== "arraybuffer") return;
          var m2 = String(this.responseURL || url).match(/program\/(\d+)\/(\d{8})/);
          if (m2) {
            var progs = parseEpg(this.response);
            if (progs.length) epgStore(m2[1], progs, m2[2]);
          }
        } catch (e) {}
      });
    }
    return OrigOpen.apply(this, arguments);
  };

  var origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function () {
      var url = arguments[0] && String(arguments[0]);
      var p = origFetch.apply(this, arguments);
      if (url && url.indexOf("get_live_info") >= 0) {
        p.then(function (r) {
          return r.clone().json().then(function (d) {
            var dd = d && d.data;
            if (dd && dd.iretcode === 0 && dd.playurl) onPlayUrl(dd.playurl);
          }).catch(function () {});
        });
      }
      return p;
    };
  }

  function pidFromUrl(u) {
    var m = String(u).match(/[?&]pid=(\d+)/);
    return m ? m[1] : "";
  }

  function onPlayUrl(url) {
    var pid = pidFromUrl(url);
    if (pid) {
      // 迟到响应守卫 (6s 窗口): 切台后旧频道的 straggler 响应不得回写
      if (Lx._pidBefore && Lx._switchAt && Date.now() - Lx._switchAt < 6000 && pid !== Lx.currentPid) {
        dbg("drop stale playUrl pid=" + pid);
        return;
      }
      if (Lx._switchAt) {
        dbg("auth done @" + (Date.now() - Lx._switchAt) + "ms pid=" + pid);
        Lx._authAt = Date.now();   // 供 hls/首帧分段计时
      }
      Lx._pidBefore = "";
      Lx._switchAt = 0;
      Lx.playUrl = url;
      Lx.currentPid = pid;
      pyStatePush({ lastPid: pid });
      markActive(); setChLabel(); epgSync();
    }
  }

  /* ================= 官方 video 元素 (画面源) ================= */

  function acquireOfficial() {
    var list = document.querySelectorAll("video");
    var cand = null;
    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      if (!cand) cand = v;
      if (v.videoWidth && (!cand.videoWidth || v.videoWidth > cand.videoWidth)) cand = v;
    }
    if (!cand) return;
    if (cand !== Lx.video) {
      dbg("ov=acquire");
      Lx.video = cand;
      if (!Lx._ovBound) { bindVideoEvents(); Lx._ovBound = true; }
      styleOfficial();
    }
  }

  function styleOfficial() {
    var v = Lx.video;
    if (!v) return;
    v.style.setProperty("position", "fixed", "important");
    v.style.setProperty("left", "0px", "important");
    v.style.setProperty("top", "0px", "important");
    v.style.setProperty("width", "100vw", "important");
    v.style.setProperty("height", "100%", "important");
    v.style.setProperty("height", "100dvh", "important");   // 移动端地址栏安全
    v.style.setProperty("z-index", "2147483001", "important");
    v.style.setProperty("object-fit", cfg.fit === "cover" ? "cover" : "contain", "important");
    v.style.setProperty("background", "#000", "important");
    v.style.setProperty("max-width", "none", "important");
    v.style.setProperty("max-height", "none", "important");
    v.style.setProperty("margin", "0", "important");
  }

  function tryPlay() {
    var v = Lx.video;
    if (!v) return;
    if (Lx.ckOpen) return;      // 回看浮层期间不许直播抢播, 否则两路声音混在一起
    v.volume = cfg.volume;
    v.muted = cfg.muted;
    var p = v.play();
    if (p && p.catch) {
      p.catch(function () {
        dbg("tryPlay reject (policy)");
        v.muted = true;
        cfg.muted = true; saveCfg();
        var p2 = v.play();
        if (p2 && p2.catch) p2.catch(function () { dbg("tryPlay2 reject"); });
        toast("自动播放受限, 已静音播放");
      });
    }
  }

  function bindVideoEvents() {
    var v = Lx.video;
    v.addEventListener("loadeddata", function () { showSpin(false); });
    v.addEventListener("waiting", function () { showSpin(true); dbg("vwaiting"); });
    v.addEventListener("stalled", function () { showSpin(true); dbg("vstalled"); });
    v.addEventListener("volumechange", function () {
      if (Lx._volLock || !cfg || cfg.muted) return;
      var want = cfg.volume != null ? cfg.volume : 1;
      if (Math.abs(v.volume - want) > 0.02) {
        Lx._volLock = true;
        v.volume = want;
        setTimeout(function () { Lx._volLock = false; }, 50);
      }
    });
    v.addEventListener("playing", function () {
      if (Lx.userPause) {   // 官方脚本抢恢复: 以用户暂停为准, 重新按住
        try { Lx.video.pause(); } catch (e) {}
        return;
      }
      showSpin(false);
      // 撤幕去抖 600ms: 官方起播期会反复 pause/抢恢复, fire 时复查播放状态才是真守卫
      // (曾用 1.2s -> 换台感知延迟白白多 0.6s, 实测 blip->pause 间隔 <300ms, 600ms 足够)
      clearTimeout(Lx._bmaskGo);
      Lx._bmaskGo = setTimeout(function () {
        var vv = Lx.video;
        if (vv && !vv.paused && vv.readyState >= 2) removeBootmask();
      }, 600);
      // 最高画质延后: 首帧吃官方 auto 低码率切片秒开, 播起后再无声升到最高清
      // (此前 loadSource 时立即锁最高档, 首帧要等高码率切片, 换台慢 0.5~1.5s)
      if (cfg.maxQuality && !Lx._mqApplied) { Lx._mqApplied = true; setQuality(); }
      dbg("vplaying t=" + Math.floor(v.currentTime) +
          (Lx._authAt ? " firstframe+" + (Date.now() - Lx._authAt) + "ms" : ""));
      // 音量守卫: 官方页可能自带非满音量 -> 强制回 cfg 值 (默认 1.0 = 100%) 并留证
      var wantVol = cfg.volume != null ? cfg.volume : 1;
      if (Math.abs(v.volume - wantVol) > 0.02 || v.muted !== !!cfg.muted) {
        dbg("vol fix " + Math.round(v.volume * 100) + "->" + Math.round(wantVol * 100) +
            (v.muted ? " unmute" : ""));
        v.volume = wantVol;
        v.muted = !!cfg.muted;
      }
      showOSD(chNameOf(Lx.currentPid), nowProgOf(Lx.currentPid) || "正在直播");
      hideHint();
      if (Lx.listening) { updateListenMeta(); updateListenState(false); }   // 听电视中: 同步新节目/继续
    });
    v.addEventListener("pause", function () {
      dbg("vpause");
      setChLabel();   // 按钮状态即时同步
      if (Lx.listening) updateListenState(true);   // 听电视中: 通知置暂停
    });
    v.addEventListener("error", function () { dbg("verror " + (v.error && v.error.code)); });
  }

  /* 保活: 官方元素被替换/样式复位时重铺; 异常暂停恢复 (用户主动暂停除外) */
  setInterval(function () {
    acquireOfficial();
    styleOfficial();
    var v = Lx.video;
    if (!v) return;
    if (Lx.ckOpen) return;      // 回看浮层期间不续播直播
    if (Lx.userPause) return;   // 用户暂停: 尊重之
    if (v.paused && v.readyState >= 2 && v.videoWidth && (Lx._resumes || 0) < 12) {
      dbg("wkr " + Math.floor(v.currentTime));
      tryPlay();
    }
  }, 3000);

  /* ================= 黑帧看门狗 ================= */

  var wcanvas = document.createElement("canvas");
  wcanvas.width = 48; wcanvas.height = 27;
  var wctx = wcanvas.getContext("2d");
  setInterval(function () {
    var v = Lx.video;
    if (Lx.ckOpen) { Lx.darkCount = 0; return; }   // 回看浮层期间直播画面本就被盖住, 别误判黑帧
    if (!v || v.paused || v.readyState < 2 || !v.videoWidth) return;   // 暂停(含用户暂停)不检测
    try {
      wctx.drawImage(v, 0, 0, 48, 27);
      var d = wctx.getImageData(0, 0, 48, 27).data;
      var sum = 0, n = d.length / 4;
      for (var i = 0; i < d.length; i += 4) sum += d[i] + d[i+1] + d[i+2];
      var avg = sum / (n * 3);
      if (avg < 12) {
        Lx.darkCount++;
        if (Lx.darkCount >= 3) recoverBlack();
      } else {
        Lx.darkCount = 0;
      }
    } catch (e) {}
  }, 4000);

  function recoverBlack() {
    Lx.darkCount = 0;
    if (Lx.ckOpen) return;
    var v = Lx.video;
    if (v && v.paused) { var p = v.play(); if (p && p.catch) p.catch(function(){}); }
    switchChannel(Lx.currentPid, true);   // force: 绕过同台守卫 (黑帧时同台正是"已在播")
    toast("检测到黑帧, 已自动恢复");
  }

  /* ================= 回看期间让出音轨 =================
   * 直播页自己的 3s 续播 worker、黑帧恢复、以及页面播放器都会把 pause() 顶回来,
   * 回看浮层一开, 两路声音就混在一起 —— 这里用 ckOpen 开关统一压住,
   * 并在打开期间持续静音 + 暂停主页面所有 video/audio。
   */
  function catchupGate(on) {
    Lx.ckOpen = !!on;
    var all = document.querySelectorAll("video,audio");
    for (var i = 0; i < all.length; i++) {
      var m = all[i];
      try {
        if (on) {
          m.muted = true;
          if (!m.paused) m.pause();
        } else if (m === Lx.video) {
          m.muted = cfg.muted;
          m.volume = cfg.volume;
        }
      } catch (e) {}
    }
    if (!on) { dbg("catchup close -> resume"); tryPlay(); }
    else { dbg("catchup open -> main muted"); }
  }
  window.__lxCatchup = catchupGate;

  // 回看期间做看护: 页面播放器若自己恢复播放, 立刻再压回去
  setInterval(function () {
    if (!Lx.ckOpen) return;
    var all = document.querySelectorAll("video,audio");
    for (var i = 0; i < all.length; i++) {
      var m = all[i];
      try { if (!m.muted) m.muted = true; if (!m.paused) m.pause(); } catch (e) {}
    }
  }, 900);

  /* ================= 频道逻辑 (从 PC 版移植) ================= */

  function officialNameOf(pid) {
    var ch = Lx.channels.find(function (c) { return c.pid === pid; });
    return ch ? ch.official : "";
  }
  function chNameOf(pid) {
    var ch = Lx.channels.find(function (c) { return c.pid === pid; });
    return ch ? ch.name : (pid ? "频道 " + pid : "");
  }

  /* ---- 回看 (央视网官方时移页, 由 CatchupActivity 承载) ---- */
  function canCatchup(pid) {
    return (Lx.catchup || []).indexOf(pid) >= 0;
  }
  /* s0 = 这期节目的开播时间(秒); pname = 节目名 —— 一起传给回看浮层, 打开即定位到这期节目 */
  function openCatchup(pid, s0, pname) {
    var api = pyApi();
    if (!api || !api.open_catchup) { toast("当前版本不支持回看"); return; }
    try {
      api.open_catchup(JSON.stringify({
        pid: pid, name: chNameOf(pid), s0: s0 || 0, pname: pname || ""
      })).then(function (r) {
        if (!r || !r.ok) toast("该频道暂无回看源");
      }).catch(function () { toast("回看页打开失败"); });
    } catch (e) { toast("回看页打开失败"); }
  }
  function chNumLabel() {
    var idx = Lx.channels.findIndex(function (c) { return c.pid === Lx.currentPid; });
    return idx >= 0 ? String(idx + 1).padStart(2, "0") : "--";
  }

  function findOfficialButton(official) {
    var want = String(official || "").replace(/\s+/g, "");
    if (!want) return null;
    var items = document.querySelectorAll(".tv-main-con-r-list-left > div");
    for (var i = 0; i < items.length; i++) {
      var txt = (items[i].textContent || "").trim().replace(/\s+/g, "");
      if (txt === want || txt.indexOf(want) >= 0) return items[i];
    }
    return null;
  }

  function switchChannel(pid, force) {
    if (!pid) return;
    var v0 = Lx.video;
    if (!force && String(pid) === String(Lx.currentPid) && v0 && v0.readyState >= 2 && !v0.paused) {
      // 同台点击: 流健康在播 -> 只收浮层, 不重触发官方加载 (同台重复 auth 曾把整页卡死)
      dbg("switch same-pid skip");
      closeSheet();
      removeBootmask();
      showSpin(false);
      showOSD(chNameOf(pid), nowProgOf(pid) || "正在直播");
      return;
    }
    Lx.userPause = false;   // 切台 = 用户要看新节目, 清暂停态
    if (pid !== Lx.currentPid) {
      Lx._pidBefore = Lx.currentPid;
      Lx._switchAt = Date.now();
    }
    Lx.currentPid = pid;
    if (/^\d+$/.test(String(pid))) {
      cfg.lastPid = pid;
      saveCfg();
      pyStatePush({ lastPid: pid });
    }
    markActive();
    epgSync();
    showOSD(chNameOf(pid), "正在加载…");
    showSpin(true);
    bootmask(chNameOf(pid));   // 切台毛玻璃: 透出上个节目画面 + 频道名加载动画, playing 后淡出
    // 不再发 maskon: btn.click() 无页面导航, WebView 内毛玻璃自足;
    // location.href 兜底路径由 onPageStarted -> 原生黑幕接管
    var btn = findOfficialButton(officialNameOf(pid));
    if (btn) {
      dbg("switch click btn " + officialNameOf(pid));
      btn.click();
    } else if (officialNameOf(pid) !== "") {
      dbg("switch fallback nav " + pid);
      location.href = "/tv/home?pid=" + pid;
    } else {
      showSpin(false);
      removeBootmask();
      toast("该频道暂不可用");
      return;
    }
    setTimeout(function () {
      if (Lx.playUrl) return;
      var v = Lx.video;
      if (v && v.readyState >= 2 && !v.paused) return;   // 已在播, 不再补点 (防二次 auth 风暴)
      var eff = Lx.currentPid || pid;
      var b2 = findOfficialButton(officialNameOf(eff));
      if (b2) b2.click();
    }, 4000);
  }

  function stepChannel(delta) {
    if (!Lx.channels.length) return;
    var idx = Lx.channels.findIndex(function (c) { return c.pid === Lx.currentPid; });
    var next = (idx < 0 ? 0 : idx + delta + Lx.channels.length) % Lx.channels.length;
    switchChannel(Lx.channels[next].pid);
  }

  /* 上滑/上键对应的切台 delta (设置里可反转; 下滑/下键自动取反) */
  function chUpDelta() { return cfg.chUp === "next" ? 1 : -1; }

  /* ================= 收藏 ================= */

  function favHas(pid) {
    return (cfg.favs || []).indexOf(pid) >= 0;
  }
  function favToggle(pid) {
    if (!pid) return false;
    cfg.favs = cfg.favs || [];
    var i = cfg.favs.indexOf(pid);
    if (i >= 0) cfg.favs.splice(i, 1);
    else cfg.favs.push(pid);
    saveCfg();
    pyStatePush({ favs: cfg.favs });
    return i < 0;
  }

  /* ================= 节目单 (EPG, 从 PC 版移植) ================= */

  function utf8Bytes(bytes, a, n) {
    try {
      if (window.TextDecoder) return new TextDecoder().decode(bytes.subarray(a, a + n));
    } catch (e) {}
    try {
      var s = "";
      for (var i = a; i < a + n; i++) s += String.fromCharCode(bytes[i]);
      return decodeURIComponent(escape(s));
    } catch (e) { return ""; }
  }

  function parseEpg(buf) {
    var programs = [];
    try {
      var bytes = new Uint8Array(buf);
      var i = 0;
      function varint() {
        var v = 0, s = 0, k = 0;
        while (i < bytes.length && k < 5) {
          var b = bytes[i++];
          v += (b & 0x7f) * Math.pow(2, s);
          s += 7;
          k++;
          if (!(b & 0x80)) break;
        }
        return v;
      }
      while (i < bytes.length) {
        var tag = varint();
        if (tag === 0) break;
        var f = tag >>> 3, wt = tag & 7;
        if (wt === 2) {
          var len = varint();
          var p = parseEpgEntry(bytes, i, i + len);
          if (p) programs.push(p);
          i += len;
        } else if (wt === 0) {
          varint();
        } else {
          i += varint();
        }
        if (programs.length > 200) break;
      }
    } catch (e) {}
    return programs;
  }

  function parseEpgEntry(bytes, a, b) {
    var i = a, p = {};
    function varint() {
      var v = 0, s = 0, k = 0;
      while (i < b && k < 5) {
        var x = bytes[i++];
        v += (x & 0x7f) * Math.pow(2, s);
        s += 7;
        k++;
        if (!(x & 0x80)) break;
      }
      return v;
    }
    try {
      while (i < b) {
        var tag = varint();
        if (tag === 0) break;
        var f = tag >>> 3, wt = tag & 7;
        if (wt === 2) {
          var len = varint();
          if (i + len > b) break;
          if (f === 1) p.id = utf8Bytes(bytes, i, len);
          else if (f === 2) p.name = utf8Bytes(bytes, i, len);
          else if (f === 5) p.start = utf8Bytes(bytes, i, len);
          else if (f === 6) p.end = utf8Bytes(bytes, i, len);
          else if (f === 9 || f === 10) p.extra = utf8Bytes(bytes, i, len);
          i += len;
        } else if (wt === 0) {
          var v = varint();
          if (f === 3) p.s0 = v;
          else if (f === 4) p.e0 = v;
          else if (f === 7) p.dur = v;
        } else {
          i += varint();
        }
      }
    } catch (e) {}
    return p.name ? p : null;
  }

  function ymdStr(dt) {
    return dt.getFullYear() +
      String(dt.getMonth() + 1).padStart(2, "0") +
      String(dt.getDate()).padStart(2, "0");
  }

  function epgFetch(pid, ymd) {
    if (!/^\d+$/.test(String(pid))) return;
    ymd = ymd || ymdStr(new Date());
    if ((Lx.epg.cache || {})[pid + "|" + ymd] || Lx.epg._fetching === pid + "|" + ymd) return;
    Lx.epg._fetching = pid + "|" + ymd;
    var x = new XMLHttpRequest();
    x.open("GET", "https://capi.yangshipin.cn/api/yspepg/program/" + pid + "/" + ymd, true);
    x.responseType = "arraybuffer";
    x.onload = function () {
      try {
        var progs = parseEpg(x.response);
        dbg("epg fetched " + pid + " " + ymd + " n=" + progs.length);
        if (progs.length) epgStore(pid, progs, ymd);
        // 浮窗开着则刷新显示
        if (Mx.sheet === "epg") renderEpgSheet();
      } catch (e) {}
      Lx.epg._fetching = "";
    };
    x.onerror = function () { Lx.epg._fetching = ""; };
    x.send();
  }

  function epgStore(pid, programs, ymd) {
    try { programs.sort(function (a, b) { return (a.s0 || 0) - (b.s0 || 0); }); } catch (e) {}
    for (var k = 0; k < programs.length; k++) {
      if (!programs[k].e0 && programs[k + 1] && programs[k + 1].s0) {
        programs[k].e0 = programs[k + 1].s0;
      }
    }
    ymd = ymd || ymdStr(new Date());
    var key = pid + "|" + ymd;
    if (programs.length && programs[0].s0) {
      var mid = programs[0].s0 + 12 * 3600;
      var dReal = new Date(mid * 1000);
      var realYmd = ymdStr(dReal);
      if (realYmd !== ymd) { ymd = realYmd; key = pid + "|" + ymd; }
    }
    Lx.epg.cache[key] = programs;
    if (Lx.currentPid === pid) updateNowProg();
  }

  function epgDayOffset() { return Lx.epg._day || 0; }
  function epgYmdOf(off) {
    var d = new Date();
    d.setDate(d.getDate() + (off || 0));
    return ymdStr(d);
  }
  function epgCurList() {
    return (Lx.epg.cache || {})[Lx.currentPid + "|" + epgYmdOf(epgDayOffset())];
  }

  function epgSync() {
    var pid = Lx.currentPid;
    if (!pid) return;
    var ymd = epgYmdOf(epgDayOffset());
    if ((Lx.epg.cache || {})[pid + "|" + ymd]) return;   // 已缓存 (浮窗打开时自会渲染)
    epgFetch(pid, ymd);
  }

  /* ================= 预约 (从 PC 版移植) ================= */

  function resLoad() {
    try {
      var a = JSON.parse(localStorage.getItem(RES_KEY) || "[]");
      return Array.isArray(a) ? a : [];
    } catch (e) { return []; }
  }
  function resSave(list) {
    try { localStorage.setItem(RES_KEY, JSON.stringify(list)); } catch (e) {}
    pyStatePush({ res: list });
  }
  function resHas(pid, s0) {
    var id = pid + "_" + s0;
    return resLoad().some(function (r) { return r.id === id; });
  }
  function resToggle(pid, s0, e0, name) {
    var id = pid + "_" + s0;
    var list = resLoad();
    var i = list.findIndex(function (r) { return r.id === id; });
    var had = i >= 0;
    if (had) list.splice(i, 1);
    else list.push({
      id: id, pid: String(pid), ch: chNameOf(pid), name: name || "",
      s0: s0, e0: e0 || 0, made: Date.now()
    });
    resSave(list);
    return !had;
  }

  function resTick() {
    var now = Math.floor(Date.now() / 1000);
    var list = resLoad();
    var changed = false;
    list = list.filter(function (r) {
      if (r.e0 && r.e0 < now - 15 * 60) { changed = true; return false; }
      if (!r.notified && r.s0 - 60 <= now && now < r.s0 + 5 * 60) {
        r.notified = 1;
        changed = true;
        resNotify(r);
      }
      return true;
    });
    if (changed) resSave(list);
  }

  function resNotify(r) {
    var card = Mx.rescard;
    if (!card) return;
    var name = document.getElementById("lxm-rc-name");
    var sub = document.getElementById("lxm-rc-sub");
    var bar = document.getElementById("lxm-rc-bar");
    card._res = r;
    if (name) name.textContent = r.name || "未知节目";
    if (sub) {
      var sec = Math.max(0, r.s0 - Math.floor(Date.now() / 1000));
      sub.innerHTML = r.ch + ' · <em>' + (sec <= 60 ? "正在开播" : sec < 3600 ?
        Math.round(sec / 60) + " 分钟后" : Math.floor(sec / 3600) + " 小时后开播") + '</em>';
    }
    if (bar) { bar.style.width = "100%"; setTimeout(function () { bar.style.width = "0%"; }, 40); }
    card.classList.add("show");
    clearTimeout(card._t);
    card._t = setTimeout(function () {
      card.classList.remove("show");
      // 用户无操作 -> 开播时自动跳转
    }, 12000);
    // 到点自动跳转 (若卡片未被关闭/点击)
    card._jumpAt = r.s0;
    clearTimeout(card._jump);
    card._jump = setInterval(function () {
      if (card._jumpAt && Math.floor(Date.now() / 1000) >= card._jumpAt &&
          card.classList.contains("show")) {
        dbg("res auto-jump " + r.pid);
        card.classList.remove("show");
        clearInterval(card._jump);
        switchChannel(r.pid);
      } else if (!card.classList.contains("show")) {
        clearInterval(card._jump);
      }
    }, 1000);
  }

  function bindResCard() {
    var card = Mx.rescard;
    if (!card) return;
    document.getElementById("lxm-rc-go").addEventListener("click", function () {
      var r = card._res;
      card.classList.remove("show");
      clearInterval(card._jump);
      if (r) switchChannel(r.pid);
    });
    document.getElementById("lxm-rc-x").addEventListener("click", function () {
      card.classList.remove("show");
      clearInterval(card._jump);
    });
  }

  setInterval(resTick, 20000);
  setTimeout(resTick, 3000);

  /* ================= 官方侧栏收割 (频道全量) ================= */

  function isPayChannel(official) {
    return /付费|VIP|限免/.test(String(official || ""));
  }
  function harvestOfficial() {
    var cont = document.querySelector(".tv-main-con-r-list-left");
    if (!cont) return 0;
    var els = Array.prototype.slice.call(cont.children).filter(function (e) { return e.tagName === "DIV"; });
    if (els.length < 30) return 0;
    var sb = els.map(function (e) { return (e.textContent || "").trim().replace(/\s+/g, ""); })
      .filter(function (t) { return !isPayChannel(t); });
    // 1) 校正已知频道 official 为官网按钮文字
    Lx.channels.forEach(function (c) {
      var hit = null;
      sb.forEach(function (t) {
        if (t.indexOf(c.official) > -1 && (!hit || Math.abs(t.length - c.official.length) < Math.abs(hit.length - c.official.length))) hit = t;
      });
      if (hit) c.official = hit;
    });
    // 2) 追加官网有、我们缺的频道 (data-pid -> 真实 pid, 可直接切)
    var seen = {};
    Lx.channels.forEach(function (c) { seen[c.official] = true; });
    var added = 0;
    els.forEach(function (e) {
      var txt = (e.textContent || "").trim().replace(/\s+/g, "");
      var pid = e.getAttribute("data-pid") || "";
      if (!txt || seen[txt] || !pid) return;
      seen[txt] = true;
      Lx.channels.push({ pid: pid, name: txt, official: txt, category: catOf({ name: txt }) });
      added++;
    });
    return added;
  }

  /* ================= 频道分类 ================= */

  function catOf(ch) {
    var n = String(ch.name || "");
    if (/^(央视频|央视|CCTV|CGTN)/.test(n)) return "央视";
    if (/卫视|频道$/.test(n) && !/央视|CCTV|CGTN/.test(n)) return "卫视";
    return "卫视";   // 未识别归卫视组 (侧栏收割的地方台)
  }
  function channelsOfCat(cat) {
    if (cat === "收藏") return Lx.channels.filter(function (c) { return favHas(c.pid); });
    return Lx.channels.filter(function (c) { return catOf(c) === cat; });
  }

  /* ================= 工具 ================= */

  function el(tag, attrs) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === "html") e.innerHTML = attrs[k];
      else if (k === "text") e.textContent = attrs[k];
      else e.setAttribute(k, attrs[k]);
    });
    return e;
  }

  var toastTimer = null;
  function toast(msg) {
    var t = Mx.toast;
    if (!t) return;
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove("show"); }, 2200);
  }
  function showHint(msg) {
    var h = Mx.hint;
    if (!h) return;
    h.textContent = msg;
    h.classList.add("show");
    clearTimeout(h._t);
    h._t = setTimeout(function () { h.classList.remove("show"); }, 2600);
  }
  function hideHint() {
    var h = Mx.hint;
    if (h) h.classList.remove("show");
  }

  /* ================= 移动端 UI (全部重写) ================= */

  var Mx = { sheet: null };   // sheet: 当前打开的抽屉 ("ch"|"epg"|null)

  var CSS =
    "#lxm-root{position:fixed;top:0;left:0;right:0;bottom:0;z-index:2147483002;background:transparent;" +
      "overflow:hidden;user-select:none;-webkit-user-select:none;" +
      "touch-action:none;font-family:system-ui,-apple-system,sans-serif}\n" +
    /* 防官方页 CSS 污染: 页面 button reset (padding 等) 会把 38px 按钮内容区挤到 ~6px,
       svg{max-width:100%} 再把图标压瘪 —— 文本(☆)不受影响所以"收藏正常其他极小"。
       此 reset 置于样式表最前, 具体规则随后正常覆盖 */
    "#lxm-root button{margin:0;padding:0;box-sizing:border-box;border:none;" +
      "-webkit-appearance:none;appearance:none}\n" +
    /* 上面的 reset 带 #lxm-root(1,0,1), 权重高于类选择器, 会把 .lxm-eg-res 的 padding/border 一起清零,
       导致节目单里"预约"按钮塌成纯文字、和"回看"胶囊不一致 —— 这里用同为 ID 前缀的 pill 类统一盒模型 */
    "#lxm-root .lxm-pill{box-sizing:border-box;display:inline-flex;align-items:center;" +
      "justify-content:center;min-width:52px;padding:6px 11px;border-radius:10px;" +
      "flex-shrink:0;background:rgba(79,124,255,.22);border:1px solid rgba(79,124,255,.45);" +
      "color:#9db8ff;font-size:12px;line-height:16px;font-family:inherit;font-weight:400;" +
      "letter-spacing:0;vertical-align:middle}\n" +
    "#lxm-root .lxm-pill.on{background:rgba(79,124,255,.55);" +
      "border-color:rgba(79,124,255,.85);color:#fff;font-weight:600}\n" +
    "#lxm-top .lxm-set svg{width:26px!important;height:26px!important;max-width:none!important;" +
      "max-height:none!important;display:block}\n" +
    "#lxm-exitdlg .lxm-exit-ic svg{width:24px!important;height:24px!important;max-width:none!important;" +
      "max-height:none!important;display:block}\n" +
    "#lxm-lock .lxm-lock-ico svg{width:20px!important;height:20px!important;max-width:none!important;" +
      "max-height:none!important;display:block}\n" +
    /* 顶部信息栏 (唯一的常驻信息+操作层: 时钟+频道信息+收藏+设置) */
    "#lxm-top{position:absolute;top:0;left:0;right:0;display:flex;align-items:center;gap:10px;" +
      "padding:12px 16px;padding-top:calc(12px + env(safe-area-inset-top));" +
      "background:linear-gradient(180deg,rgba(8,12,24,.72),rgba(8,12,24,.35) 70%,transparent);" +
      "opacity:0;pointer-events:none;transition:opacity .25s}\n" +
    "#lxm-top.show{opacity:1;pointer-events:auto}\n" +
    "#lxm-top .lxm-num{font-size:24px;font-weight:800;color:#fff;font-family:Consolas,monospace;" +
      "text-shadow:0 2px 8px rgba(0,0,0,.8)}\n" +
    "#lxm-top .lxm-name{flex:1;font-size:16px;font-weight:600;color:#eef2ff;min-width:0;" +
      "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-shadow:0 1px 6px rgba(0,0,0,.7)}\n" +
    "#lxm-top .lxm-prog{font-size:12px;color:#b9c8ec;overflow:hidden;text-overflow:ellipsis;" +
      "white-space:nowrap;max-width:36vw;text-shadow:0 1px 6px rgba(0,0,0,.7)}\n" +
    "#lxm-top .lxm-clock{font-size:13px;color:#9db4e8;font-family:Consolas,monospace;" +
      "flex-shrink:0;text-shadow:0 1px 6px rgba(0,0,0,.7)}\n" +
    "#lxm-top .lxm-fav{width:38px;height:38px;border:none;border-radius:12px;" +
      "background:rgba(20,28,48,.55);font-size:19px;color:#c9d6f2;" +
      "display:flex;align-items:center;justify-content:center;" +
      "flex-shrink:0;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}\n" +
    "#lxm-top .lxm-fav.on{color:#ffd25e;background:rgba(255,200,64,.18)}\n" +
    "#lxm-top .lxm-set{width:38px;height:38px;border:none;border-radius:12px;" +
      "background:rgba(20,28,48,.55);font-size:16px;color:#c9d6f2;" +
      "display:flex;align-items:center;justify-content:center;" +
      "flex-shrink:0;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}\n" +
    "#lxm-top .lxm-set:active{background:rgba(79,124,255,.4)}\n" +
    "#lxm-top .lxm-set.on{color:#8ab4ff;background:rgba(79,124,255,.30)}\n" +
    /* OSD (切台提示, 自动淡出) */
    "#lxm-osd{position:absolute;left:50%;top:38%;transform:translate(-50%,-50%);" +
      "text-align:center;pointer-events:none;opacity:0;transition:opacity .3s;z-index:9}\n" +
    "#lxm-osd.show{opacity:1}\n" +
    "#lxm-osd .lxm-osd-num{font-size:30px;font-weight:800;color:#fff;" +
      "text-shadow:0 2px 14px rgba(0,0,0,.9)}\n" +
    "#lxm-osd .lxm-osd-name{font-size:17px;color:#eef2ff;text-shadow:0 2px 10px rgba(0,0,0,.9)}\n" +
    "#lxm-osd .lxm-osd-sub{font-size:12px;color:#9db4e8;margin-top:2px}\n" +
    /* 加载圈 */
    "#lxm-spin{position:absolute;left:50%;top:50%;width:44px;height:44px;margin:-22px;" +
      "border-radius:50%;border:3px solid rgba(255,255,255,.16);border-top-color:#4f7cff;" +
      "animation:lxmspin .8s linear infinite;pointer-events:none;display:none;z-index:8}\n" +
    "#lxm-spin.show{display:block}\n" +
    "@keyframes lxmspin{to{transform:rotate(360deg)}}\n" +
    /* toast / hint */
    "#lxm-toast{position:absolute;left:50%;top:calc(64px + env(safe-area-inset-top));" +
      "transform:translate(-50%,-8px);max-width:86vw;padding:9px 16px;border-radius:12px;" +
      "background:rgba(12,17,30,.85);color:#e8eefc;font-size:13px;" +
      "backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);" +
      "border:1px solid rgba(120,160,255,.2);opacity:0;transition:all .2s;pointer-events:none;" +
      "z-index:12;text-align:center}\n" +
    "#lxm-toast.show{opacity:1;transform:translate(-50%,0)}\n" +
    "#lxm-hint{position:absolute;left:50%;bottom:calc(120px + env(safe-area-inset-bottom));" +
      "transform:translate(-50%,0);padding:9px 16px;border-radius:12px;" +
      "background:rgba(12,17,30,.85);color:#c9d6f2;font-size:12.5px;" +
      "backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);opacity:0;transition:opacity .25s;" +
      "pointer-events:none;z-index:12;text-align:center;max-width:86vw}\n" +
    "#lxm-hint.show{opacity:1}\n" +
    /* 音量手势反馈 */
    "#lxm-volpop{position:absolute;right:16px;top:50%;transform:translateY(-50%);" +
      "display:flex;flex-direction:column;align-items:center;gap:6px;padding:14px 10px;" +
      "border-radius:16px;background:rgba(12,17,30,.8);backdrop-filter:blur(12px);" +
      "-webkit-backdrop-filter:blur(12px);opacity:0;transition:opacity .2s;pointer-events:none;z-index:9}\n" +
    "#lxm-volpop.show{opacity:1}\n" +
    "#lxm-volpop .lxm-vp-track{width:4px;height:120px;background:rgba(255,255,255,.15);" +
      "border-radius:2px;position:relative;overflow:hidden}\n" +
    "#lxm-volpop .lxm-vp-fill{position:absolute;bottom:0;left:0;right:0;background:#4f7cff;border-radius:2px}\n" +
    "#lxm-volpop .lxm-vp-num{font-size:11px;color:#9db4e8;font-family:Consolas,monospace}\n" +
    /* 侧边浮窗壳 (频道右滑入 / EPG 左滑入, 全毛玻璃) */
    /* 注意: backdrop-filter/visibility 仅在 .open 时启用 —— 关闭态离屏模糊会持续
       采样全屏导致官方页渲染伪影/布局变形 (2026-09-17 修复) */
    ".lxm-side{position:absolute;top:0;bottom:0;width:52vw;max-width:440px;" +
      "width:min(52vw,440px);" +
      "background:rgba(14,20,38,.60);" +
      "display:flex;flex-direction:column;z-index:10;visibility:hidden;" +
      "transition:transform .26s cubic-bezier(.32,.72,.33,1),visibility 0s linear .26s}\n" +
    ".lxm-side.right{right:0;border-left:1px solid rgba(140,170,255,.20);" +
      "border-radius:24px 0 0 24px;transform:translateX(102%)}\n" +
    ".lxm-side.left{left:0;border-right:1px solid rgba(140,170,255,.20);" +
      "border-radius:0 24px 24px 0;transform:translateX(-102%)}\n" +
    ".lxm-side.open{transform:translateX(0);visibility:visible;" +
      "backdrop-filter:blur(28px) saturate(1.5);-webkit-backdrop-filter:blur(28px) saturate(1.5);" +
      "transition:transform .26s cubic-bezier(.32,.72,.33,1),visibility 0s}\n" +
    ".lxm-side .lxm-sh-body{flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;" +
      "touch-action:pan-y;padding:0 8px calc(14px + env(safe-area-inset-bottom))}\n" +
    /* 顶部 Tab 条 (频道/EPG 共用: 等宽分段控制, 全部可见) */
    ".lxm-tabs{display:flex;gap:6px;padding:calc(10px + env(safe-area-inset-top)) 12px 8px;" +
      "flex-shrink:0;touch-action:pan-x}\n" +
    ".lxm-tab2{flex:1;min-width:0;padding:9px 6px;border-radius:12px;border:none;position:relative;" +
      "background:rgba(40,52,88,.38);color:#9db4e8;font-size:13.5px;font-weight:500;" +
      "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center;" +
      "display:flex;align-items:center;justify-content:center;gap:5px}\n" +
    ".lxm-tab2.on{background:rgba(79,124,255,.5);color:#fff;font-weight:700;" +
      "box-shadow:0 2px 14px rgba(79,124,255,.35)}\n" +
    ".lxm-tab2 i{font-style:normal;font-size:10.5px;opacity:.7;display:inline-block;margin:0;" +
      "font-variant-numeric:tabular-nums}\n" +
    /* 预约角标: 绝对定位到右侧, 让"预约"两个字在按钮里真正居中 */
    ".lxm-tab2 b{position:absolute;right:7px;top:50%;transform:translateY(-50%);" +
      "min-width:14px;padding:0 4px;border-radius:8px;background:rgba(79,124,255,.55);" +
      "font-size:10px;line-height:14px;color:#fff;font-weight:500}\n" +
    /* 频道行 */
    ".lxm-ch{display:flex;align-items:center;gap:12px;padding:8px 12px;border-radius:12px}\n" +
    ".lxm-ch:active{background:rgba(79,124,255,.18)}\n" +
    ".lxm-ch.on{background:linear-gradient(90deg,rgba(79,124,255,.3),rgba(79,124,255,.05))}\n" +
    ".lxm-ch .lxm-ch-n{width:30px;font-size:16px;font-weight:700;color:#7d9bff;" +
      "font-family:Consolas,monospace;text-align:center;flex-shrink:0}\n" +
    ".lxm-ch .lxm-ch-t{flex:1;font-size:15.5px;color:#eef2ff;overflow:hidden;text-overflow:ellipsis;" +
      "white-space:nowrap}\n" +
    ".lxm-ch .lxm-ch-live{width:6px;height:6px;border-radius:50%;background:#ff4d5e;" +
      "box-shadow:0 0 6px #ff4d5e;flex-shrink:0}\n" +
    ".lxm-ch .lxm-ch-fav{width:32px;height:32px;border:none;border-radius:11px;" +
      "background:transparent;font-size:16px;color:#6b7fae;flex-shrink:0}\n" +
    ".lxm-ch .lxm-ch-fav.on{color:#ffd25e}\n" +
    ".lxm-empty{padding:40px 20px;text-align:center;color:#6b7fae;font-size:13.5px}\n" +
    /* EPG 行 */
    ".lxm-epgrow{display:flex;align-items:center;gap:10px;padding:7px 12px;border-radius:11px}\n" +
    ".lxm-epgrow:active{background:rgba(79,124,255,.15)}\n" +
    ".lxm-epgrow.live{background:linear-gradient(90deg,rgba(255,77,94,.18),rgba(255,77,94,.03))}\n" +
    ".lxm-epgrow.past{opacity:.45}\n" +
    ".lxm-epgrow.past.ck{opacity:.82}\n" +
    ".lxm-epgrow .lxm-eg-ck{padding:6px 11px;border-radius:10px;flex-shrink:0;" +
      "background:rgba(79,124,255,.22);border:1px solid rgba(79,124,255,.45);" +
      "color:#9db8ff;font-size:12px}\n" +
    ".lxm-epgrow .lxm-eg-t{width:88px;flex-shrink:0;font-size:11.5px;color:#7d9bff;" +
      "font-family:Consolas,monospace}\n" +
    ".lxm-epgrow .lxm-eg-n{flex:1;font-size:14px;color:#e8eefc;overflow:hidden;text-overflow:ellipsis;" +
      "white-space:nowrap}\n" +
    ".lxm-epgrow.live .lxm-eg-n{color:#ffb3bb}\n" +
    ".lxm-epgrow .lxm-eg-res{padding:6px 11px;border-radius:10px;flex-shrink:0;" +
      "background:rgba(79,124,255,.22);border:1px solid rgba(79,124,255,.45);" +
      "color:#9db8ff;font-size:12px}\n" +
    ".lxm-epgrow .lxm-eg-res.on{background:rgba(79,124,255,.55);" +
      "border-color:rgba(79,124,255,.85);color:#fff}\n" +
    /* 预约行 */
    ".lxm-resrow{display:flex;align-items:center;gap:10px;padding:8px 12px;border-radius:11px}\n" +
    ".lxm-resrow:active{background:rgba(79,124,255,.15)}\n" +
    ".lxm-resrow .lxm-rr-main{flex:1;min-width:0}\n" +
    ".lxm-resrow .lxm-rr-ch{font-size:11px;color:#7d9bff}\n" +
    ".lxm-resrow .lxm-rr-name{font-size:14.5px;color:#eef2ff;overflow:hidden;text-overflow:ellipsis;" +
      "white-space:nowrap}\n" +
    ".lxm-resrow .lxm-rr-when{font-size:11.5px;color:#9db4e8}\n" +
    ".lxm-resrow .lxm-rr-when em{font-style:normal;color:#ffd25e}\n" +
    ".lxm-resrow .lxm-rr-x{width:34px;height:34px;border:none;border-radius:10px;" +
      "background:rgba(40,55,95,.4);color:#ff8a94;font-size:15px;flex-shrink:0}\n" +
    /* 预约提醒横幅 (时间到弹出, 自动跳转) */
    "#lxm-rescard{position:absolute;left:50%;top:calc(18px + env(safe-area-inset-top));" +
      "transform:translate(-50%,-16px);width:92vw;max-width:420px;padding:13px 16px;" +
      "width:min(92vw,420px);" +
      "background:rgba(16,22,40,.68);border:1px solid rgba(140,170,255,.26);" +
      "border-radius:20px;backdrop-filter:blur(30px) saturate(1.6);" +
      "-webkit-backdrop-filter:blur(30px) saturate(1.6);" +
      "box-shadow:0 10px 36px rgba(0,0,0,.5),0 0 24px rgba(79,124,255,.12);" +
      "display:flex;align-items:center;gap:12px;opacity:0;pointer-events:none;" +
      "transition:opacity .25s,transform .25s;z-index:13}\n" +
    "#lxm-rescard.show{opacity:1;transform:translate(-50%,0);pointer-events:auto}\n" +
    "#lxm-rescard .lxm-rc-ico{width:42px;height:42px;border-radius:13px;flex-shrink:0;" +
      "background:linear-gradient(135deg,rgba(255,170,60,.3),rgba(255,90,120,.28));" +
      "display:flex;align-items:center;justify-content:center;font-size:20px}\n" +
    "#lxm-rescard .lxm-rc-main{flex:1;min-width:0}\n" +
    "#lxm-rescard .lxm-rc-tag{font-size:10.5px;color:#ffb86b;font-weight:700;" +
      "letter-spacing:.5px;margin-bottom:1px}\n" +
    "#lxm-rescard .lxm-rc-name{font-size:14.5px;font-weight:600;color:#fff;" +
      "overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n" +
    "#lxm-rescard .lxm-rc-sub{font-size:11.5px;color:#9db4e8;overflow:hidden;" +
      "text-overflow:ellipsis;white-space:nowrap}\n" +
    "#lxm-rescard .lxm-rc-sub em{font-style:normal;color:#ffd25e;font-weight:600}\n" +
    "#lxm-rescard .lxm-rc-go{padding:9px 18px;border-radius:12px;border:none;flex-shrink:0;" +
      "background:linear-gradient(135deg,#4f7cff,#7d5cff);color:#fff;font-size:13.5px;" +
      "font-weight:600;box-shadow:0 4px 16px rgba(79,124,255,.4)}\n" +
    "#lxm-rescard .lxm-rc-x{position:absolute;right:8px;top:8px;width:24px;height:24px;" +
      "border:none;background:transparent;color:#6b7fae;font-size:13px}\n" +
    "#lxm-rescard .lxm-rc-bar{position:absolute;left:0;bottom:0;height:3px;border-radius:0 0 20px 20px;" +
      "background:linear-gradient(90deg,#4f7cff,#ff9d5c);transition:width 12s linear}\n" +
    ".lxm-set{padding:2px 16px}\n" +
    ".lxm-setrow{display:flex;align-items:center;justify-content:space-between;gap:12px;" +
      "padding:14px 0;border-bottom:1px solid rgba(120,160,255,.1)}\n" +
    ".lxm-setrow label{font-size:14.5px;color:#e8eefc;display:flex;align-items:center;gap:10px}\n" +
    ".lxm-setrow .lxm-sw{width:46px;height:26px;border-radius:13px;background:rgba(40,55,95,.6);" +
      "position:relative;transition:background .18s;flex-shrink:0}\n" +
    ".lxm-setrow .lxm-sw:after{content:'';position:absolute;top:3px;left:3px;width:20px;height:20px;" +
      "border-radius:50%;background:#9db4e8;transition:transform .18s,background .18s}\n" +
    ".lxm-setrow .lxm-sw.on{background:rgba(79,124,255,.55)}\n" +
    ".lxm-setrow .lxm-sw.on:after{transform:translateX(20px);background:#fff}\n" +
    ".lxm-setrow .lxm-fit{display:flex;gap:6px}\n" +
    ".lxm-setrow .lxm-fit button{padding:8px 14px;border-radius:10px;border:none;" +
      "background:rgba(40,55,95,.42);color:#9db4e8;font-size:12.5px}\n" +
    ".lxm-setrow .lxm-fit button.on{background:rgba(79,124,255,.5);color:#fff}\n" +
    ".lxm-setrow .lxm-setbtn{padding:8px 16px;border-radius:11px;border:none;" +
      "background:rgba(79,124,255,.28);color:#8fb0ff;font-size:12.5px;font-weight:500}\n" +
    ".lxm-setrow .lxm-setbtn:active{background:rgba(79,124,255,.5);color:#fff}\n" +
    ".lxm-set-tip{padding:14px 0 30px;font-size:11.5px;color:#6b7fae;line-height:1.7}\n" +
    /* TV D-pad 焦点 (10-foot 可见性: 亮框+放大) */
    ".lxm-focus{outline:3px solid #7da2ff !important;outline-offset:2px;" +
      "box-shadow:0 0 24px rgba(125,162,255,.55) !important;" +
      "transform:scale(1.04);transition:transform .12s}\n" +
    ".lxm-tab2.lxm-focus{background:rgba(79,124,255,.55);color:#fff}\n" +
    ".lxm-ch.lxm-focus{background:rgba(79,124,255,.22)}\n" +
    /* 屏幕锁: 全屏透明层吞手势, 视觉面板退化为左上角小锁 pill (不挡画面中央) */
    "#lxm-lock{position:absolute;top:0;left:0;right:0;bottom:0;z-index:40;display:none;background:transparent}\n" +
    "#lxm-lock.show{display:block}\n" +
    "#lxm-lock .lxm-lock-pill{position:absolute;left:14px;top:calc(14px + env(safe-area-inset-top));" +
      "display:flex;align-items:center;gap:9px;padding:9px 14px;border-radius:19px;" +
      "background:rgba(12,17,30,.72);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);" +
      "border:1px solid rgba(140,170,255,.28);box-shadow:0 6px 22px rgba(0,0,0,.42)}\n" +
    "#lxm-lock .lxm-lock-ico{width:22px;height:22px;display:flex;align-items:center;" +
      "justify-content:center;color:#fff}\n" +
    "#lxm-lock .lxm-lock-hint{font-size:12px;color:#c9d6f2;letter-spacing:1px;white-space:nowrap}\n" +
    "#lxm-lock.pulse .lxm-lock-ico{animation:lxmPulse 1.7s ease-in-out infinite}\n" +
    "@keyframes lxmPulse{0%,100%{transform:scale(1)}50%{transform:scale(1.08)}}\n" +
    /* 分区手势 OSD (亮度/音量档位, 水平条) */
    "#lxm-zoneosd{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);" +
      "width:52vw;max-width:300px;padding:16px 20px;border-radius:18px;display:flex;flex-direction:column;" +
      "width:min(52vw,300px);" +
      "gap:10px;align-items:center;z-index:22;opacity:0;pointer-events:none;transition:opacity .15s;" +
      "background:rgba(12,17,30,.85);backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);" +
      "border:1px solid rgba(140,170,255,.22)}\n" +
    "#lxm-zoneosd.show{opacity:1}\n" +
    "#lxm-zoneosd .lxm-zo-title{font-size:12.5px;color:#9db4e8;display:flex;align-items:center;gap:8px}\n" +
    "#lxm-zoneosd .lxm-zo-track{width:100%;height:8px;border-radius:4px;overflow:hidden;" +
      "background:rgba(255,255,255,.14)}\n" +
    "#lxm-zoneosd .lxm-zo-fill{height:100%;border-radius:4px;" +
      "background:linear-gradient(90deg,#4f7cff,#7d5cff);transition:width .08s linear}\n" +
    "#lxm-zoneosd .lxm-zo-num{font-size:13px;color:#e8eefc;font-family:Consolas,monospace}\n" +
    /* 退出面板 (BACK 全关后弹出: 听电视/小窗/设置/重启/退出; 第二次 BACK 直接退出) */
    "#lxm-exitdlg{position:absolute;left:0;right:0;bottom:0;z-index:24;" +
      "padding:18px 14px calc(18px + env(safe-area-inset-bottom));" +
      "background:rgba(12,17,30,.82);backdrop-filter:blur(30px) saturate(1.5);" +
      "-webkit-backdrop-filter:blur(30px) saturate(1.5);" +
      "border-top:1px solid rgba(140,170,255,.22);box-shadow:0 -12px 40px rgba(0,0,0,.5);" +
      "transform:translateY(112%);transition:transform .28s cubic-bezier(.32,.72,.33,1)," +
      "visibility 0s linear .28s;visibility:hidden}\n" +
    "#lxm-exitdlg.show{transform:translateY(0);visibility:visible;" +
      "transition:transform .28s cubic-bezier(.32,.72,.33,1),visibility 0s}\n" +
    "#lxm-exitdlg .lxm-exit-t{font-size:11px;color:#9db4e8;text-align:center;margin-bottom:14px;" +
      "letter-spacing:1px;opacity:.85}\n" +
    "#lxm-exitdlg .lxm-exit-grid{display:flex;gap:8px;justify-content:center;flex-wrap:wrap}\n" +
    "#lxm-exitdlg .lxm-exit-btn{width:86px;height:78px;border-radius:18px;" +
      "border:1px solid rgba(140,170,255,.16);" +
      "display:flex;flex-direction:column;align-items:center;justify-content:center;gap:7px;" +
      "background:rgba(40,52,88,.42);color:#dbe6ff;font-size:11.5px;font-weight:500;flex-shrink:0}\n" +
    "#lxm-exitdlg .lxm-exit-btn:active{background:rgba(79,124,255,.55);color:#fff;border-color:transparent}\n" +
    "#lxm-exitdlg .lxm-exit-btn .lxm-exit-ic{display:flex;align-items:center;" +
      "justify-content:center;line-height:1}\n" +
    "#lxm-exitdlg .lxm-exit-btn.dang{color:#ff9aa4}\n" +
    "#lxm-exitdlg .lxm-exit-btn.dang:active{background:rgba(255,90,110,.38);color:#fff}\n";

  var M = { cat: "央视", epgTab: 0 };

  /* 线性图标 (24 栅格, stroke=currentColor, 毛玻璃按钮内白色渲染) */
  function lxIcon(n, px) {
    var SZ = px || 20;
    var P = {
      lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
      listen: '<path d="M7 11a5 5 0 0 1 10 0"/>' +
        '<rect x="4" y="11" width="5" height="8.5" rx="2.5"/>' +
        '<rect x="15" y="11" width="5" height="8.5" rx="2.5"/>',
      pip: '<rect x="3" y="5" width="18" height="14" rx="2"/>' +
        '<rect x="10" y="9" width="7" height="5.4" rx="1" fill="currentColor" stroke="none"/>',
      set: '<path d="M3 7h18M3 12h18M3 17h18"/>' +
        '<circle cx="9" cy="7" r="2.2" fill="currentColor" stroke="none"/>' +
        '<circle cx="15" cy="12" r="2.2" fill="currentColor" stroke="none"/>' +
        '<circle cx="8" cy="17" r="2.2" fill="currentColor" stroke="none"/>',
      restart: '<polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/>',
      exit: '<path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><path d="M12 2v10"/>'
    };
    return '<svg viewBox="0 0 24 24" width="' + SZ + '" height="' + SZ + '" fill="none" ' +
      'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ' +
      'aria-hidden="true" style="pointer-events:none">' + (P[n] || "") + "</svg>";
  }

  function buildUI() {
    var style = el("style", { id: "lxm-style" });
    style.textContent = CSS;
    document.head.appendChild(style);

    var root = el("div", { id: "lxm-root" });

    var top = el("div", { id: "lxm-top", html:
      '<span class="lxm-num">--</span>' +
      '<span class="lxm-name">--</span>' +
      '<span class="lxm-prog">正在直播</span>' +
      '<span class="lxm-clock" id="lxm-clock">--:--</span>' +
      '<button class="lxm-set" id="lxm-lockbtn">' + lxIcon("lock", 26) + '</button>' +
      '<button class="lxm-set" id="lxm-listenbtn">' + lxIcon("listen", 26) + '</button>' +
      '<button class="lxm-set" id="lxm-pipbtn">' + lxIcon("pip", 26) + '</button>' +
      '<button class="lxm-fav" id="lxm-fav">☆</button>' +
      '<button class="lxm-set" id="lxm-topset">' + lxIcon("set", 26) + '</button>' });

    var osd = el("div", { id: "lxm-osd", html:
      '<div class="lxm-osd-num">00</div><div class="lxm-osd-name">--</div>' +
      '<div class="lxm-osd-sub">正在直播</div>' });

    var spin = el("div", { id: "lxm-spin" });
    var toastEl = el("div", { id: "lxm-toast" });
    var hint = el("div", { id: "lxm-hint" });

    var volpop = el("div", { id: "lxm-volpop", html:
      '<div class="lxm-vp-track"><div class="lxm-vp-fill" id="lxm-vp-fill"></div></div>' +
      '<span class="lxm-vp-num" id="lxm-vp-num">100</span>' });

    root.appendChild(top);
    root.appendChild(osd);
    root.appendChild(spin);
    root.appendChild(toastEl);
    root.appendChild(hint);
    root.appendChild(volpop);

    // 预约提醒横幅
    var rescard = el("div", { id: "lxm-rescard", html:
      '<div class="lxm-rc-ico">⏰</div>' +
      '<div class="lxm-rc-main">' +
        '<div class="lxm-rc-tag">预约提醒 · 即将开播</div>' +
        '<div class="lxm-rc-name" id="lxm-rc-name">--</div>' +
        '<div class="lxm-rc-sub" id="lxm-rc-sub">--</div>' +
      '</div>' +
      '<button class="lxm-rc-go" id="lxm-rc-go">去观看</button>' +
      '<button class="lxm-rc-x" id="lxm-rc-x">✕</button>' +
      '<div class="lxm-rc-bar" id="lxm-rc-bar"></div>' });
    root.appendChild(rescard);

    // 侧边浮窗: 频道 (左, 3 Tab: 央视/卫视/收藏)
    var chSheet = el("div", { class: "lxm-side left", id: "lxm-ch-sheet", html:
      '<div class="lxm-tabs" id="lxm-cats"></div>' +
      '<div class="lxm-sh-body" id="lxm-ch-body"></div>' });
    root.appendChild(chSheet);

    // 侧边浮窗: EPG (右, Tab: 今天/明天/周X/预约)
    var epgSheet = el("div", { class: "lxm-side right", id: "lxm-epg-sheet", html:
      '<div class="lxm-tabs" id="lxm-epgtabs"></div>' +
      '<div class="lxm-sh-body" id="lxm-epg-body"></div>' });
    root.appendChild(epgSheet);

    // 侧边浮窗: 设置 (右)
    var setSheet = el("div", { class: "lxm-side right", id: "lxm-set-sheet", html:
      '<div class="lxm-tabs"><button class="lxm-tab2 on" style="flex:1">设置</button></div>' +
      '<div class="lxm-sh-body lxm-set" id="lxm-set-body">' +
        '<div class="lxm-setrow"><label>启动恢复上次频道</label>' +
          '<div class="lxm-sw on" id="lxm-s-resume"></div></div>' +
        '<div class="lxm-setrow"><label>最高画质</label>' +
          '<div class="lxm-sw on" id="lxm-s-hq"></div></div>' +
        '<div class="lxm-setrow"><label>画面模式</label>' +
          '<div class="lxm-fit"><button data-v="contain" class="on" id="lxm-fit-contain">完整</button>' +
          '<button data-v="cover" id="lxm-fit-cover">铺满</button></div></div>' +
        '<div class="lxm-setrow"><label>换台方向 (上滑/上键)</label>' +
          '<div class="lxm-fit" id="lxm-s-chdir">' +
          '<button data-v="prev" id="lxm-chdir-prev">上一台</button>' +
          '<button data-v="next" id="lxm-chdir-next">下一台</button></div></div>' +
        '<div class="lxm-set-tip">手势: 点左屏=频道 · 点右屏=节目单<br>' +
          '点中间=顶栏 · 双击左右=切台 · 双击中间=暂停<br>' +
          '竖滑: 左=亮度 · 中=音量 · 右=切台 · 两指点=静音<br>' +
          '返回键呼出 听电视/小窗/设置/重启/退出</div>' +
      '</div>' });
    root.appendChild(setSheet);

    // 分区手势 OSD (亮度/音量)
    var zoneosd = el("div", { id: "lxm-zoneosd", html:
      '<div class="lxm-zo-title">—</div>' +
      '<div class="lxm-zo-track"><div class="lxm-zo-fill" style="width:50%"></div></div>' +
      '<div class="lxm-zo-num">--</div>' });

    // 屏幕锁 (透明全屏吞手势 + 侧边小锁 pill, 双按解锁; BACK 优先解锁)
    var lock = el("div", { id: "lxm-lock", html:
      '<div class="lxm-lock-pill"><span class="lxm-lock-ico">' + lxIcon("lock", 20) + '</span>' +
      '<span class="lxm-lock-hint">双按解锁</span></div>' });

    // BACK 退出面板 (简洁毛玻璃: 单行小按钮, 线性图标)
    var exitdlg = el("div", { id: "lxm-exitdlg", html:
      '<div class="lxm-exit-t">再次按返回键退出 · 选择操作</div>' +
      '<div class="lxm-exit-grid">' +
        '<button class="lxm-exit-btn" data-act="listen"><span class="lxm-exit-ic">' + lxIcon("listen", 24) + '</span>听电视</button>' +
        '<button class="lxm-exit-btn" data-act="pip"><span class="lxm-exit-ic">' + lxIcon("pip", 24) + '</span>小窗</button>' +
        '<button class="lxm-exit-btn" data-act="set"><span class="lxm-exit-ic">' + lxIcon("set", 24) + '</span>设置</button>' +
        '<button class="lxm-exit-btn" data-act="restart"><span class="lxm-exit-ic">' + lxIcon("restart", 24) + '</span>重启</button>' +
        '<button class="lxm-exit-btn dang" data-act="exit"><span class="lxm-exit-ic">' + lxIcon("exit", 24) + '</span>退出</button>' +
      '</div>' });

    root.appendChild(zoneosd);
    root.appendChild(lock);
    root.appendChild(exitdlg);

    document.body.appendChild(root);

    Mx.root = root; Mx.top = top; Mx.osd = osd; Mx.spin = spin;
    Mx.toast = toastEl; Mx.hint = hint; Mx.volpop = volpop;
    Mx.chSheet = chSheet; Mx.epgSheet = epgSheet; Mx.setSheet = setSheet;
    Mx.rescard = rescard;
    Mx.zoneosd = zoneosd; Mx.lock = lock; Mx.exitdlg = exitdlg;

    // root 滚动守卫: #lxm-root 是 fixed 全屏壳, 任何滚动都是 focus/scrollIntoView
    // 误滚 overflow:hidden 容器所致 (表现为整个 overlay 上移), 一律立刻归零
    Mx.root.addEventListener("scroll", function () {
      if (Mx.root.scrollTop || Mx.root.scrollLeft) {
        dbg("root scroll reset " + Mx.root.scrollTop + "/" + Mx.root.scrollLeft);
        Mx.root.scrollTop = 0; Mx.root.scrollLeft = 0;
      }
    });

    // 调试信标: 每 800ms 把实时状态经 dbg() 打 logcat (LXBridge:D), 不做 DOM 文本展示
    var _dbgT = 0;
    function syncDbg() {
      var v = "none";
      if (Lx.video) v = Lx.video.paused ? "pause" : "play";
      var s = "ctrl=" + (Mx.top.classList.contains("show") ? 1 : 0) +
              " lock=" + (Lx.locked ? 1 : 0) +
              " pip=" + (Lx.pip ? 1 : 0) +
              " list=" + (Lx.listening ? 1 : 0) +
              " tv=" + (Lx.isTV ? 1 : 0) +
              " sheet=" + (Mx.sheet || "-") +
              " chUp=" + (cfg.chUp || "prev") +
              " ch=" + Lx.currentPid + " v=" + v +
              " w=" + window.innerWidth + " dpr=" + window.devicePixelRatio +
              " e=" + (exitDialogOpen() ? 1 : 0);
      {
        // svg 实际渲染尺寸探针: 排查官方页 CSS 盖掉 svg width/height 属性
        var _sv = document.querySelector("#lxm-lockbtn svg");
        if (_sv) {
          var _cr = _sv.getBoundingClientRect();
          var _bt = document.getElementById("lxm-lockbtn");
          var _br2 = _bt.getBoundingClientRect();
          s += " svg=" + Math.round(_cr.width) + "x" + Math.round(_cr.height) +
               "/mw=" + getComputedStyle(_sv).maxWidth +
               " btn=" + Math.round(_br2.width) + "x" + Math.round(_br2.height);
        }
        if (Mx.sheet === "set") {
          var _bp = document.getElementById("lxm-chdir-prev");
          var _bn = document.getElementById("lxm-chdir-next");
          if (_bp && _bn) {
            var _rp = _bp.getBoundingClientRect(), _rn = _bn.getBoundingClientRect();
            s += " dir=" + Math.round(_rp.left + _rp.width / 2) + "," + Math.round(_rp.top + _rp.height / 2) +
                 "|" + Math.round(_rn.left + _rn.width / 2) + "," + Math.round(_rn.top + _rn.height / 2);
          }
        }
        if (Mx.top.classList.contains("show")) {
          var _pb = document.getElementById("lxm-pipbtn");
          if (_pb) {
            var _pr2 = _pb.getBoundingClientRect();
            s += " pipbtn=" + Math.round(_pr2.left + _pr2.width / 2) + "," + Math.round(_pr2.top + _pr2.height / 2);
          }
        }
      }
      if (Mx.sheet) {
        // 几何诊断: rs=root 滚动偏移 (恒应为 0/0), sheet=抽屉矩形 (top 应为 0)
        s += " rs=" + Mx.root.scrollTop + "/" + Mx.root.scrollLeft + " ivh=" + window.innerHeight;
        var _sh = document.querySelector(".lxm-side.open");
        if (_sh) {
          var _sr = _sh.getBoundingClientRect();
          var _bd = _sh.querySelector(".lxm-sh-body");
          s += " sheet=" + Math.round(_sr.left) + "," + Math.round(_sr.top) + "," +
               Math.round(_sr.width) + "x" + Math.round(_sr.height);
          if (_bd) s += " body=" + _bd.scrollHeight + "/" + _bd.clientHeight;
        }
      }
      if (exitDialogOpen()) {
        var _q = [["set", 1], ["restart", 1], ["exit", 1]];
        for (var _k = 0; _k < _q.length; _k++) {
          var _bn = document.querySelector('[data-act="' + _q[_k][0] + '"]');
          if (_bn) { var _rr = _bn.getBoundingClientRect();
            s += " " + _q[_k][0] + "=" + Math.round(_rr.left + _rr.width / 2) + "," +
                 Math.round(_rr.top + _rr.height / 2); }
        }
      }
      if (++_dbgT % 2 === 0) dbg("S " + s);
    }
    setInterval(syncDbg, 800);

    // 顶栏时钟
    var clockEl = document.getElementById("lxm-clock");
    function tickClock() {
      var d = new Date();
      var hh = ("0" + d.getHours()).slice(-2), mm = ("0" + d.getMinutes()).slice(-2);
      if (clockEl) clockEl.textContent = hh + ":" + mm;
    }
    tickClock();
    setInterval(tickClock, 15000);

    bindTouch();
    bindSheets();
  }

  /* ================= 顶栏显隐 (tap C 开关, 自动隐藏) ================= */

  var ctrlTimer = null;
  function showCtrl() {
    closeSheet();
    clearTimeout(ctrlTimer);
    Mx.top.classList.add("show");
    updateNowProg();
    ctrlTimer = setTimeout(hideCtrl, cfg.autoHide + 3200);
  }
  function hideCtrl() {
    clearTimeout(ctrlTimer);
    Mx.top.classList.remove("show");
  }
  function ctrlVisible() {
    return Mx.top.classList.contains("show");
  }

  /* ================= OSD / 状态 ================= */

  var osdTimer = null;
  function showOSD(name, sub) {
    Mx.osd.querySelector(".lxm-osd-num").textContent = chNumLabel();
    Mx.osd.querySelector(".lxm-osd-name").textContent = name || chNameOf(Lx.currentPid);
    Mx.osd.querySelector(".lxm-osd-sub").textContent = sub || "正在直播";
    Mx.osd.classList.add("show");
    clearTimeout(osdTimer);
    osdTimer = setTimeout(function () { Mx.osd.classList.remove("show"); }, 1600);
  }

  function showSpin(on) {
    if (on) Mx.spin.classList.add("show");
    else Mx.spin.classList.remove("show");
  }

  function setChLabel() {
    var num = Mx.top.querySelector(".lxm-num");
    var name = Mx.top.querySelector(".lxm-name");
    if (num) num.textContent = chNumLabel();
    if (name) name.textContent = chNameOf(Lx.currentPid);
    var fav = document.getElementById("lxm-fav");
    if (fav) {
      fav.textContent = favHas(Lx.currentPid) ? "★" : "☆";
      fav.classList.toggle("on", favHas(Lx.currentPid));
    }
  }

  function markActive() {
    var body = document.getElementById("lxm-ch-body");
    if (!body) return;
    Array.prototype.forEach.call(body.querySelectorAll(".lxm-ch"), function (it) {
      it.classList.toggle("on", it.dataset.pid === Lx.currentPid);
    });
    setChLabel();
  }

  function nowProgOf(pid) {
    var now = Math.floor(Date.now() / 1000);
    var cur = "";
    [epgYmdOf(0), epgYmdOf(-1)].some(function (ymd) {
      var list = (Lx.epg.cache || {})[pid + "|" + ymd];
      if (!list) return false;
      for (var i = 0; i < list.length; i++) {
        if (list[i].s0 <= now && (!list[i].e0 || now < list[i].e0)) {
          cur = list[i].name || ""; return true;
        }
      }
      return false;
    });
    return cur;
  }
  function updateNowProg() {
    var cur = nowProgOf(Lx.currentPid);
    dbg("nowprog: " + (cur || "-"));
    var p = Mx.top.querySelector(".lxm-prog");
    if (p) p.textContent = cur || "正在直播";
  }
  setInterval(updateNowProg, 30000);

  /* ================= 音量 (统一走系统 STREAM_MUSIC, JS 侧镜像同步) ================= */

  var sysVol = { cur: -1, max: 15 };   // 系统音量缓存 (启动预取; -1 = 未就绪)

  function getSysVol(cb) {
    var api = pyApi();
    if (!api || !api.get_volume) { cb(false); return; }
    api.get_volume().then(function (r) {
      try {
        var j = (typeof r === "string") ? JSON.parse(r) : r;
        if (j && typeof j.cur === "number") {
          sysVol.cur = j.cur; sysVol.max = j.max || 15;
          cfg.volume = Math.max(0, Math.min(1, sysVol.cur / sysVol.max));
          if (cfg.volume === 0) cfg.muted = true;
          else if (cfg.muted && cfg.volume > 0) cfg.muted = false;
          cb(true); return;
        }
      } catch (e) {}
      cb(false);
    }).catch(function () { cb(false); });
  }

  function volStep() {
    return sysVol.max > 0 ? Math.max(1, Math.round(sysVol.max * 0.1)) : 1;   // ~10% 一档
  }

  /* 以系统档位步进 (units=±n); 缓存未就绪时先预取再续 */
  function stepVolume(units) {
    if (sysVol.cur < 0) { getSysVol(function () { stepVolume(units); }); return; }
    applySystemVol(sysVol.cur + units);
  }

  function applySystemVol(t) {
    t = Math.max(0, Math.min(sysVol.max, t));
    if (t === sysVol.cur) return;
    sysVol.cur = t;
    cfg.volume = sysVol.max ? t / sysVol.max : 1;
    cfg.muted = cfg.volume === 0;
    saveCfg();
    var api = pyApi();
    if (api && api.set_volume) api.set_volume(String(t));
    if (Lx.video) { Lx.video.muted = cfg.muted; Lx.video.volume = 1; }   // 单旋钮=系统流, 元素恒满增益防双倍衰减
    showVolPop();
    setChLabel();
  }

  var volPopT = null;
  function showVolPop() {
    var fill = document.getElementById("lxm-vp-fill");
    var num = document.getElementById("lxm-vp-num");
    var pct = cfg.muted ? 0 : Math.round(cfg.volume * 100);
    if (fill) fill.style.height = pct + "%";
    if (num) num.textContent = pct;
    Mx.volpop.classList.add("show");
    clearTimeout(volPopT);
    volPopT = setTimeout(function () { Mx.volpop.classList.remove("show"); }, 900);
  }

  function toggleMute() {
    cfg.muted = !cfg.muted;
    if (Lx.video) Lx.video.muted = cfg.muted;
    saveCfg(); setChLabel();
    toast(cfg.muted ? "已静音" : "已开启声音");
  }

  /* ================= 屏幕锁 (双按解锁) ================= */

  function toggleLock(show) {
    if (Lx.isTV) { if (show) toast("遥控器端无需屏幕锁"); return; }
    if (show) {
      if (Lx.locked) return;
      Lx.locked = true;
      closeSheet(); hideCtrl(); closeExitDialog();
      dbg("lock on");
      Mx.lock.classList.add("show");
      Mx.lock.classList.add("pulse");
      Mx.lock.querySelector(".lxm-lock-hint").textContent = "双按解锁";
    } else {
      if (!Lx.locked) return;
      Lx.locked = false;
      dbg("lock off");
      Mx.lock.classList.remove("show");
      Mx.lock.classList.remove("pulse");
    }
  }
  function unlock() { toggleLock(false); }

  /* ================= 分区手势 OSD ================= */

  var zoTimer = null;
  function showZoneOSD(kind, frac, num) {
    var zo = Mx.zoneosd;
    if (!zo) return;
    zo.querySelector(".lxm-zo-title").textContent = kind === "bright" ? "亮度" : "音量";
    zo.querySelector(".lxm-zo-fill").style.width =
      Math.max(0, Math.min(1, frac)) * 100 + "%";
    zo.querySelector(".lxm-zo-num").textContent = num;
    zo.classList.add("show");
    clearTimeout(zoTimer);
    zoTimer = setTimeout(function () { zo.classList.remove("show"); }, 700);
  }

  /* ================= 听电视 (后台音频 + 系统媒体通知) ================= */

  var listenCh = "", listenProg = "";
  function listenReady() {
    var v = Lx.video;
    return !!(v && !v.paused && v.readyState >= 2 && v.videoWidth);
  }
  function captureFrame() {
    try {
      var v = Lx.video;
      if (!v || !v.videoWidth || !v.videoHeight) return "";
      var w = 480, h = Math.round(w * v.videoHeight / v.videoWidth);
      var c = document.createElement("canvas");
      c.width = w; c.height = h;
      c.getContext("2d").drawImage(v, 0, 0, w, h);
      var s = c.toDataURL("image/jpeg", 0.72);
      return (s && s.length > 40) ? s : "";
    } catch (e) { return ""; }
  }
  function enterListen() {
    if (Lx.isTV) { toast("遥控器端无需听电视"); return; }
    if (Lx.listening) return;
    if (!listenReady()) { toast("暂无画面, 先播放再听"); return; }
    Lx.listening = true;
    listenCh = chNameOf(Lx.currentPid) || "--";
    listenProg = nowProgOf(Lx.currentPid) || "正在直播";
    dbg("listen enter " + listenCh);
    closeSheet(); hideCtrl(); closeExitDialog();
    var api = pyApi();
    if (api) {
      if (api.request_notif_perm) api.request_notif_perm();   // 33+ 首次授权通知
      if (api.enter_listen) api.enter_listen(JSON.stringify({
        ch: listenCh, prog: listenProg, frame: captureFrame()
      }));
    }
    toast("听电视已开启 · 通知栏可控制");
  }
  var listenMetaBusy = false;
  function updateListenMeta() {
    if (!Lx.listening || listenMetaBusy) return;
    listenMetaBusy = true;
    setTimeout(function () { listenMetaBusy = false; }, 2500);
    try {
      var api = pyApi();
      if (!api || !api.update_listen) return;
      var ch = chNameOf(Lx.currentPid) || listenCh;
      var prog = nowProgOf(Lx.currentPid) || listenProg;
      if (ch !== listenCh) listenCh = ch;
      if (prog !== listenProg) listenProg = prog;
      api.update_listen(JSON.stringify({ ch: ch, prog: prog, frame: captureFrame() }));
    } catch (e) {}
  }
  function updateListenState(paused) {
    if (!Lx.listening) return;
    try {
      var api = pyApi();
      if (api && api.update_listen_state) api.update_listen_state(String(paused));
    } catch (e) {}
  }

  /* 听电视服务/媒体通知 -> JS 媒体指令 */
  /* 同一次方控按键可能同时走"按键事件"和"媒体会话"两条路, 350ms 内只切一次 */
  function ckStepGate() {
    var now = Date.now();
    if (now - (Lx._lastStepAt || 0) < 350) return false;
    Lx._lastStepAt = now;
    return true;
  }

  window.__lxMediaCmd = function (cmd) {
    try {
      dbg("media cmd " + cmd);
      var v = Lx.video;
      if (!v) return;
      if (cmd === "play") {
        if (v.paused) { Lx.userPause = false; tryPlay(); updateListenState(false); }
      } else if (cmd === "pause") {
        if (!v.paused) { Lx.userPause = true; v.pause(); updateListenState(true); }
      } else if (cmd === "toggle") {
        togglePlay();
      } else if (cmd === "next") {
        // 与按键路径保持同一约定: "next" 落到上一个频道 (方控右), "prev" 落到下一个频道 (方控左)
        if (!ckStepGate()) return;
        stepChannel(-1);
      } else if (cmd === "prev") {
        if (!ckStepGate()) return;
        stepChannel(1);
      } else if (cmd === "stop") {
        Lx.userPause = true;
        try { v.pause(); } catch (e) {}
      }
    } catch (e) { dbg("media err " + e.message); }
  };

  /* ================= 小窗 (系统 PiP) ================= */

  function enterPip() {
    if (Lx.isTV) { toast("遥控器端无需小窗"); return; }
    closeSheet(); hideCtrl(); closeExitDialog();
    var api = pyApi();
    if (api && api.enter_pip) {
      api.enter_pip().then(function (r) {
        try { if (r && r.ok === false) toast(r.why || "小窗暂不可用"); } catch (e) {}
      }).catch(function () { toast("小窗暂不可用"); });
    } else toast("小窗暂不可用");
  }
  window.__lxDpip = function (on) {
    try {
      dbg("pip set " + on);
      Lx.pip = !!on;
      var pb = document.getElementById("lxm-pipbtn");
      if (pb) pb.classList.toggle("on", !!on);
      if (on) {
        closeSheet();
        hideCtrl();
        closeExitDialog();
        if (Lx.locked) unlock();
      }
    } catch (e) {}
  };

  /* ================= 返回退出面板 ================= */

  function showExitDialog() {
    hideCtrl(); closeSheet();
    var m = Mx.exitdlg;
    if (!m) return;
    var btns = m.querySelectorAll(".lxm-exit-btn");
    for (var i = 0; i < btns.length; i++) {
      var a = btns[i].dataset.act;
      btns[i].style.display = (Lx.isTV && (a === "listen" || a === "pip")) ? "none" : "";
    }
    m.classList.add("show");
    dbg("exit dialog open");
  }
  function closeExitDialog() {
    var m = Mx.exitdlg;
    if (m && m.classList.contains("show")) { m.classList.remove("show"); dbg("exit dialog close"); }
  }
  function exitDialogOpen() {
    var m = Mx.exitdlg;
    return !!(m && m.classList.contains("show"));
  }

  /* 退出应用: 桥优先, 无桥时整页重载兜底 */
  function exitApp() {
    dbg("exit action exit");
    closeExitDialog();
    var api2 = pyApi();
    if (api2 && api2.exit_app) api2.exit_app();
    else { setTimeout(function () { Lx.boot(); }, 200); }
  }

  function togglePlay() {
    var v = Lx.video;
    if (!v) return;
    if (v.paused) {
      Lx.userPause = false;   // 用户主动恢复播放 -> 保活恢复值守
      var p = v.play(); if (p && p.catch) p.catch(function(){}); dbg("user play");
    } else {
      Lx.userPause = true;   // 用户主动暂停 -> 保活循环/看门狗不得强制恢复
      v.pause(); dbg("user pause");
    }
    setTimeout(function () {
      toast((Lx.video && Lx.video.paused) ? "已暂停 · 双击中央继续" : "继续播放");
    }, 120);
  }

  /* ================= 侧边浮窗 ================= */

  function openSheet(which) {
    closeSheet();
    closeExitDialog();   // 退出面板与抽屉互斥, 防底部栏残留致布局上移
    Mx.root.scrollTop = 0; Mx.root.scrollLeft = 0;   // 防焦点滚动残留偏移
    Mx.sheet = which;
    hideCtrl();
    dbg("sheet open " + which);
    if (which === "ch") { Mx.chSheet.classList.add("open"); renderChSheet(); }
    else if (which === "epg") { Mx.epgSheet.classList.add("open"); renderEpgSheet(); }
    else if (which === "set") { Mx.setSheet.classList.add("open"); }
  }
  function closeSheet() {
    Mx.sheet = null;
    Mx.root.scrollTop = 0; Mx.root.scrollLeft = 0;   // 防焦点滚动残留偏移
    Mx.chSheet.classList.remove("open");
    Mx.epgSheet.classList.remove("open");
    Mx.setSheet.classList.remove("open");
  }
  function anySheetOpen() {
    return !!(Mx.chSheet.classList.contains("open") ||
      Mx.epgSheet.classList.contains("open") ||
      Mx.setSheet.classList.contains("open"));
  }

  function renderChSheet() {
    // 分类 tab: 央视(含CGTN) / 卫视 / 收藏 (与列表同宽, 全部可见)
    var cats = ["央视", "卫视", "收藏"];
    var catBox = document.getElementById("lxm-cats");
    if (catBox) {
      catBox.innerHTML = cats.map(function (c) {
        var cnt = c === "收藏" ?
          Lx.channels.filter(function (x) { return favHas(x.pid); }).length :
          Lx.channels.filter(function (x) { return catOf(x) === c; }).length;
        return '<button class="lxm-tab2' + (M.cat === c ? " on" : "") + '" data-cat="' + c + '">' +
          c + '<i>' + cnt + ' 台</i></button>';
      }).join("");
    }
    // 频道行
    var list = channelsOfCat(M.cat);
    var body = document.getElementById("lxm-ch-body");
    if (!body) return;
    if (!list.length) {
      body.innerHTML = '<div class="lxm-empty">' +
        (M.cat === "收藏" ? "暂无收藏<br><span style=\'font-size:11.5px\'>点频道行右侧 ☆ 收藏</span>" : "无频道") + '</div>';
      return;
    }
    body.innerHTML = list.map(function (c) {
      return '<div class="lxm-ch' + (c.pid === Lx.currentPid ? " on" : "") + '" data-pid="' + c.pid + '">' +
        '<span class="lxm-ch-n">' + (Lx.channels.findIndex(function (x) { return x.pid === c.pid; }) + 1) + '</span>' +
        '<span class="lxm-ch-live" style="' + (c.pid === Lx.currentPid ? "" : "display:none") + '"></span>' +
        '<span class="lxm-ch-t">' + c.name + '</span>' +
        '<button class="lxm-ch-fav' + (favHas(c.pid) ? " on" : "") + '" data-fav="' + c.pid + '">' +
          (favHas(c.pid) ? "★" : "☆") + '</button>' +
        '</div>';
    }).join("");
    markActive();
  }

  function renderEpgSheet() {
    var pid = Lx.currentPid;
    // 日期 tab: 今天/明天/周X/预约 (等宽 4 格, 有限空间全可见)
    var res = resLoad();
    var tabsBox = document.getElementById("lxm-epgtabs");
    var html = "";
    for (var off = 0; off <= 2; off++) {
      var d = new Date();
      d.setDate(d.getDate() + off);
      var label = off === 0 ? "今天" : off === 1 ? "明天" :
        "周" + ["日", "一", "二", "三", "四", "五", "六"][d.getDay()];
      html += '<button class="lxm-tab2' + (M.epgTab === off ? " on" : "") + '" data-off="' + off + '">' +
        label + '<i>' + (d.getMonth() + 1) + '/' + d.getDate() + '</i></button>';
    }
    html += '<button class="lxm-tab2' + (M.epgTab === "res" ? " on" : "") + '" data-off="res">' +
      '预约' + (res.length ? '<b>' + res.length + '</b>' : '') + '</button>';
    if (tabsBox) tabsBox.innerHTML = html;

    var body = document.getElementById("lxm-epg-body");
    if (!body) return;

    if (M.epgTab === "res") {
      var now = Math.floor(Date.now() / 1000);
      var rl = resLoad().sort(function (a, b) { return a.s0 - b.s0; });
      if (!rl.length) {
        body.innerHTML = '<div class="lxm-empty">暂无预约<br>' +
          '<span style="font-size:11.5px">在节目单中点"预约"即可提醒</span></div>';
        return;
      }
      body.innerHTML = rl.map(function (r) {
        var d = new Date(r.s0 * 1000);
        var mm = Math.max(0, Math.round((r.s0 - now) / 60));
        var countdown = mm < 60 ? mm + " 分钟后" :
          Math.floor(mm / 60) + " 小时 " + (mm % 60) + " 分后";
        return '<div class="lxm-resrow" data-pid="' + r.pid + '">' +
          '<div class="lxm-rr-main">' +
            '<span class="lxm-rr-ch">' + r.ch + '</span>' +
            '<span class="lxm-rr-name">' + (r.name || "未知节目") + '</span>' +
            '<span class="lxm-rr-when">' +
              (d.getMonth() + 1) + "/" + d.getDate() + " " +
              String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0") +
              ' <em>' + countdown + '</em></span>' +
          '</div>' +
          '<button class="lxm-rr-x" data-id="' + r.id + '">✕</button>' +
          '</div>';
      }).join("");
      return;
    }

    var ymd = epgYmdOf(M.epgTab);
    var list = (Lx.epg.cache || {})[pid + "|" + ymd];
    if (!list || !list.length) {
      body.innerHTML = '<div class="lxm-empty">节目单加载中…</div>';
      epgFetch(pid, ymd);
      return;
    }
    var now = Math.floor(Date.now() / 1000);
    var hs = -1, h = "";
    list.forEach(function (p, k) {
      var live = M.epgTab === 0 && p.s0 <= now && (!p.e0
        ? (k === list.length - 1) || (list[k + 1] && list[k + 1].s0 > now)
        : now < p.e0);
      var past = M.epgTab === 0 && p.s0 && !live && p.s0 <= now;
      if (live && hs < 0) hs = k;
      var reservable = !past && p.s0 && p.name;
      var reserved = reservable && resHas(pid, p.s0);
      var ck = past && canCatchup(pid);
      h += '<div class="lxm-epgrow ' + (live ? "live" : (past ? "past" : "")) + (ck ? " ck" : "") +
        '" data-pid="' + pid + '" data-s0="' + (p.s0 || 0) + '">' +
        '<span class="lxm-eg-t">' + (p.start || "--:--") + "-" + (p.end || "--:--") + '</span>' +
        '<span class="lxm-eg-n">' + (p.name || "") + '</span>' +
        (ck ? '<span class="lxm-eg-ck lxm-pill">回看</span>' : "") +
        (reservable ? '<button class="lxm-eg-res lxm-pill' + (reserved ? " on" : "") + '" data-res="' + (p.s0 || 0) + '">' +
          (reserved ? "已约" : "预约") + '</button>' : "") +
        '</div>';
    });
    body.innerHTML = h;
    if (hs >= 0 && body.children[hs]) {
      // 只滚 body 自身: scrollIntoView 会连带滚动 overflow:hidden 的 #lxm-root,
      // 使整个 overlay 上移 (2026-09-17 "抽屉上移"根因)
      setTimeout(function () {
        try {
          var _el = body.children[hs], _r = _el.getBoundingClientRect(), _br = body.getBoundingClientRect();
          body.scrollTop += (_r.top + _r.height / 2) - (_br.top + _br.height / 2);
        } catch (e) {}
      }, 60);
    }
  }

  /* ================= 触摸交互 ================= */

  function bindSheets() {
    // 频道分类 tab
    document.getElementById("lxm-cats").addEventListener("click", function (e) {
      var b = e.target.closest(".lxm-tab2");
      if (!b) return;
      M.cat = b.dataset.cat;
      renderChSheet();
    });

    // 频道行: 点行切台 / 点星收藏 / 长按星 = ?
    document.getElementById("lxm-ch-body").addEventListener("click", function (e) {
      var fav = e.target.closest(".lxm-ch-fav");
      if (fav) {
        e.stopPropagation();
        var on = favToggle(fav.dataset.fav);
        toast(on ? "已收藏: " + chNameOf(fav.dataset.fav) : "已取消收藏");
        renderChSheet();
        return;
      }
      var item = e.target.closest(".lxm-ch");
      if (!item) return;
      switchChannel(item.dataset.pid);
      closeSheet();
    });

    // EPG tab (日期/预约)
    document.getElementById("lxm-epgtabs").addEventListener("click", function (e) {
      var b = e.target.closest(".lxm-tab2");
      if (!b) return;
      M.epgTab = b.dataset.off === "res" ? "res" : parseInt(b.dataset.off, 10);
      renderEpgSheet();
    });

    // EPG 行: 点行切台; 点预约按钮 resToggle
    document.getElementById("lxm-epg-body").addEventListener("click", function (e) {
      var res = e.target.closest(".lxm-eg-res");
      if (res) {
        e.stopPropagation();
        var row = res.closest(".lxm-epgrow");
        var pid = row.dataset.pid, s0 = parseInt(res.dataset.res, 10);
        var list = (Lx.epg.cache || {})[pid + "|" + epgYmdOf(M.epgTab)] || [];
        var prog = list.find(function (p) { return (p.s0 || 0) === s0; });
        var on = resToggle(pid, s0, prog ? prog.e0 : 0, prog ? prog.name : "");
        toast(on ? "已预约: " + (prog ? prog.name : "") : "已取消预约");
        renderEpgSheet();
        return;
      }
      var rx = e.target.closest(".lxm-rr-x");
      if (rx) {
        e.stopPropagation();
        var list2 = resLoad().filter(function (r) { return r.id !== rx.dataset.id; });
        resSave(list2);
        renderEpgSheet();
        return;
      }
      var row2 = e.target.closest(".lxm-epgrow");
      if (row2 && row2.classList.contains("past")) {
        var nmEl = row2.querySelector(".lxm-eg-n");
        if (row2.classList.contains("ck")) {
          openCatchup(row2.dataset.pid, parseInt(row2.dataset.s0, 10) || 0,
            nmEl ? nmEl.textContent.trim() : "");
        } else toast("该频道暂无回看源");
        return;
      }
      if (row2 && row2.classList.contains("live")) {
        switchChannel(row2.dataset.pid);
        closeSheet();
      }
      var rr = e.target.closest(".lxm-resrow");
      if (rr) { switchChannel(rr.dataset.pid); closeSheet(); }
    });

    // 顶栏按钮
    document.getElementById("lxm-topset").addEventListener("click", function () { openSheet("set"); });
    document.getElementById("lxm-lockbtn").addEventListener("click", function () {
      dbg("lockbtn");
      toggleLock(true);
    });
    document.getElementById("lxm-listenbtn").addEventListener("click", function () {
      dbg("listenbtn");
      enterListen();
    });
    document.getElementById("lxm-pipbtn").addEventListener("click", function () {
      dbg("pipbtn");
      enterPip();
    });
    document.getElementById("lxm-fav").addEventListener("click", function () {
      var on = favToggle(Lx.currentPid);
      toast(on ? "已收藏: " + chNameOf(Lx.currentPid) : "已取消收藏");
      setChLabel();
    });

    // 退出面板按钮 (/ BACK 弹出 / 锁屏下方不可用)
    document.getElementById("lxm-exitdlg").addEventListener("click", function (e) {
      var b = e.target.closest && e.target.closest(".lxm-exit-btn");
      if (!b) return;
      var act = b.dataset.act;
      dbg("exit action " + act);
      if (act === "listen") enterListen();
      else if (act === "pip") enterPip();
      else if (act === "set") { closeExitDialog(); openSheet("set"); }
      else if (act === "restart") {
        closeExitDialog();
        var api1 = pyApi();
        if (api1 && api1.restart_app) api1.restart_app(); else toast("重启不可用");
      } else if (act === "exit") {
        exitApp();
      }
    });

    // 锁层: 全屏吞触摸 + 双按解锁 (stopPropagation 掐断上层手势链)
    var lockEl = document.getElementById("lxm-lock");
    var lockLastTap = 0;
    lockEl.addEventListener("touchstart", function (e) {
      e.stopPropagation();
      try { e.preventDefault(); } catch (x) {}
    }, { passive: false });
    lockEl.addEventListener("touchend", function (e) {
      e.stopPropagation();
      var now = Date.now();
      if (now - lockLastTap < 500) {
        lockLastTap = 0;
        unlock();
      } else {
        lockLastTap = now;
        lockEl.querySelector(".lxm-lock-hint").textContent = "再按一次解锁";
        setTimeout(function () {
          lockEl.querySelector(".lxm-lock-hint").textContent = "双按解锁";
        }, 1800);
      }
    }, { passive: true });
    lockEl.addEventListener("click", function (e) { e.stopPropagation(); }, false);

    // 设置
    document.getElementById("lxm-s-resume").addEventListener("click", function () {
      cfg.resumeLast = !cfg.resumeLast;
      this.classList.toggle("on", cfg.resumeLast);
      saveCfg();
      pyStatePush({ resumeLast: cfg.resumeLast });
    });
    document.getElementById("lxm-s-hq").addEventListener("click", function () {
      cfg.maxQuality = !cfg.maxQuality;
      this.classList.toggle("on", cfg.maxQuality);
      saveCfg();
      if (window.Hls && Lx.currentHls) setQuality();
    });
    ["lxm-fit-contain", "lxm-fit-cover"].forEach(function (id) {
      document.getElementById(id).addEventListener("click", function () {
        cfg.fit = this.dataset.v;
        saveCfg();
        document.getElementById("lxm-fit-contain").classList.toggle("on", cfg.fit !== "cover");
        document.getElementById("lxm-fit-cover").classList.toggle("on", cfg.fit === "cover");
        styleOfficial();
      });
    });
    ["lxm-chdir-prev", "lxm-chdir-next"].forEach(function (id) {
      document.getElementById(id).addEventListener("click", function () {
        cfg.chUp = this.dataset.v;
        saveCfg();
        pyStatePush({ chUp: cfg.chUp });
        document.getElementById("lxm-chdir-prev").classList.toggle("on", cfg.chUp !== "next");
        document.getElementById("lxm-chdir-next").classList.toggle("on", cfg.chUp === "next");
        toast("上滑/上键切换为" + (cfg.chUp === "next" ? "下一台" : "上一台"));
        dbg("chdir set " + cfg.chUp);
      });
    });

    bindResCard();

    // 初始化设置开关状态
    var sr = document.getElementById("lxm-s-resume");
    if (sr) sr.classList.toggle("on", cfg.resumeLast !== false);
    var hq = document.getElementById("lxm-s-hq");
    if (hq) hq.classList.toggle("on", cfg.maxQuality !== false);
    var fc = document.getElementById("lxm-fit-contain");
    if (fc) fc.classList.toggle("on", cfg.fit !== "cover");
    var fk = document.getElementById("lxm-fit-cover");
    if (fk) fk.classList.toggle("on", cfg.fit === "cover");
    var cp = document.getElementById("lxm-chdir-prev");
    if (cp) cp.classList.toggle("on", cfg.chUp !== "next");
    var cn = document.getElementById("lxm-chdir-next");
    if (cn) cn.classList.toggle("on", cfg.chUp === "next");
  }

  /* 触摸分区: 屏宽三等分 左|中|右 */
  function tapZone(x) {
    var w = window.innerWidth;
    return x < w / 3 ? "L" : (x >= w * 2 / 3 ? "R" : "C");
  }

  function bindTouch() {
    var sx = 0, sy = 0, st = 0, moved = false, lastTap = 0, lastTapX = 0;

    Mx.root.addEventListener("touchstart", function (e) {
      if (Lx.locked || Lx.pip) { moved = true; return; }
      if (e.target.closest && e.target.closest(".lxm-side, .lxm-fav, .lxm-set, .lxm-ib, .lxm-tab2")) {
        moved = true;   // 控件区不手势
        return;
      }
      var t = e.touches[0];
      sx = t.clientX; sy = t.clientY; st = Date.now(); moved = false;
    }, { passive: true });

    Mx.root.addEventListener("touchmove", function (e) {
      if (moved) return;
      var t = e.touches[0];
      if (Math.abs(t.clientX - sx) > 12 || Math.abs(t.clientY - sy) > 12) moved = true;
    }, { passive: true });

    Mx.root.addEventListener("touchend", function (e) {
      if (Lx.locked || Lx.pip) { st = 0; return; }
      if (moved || !st) { st = 0; return; }
      st = 0;
      var target = e.target;
      if (target.closest && target.closest(".lxm-side, .lxm-fav, .lxm-set, .lxm-ib, .lxm-tab2, .lxm-toast, #lxm-exitdlg, .lxm-exit-btn")) return;
      // 退出面板开着时, 点外部先关面板 (不穿透, 第二次点击才执行动作)
      if (exitDialogOpen()) { closeExitDialog(); return; }
      var cx = e.changedTouches[0].clientX;
      var zone = tapZone(cx);
      // tap: 若浮窗开着, 点画面关浮窗
      if (Mx.sheet) { dbg("tap closeSide " + zone); closeSheet(); return; }
      var now = Date.now();
      if (now - lastTap < 300 && zone === tapZone(lastTapX)) {   // 双击 (同区)
        lastTap = 0;
        dbg("gesture: dbltap " + zone);
        if (zone === "L") { stepChannel(-1); showOSD(chNameOf(Lx.currentPid)); }
        else if (zone === "R") { stepChannel(1); showOSD(chNameOf(Lx.currentPid)); }
        else { togglePlay(); }   // 双击中央 = 暂停/播放 (手势化, 无按钮)
        return;
      }
      lastTap = now; lastTapX = cx;
      setTimeout(function () {
        if (lastTap && Date.now() - lastTap >= 300) {
          lastTap = 0;
          // 单击三区: 左=频道 右=节目单 中=控制 (与面板所在侧一致)
          dbg("gesture: tap " + zone);
          if (zone === "L") ctrlVisible() ? hideCtrl() : openSheet("ch");
          else if (zone === "R") ctrlVisible() ? hideCtrl() : openSheet("epg");
          else { closeSheet(); ctrlVisible() ? hideCtrl() : showCtrl(); }
        }
      }, 310);
    });

/* 滑动手势: 触屏三区竖向滑动 (TV 端由遥控器接管, 无触屏手势)
   *   L 区 = 亮度 (连续, 可停可续), C 区 = 音量 (系统 STREAM_MUSIC, 40px/档),
   *   R 区 = 切台 (超过阈值触发一次); 锁屏/小窗时全部静默 */
  var gStart = null;
  Mx.root.addEventListener("touchstart", function (e) {
    if (Lx.locked || Lx.pip) return;
    if (e.target.closest && e.target.closest(".lxm-side, .lxm-fav, .lxm-set, .lxm-tab2, #lxm-lock, #lxm-exitdlg")) return;
    if (exitDialogOpen()) { closeExitDialog(); return; }
    var t = e.touches[0];
    if (Lx.isTV) return;
    gStart = {
      x: t.clientX, y: t.clientY,
      zone: tapZone(t.clientX),
      last: -1, volBase: -1, volMax: 15,
      bright0: (cfg.bright != null ? cfg.bright : 0.5),
      done: false
    };
    if (gStart.zone === "C") {
      if (sysVol.cur >= 0) { gStart.volBase = sysVol.cur; gStart.volMax = sysVol.max; }   // 启动预取缓存兜底
      var api = pyApi();
      if (api && api.get_volume) {
        api.get_volume().then(function (r) {
          // shim 已 JSON.parse: r 是 {cur,max} 对象
          try { var j = (typeof r === "string") ? JSON.parse(r) : r; if (gStart && j) { gStart.volBase = j.cur; gStart.volMax = j.max || 15; } } catch (e) {}
        }).catch(function () {});
      }
    }
  }, { passive: true });

  Mx.root.addEventListener("touchmove", function (e) {
    if (!gStart || gStart.done || Lx.locked || Lx.pip || Lx.isTV) return;
    var t = e.touches[0];
    var dy = t.clientY - gStart.y;
    var api = pyApi();
    if (gStart.zone === "R") {
      // 右区: 一次性切台 (>=30px), 明显横移则放弃
      if (Math.abs(t.clientX - gStart.x) > 60 && Math.abs(dy) < 20) { gStart = null; return; }
      if (Math.abs(dy) < 30) return;
      gStart.done = true;
      dbg("gesture: swipe R " + (dy > 0 ? "dn" : "up") + " chUp=" + (cfg.chUp || "prev"));
      stepChannel(dy > 0 ? -chUpDelta() : chUpDelta());
      showOSD(chNameOf(Lx.currentPid), nowProgOf(Lx.currentPid) || "正在直播");
      return;
    }
    if (Math.abs(dy) < 16) return;
    if (gStart.zone === "C") {
      // 中区: 系统音量, 滑满屏距 ≈ 全量程 (上滑+ 下滑-), OSD 显示百分比
      if (gStart.volBase < 0) return;
      var RAN = (window.innerHeight * 0.8) || 300;
      var target = Math.max(0, Math.min(gStart.volMax,
        Math.round(gStart.volBase - dy / RAN * gStart.volMax)));
      if (target !== gStart.last && api && api.set_volume) {
        gStart.last = target;
        dbg("vol gesture " + target + "/" + gStart.volMax);
        api.set_volume(String(target));
        sysVol.cur = target;
        cfg.volume = gStart.volMax ? target / gStart.volMax : 1;
        cfg.muted = cfg.volume === 0;
        if (Lx.video) { Lx.video.muted = cfg.muted; Lx.video.volume = 1; }
        showZoneOSD("vol", target / gStart.volMax, Math.round(target / gStart.volMax * 100) + "%");
      }
    } else {
      // 左区: 亮度 (0.02..1, 滑满屏距 ≈ 全量程), 途中即记录
      var tv = Math.max(0.02, Math.min(1, gStart.bright0 - dy / ((window.innerHeight * 0.8) || 300)));
      if (Math.abs(tv - gStart.last) >= 0.02 && api && api.set_brightness) {
        gStart.last = tv;
        cfg.bright = tv;
        dbg("bright gesture " + Math.round(tv * 100) + "%");
        api.set_brightness(String(tv));
        showZoneOSD("bright", tv, Math.round(tv * 100) + "%");
      }
    }
  }, { passive: true });

  Mx.root.addEventListener("touchend", function () {
    if (gStart && ((gStart.zone === "L" && cfg.bright != null) || gStart.zone === "C")) saveCfg();
    gStart = null;
  }, { passive: true });

    /* 两指轻点 = 静音 (视频 App 惯例) */
    var twoTouchAt = 0;
    Mx.root.addEventListener("touchstart", function (e) {
      if (Lx.locked || Lx.pip) return;
      if (e.touches.length === 2 &&
          !(e.target.closest && e.target.closest(".lxm-side, .lxm-fav, .lxm-set, .lxm-ib, .lxm-tab2"))) {
        twoTouchAt = Date.now();
      }
    }, { passive: true });
    Mx.root.addEventListener("touchend", function (e) {
      if (Lx.locked || Lx.pip) { twoTouchAt = 0; return; }
      if (twoTouchAt && e.touches.length === 0 && Date.now() - twoTouchAt < 350) {
        twoTouchAt = 0;
        dbg("gesture: 2tap mute");
        toggleMute();
      }
    }, { passive: true });
  }

  /* ================= 画质 (复用官方 Hls) ================= */

  function installHlsHooks() {
    if (!window.Hls || window.Hls.__lxBoosted) return;
    window.Hls.__lxBoosted = true;
    var origLoad = window.Hls.prototype.loadSource;
    window.Hls.prototype.loadSource = function (url) {
      Lx.currentHls = this;
      dbg("hls: source " + String(url).slice(0, 26) +
          " " + (Lx._authAt ? "auth+" + (Date.now() - Lx._authAt) + "ms" : "cold"));
      if (cfg.maxQuality) Lx._mqApplied = false;   // 新流重置: 首帧后再升最高清
      return origLoad.apply(this, arguments);
    };
  }

  function applyMaxQuality(inst) {
    if (!inst || !cfg.maxQuality) return;
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      var done = false;
      try {
        var lv = inst.levels;
        if (lv && lv.length) {
          var mx = 0;
          for (var i = 1; i < lv.length; i++) {
            if (lv[i].bitrate > lv[mx].bitrate) mx = i;
          }
          try { if (inst.currentLevel !== mx) inst.currentLevel = mx; } catch (e) {}
          done = tries >= 4;
        } else if (tries >= 15) done = true;
      } catch (e) { done = tries >= 15; }
      if (done) clearInterval(timer);
    }, 500);
  }

  function setQuality() {
    var inst = Lx.currentHls;
    if (!inst) return;
    if (cfg.maxQuality) applyMaxQuality(inst);
    else {
      try {
        if (inst.currentLevel > -1) inst.currentLevel = -1;
        inst.autoLevelEnabled = true;
        inst.loadLevel = -1;
      } catch (e) {}
    }
  }

  /* ================= 启动 ================= */

  function initChannels(retries) {
    retries = retries || 0;
    if (window.pywebview && window.pywebview.api && window.pywebview.api.get_channels) {
      window.pywebview.api.get_channels().then(function (chs) {
        // 推导 official (官网侧栏按钮文字): "CCTV-2 财经" -> "CCTV2", 无则收割校正
        chs = chs.map(function (c) {
          var official = c.official || (c.name || "").split(" ")[0].replace("CCTV-", "CCTV");
          return Object.assign({}, c, { official: official });
        });
        Lx.channels = chs.filter(function (c) {
          return c.category !== "付费" && !isPayChannel(c.name || "") && !isPayChannel(c.official || "");
        });
        // 回看频道表: 原生侧给 (央视网有官方时移页的 18 路), 卫视不在此列
        var apiCk = pyApi();
        if (apiCk && apiCk.catchup_pids) {
          try {
            apiCk.catchup_pids().then(function (pl) {
              if (Array.isArray(pl)) Lx.catchup = pl;
              if (M.sheet === "epg") renderEpgSheet();
            });
          } catch (e) {}
        }
        var m = location.href.match(/pid=(\d+)/);
        var urlPid = m ? m[1] : "";
        Lx.currentPid = urlPid || (chs[0] && chs[0].pid || "");
        // URL 为准对齐 cfg: 原生壳按 python 状态 lastPid 拼的首屏 URL, 若 JS cfg (kill 早于
        // 800ms 防抖落盘时) 与之分歧, resumeFlow 会再切一次台 = 冷启动白付一整轮 auth
        if (urlPid && cfg.lastPid !== urlPid) { cfg.lastPid = urlPid; saveCfg(); }
        var api2 = pyApi();
        var resumeFlow = function () {
          if (cfg.resumeLast !== false && cfg.lastPid && cfg.lastPid !== urlPid &&
              Lx.channels.some(function (c) { return c.pid === cfg.lastPid; })) {
            dbg("resume last: " + cfg.lastPid);
            setTimeout(function () { switchChannel(cfg.lastPid); }, 800);
          }
          markActive();
        };
        if (api2 && api2.get_ui_state) {
          api2.get_ui_state().then(function (st) {
            if (st && st.ok) {
              if (Array.isArray(st.favs) && st.favs.length) {
                cfg.favs = st.favs.filter(function (pid) {
                  return Lx.channels.some(function (c) { return c.pid === pid; });
                });
                saveCfg();
              }
              if (typeof st.resumeLast === "boolean") cfg.resumeLast = st.resumeLast;
              if (st.chUp === "next" || st.chUp === "prev") cfg.chUp = st.chUp;
              if (st.lastPid) cfg.lastPid = st.lastPid;
              if (Array.isArray(st.res) && st.res.length) {
                try { localStorage.setItem(RES_KEY, JSON.stringify(st.res)); } catch (e) {}
              }
              var sr = document.getElementById("lxm-s-resume");
              if (sr) sr.checked = cfg.resumeLast !== false;
            }
            resumeFlow();
          }).catch(resumeFlow);
        } else {
          resumeFlow();
        }
        setChLabel();
        dbg("channels=" + Lx.channels.length + " cur=" + Lx.currentPid);
        // 官方侧栏收割 (重试直到稳定)
        var lastN = -1, stable = 0, tries = 0;
        var h = setInterval(function () {
          tries++;
          var cont = document.querySelector(".tv-main-con-r-list-left");
          var cnt = cont ? cont.children.length : 0;
          var added = harvestOfficial();
          if (added > 0) {
            setChLabel();
            dbg("harvest +" + added + " n=" + Lx.channels.length);
          }
          if (cnt >= 30) {
            if (Lx.channels.length === lastN) stable++;
            else stable = 0;
            lastN = Lx.channels.length;
            if (stable >= 2 || tries > 20) {
              clearInterval(h);
              dbg("harvest done n=" + Lx.channels.length);
            }
          } else if (tries > 20) {
            clearInterval(h);
          }
        }, 1500);
      }).catch(function () { setTimeout(function () { initChannels(retries + 1); }, 500); });
    } else if (retries < 30) {
      setTimeout(function () { initChannels(retries + 1); }, 400);
    }
  }

  /* ================= TV D-pad 导航层 (遥控器) =================
   * Kotlin dispatchKeyEvent 转发: key_<keyCode> / num_<n>
   * 无浮窗: 上下=切台 左右=音量 OK=频道列表 MENU=设置
   * 有浮窗: 方向=焦点移动 OK=激活 BACK=关 (Kotlin onBackPressed)
   * 数字键=直接选台 (2s 组合超时)
   */
  var dpadFocus = null;
  function dpadFocusables() {
    // 当前打开浮窗内的可聚焦行/Tab; 无浮窗时顶栏按钮
    var root = document.querySelector(".lxm-side.open") || Mx.top;
    var sels = [".lxm-ch", ".lxm-epgrow", ".lxm-resrow", ".lxm-tab2",
                ".lxm-fav", ".lxm-set", ".lxm-setbtn", ".lxm-fit button",
                ".lxm-rc-go", ".lxm-rc-x", ".lxm-sw"].join(", ");
    return Array.prototype.slice.call(root.querySelectorAll(sels))
      .filter(function (el) {
        return el.offsetParent !== null || el.closest("#lxm-top.show");
      });
  }
  function dpadSetFocus(el) {
    if (dpadFocus) dpadFocus.classList.remove("lxm-focus");
    dpadFocus = el || null;
    if (el) {
      el.classList.add("lxm-focus");
      try { el.scrollIntoView({ block: "nearest", behavior: "smooth" }); } catch (e) {}
    }
  }
  function dpadMove(dx, dy) {
    var items = dpadFocusables();
    if (!items.length) return false;
    var idx = dpadFocus ? items.indexOf(dpadFocus) : -1;
    var inTabs = dpadFocus && dpadFocus.classList.contains("lxm-tab2");
    if (dy !== 0) {
      var next;
      if (inTabs) {
        if (dy < 0) return true;                 // Tab 行顶再上 -> 不动
        var firstRow = items.filter(function (it) { return !it.classList.contains("lxm-tab2"); })[0];
        if (!firstRow) return true;
        dpadSetFocus(firstRow); return true;     // Tab 行下移 -> 列表首行
      }
      next = idx + dy;
      if (next < 0) {
        // 列表顶再上 -> Tab 行当前项
        var tabs = items.filter(function (it) { return it.classList.contains("lxm-tab2"); });
        var onTab = tabs.filter(function (t) { return t.classList.contains("on"); })[0] || tabs[0];
        if (onTab) { dpadSetFocus(onTab); return true; }
        return true;
      }
      if (next >= items.length) return true;     // 列表底再下 -> 不动
      dpadSetFocus(items[next]); return true;
    }
    if (dx !== 0) {
      if (inTabs) {
        var tb = items.filter(function (it) { return it.classList.contains("lxm-tab2"); });
        var ti = tb.indexOf(dpadFocus);
        var tn = ti + dx;
        if (tn < 0 || tn >= tb.length) return true;
        dpadSetFocus(tb[tn]); tb[tn].click();     // Tab 左右 = 切换分类
        return true;
      }
      if (!dpadFocus) return false;
      // 列表行左右: 设置浮窗内的开关/按钮组支持, 其余不动
      next = idx + dx;
      if (next >= 0 && next < items.length &&
          items[next].classList.contains("lxm-tab2") === inTabs) {
        dpadSetFocus(items[next]); return true;
      }
      return true;
    }
    return !!dpadFocus;
  }
  function dpadActivate() {
    if (dpadFocus) {
      dbg("dpad activate");
      dpadFocus.click();
      setTimeout(function () {
        // 激活后浮窗可能重渲染, 焦点失效则清
        if (dpadFocus && !document.contains(dpadFocus)) dpadSetFocus(null);
      }, 200);
      return true;
    }
    return false;
  }
  var digitBuf = "", digitT = null;
  function dpadDigit(n) {
    digitBuf += n;
    dbg("dpad digit " + digitBuf);
    toast("选台: " + digitBuf + "_");
    clearTimeout(digitT);
    digitT = setTimeout(function () {
      var num = parseInt(digitBuf, 10);
      digitBuf = "";
      if (num >= 1 && num <= Lx.channels.length) {
        switchChannel(Lx.channels[num - 1].pid);
        closeSheet();
      } else toast("无频道 " + num);
    }, 1600);
  }
  window.__lxDpad = function (ev) {
    try {
      dbg("dpad " + ev);
      if (ev === "back" && Lx.locked) { unlock(); return "lock"; }   // 锁屏: BACK 先解锁
      var anyOpen = anySheetOpen();
      if (ev.indexOf("num_") === 0) { dpadDigit(ev.slice(4)); return; }
      if (Lx.locked) {   // 锁屏期间仅允许 媒体控制 / 音量 / 选台数字? 保守: 全吞, 只放 BACK/播放
        if (ev === "key_85") { togglePlay(); return; }
        return "lock";
      }
      if (ev === "key_23" || ev === "key_66") {          // DPAD_CENTER / ENTER
        if (dpadActivate()) return;
        if (anyOpen) return;
        if (ctrlVisible()) { dpadSetFocus(dpadFocusables()[0]); return; }
        openSheet("ch");
        setTimeout(function () { dpadSetFocus(dpadFocusables()[0]); }, 80);
        return;
      }
      if (ev === "key_19") {                               // UP
        if (anyOpen || dpadFocus) { dpadMove(0, -1); return; }
        stepChannel(chUpDelta()); showOSD(chNameOf(Lx.currentPid)); return;
      }
      if (ev === "key_20") {                               // DOWN
        if (anyOpen || dpadFocus) { dpadMove(0, 1); return; }
        stepChannel(-chUpDelta()); showOSD(chNameOf(Lx.currentPid)); return;
      }
      if (ev === "key_21") {                               // LEFT
        if (dpadFocus) { dpadMove(-1, 0); return; }
        if (anyOpen) return;
        stepVolume(-volStep()); return;
      }
      if (ev === "key_22") {                               // RIGHT
        if (dpadFocus) { dpadMove(1, 0); return; }
        if (anyOpen) return;
        stepVolume(volStep()); return;
      }
      if (ev === "key_85") { togglePlay(); return; }        // MEDIA_PLAY_PAUSE
      // 方向约定 (比亚迪车机实测): 方控"左"发 MEDIA_PREVIOUS(87), "右"发 MEDIA_NEXT(88);
      // 按用户要求左右互换 —— 右=上一个频道, 左=下一个频道; CH+ / CH- 跟随同一约定 (CH+=下一个)
      if (ev === "key_166" || ev === "key_87") {            // CH+ / 方控左(MEDIA_PREVIOUS) -> 下一个频道
        // 只在浮层里才移焦点: 之前是 anyOpen || dpadFocus, 只要 focus 箱子没清掉,
        // 方控上一曲/下一曲就变成"移动看不见的焦点", 表现就是按了不切台
        if (anyOpen) { dpadMove(0, 1); return; }
        if (dpadFocus) dpadSetFocus(null);
        if (!ckStepGate()) return;
        stepChannel(-chUpDelta()); showOSD(chNameOf(Lx.currentPid)); return;
      }
      if (ev === "key_167" || ev === "key_88") {            // CH- / 方控右(MEDIA_NEXT) -> 上一个频道
        if (anyOpen) { dpadMove(0, -1); return; }
        if (dpadFocus) dpadSetFocus(null);
        if (!ckStepGate()) return;
        stepChannel(chUpDelta()); showOSD(chNameOf(Lx.currentPid)); return;
      }
      if (ev === "key_82") {                               // MENU
        if (anyOpen) closeSheet(); else openSheet("set");
        setTimeout(function () { dpadSetFocus(dpadFocusables()[0]); }, 80);
        return;
      }
      if (ev === "key_24") { stepVolume(volStep()); return; }          // VOL_UP
      if (ev === "key_25") { stepVolume(-volStep()); return; }         // VOL_DOWN
      if (ev === "back") {                                 // Kotlin onBackPressed 查询
        if (Lx.locked) { unlock(); return "lock"; }
        if (dpadFocus) { dpadSetFocus(null); return "focus"; }
        if (Mx.sheet) { closeSheet(); return "sheet"; }
        if (ctrlVisible()) { hideCtrl(); return "ctrl"; }
        if (exitDialogOpen()) { exitApp(); return "exit"; }   // 第二次 BACK = 直接退出
        showExitDialog(); return "dialog";
      }
    } catch (e) { dbg("dpad err " + e.message); }
  };

  function boot() {
    dbg("RELOAD " + Date.now());
    installHlsHooks();
    buildUI();
    setQuality();
    getSysVol(function (ok) { if (ok) dbg("vol boot " + sysVol.cur + "/" + sysVol.max); });   // 音量预取: 消除初始 0/异步竞态
    initChannels();
    detectDeviceType();
    // 旧版 12s 无条件撤幕兜底已删: 慢 auth 时会提前撤原生黑幕露出官方页;
    // 卡幕防护由 armBootmaskFailsafe (20s, 播放才撤/未播解锁指针) + 原生 30s 硬顶接管
  }

  /* 端别探测: TV (UiModeManager=TELEVISION) -> 关触屏手势/听电视/小窗/锁,
   * 移动端 (本机) -> 保留; 全量行为靠 Lx.isTV 运行时守卫, 探测失败兜底为非 TV */
  function detectDeviceType() {
    try {
      var api = pyApi();
      if (!api || !api.is_tv) return;
      setTimeout(function () {
        api.is_tv().then(function (r) {
          Lx.isTV = (r === true) || String(r) === "true";
          dbg("device tv=" + Lx.isTV);
          if (Lx.isTV) {
            try { document.getElementById("lxm-lockbtn").style.display = "none"; } catch (e) {}
            try { document.getElementById("lxm-listenbtn").style.display = "none"; } catch (e) {}
            try { document.getElementById("lxm-pipbtn").style.display = "none"; } catch (e) {}
          }
        }).catch(function () {});
      }, 300);
    } catch (e) {}
  }

  if (document.readyState === "complete" || document.readyState === "interactive") {
    setTimeout(boot, 100);
  } else {
    document.addEventListener("DOMContentLoaded", function () { setTimeout(boot, 100); });
  }

  Lx.boot = boot;
  Lx.switchChannel = function (pid) { switchChannel(pid); };
})();

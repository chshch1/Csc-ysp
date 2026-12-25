/* 舒畅电视 Sctv — TV 模式注入层 (纯原生 JS, 无框架, 可移植)
 *
 * 架构 (方案C-v2, 官方画面复用):
 *   官方 yangshipin TV 播放器自带 CMG 解密 (其解码必然正确)。
 *   我们不再自建 Hls/解密, 而是:
 *     - 复用官方 video 元素: 强制铺满视口 (position:fixed; z 2147483001)
 *       (已实测: 修改 video 元素几何 不触发 CMG 黑帧检测; 注意: ".tv-home-list"
 *        等页面 UI 元素仍必须保持零改动)
 *     - 自建 UI 覆盖层 #lx-root (z 2147483002, 透明) 承载 OSD/频道面板/设置/黑帧看门狗
 *   多端移植: 本文件即全部前端。壳层只需 加载官方页 + 注入本文件
 *     + (可选) Lx.setChannels()/Lx.boot()
 */

(function () {
  if (window.__lxCctv) return;

  var LS_KEY = "lx.cfg.v3";
  var DEFAULT_CFG = {
    volume: 1,
    muted: false,
    maxQuality: true,        // 默认强制官方播放器最高画质
    fit: "contain",          // contain: 完整画面(黑边自适应) | cover: 铺满(裁剪)
    blackRecovery: true,     // 黑帧自动恢复 (恒开, 不再提供开关)
    autoHide: 3500,
    resumeLast: true,        // 启动恢复最后播放频道
    favs: []                 // 收藏频道 pid 列表 (按收藏时间排序)
  };

  var Lx = window.__lxCctv = {
    playUrl: "",
    currentPid: "",
    channels: [],
    video: null,             // 官方 video 元素 (我们复用的画面源)
    currentHls: null,        // 官方 Hls 实例 (画质控制用)
    darkCount: 0,
    digits: "",
    devHidden: false,
    _lastLoad: 0,
    _loadedPid: "",
    _autoplayPending: false,
    _panelIn: false,
    _panelHideT: null,
    _panelArmed: true,
    _epgIn: false,
    _epgHideT: null,
    _epgArmed: true,
    epg: { cache: {} },
    _dbg: [],
    ui: {}
  };

  var cfg = loadCfg();

  /* 启动黑幕: 兜底在壳层 show() 之前页面已渲染时, 也不闪出官方页;
     官方画面开始播放后自动淡出 */
  try { if (document.body) bootmask(); } catch (e) {}

  function loadCfg() {
    try {
      return Object.assign({}, DEFAULT_CFG, JSON.parse(localStorage.getItem(LS_KEY) || "{}"));
    } catch (e) { return Object.assign({}, DEFAULT_CFG); }
  }
  function saveCfg() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(cfg)); } catch (e) {}
  }

  /* ================= 收藏频道 ================= */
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
    pyStatePush({ favs: cfg.favs });  // 持久化到 Python (localStorage 不跨启动)
    return i < 0;  // 返回收藏后的状态: true=已收藏
  }

  /* ---- Python 侧持久化状态 (pywebview 默认 private_mode, localStorage 不跨启动) ---- */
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
    }, 800);  // 节流
  }

  function bootmask() {
    if (document.getElementById("lx-bootmask")) return;
    var st = el("style", { id: "lx-bootmask-style" });
    st.textContent =
      "#lx-bootmask{position:fixed;inset:0;background:#000;z-index:2147483003;}\n" +
      "#lx-bootmask .lx-bmask-spin{position:absolute;left:50%;top:50%;width:46px;height:46px;" +
      "margin:-29px 0 0 -29px;border-radius:50%;border:3px solid rgba(255,255,255,.15);" +
      "border-top-color:#4f7cff;animation:lxbmaskspin .8s linear infinite}\n" +
      "@keyframes lxbmaskspin{to{transform:rotate(360deg)}}";
    (document.head || document.documentElement).appendChild(st);
    var m = el("div", { id: "lx-bootmask" });
    m.appendChild(el("div", { class: "lx-bmask-spin" }));
    (document.body || document.documentElement).appendChild(m);
  }
  function removeBootmask() {
    var m = document.getElementById("lx-bootmask");
    var st = document.getElementById("lx-bootmask-style");
    if (m) {
      try { m.style.transition = "opacity .6s"; m.style.opacity = "0"; } catch (e) {}
      setTimeout(function () { if (m.parentNode) m.parentNode.removeChild(m); }, 700);
    }
    if (st) setTimeout(function () { if (st.parentNode) st.parentNode.removeChild(st); }, 800);
  }

  /* ================= Hook: 拦截 get_live_info → playUrl ================= */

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
    // 节目单: 官方切台时按真实 pid 抓 capi EPG (protobuf), 我们顺势缓存
    // 注意: 必须从 URL 提取真实 ymd 传入 epgStore, 否则官方浏览未来日期时
    // 会把未来节目单写进"今天"键, 导致点回今天仍显示未来节目 (已修复的历史 bug)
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
      // 防过期响应: 切台后短时间内, 旧频道的 straggler 响应不得回写状态
      // (启动时官方页的旧请求/切台重试的迟到响应会把 lastPid 污染回上一个台)
      if (Lx._pidBefore && pid === Lx._pidBefore &&
          Date.now() - (Lx._switchAt || 0) < 6000) {
        dbg("stale pu ignored: " + pid);
        return;
      }
      // 收割的频道先用合成 pid(x...)占位, 收到官网真实 pid 后替换, 保持身份稳定
      if (Lx.currentPid && String(Lx.currentPid).charAt(0) === "x") {
        var ch = Lx.channels.find(function (c) { return c.pid === Lx.currentPid; });
        if (ch) ch.pid = pid;
      }
      Lx.currentPid = pid;
    }
    // 记忆最后播放频道 (含启动首台)
    if (pid && /^\d+$/.test(String(pid))) {
      cfg.lastPid = pid;
      saveCfg();
      pyStatePush({ lastPid: pid });  // 跨启动持久化
    }
    markActive();
    epgSync();
    if (url === Lx.playUrl) return;
    Lx.playUrl = url;
    Lx._loadedPid = pid || Lx._loadedPid;
    dbg("pu:" + url.slice(0, 30));
    showOSD(chNumLabel(), "正在直播 · " + chNameOf(Lx.currentPid));
  }

  function dbg(s) {
    Lx._dbg.push(((new Date()).getTime() % 100000) + " " + s);
    if (Lx._dbg.length > 30) Lx._dbg.shift();
  }

  /* ================= 官方视频元素 (画面源) ================= */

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
      dbg("ov=" + (cand === Lx.video ? "same" : "acquire"));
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
    v.style.setProperty("height", "100vh", "important");
    v.style.setProperty("z-index", "2147483001", "important");
    v.style.setProperty("object-fit", cfg.fit === "cover" ? "cover" : "contain", "important");
    v.style.setProperty("background", "#000", "important");
    v.style.setProperty("max-width", "none", "important");
    v.style.setProperty("max-height", "none", "important");
    v.style.setProperty("margin", "0", "important");
  }

  function bindVideoEvents() {
    var v = Lx.video;
    v.addEventListener("loadeddata", function () { showSpin(false); });
    v.addEventListener("waiting", function () { showSpin(true); dbg("vwaiting t=" + Math.floor(v.currentTime)); });
    v.addEventListener("stalled", function () { showSpin(true); dbg("vstalled"); });
    // 官方播放器切台时会重置音量为默认(50%) -> 强制回到用户设置的音量
    v.addEventListener("volumechange", function () {
      if (Lx._volLock || !cfg || cfg.muted) return;
      var want = cfg.volume != null ? cfg.volume : 1;
      if (Math.abs(v.volume - want) > 0.02) {
        Lx._volLock = true;
        v.volume = want;
        setTimeout(function () { Lx._volLock = false; }, 50);
        dbg("volock " + Math.round(v.volume * 100) + "->" + Math.round(want * 100));
      }
    });
    v.addEventListener("playing", function () {
      Lx._resumes = 0;
      showSpin(false);
      removeBootmask();  // 官方画面已开始 -> 淡出启动黑幕
      dbg("vplaying t=" + Math.floor(v.currentTime));
      if (!cfg.muted && v.volume !== (cfg.volume != null ? cfg.volume : 1)) {
        v.volume = cfg.volume != null ? cfg.volume : 1;
      }
      showOSD(chNumLabel(), "正在直播 · " + chNameOf(Lx.currentPid));
      hideHint();
    });
    v.addEventListener("pause", function () { dbg("vpause t=" + Math.floor(v.currentTime)); handleExternalPause(); });
    v.addEventListener("error", function () { dbg("verror " + (v.error && v.error.code)); });
  }

  var _resumeT = null;
  function handleExternalPause() {
    var v = Lx.video;
    if (!Lx._autoplayPending || !v) return;
    if (!(v.readyState >= 2 && v.videoWidth)) return;
    if (Lx._resumes > 12) return;
    clearTimeout(_resumeT);
    _resumeT = setTimeout(function () {
      if (Lx._autoplayPending && v.paused && v.readyState >= 2 && v.videoWidth) {
        Lx._resumes = (Lx._resumes || 0) + 1;
        dbg("vresume #" + Lx._resumes);
        tryPlay();
      }
    }, 400);
  }

  function tryPlay() {
    var v = Lx.video;
    if (!v) return;
    v.volume = cfg.volume;
    v.muted = cfg.muted;
    var p = v.play();
    if (p && p.catch) {
      p.catch(function () {
        dbg("tryPlay reject (policy)");
        v.muted = true;
        cfg.muted = true; saveCfg(); syncMuteBtn();
        var p2 = v.play();
        if (p2 && p2.catch) p2.catch(function () { dbg("tryPlay2 reject"); });
        showHint("受自动播放策略影响已静音播放，按 M 键开启声音");
      });
    } else {
      dbg("tryPlay ok");
    }
  }

  /* ================= 画质: 复用官方 Hls 实例, 默认强制最高 ================= */

  function installHlsHooks() {
    if (!window.Hls || window.Hls.__lxBoosted) return;
    window.Hls.__lxBoosted = true;
    var origLoad = window.Hls.prototype.loadSource;
    window.Hls.prototype.loadSource = function (url) {
      Lx.currentHls = this;
      dbg("hls: source " + String(url).slice(0, 26));
      if (cfg.maxQuality) applyMaxQuality(this);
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
          done = tries >= 4;  // 多敲几次, 防页面 ABR/选择后回落
        } else if (tries >= 15) {
          done = true;
        }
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

  function syncFit() {
    var sel = document.getElementById("lx-s-fit");
    if (sel) sel.value = cfg.fit;
  }

  /* 低频保活: 官方元素被替换/样式复位时重铺; 窗口 resize 后官方可能改回样式;
   异常暂停时恢复 */
  setInterval(function () {
    acquireOfficial();
    styleOfficial();
    var v = Lx.video;
    if (!v) return;
    if (v.paused && Lx._autoplayPending && v.readyState >= 2 && v.videoWidth &&
        (Lx._resumes || 0) < 12) {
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
    if (!v || v.paused || v.readyState < 2 || !v.videoWidth) return;
    try {
      wctx.drawImage(v, 0, 0, 48, 27);
      var d = wctx.getImageData(0, 0, 48, 27).data;
      var sum = 0, n = d.length / 4;
      for (var i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
      var avg = sum / (n * 3);
      if (avg < 12) {
        Lx.darkCount++;
        if (Lx.darkCount >= 3) recoverBlack();  // 恒开 (设置中不再提供开关)
      } else {
        Lx.darkCount = 0;
      }
    } catch (e) {}
  }, 4000);

  function recoverBlack() {
    Lx.darkCount = 0;
    var v = Lx.video;
    if (v) {
      if (v.paused) { var p = v.play(); if (p && p.catch) p.catch(function(){}); }
    }
    switchChannel(Lx.currentPid);
    toast("检测到黑帧，已自动恢复");
  }

  /* ================= 频道逻辑 ================= */

  function officialNameOf(pid) {
    var ch = Lx.channels.find(function (c) { return c.pid === pid; });
    return ch ? ch.official : "";
  }
  function chNameOf(pid) {
    var ch = Lx.channels.find(function (c) { return c.pid === pid; });
    return ch ? ch.name : (pid ? "频道 " + pid : "");
  }
  function chNumLabel() {
    var idx = Lx.channels.findIndex(function (c) { return c.pid === Lx.currentPid; });
    return idx >= 0 ? String(idx + 1).padStart(2, "0") : "--";
  }

  function findOfficialButton(official) {
    var want = String(official || "").replace(/\s+/g, "");
    if (!want) return null; // 空名绝不能匹配到第 0 项(首台)
    var items = document.querySelectorAll(".tv-main-con-r-list-left > div");
    for (var i = 0; i < items.length; i++) {
      var txt = (items[i].textContent || "").trim().replace(/\s+/g, "");
      if (txt === want || txt.indexOf(want) >= 0) return items[i];
    }
    return null;
  }

  function switchChannel(pid) {
    if (!pid) return;
    if (pid !== Lx.currentPid) {           // 记录切台, 供 onPlayUrl 过期响应防护
      Lx._pidBefore = Lx.currentPid;
      Lx._switchAt = Date.now();
    }
    Lx.currentPid = pid;
    if (/^\d+$/.test(String(pid))) {  // 记忆最后播放频道 (真实 pid)
      cfg.lastPid = pid;
      saveCfg();
      pyStatePush({ lastPid: pid });  // 跨启动持久化
    }
    markActive();
    epgSync();
    showOSD(chNumLabel(), chNameOf(pid) + " · 正在切换…", true);
    showSpin(true);
    var btn = findOfficialButton(officialNameOf(pid));
    if (btn) {
      btn.click();
    } else if (officialNameOf(pid) !== "") {
      location.href = "/tv/home?pid=" + pid;
    } else {
      showSpin(false);
      toast("该频道暂不可用");
      return;
    }
    setTimeout(function () {
      // 4s 兜底重试: 仅当仍未取到流时, 按自愈后的真实 pid 再次点击
      // (合成 pid 已被 onPlayUrl 替换为真实 pid, 不可再用原 pid 反查按钮)
      if (Lx.playUrl) return;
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
    showNextCh(delta);
  }

  /* 上下台预览: 展示当前台的上一个/下一个 (毛玻璃标识, 高亮本次方向) */
  function showNextCh(dir) {
    var p = Lx.ui.nextch;
    if (!p || !Lx.channels.length) return;
    var idx = Lx.channels.findIndex(function (c) { return c.pid === Lx.currentPid; });
    if (idx < 0) return;
    var prev = Lx.channels[(idx - 1 + Lx.channels.length) % Lx.channels.length];
    var next = Lx.channels[(idx + 1) % Lx.channels.length];
    var prevNo = idx === 0 ? Lx.channels.length : idx;
    var nextNo = (idx + 1) % Lx.channels.length + 1;
    p.innerHTML =
      '<div class="lx-nc-row' + (dir > 0 ? "" : " hl") + '"><span class="lx-nc-arrow">▲</span>' +
        '<span class="lx-nc-num">' + prevNo + '</span><span class="lx-nc-name">' + prev.name + '</span></div>' +
      '<div class="lx-nc-sep"></div>' +
      '<div class="lx-nc-row' + (dir > 0 ? " hl" : "") + '"><span class="lx-nc-arrow">▼</span>' +
        '<span class="lx-nc-num">' + nextNo + '</span><span class="lx-nc-name">' + next.name + '</span></div>';
    p.classList.add("show");
    clearTimeout(p._t);
    p._t = setTimeout(function () { p.classList.remove("show"); }, 2000);
  }

  function markActive() {
    document.querySelectorAll(".lx-ch").forEach(function (el) {
      el.classList.toggle("active", el.dataset.pid === Lx.currentPid);
    });
    updatePanelCur();
    updateTopbarCh();
    setChLabel();
  }
  function updateTopbarCh() {
    var ch = document.getElementById("lx-tb-ch");
    if (!ch) return;
    var cur = Lx.channels.find(function (c) { return c.pid === Lx.currentPid; });
    ch.textContent = (Lx.currentPid && cur) ? cur.name : (Lx.currentPid ? chNameOf(Lx.currentPid) : "未连接");
  }

  /* ================= UI ================= */

  var CSS = `
  #lx-root{position:fixed;inset:0;z-index:2147483002;background:transparent;
    font-family:system-ui,"Microsoft YaHei",sans-serif;color:#e8eefc;
    overflow:hidden;user-select:none}
  #lx-root.dev-hidden{display:none}

  #lx-spin{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);display:none;z-index:3;
    width:46px;height:46px;border-radius:50%;border:3px solid rgba(255,255,255,.15);
    border-top-color:#4f7cff;animation:lxspin .8s linear infinite;pointer-events:none}
  @keyframes lxspin{to{transform:translate(-50%,-50%) rotate(360deg)}}

  #lx-osd{position:absolute;left:38px;top:34px;pointer-events:none;opacity:0;z-index:10;
    transition:opacity .35s;max-width:70vw;
    background:linear-gradient(90deg,rgba(10,16,32,.55),rgba(10,16,32,.18) 55%,transparent);
    backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);
    border:1px solid rgba(120,160,255,.16);border-radius:14px;padding:14px 22px 16px}
  #lx-osd.show{opacity:1}
  .lx-osd-num{font-size:52px;font-weight:800;line-height:1;
    text-shadow:0 2px 18px rgba(0,0,0,.85)}
  .lx-osd-num b{color:#4f7cff}
  .lx-osd-name{font-size:26px;font-weight:600;margin-top:6px;
    text-shadow:0 2px 12px rgba(0,0,0,.85)}
  .lx-osd-sub{font-size:14px;color:#9db4e8;margin-top:6px;letter-spacing:1px}

  #lx-digit{position:absolute;right:38px;top:34px;font-size:40px;font-weight:800;z-index:10;
    display:none;pointer-events:none;text-shadow:0 2px 14px rgba(0,0,0,.9)}
  #lx-digit.show{display:block}

  #lx-vol{position:absolute;right:38px;top:110px;width:220px;opacity:0;z-index:10;pointer-events:none;
    transition:opacity .3s}
  #lx-vol.show{opacity:1;pointer-events:auto}
  #lx-vol .lx-vol-label{font-size:13px;color:#9db4e8;margin-bottom:6px;letter-spacing:1px}

  #lx-controls{position:absolute;left:50%;bottom:26px;transform:translateX(-50%);z-index:8;
    display:flex;align-items:center;gap:14px;padding:10px 16px;border-radius:16px;
    background:rgba(12,17,30,.62);backdrop-filter:blur(26px) saturate(1.5);
    -webkit-backdrop-filter:blur(26px) saturate(1.5);
    border:1px solid rgba(120,160,255,.22);box-shadow:0 10px 40px rgba(0,0,0,.55);
    opacity:0;transition:opacity .25s;pointer-events:none;max-width:94vw;flex-wrap:wrap;justify-content:center}
  #lx-controls.show{opacity:1;pointer-events:auto}
  .lx-ctl-seg{display:flex;align-items:center;gap:7px}
  .lx-ctl-nav{padding-right:13px;border-right:1px solid rgba(120,160,255,.16)}
  .lx-ctl-vol{padding:0 13px;border-right:1px solid rgba(120,160,255,.16)}
  .lx-ctl-now{min-width:120px;max-width:380px;overflow:hidden}
  .lx-now-dot{width:7px;height:7px;border-radius:50%;background:#ff4d5e;
    box-shadow:0 0 8px #ff4d5e;flex-shrink:0;animation:lxnow 2s ease-in-out infinite}
  @keyframes lxnow{0%,100%{opacity:1}50%{opacity:.35}}
  .lx-now-sep{color:#5c719e;margin:0 2px}
  .lx-now-prog{font-size:12.5px;color:#c9d6f2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .lx-vol-txt{font-size:11px;color:#7d9bff;width:26px;text-align:right;
    font-family:Consolas,monospace}
  .lx-btn{border:none;background:rgba(40,55,95,.5);color:#c9d6f2;font-size:13px;
    padding:7px 13px;border-radius:10px;cursor:pointer;transition:all .15s;white-space:nowrap}
  .lx-btn:hover{background:rgba(79,124,255,.35);color:#fff}
  .lx-btn-ico{display:flex;align-items:center;justify-content:center;width:34px;height:34px;
    padding:0;border-radius:10px}
  .lx-btn-ico svg{width:16px;height:16px;fill:#c9d6f2;stroke:#c9d6f2;transition:all .15s}
  .lx-btn-ico:hover svg{fill:#fff;stroke:#fff}
  .lx-btn-main{width:42px;height:42px;border-radius:12px;background:rgba(79,124,255,.32);
    border:1px solid rgba(120,160,255,.4)}
  .lx-btn-main svg{width:18px;height:18px;fill:#fff;stroke:#fff}
  .lx-btn-main:hover{background:rgba(79,124,255,.55)}
  .lx-btn-txt{font-size:12.5px;letter-spacing:1px;padding:8px 14px}
  #lx-b-mute .lx-mute-x{display:none}
  #lx-b-mute.muted .lx-waves{display:none}
  #lx-b-mute.muted .lx-mute-x{display:block}
  #lx-c-vol{width:96px;accent-color:#4f7cff;cursor:pointer}
  .lx-chlabel{font-size:13.5px;font-weight:600;color:#e8eefc;overflow:hidden;
    text-overflow:ellipsis;white-space:nowrap}

  /* 上下台预览: 当前台的上一个/下一个 毛玻璃标识 */
  #lx-nextch{position:absolute;left:50%;bottom:104px;transform:translate(-50%,8px);opacity:0;z-index:9;
    pointer-events:none;transition:opacity .18s,transform .18s;
    background:linear-gradient(180deg,rgba(16,23,42,.74),rgba(10,16,32,.8));
    backdrop-filter:blur(22px) saturate(1.4);-webkit-backdrop-filter:blur(22px) saturate(1.4);
    border:1px solid rgba(120,160,255,.18);border-radius:14px;padding:9px 18px;
    min-width:250px;box-shadow:0 12px 36px rgba(0,0,0,.55)}
  #lx-nextch.show{opacity:1;transform:translate(-50%,0)}
  #lx-nextch .lx-nc-row{display:flex;align-items:center;gap:9px;padding:5px 0;font-size:13px;color:#b9c8ec}
  #lx-nextch .lx-nc-row.dim{color:#6b7fae}
  #lx-nextch .lx-nc-arrow{width:22px;height:22px;border-radius:6px;display:flex;align-items:center;
    justify-content:center;font-size:11px;background:rgba(79,124,255,.16);color:#7d9bff;
    flex-shrink:0;font-family:Consolas,monospace}
  #lx-nextch .lx-nc-row.hl .lx-nc-arrow{background:rgba(79,124,255,.5);color:#fff}
  #lx-nextch .lx-nc-num{width:28px;color:#5c719e;font-size:11px;font-family:Consolas,monospace;flex-shrink:0}
  #lx-nextch .lx-nc-name{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #lx-nextch .lx-nc-sep{height:1px;background:rgba(120,160,255,.14);margin:3px 0}

  /* 节目录制: 状态角标 (左上角, 闲置也不隐藏) + 控制栏按钮 */
  #lx-rec-badge{position:absolute;left:38px;bottom:34px;z-index:11;display:none;
    align-items:center;gap:8px;padding:7px 14px;border-radius:9px;
    background:rgba(20,28,48,.82);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);
    border:1px solid rgba(255,77,94,.4);box-shadow:0 4px 18px rgba(0,0,0,.45)}
  #lx-rec-badge.show{display:flex}
  #lx-rec-badge .lx-rec-dot{width:9px;height:9px;border-radius:50%;background:#ff4d5e;
    box-shadow:0 0 8px #ff4d5e;animation:lxrec 1.2s ease-in-out infinite}
  @keyframes lxrec{0%,100%{opacity:1}50%{opacity:.25}}
  #lx-rec-badge #lx-rec-time{font-size:12px;font-weight:600;color:#ffb3bb;
    font-family:Consolas,monospace;letter-spacing:1px}
  #lx-b-rec svg{color:#ff4d5e}
  #lx-b-rec.rec-on{background:rgba(255,77,94,.32);border:1px solid rgba(255,77,94,.55)}
  #lx-b-rec.rec-on svg{color:#ff4d5e;animation:lxrec 1.2s ease-in-out infinite}
  #lx-b-rec.rec-on:hover{background:rgba(255,77,94,.45)}
  /* 截图白闪 */
  #lx-shot-flash{position:fixed;inset:0;background:#fff;opacity:0;z-index:2147483005;
    pointer-events:none}
  #lx-shot-flash.go{animation:lxflash .35s ease-out}
  @keyframes lxflash{0%{opacity:.85}100%{opacity:0}}

  #lx-panel{position:absolute;right:0;top:0;bottom:0;width:320px;z-index:5;
    background:rgba(16,23,42,.66);backdrop-filter:blur(24px) saturate(1.5);
    -webkit-backdrop-filter:blur(24px) saturate(1.5);
    transform:translateX(320px);transition:transform .28s ease;
    display:flex;flex-direction:column;
    border-left:1px solid rgba(120,160,255,.14);
    box-shadow:-10px 0 40px rgba(0,0,0,.5)}
  #lx-panel.open{transform:translateX(0)}
  .lx-panel-head{display:flex;align-items:center;justify-content:space-between;
    padding:14px 16px;border-bottom:1px solid rgba(120,160,255,.12)}
  .lx-panel-title{font-size:15px;font-weight:700;letter-spacing:2px;color:#e8eefc}
  .lx-panel-cur{display:flex;align-items:center;gap:12px;padding:12px 16px;
    border-bottom:1px solid rgba(120,160,255,.12);background:rgba(79,124,255,.08)}
  .lx-panel-cur-num{font-size:24px;font-weight:800;color:#4f7cff;line-height:1;font-family:Consolas,monospace;min-width:34px}
  .lx-panel-cur-name{font-size:15px;font-weight:700;color:#fff}
  .lx-panel-cur-sub{font-size:11px;color:#7d9bff;margin-top:2px}
  .lx-panel-body{flex:1;overflow-y:auto;padding:6px 0 18px;overscroll-behavior:contain;
    scrollbar-width:thin;scrollbar-color:#28345a transparent}
  .lx-panel-body::-webkit-scrollbar{width:6px}
  .lx-panel-body::-webkit-scrollbar-track{background:transparent}
  .lx-panel-body::-webkit-scrollbar-thumb{background:#2c3d6b;border-radius:3px}
  .lx-cat{color:#5c719e;font-size:11px;padding:14px 20px 5px;letter-spacing:2px}
  .lx-ch{display:flex;align-items:center;gap:10px;padding:8px 14px;margin:1px 8px 2px;
    cursor:pointer;color:#c7d3ed;font-size:14px;border-radius:9px;transition:all .12s}
  .lx-ch:hover{background:rgba(79,124,255,.14);color:#fff}
  .lx-ch.active{background:linear-gradient(90deg,rgba(79,124,255,.26),rgba(79,124,255,.05));
    color:#fff;font-weight:600}
  .lx-ch.focus{outline:1px solid rgba(79,124,255,.65);outline-offset:-1px}
  .lx-ch .lx-ch-num{font-size:11px;color:#6b7fae;width:24px;flex-shrink:0;font-family:Consolas,monospace}
  .lx-ch.active .lx-ch-num{color:#9db4e8}
  .lx-ch .lx-ch-name{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .lx-ch .live-dot{width:5px;height:5px;border-radius:50%;background:#3d4c6e;flex-shrink:0}
  .lx-ch.active .live-dot{background:#ff4d5e;box-shadow:0 0 6px #ff4d5e}
  /* 收藏星标 */
  .lx-ch .lx-ch-fav{flex-shrink:0;width:22px;height:22px;display:flex;align-items:center;justify-content:center;
    color:#3d4c6e;cursor:pointer;border-radius:6px;transition:all .12s}
  .lx-ch .lx-ch-fav:hover{color:#ffd166;background:rgba(255,209,102,.14)}
  .lx-ch .lx-ch-fav.on{color:#ffd166}
  .lx-ch .lx-ch-fav svg{width:14px;height:14px}
  /* 面板分类 tab */
  #lx-panel-tabs{display:flex;gap:6px;padding:6px 14px 8px;border-bottom:1px solid rgba(120,160,255,.12)}
  .lx-ptab{padding:3px 12px;border-radius:999px;font-size:12px;color:#8fa3cc;cursor:pointer;
    background:rgba(79,124,255,.08);border:1px solid rgba(79,124,255,.14);transition:all .12s}
  .lx-ptab:hover{color:#fff;background:rgba(79,124,255,.2)}
  .lx-ptab.on{color:#fff;background:rgba(79,124,255,.32);border-color:rgba(79,124,255,.5)}
  .lx-ptab b{display:inline-block;min-width:14px;height:14px;line-height:14px;margin-left:4px;
    border-radius:7px;background:#ffd166;color:#1b2540;font-size:9px;font-weight:700;padding:0 3px}
  .lx-panel-empty{padding:30px 20px;text-align:center;color:#6b7fae;font-size:13px;line-height:1.7}

  /* 节目单: 左侧毛玻璃面板 (鼠标移到左缘自动滑出, 当前节目居中高亮) */
  #lx-epg{position:absolute;left:0;top:0;bottom:0;width:360px;z-index:5;
    background:rgba(16,23,42,.66);backdrop-filter:blur(24px) saturate(1.5);
    -webkit-backdrop-filter:blur(24px) saturate(1.5);
    transform:translateX(-360px);transition:transform .28s ease;
    display:flex;flex-direction:column;
    border-right:1px solid rgba(120,160,255,.14);
    box-shadow:10px 0 40px rgba(0,0,0,.5)}
  #lx-epg.open{transform:translateX(0)}
  .lx-epg-head{display:flex;align-items:center;justify-content:space-between;
    padding:14px 16px;border-bottom:1px solid rgba(120,160,255,.12)}
  .lx-epg-title{font-size:15px;font-weight:700;letter-spacing:2px;color:#e8eefc}
  .lx-epg-sub{font-size:11px;color:#7d9bff;margin-top:3px;letter-spacing:1px}
  .lx-epg-body{flex:1;overflow-y:auto;padding:8px 0 18px;overscroll-behavior:contain;
    scrollbar-width:thin;scrollbar-color:#28345a transparent}
  .lx-epg-body::-webkit-scrollbar{width:6px}
  .lx-epg-body::-webkit-scrollbar-track{background:transparent}
  .lx-epg-body::-webkit-scrollbar-thumb{background:#2c3d6b;border-radius:3px}
  .lx-epg-row{display:flex;align-items:center;gap:10px;padding:9px 14px;margin:1px 8px 2px;
    color:#c7d3ed;font-size:14px;border-radius:9px;transition:background .12s}
  .lx-epg-row.past{color:#5c719e}
  .lx-epg-row.future{color:#9db4e8}
  .lx-epg-row.live{background:linear-gradient(90deg,rgba(255,77,94,.22),rgba(255,77,94,.05));
    color:#fff;font-weight:600;box-shadow:inset 2px 0 0 #ff4d5e}
  .lx-epg-t{font-size:12px;color:#6b7fae;width:100px;flex-shrink:0;font-family:Consolas,monospace}
  .lx-epg-row.live .lx-epg-t{color:#ff9aa8}
  .lx-epg-n{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  /* 长节目名悬停气泡 (JS 检测截断后显示) */
  #lx-name-pop{position:fixed;z-index:2147483010;max-width:420px;padding:8px 12px;
    background:rgba(14,20,36,.92);border:1px solid rgba(120,160,255,.3);border-radius:8px;
    font-size:12px;color:#e8eefc;line-height:1.6;pointer-events:none;
    opacity:0;transition:opacity .12s;box-shadow:0 6px 24px rgba(0,0,0,.5)}
  #lx-name-pop.show{opacity:1}
  .lx-epg-empty{padding:30px 20px;text-align:center;color:#6b7fae;font-size:13px}
  /* 日期切换 tabs */
  #lx-epg-tabs{display:flex;gap:6px;padding:8px 14px 6px;border-bottom:1px solid rgba(120,160,255,.12)}
  .lx-epg-tab{flex:1;text-align:center;padding:6px 0;border-radius:8px;font-size:12px;color:#8fa3cc;
    cursor:pointer;transition:all .12s;white-space:nowrap}
  .lx-epg-tab i{display:block;font-style:normal;font-size:10px;color:#5c719e;margin-top:1px}
  .lx-epg-tab:hover{background:rgba(79,124,255,.14);color:#fff}
  .lx-epg-tab.on{background:rgba(79,124,255,.28);color:#fff;font-weight:600}
  .lx-epg-tab.on i{color:#9db4e8}
  /* 行内预约按钮 */
  .lx-epg-res{flex-shrink:0;padding:3px 10px;border-radius:7px;font-size:11px;letter-spacing:1px;
    background:rgba(79,124,255,.16);color:#7d9bff;cursor:pointer;transition:all .12s;
    border:1px solid rgba(79,124,255,.25)}
  .lx-epg-res:hover{background:rgba(79,124,255,.35);color:#fff}
  .lx-epg-res.on{background:rgba(255,170,80,.2);color:#ffb36b;border-color:rgba(255,170,80,.45)}
  /* 预约 tab 徽标 */
  .lx-epg-tab-res b{display:inline-block;min-width:14px;height:14px;line-height:14px;margin-left:3px;
    border-radius:7px;background:#ff4d5e;color:#fff;font-size:9px;font-weight:700;padding:0 3px}
  /* 预约列表行 */
  .lx-res-row{display:flex;align-items:center;gap:8px;padding:9px 12px;margin:1px 8px 2px;
    border-radius:9px;cursor:pointer;transition:background .12s}
  .lx-res-row:hover{background:rgba(79,124,255,.14)}
  .lx-res-main{flex:1;overflow:hidden}
  .lx-res-ch{display:inline-block;font-size:11px;color:#7d9bff;background:rgba(79,124,255,.16);
    padding:1px 7px;border-radius:5px;margin-right:7px;vertical-align:middle}
  .lx-res-name{font-size:13px;color:#e8eefc;vertical-align:middle}
  .lx-res-when{display:block;font-size:11px;color:#6b7fae;margin-top:3px;
    font-family:Consolas,monospace}
  .lx-res-when em{font-style:normal;color:#ffb36b}
  .lx-res-x{flex-shrink:0;width:22px;height:22px;line-height:20px;text-align:center;border-radius:6px;
    color:#6b7fae;font-size:15px;cursor:pointer;transition:all .12s}
  .lx-res-x:hover{background:rgba(255,77,94,.25);color:#ff8f9a}

  #lx-settings{position:absolute;right:26px;bottom:86px;width:320px;z-index:6;
    background:rgba(14,20,36,.65);backdrop-filter:blur(24px) saturate(1.5);
    -webkit-backdrop-filter:blur(24px) saturate(1.5);border-radius:14px;
    border:1px solid rgba(120,160,255,.16);padding:16px;display:none;
    box-shadow:0 10px 40px rgba(0,0,0,.6)}
  #lx-settings.open{display:block}
  .lx-set-title{font-size:13px;font-weight:700;letter-spacing:2px;color:#9db4e8;margin-bottom:12px}
  .lx-set-row{display:flex;align-items:center;justify-content:space-between;
    padding:8px 0;font-size:13px;color:#c7d3ed}
  .lx-set-row label{display:flex;align-items:center;gap:8px;cursor:pointer}
  .lx-set-row input[type=checkbox]{accent-color:#4f7cff;width:15px;height:15px;cursor:pointer}
  .lx-set-row select{background:#141d33;color:#c7d3ed;border:1px solid #28345a;
    border-radius:6px;padding:4px 8px;font-size:12px}
  .lx-set-sep{height:1px;background:rgba(80,120,255,.12);margin:8px 0}
  .lx-set-url{font-size:10px;color:#6b7fae;word-break:break-all;max-height:44px;overflow:hidden}
  .lx-link{color:#7d9bff;cursor:pointer;font-size:12px}
  .lx-link:hover{color:#a5bdff;text-decoration:underline}
  /* 保存位置行: 左侧标签+路径, 右侧按钮组 */
  .lx-set-dir{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:8px 0}
  .lx-set-dir-l{flex:1;min-width:0}
  .lx-set-dir-l > span{font-size:13px;color:#c7d3ed}
  .lx-set-dir-l .lx-set-url{margin-top:3px;line-height:1.5}
  .lx-set-dir-btns{display:flex;gap:2px;flex-shrink:0}
  .lx-set-dir-btns .lx-link{padding:4px 10px;border-radius:6px;
    background:rgba(79,124,255,.1);border:1px solid rgba(79,124,255,.18);font-size:11px;white-space:nowrap}
  .lx-set-dir-btns .lx-link:hover{background:rgba(79,124,255,.25);text-decoration:none}

  #lx-toast{position:absolute;left:50%;top:72px;transform:translateX(-50%);z-index:9;
    background:rgba(20,28,48,.96);color:#e8eefc;padding:10px 22px;border-radius:9px;
    font-size:13px;opacity:0;transition:opacity .25s;pointer-events:none;
    border:1px solid rgba(80,120,255,.25);max-width:72vw;white-space:nowrap;
    overflow:hidden;text-overflow:ellipsis}
  #lx-toast.show{opacity:1}
  #lx-toast.show._res{pointer-events:auto;cursor:pointer;border-color:rgba(255,170,80,.5)}
  #lx-toast.show._res::after{content:" · 点击跳转";color:#ffb36b;font-size:11px}

  #lx-hint{position:absolute;left:50%;bottom:96px;transform:translateX(-50%);z-index:9;
    background:rgba(20,28,48,.92);color:#c9d6f2;padding:8px 18px;border-radius:8px;
    font-size:13px;opacity:0;transition:opacity .3s;pointer-events:none}
  #lx-hint.show{opacity:1}

  /* 全局滚动条: 隐藏页面/html 自身滚动条, 其余细条毛玻璃质感 */
  html::-webkit-scrollbar, body::-webkit-scrollbar{display:none}
  html, body{scrollbar-width:none}
  #lx-root{scrollbar-width:thin;scrollbar-color:rgba(120,160,255,.3) transparent}
  #lx-root ::-webkit-scrollbar{width:7px;height:7px}
  #lx-root ::-webkit-scrollbar-thumb{background:rgba(120,160,255,.3);border-radius:4px;border:1px solid rgba(0,0,0,.25)}
  #lx-root ::-webkit-scrollbar-thumb:hover{background:rgba(120,160,255,.5)}
  #lx-root ::-webkit-scrollbar-track{background:rgba(255,255,255,.04);border-radius:4px}

  /* 顶部毛玻璃功能区: 拖拽区 + 窗口控制按钮 (无边框沉浸窗口用) */
  #lx-topbar{position:absolute;top:0;left:0;right:0;height:36px;z-index:12;
    display:flex;align-items:center;-webkit-app-region:drag;
    background:linear-gradient(180deg,rgba(10,16,32,.74),rgba(10,16,32,.42) 60%,transparent);
    backdrop-filter:blur(18px) saturate(1.4);-webkit-backdrop-filter:blur(18px) saturate(1.4);
    opacity:0;transition:opacity .25s;pointer-events:none;color:#e8eefc;user-select:none}
  #lx-topbar.show{opacity:1;pointer-events:auto}
  #lx-topbar .lx-tb-title{display:flex;align-items:center;gap:8px;padding:0 14px;font-size:12px;
    letter-spacing:1px;color:#a8bce8;white-space:nowrap;overflow:hidden}
  #lx-topbar .lx-tb-title b{color:#e8eefc;font-weight:700}
  #lx-topbar .lx-tb-meta{display:flex;align-items:center;gap:6px;padding:0 10px;font-size:11px;
    color:#7d9bff;border-left:1px solid rgba(120,160,255,.18);
    white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #lx-topbar .lx-tb-meta .dot{width:6px;height:6px;border-radius:50%;background:#ff4d5e;
    box-shadow:0 0 6px #ff4d5e;flex-shrink:0}
  #lx-topbar .lx-tb-sp{flex:1}
  #lx-tb-btns{display:flex;height:100%;-webkit-app-region:no-drag;flex-shrink:0}
  .lx-tb-btn{width:46px;height:100%;display:flex;align-items:center;justify-content:center;
    border:none;background:transparent;color:#c9d6f2;cursor:default;transition:background .15s;
    font-family:"Segoe MDL2 Assets",Webdings,sans-serif;font-size:13px}
  .lx-tb-btn:hover{background:rgba(120,160,255,.16);color:#fff}
  .lx-tb-btn.close:hover{background:#e81123;color:#fff}
  .lx-tb-btn.on{color:#4f7cff}
  .lx-tb-btn.on:hover{color:#7d9bff}

  #lx-root.idle{cursor:none}
  #lx-root.idle #lx-osd,#lx-root.idle #lx-vol,#lx-root.idle #lx-topbar,#lx-root.idle #lx-win-grip{opacity:0;pointer-events:none}
  #lx-root.idle.ctrl-on{cursor:auto}
  #lx-root.idle.ctrl-on #lx-controls{opacity:1;pointer-events:auto}

  /* 无边框窗口右下角缩放柄 (整窗 resize) */
  #lx-win-grip{position:absolute;right:0;bottom:0;width:22px;height:22px;z-index:14;
    cursor:nwse-resize;opacity:.35;transition:opacity .2s;pointer-events:auto}
  #lx-win-grip:hover{opacity:.9}
  #lx-win-grip::before{content:"";position:absolute;right:5px;bottom:5px;width:9px;height:9px;
    border-right:2px solid rgba(255,255,255,.8);border-bottom:2px solid rgba(255,255,255,.8)}
  `;

  function el(tag, attrs) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === "html") e.innerHTML = attrs[k];
      else if (k === "text") e.textContent = attrs[k];
      else e.setAttribute(k, attrs[k]);
    });
    return e;
  }

  function buildUI() {
    var style = el("style", { id: "lx-style" });
    style.textContent = CSS;
    document.head.appendChild(style);

    var root = el("div", { id: "lx-root" });

    var osd = el("div", { id: "lx-osd", html:
      '<div class="lx-osd-num"><b>00</b></div><div class="lx-osd-name"></div><div class="lx-osd-sub"></div>' });

    var digit = el("div", { id: "lx-digit" });

    var spinRoot = el("div", { id: "lx-spin" });

    var vol = el("div", { id: "lx-vol", html:
      '<div class="lx-vol-label">音量 <span id="lx-vol-num">100</span>%</div>' });
    var range = el("input", { id: "lx-vol-range", type: "range", min: "0", max: "100" });
    range.value = Math.round(cfg.volume * 100);
    vol.appendChild(range);

    var controls = el("div", { id: "lx-controls", html:
      '<div class="lx-ctl-seg lx-ctl-nav">' +
        '<button class="lx-btn lx-btn-ico" id="lx-b-prev" title="上一台 (↑)"><svg viewBox="0 0 24 24"><rect x="5" y="5" width="2.5" height="14" rx="1"/><path d="M18 5l-9 7 9 7z"/></svg></button>' +
        '<button class="lx-btn lx-btn-main" id="lx-b-play" title="暂停/播放 (空格)"><svg id="lx-b-play-ico" viewBox="0 0 24 24"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg></button>' +
        '<button class="lx-btn lx-btn-ico" id="lx-b-next" title="下一台 (↓)"><svg viewBox="0 0 24 24"><path d="M6 5l9 7-9 7z"/><rect x="16.5" y="5" width="2.5" height="14" rx="1"/></svg></button>' +
      '</div>' +
      '<div class="lx-ctl-seg lx-ctl-now" id="lx-ctl-now">' +
        '<span class="lx-now-dot"></span>' +
        '<span class="lx-chlabel" id="lx-chlabel"></span>' +
        '<span class="lx-now-sep">·</span>' +
        '<span class="lx-now-prog" id="lx-now-prog">正在直播</span>' +
      '</div>' +
      '<div class="lx-ctl-seg lx-ctl-vol">' +
        '<button class="lx-btn lx-btn-ico" id="lx-b-mute" title="静音 (M)"><svg id="lx-b-mute-ico" viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path class="lx-waves" d="M16 8.5a5 5 0 010 7M18.5 6a8.5 8.5 0 010 12" fill="none" stroke-width="1.8" stroke-linecap="round"/><path class="lx-mute-x" d="M16 9l6 6M22 9l-6 6" fill="none" stroke-width="1.8" stroke-linecap="round"/></svg></button>' +
        '<input id="lx-c-vol" type="range" min="0" max="100" />' +
        '<span class="lx-vol-txt" id="lx-c-vol-txt">100</span>' +
      '</div>' +
      '<div class="lx-ctl-seg">' +
        '<button class="lx-btn lx-btn-ico" id="lx-b-rec" title="录制节目 (R)"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7" fill="currentColor" stroke="none"/></svg></button>' +
        '<button class="lx-btn lx-btn-ico" id="lx-b-shot" title="截图 (X)"><svg viewBox="0 0 24 24"><path d="M5 7h2l1.5-2h7L17 7h2a1 1 0 011 1v10a1 1 0 01-1 1H5a1 1 0 01-1-1V8a1 1 0 011-1zm7 3a4 4 0 100 8 4 4 0 000-8z" fill="none" stroke-width="1.6"/><circle cx="12" cy="14" r="2.2"/></svg></button>' +
      '</div>' +
      '<div class="lx-ctl-seg lx-ctl-side">' +
        '<button class="lx-btn lx-btn-txt" id="lx-b-epg" title="节目单 (E)">节目单</button>' +
        '<button class="lx-btn lx-btn-txt" id="lx-b-panel" title="频道列表 (S)">频道</button>' +
        '<button class="lx-btn lx-btn-ico" id="lx-b-set" title="设置"><svg viewBox="0 0 24 24"><path d="M12 8a4 4 0 100 8 4 4 0 000-8zm9 4a7 7 0 01-.1 1.2l2 1.6-2 3.4-2.4-1a7 7 0 01-2 1.2L16 21h-4l-.4-2.6a7 7 0 01-2-1.2l-2.5 1-2-3.4 2-1.6A7 7 0 017 12a7 7 0 01.1-1.2l-2-1.6 2-3.4 2.4 1a7 7 0 012-1.2L10 3h4l.4 2.6a7 7 0 012 1.2l2.5-1 2 3.4-2 1.6c.1.4.1.8.1 1.2z" fill="none" stroke-width="1.6"/></svg></button>' +
      '</div>' });
    controls.querySelector("#lx-c-vol").value = Math.round(cfg.volume * 100);

    var nextch = el("div", { id: "lx-nextch" });

    // 录制状态角标 (左上, 常显 — 即使 UI 闲置也可见)
    var recBadge = el("div", { id: "lx-rec-badge", html:
      '<span class="lx-rec-dot"></span><span id="lx-rec-time">REC 00:00</span>' });

    var panel = el("div", { id: "lx-panel", html:
      '<div class="lx-panel-head"><span class="lx-panel-title">频道列表</span></div>' +
      '<div class="lx-panel-cur">' +
      '<span class="lx-panel-cur-num">--</span>' +
      '<div><div class="lx-panel-cur-name">--</div><div class="lx-panel-cur-sub">正在直播</div></div>' +
      '</div>' +
      '<div id="lx-panel-tabs"></div>' +
      '<div class="lx-panel-body" id="lx-panel-body"></div>' });

    var epg = el("div", { id: "lx-epg", html:
      '<div class="lx-epg-head">' +
      '<div><div class="lx-epg-title">节目单</div>' +
      '<div class="lx-epg-sub"><span id="lx-epg-ch">--</span> · <span id="lx-epg-date"></span></div></div></div>' +
      '<div id="lx-epg-tabs"></div>' +
      '<div class="lx-epg-body" id="lx-epg-body"></div>' });
    var dLabel = epg.querySelector("#lx-epg-date");
    if (dLabel) dLabel.textContent = epgDateLabel(new Date());

    var settings = el("div", { id: "lx-settings", html:
      '<div class="lx-set-title">设 置</div>' +
      '<div class="lx-set-row"><label><input type="checkbox" id="lx-s-resume" ' + (cfg.resumeLast !== false ? "checked" : "") + '>启动时恢复上次频道</label></div>' +
      '<div class="lx-set-sep"></div>' +
      '<div class="lx-set-row"><span>画面模式</span>' +
      '<select id="lx-s-fit"><option value="contain">完整画面（黑边）</option><option value="cover">铺满（裁剪）</option></select></div>' +
      '<div class="lx-set-sep"></div>' +
      '<div class="lx-set-dir" data-kind="rec">' +
        '<div class="lx-set-dir-l"><span>录制</span><div class="lx-set-url" id="lx-s-recdir-val" title="">--</div></div>' +
        '<div class="lx-set-dir-btns"><span class="lx-link" id="lx-s-recdir-pick">更改</span><span class="lx-link" id="lx-s-recdir-open">打开</span></div>' +
      '</div>' +
      '<div class="lx-set-dir" data-kind="shot">' +
        '<div class="lx-set-dir-l"><span>截图</span><div class="lx-set-url" id="lx-s-shotdir-val" title="">--</div></div>' +
        '<div class="lx-set-dir-btns"><span class="lx-link" id="lx-s-shotdir-pick">更改</span><span class="lx-link" id="lx-s-shotdir-open">打开</span></div>' +
      '</div>' +
      '<div class="lx-set-sep"></div>' +
      '<div class="lx-set-row"><span>快捷键</span><span style="font-size:11px;color:#6b7fae">↑↓ 切台 · ←→ 音量 · 空格 播放<br>数字选台 · S 频道 · E 节目单 · M 静音<br>R 录制 · X 截图 · 双击/F11 全屏</span></div>' +
      '</div>' });

    var toastEl = el("div", { id: "lx-toast" });
    var hint = el("div", { id: "lx-hint" });
    var shotFlash = el("div", { id: "lx-shot-flash" });
    var namePop = el("div", { id: "lx-name-pop" });

    // 顶部毛玻璃功能区: 整条可拖拽, 按钮区 no-drag (无边框窗口)
    var topbar = el("div", { id: "lx-topbar" });
    topbar.innerHTML =
      '<span class="lx-tb-title"><b>舒畅电视</b></span>' +
      '<span class="lx-tb-meta"><span class="dot"></span><span id="lx-tb-ch">--</span></span>' +
      '<span class="lx-tb-sp"></span>' +
      '<span id="lx-tb-btns">' +
      '<button class="lx-tb-btn" id="lx-tb-min" title="最小化"></button>' +
      '<button class="lx-tb-btn" id="lx-tb-pin" title="窗口置顶 (浮窗播放)"></button>' +
      '<button class="lx-tb-btn" id="lx-tb-max" title="最大化/还原"></button>' +
      '<button class="lx-tb-btn close" id="lx-tb-close" title="关闭"></button>' +
      "</span>";
    topbar.querySelector("#lx-tb-min").textContent = "\uE921";
    topbar.querySelector("#lx-tb-pin").textContent = "\uE718";
    topbar.querySelector("#lx-tb-max").textContent = "\uE922";
    topbar.querySelector("#lx-tb-close").textContent = "\uE8BB";
    topbar.classList.add("show");

    root.appendChild(osd);
    root.appendChild(digit);
    root.appendChild(spinRoot);
    root.appendChild(vol);
    root.appendChild(controls);
    root.appendChild(nextch);
    root.appendChild(recBadge);
    root.appendChild(panel);
    root.appendChild(epg);
    root.appendChild(settings);
    root.appendChild(toastEl);
    root.appendChild(hint);
    root.appendChild(shotFlash);
    root.appendChild(namePop);
    root.appendChild(topbar);
    root.appendChild(el("div", { id: "lx-win-grip", title: "调整窗口大小" }));
    document.body.appendChild(root);

    Lx.ui = { root: root, osd: osd, digit: digit, vol: vol,
              controls: controls, nextch: nextch, panel: panel, epg: epg, settings: settings,
              toast: toastEl, hint: hint, topbar: topbar, volRange: range, volRange2: controls.querySelector("#lx-c-vol"),
              chlabel: controls.querySelector("#lx-chlabel"),
              spin: spinRoot };

    acquireOfficial();
    bindEvents();
    renderPanel();
    setChLabel();
  }

  function renderPanel() {
    var body = Lx.ui.panel.querySelector("#lx-panel-body");
    var tabs = Lx.ui.panel.querySelector("#lx-panel-tabs");
    var filter = Lx._panelFilter || "all";
    var favsOnly = filter === "fav";
    var groups = {};
    var shown = {};
    Lx.channels.forEach(function (c) {
      if (favsOnly && !favHas(c.pid)) return;
      (groups[c.category] = groups[c.category] || []).push(c);
      shown[c.pid] = true;
    });
    var html = "";
    if (favsOnly) {
      // 收藏 tab: 按收藏时间顺序 (cfg.favs 数组序即收藏序)
      var favList = [];
      (cfg.favs || []).forEach(function (pid) {
        var c = Lx.channels.find(function (x) { return x.pid === pid; });
        if (c) favList.push(c);
      });
      html += '<div class="lx-cat">我的收藏 · ' + favList.length + '</div>';
      if (!favList.length) {
        html += '<div class="lx-panel-empty">暂无收藏频道<br><span style="font-size:11px">点击频道行的 ☆ 即可收藏</span></div>';
      }
      favList.forEach(function (c) { html += chRowHtml(c); });
    } else {
      var order = ["央视", "CGTN", "卫视", "地方", "其他"];
      order.forEach(function (cat) {
        if (!groups[cat]) return;
        // 收藏的频道排前 (组内按收藏优先)
        var fav = [], nor = [];
        groups[cat].forEach(function (c) { (favHas(c.pid) ? fav : nor).push(c); });
        html += '<div class="lx-cat">' + cat + "</div>";
        fav.forEach(function (c) { html += chRowHtml(c); });
        nor.forEach(function (c) { html += chRowHtml(c); });
      });
    }
    body.innerHTML = html;
    body.scrollTop = 0;
    if (tabs) renderPanelTabs();
    markActive();
  }

  function chRowHtml(c) {
    var idx = Lx.channels.indexOf(c) + 1;
    var faved = favHas(c.pid);
    return '<div class="lx-ch' + (faved ? " faved" : "") + '" data-pid="' + c.pid + '">' +
      '<span class="lx-ch-num">' + String(idx).padStart(2, "0") + "</span>" +
      '<span class="lx-ch-name">' + c.name + '</span>' +
      '<span class="lx-ch-fav' + (faved ? " on" : "") + '" data-pid="' + c.pid + '" title="' +
        (faved ? "取消收藏" : "收藏频道") + '">' + favStarSvg(faved) + '</span>' +
      '<span class="live-dot"></span></div>';
  }

  function favStarSvg(on) {
    return '<svg viewBox="0 0 24 24"><path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z" ' +
      (on ? 'fill="currentColor" stroke="none"/>' : 'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>');
  }

  function renderPanelTabs() {
    var tabs = Lx.ui.panel.querySelector("#lx-panel-tabs");
    if (!tabs) return;
    var cur = Lx._panelFilter || "all";
    var favN = (cfg.favs || []).filter(function (pid) {
      return Lx.channels.some(function (c) { return c.pid === pid; });
    }).length;
    var html = '<span class="lx-ptab' + (cur === "all" ? " on" : "") + '" data-f="all">全部</span>' +
      '<span class="lx-ptab' + (cur === "fav" ? " on" : "") + '" data-f="fav">收藏' +
      (favN ? '<b>' + favN + '</b>' : "") + '</span>';
    tabs.innerHTML = html;
  }

  function updatePanelCur() {
    var panel = Lx.ui.panel;
    if (!panel) return;
    var num = panel.querySelector(".lx-panel-cur-num");
    var name = panel.querySelector(".lx-panel-cur-name");
    if (!num || !name) return;
    var idx = Lx.channels.findIndex(function (c) { return c.pid === Lx.currentPid; });
    num.textContent = idx >= 0 ? String(idx + 1).padStart(2, "0") : "--";
    name.textContent = chNameOf(Lx.currentPid) || "--";
  }

  /* 运行时收割官方侧栏: 补全官方有而我们没有的频道(4K/8K/教育台等),
     并按官网按钮文字校正 official(如 东南卫视->福建东南卫视), 保证点击可靠。
     VIP/限免台需要会员, 一律不显示 */
  function inferCategory(t) {
    if (/^CGTN/.test(t)) return "CGTN";
    if (/^CCTV/.test(t) || /4K|8K/.test(t)) return "央视";
    if (/教育/.test(t)) return "其他";
    if (/卫视/.test(t)) return "卫视";
    return "地方";
  }

  function isPayChannel(t) {
    return /限免|VIP/.test(t);
  }

  function harvestOfficial() {
    var cont = document.querySelector(".tv-main-con-r-list-left");
    if (!cont) return 0;
    var els = Array.prototype.slice.call(cont.children).filter(function (e) { return e.tagName === "DIV"; });
    if (els.length < 30) return 0;
    var sb = els.map(function (e) { return (e.textContent || "").trim().replace(/\s+/g, " "); })
      .filter(function (t) { return !isPayChannel(t); });
    // 1) 校正已知频道 official 为官网按钮文字
    Lx.channels.forEach(function (c) {
      var hit = null;
      sb.forEach(function (t) {
        if (t.indexOf(c.official) > -1 && (!hit || Math.abs(t.length - c.official.length) < Math.abs(hit.length - c.official.length))) hit = t;
      });
      if (hit) c.official = hit;
    });
    // 2) 追加官网有、我们缺的频道
    var seen = {};
    Lx.channels.forEach(function (c) { seen[c.official] = true; });
    var added = 0;
    sb.forEach(function (t) {
      if (seen[t]) return;
      seen[t] = true;
      Lx.channels.push({
        name: t, pid: "x" + (10000 + added), cnlid: "", official: t, category: inferCategory(t)
      });
      added++;
    });
    return added;
  }

  function setChLabel() {
    if (Lx.ui.chlabel) Lx.ui.chlabel.textContent = chNameOf(Lx.currentPid);
    updateNowProg();
  }

  /* 控制栏中部: 当前正在播的节目名 (EPG 缓存按当前时间定位) */
  function nowProgOf(pid) {
    var list = (Lx.epg.cache || {})[pid];
    if (!list || !list.length) return "";
    var now = Math.floor(Date.now() / 1000);
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (p.s0 <= now && (!p.e0 || now < p.e0)) return p.name || "";
    }
    return "";
  }
  function updateNowProg() {
    var el2 = document.getElementById("lx-now-prog");
    if (!el2) return;
    el2.textContent = nowProgOf(Lx.currentPid) || "正在直播";
  }

  function showOSD(num, text, sticky) {
    var o = Lx.ui.osd;
    if (!o) return;
    o.querySelector(".lx-osd-num").innerHTML = "<b>" + (num || "--") + "</b>";
    o.querySelector(".lx-osd-name").textContent = chNameOf(Lx.currentPid);
    o.querySelector(".lx-osd-sub").textContent = text || "";
    o.classList.add("show");
    clearTimeout(o._t);
    if (!sticky) o._t = setTimeout(function () { o.classList.remove("show"); }, 3000);
  }

  function showSpin(on) {
    if (Lx.ui.spin) Lx.ui.spin.style.display = on ? "block" : "none";
  }

  var hintTimer = null;
  function showHint(msg) {
    var h = Lx.ui.hint;
    if (!h) return;
    h.textContent = msg;
    h.classList.add("show");
    clearTimeout(hintTimer);
    hintTimer = setTimeout(function () { h.classList.remove("show"); }, 5000);
  }
  function hideHint() {
    if (Lx.ui.hint) Lx.ui.hint.classList.remove("show");
  }

  var toastTimer = null;
  function toast(msg) {
    var t = Lx.ui.toast;
    if (!t) { return; }
    t.classList.remove("_res");
    t._res = null;
    clearTimeout(t._resT);
    clearTimeout(t._resJump);
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove("show"); }, 2600);
  }

  /* ================= 面板 / 设置 ================= */

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  /* 三侧滑窗统一机制: 指针移到对应侧缘滑出; 指针离开该侧区域(或离开窗口)即隐藏。
     边缘带回滞+冷却, 防止指针贴边时 反复开->隐->开 抖动 */
  var PANEL_ZONE = 400;   // 右侧频道面板保持区 (面板320 + 宽回滞, 防越界误隐藏)
  var PANEL_EDGE = 18;    // 右缘触发带宽 (原 8px 太窄, 鼠标常滑过)
  var EPG_ZONE = 440;     // 左侧节目单保持区 (面板360 + 宽回滞)
  var EPG_EDGE = 18;      // 左缘触发带宽

  function togglePanel() {
    var open = Lx.ui.panel.classList.toggle("open");
    cancelPanelHide();
    Lx._panelIn = false;
    if (open) {
      var act = Lx.ui.panel.querySelector(".lx-ch.active");
      if (act) act.classList.add("focus");
    }
    return open;
  }

  function hidePanel() {
    cancelPanelHide();
    Lx._panelIn = false;
    Lx.ui.panel.classList.remove("open");
    var pop = document.getElementById("lx-name-pop");
    if (pop) pop.classList.remove("show");
  }

  /* 右缘滑出频道面板; 指针离开右侧保持区即隐藏 (250ms 快速跟手) */
  function panelPointer(e) {
    if (Lx.devHidden) return;
    var x = e.clientX, y = e.clientY;
    var open = Lx.ui.panel.classList.contains("open");
    if (open) {
      if (x >= innerWidth - PANEL_ZONE) { Lx._panelIn = true; cancelPanelHide(); }
      else if (Lx._panelIn) schedulePanelHide(250);
      return;
    }
    // 关闭后指针仍贴边 -> 冷却, 先离开触发带再允许重新滑出
    if (x >= innerWidth - PANEL_EDGE) {
      if (Lx._panelArmed !== false && y > 46 && !Lx.ui.settings.classList.contains("open")) {
        Lx._panelArmed = false;
        Lx._panelIn = true;
        Lx.ui.panel.classList.add("open");
        markActive();
      }
    } else {
      Lx._panelArmed = true;
    }
  }
  function schedulePanelHide(ms) {
    clearTimeout(Lx._panelHideT);
    Lx._panelHideT = setTimeout(function () {
      Lx._panelIn = false;
      Lx.ui.panel.classList.remove("open");
    }, ms);
  }
  function topbarPointer(e) {
    if (Lx.devHidden) return;
    var tb = document.getElementById("lx-topbar");
    if (tb) tb.classList.toggle("show", e.clientY <= 44);
  }
  function cancelPanelHide() {
    clearTimeout(Lx._panelHideT);
  }

  /* ================= 预约播放 (开播提醒, 点击跳频道) =================
   * 存储: localStorage lx.res.v1 = [{id, pid, ch, name, s0, e0}]
   * id = pid+s0 (唯一); 轮询 20s: 开播前 60s Toast 提醒 (带跳转按钮),
   * 开播后 15 分钟自动清理; 过期预约列表在启动时清理 */

  var RES_KEY = "lx.res.v1";

  function resLoad() {
    try {
      var a = JSON.parse(localStorage.getItem(RES_KEY) || "[]");
      return Array.isArray(a) ? a : [];
    } catch (e) { return []; }
  }
  function resSave(list) {
    try { localStorage.setItem(RES_KEY, JSON.stringify(list)); } catch (e) {}
    pyStatePush({ res: list });  // 持久化到 Python 侧 (localStorage 不跨启动)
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

  /* 开播提醒轮询: 每 20s 扫一遍; 同一预约只提醒一次 (r.notified) */
  function resTick() {
    var now = Math.floor(Date.now() / 1000);
    var list = resLoad();
    var changed = false;
    list = list.filter(function (r) {
      if (r.e0 && r.e0 < now - 15 * 60) { changed = true; return false; }  // 播完 15 分钟过期
      if (!r.notified && r.s0 - 60 <= now && now < r.s0 + 5 * 60) {
        r.notified = 1;
        changed = true;
        resNotify(r);
      }
      return true;
    });
    if (changed) {
      resSave(list);
      if (Lx.ui.epg && Lx.epg._resView) resRender();
      epgRenderTabs();
    }
  }

  /* 开播提醒: Toast + 可点击跳转 (挂在 lx-toast 上) */
  function resNotify(r) {
    var t = Lx.ui.toast;
    if (!t) return;
    t.textContent = "即将开播: " + r.ch + " · " + r.name;
    t.classList.add("show", "_res");
    t._res = r.pid;
    t._resClicked = false;  // 用户主动点击过则不自动跳
    clearTimeout(toastTimer);
    clearTimeout(t._resT);
    t._resT = setTimeout(function () { t.classList.remove("show"); t._res = null; }, 12000);
    // 到点自动跳台一次 (toast 未被用户点击时; 与 toast 自身 12s 消失无关)
    clearTimeout(t._resJump);
    t._resJump = setTimeout(function () {
      if (!t._resClicked && t._resPending === r.id) {
        switchChannel(r.pid);
        t.classList.remove("show"); t._res = null;
      }
    }, Math.max(0, (r.s0 - Math.floor(Date.now() / 1000)) * 1000));
    t._resPending = r.id;
    wake();
  }

  setInterval(resTick, 20000);
  setTimeout(resTick, 3000);

  /* ================= 节目单 (EPG) ================= */
  /* 数据源: https://capi.yangshipin.cn/api/yspepg/program/{真实pid}/{yyyyMMdd}
     官方切台时 XHR(arraybuffer) 拉取, 我们钩到即缓存; 无钩到时自行 XHR 取。
     protobuf 结构实探:
       顶层 f1=varint(200), f2 重复=len包裹的节目blob, 结尾 f3=len字符串"成功"
       每个 blob: f1(eventId str) f2(节目名 utf8) f3(开始epoch秒) f4(结束epoch秒)
                  f5("HH:MM"开始) f6("HH:MM"结束) f7(时长秒) f9/f10(len1 "1") */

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
          varint(); // 值忽略 (顶层 f1=200)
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
  function epgDateLabel(dt) {
    return (dt.getMonth() + 1) + "月" + dt.getDate() + "日 星期" +
      ["日", "一", "二", "三", "四", "五", "六"][dt.getDay()];
  }

  function epgFetch(pid, ymd) {
    // 合成 pid(x...) 官网无此台, 等 onPlayUrl 自愈成真实 pid 后再取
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
        if (progs.length) epgStore(pid, progs, ymd);
      } catch (e) {}
      Lx.epg._fetching = "";
    };
    x.onerror = function () { Lx.epg._fetching = ""; };
    x.send();
  }

  function epgStore(pid, programs, ymd) {
    try { programs.sort(function (a, b) { return (a.s0 || 0) - (b.s0 || 0); }); } catch (e) {}
    // 回填缺失的 e0: 官方数据部分条目无结束时间, 用下一条的 s0 补上,
    // 否则旧节目会被误判为"正在直播"并错误定位滚动 (EPG 回今天显示凌晨节目的根因)
    for (var k = 0; k < programs.length; k++) {
      if (!programs[k].e0 && programs[k + 1] && programs[k + 1].s0) {
        programs[k].e0 = programs[k + 1].s0;
      }
    }
    ymd = ymd || ymdStr(new Date());
    var key = pid + "|" + ymd;
    // 防污染: 数据 s0 明显不属于该 ymd (>半天偏差) 时, 以 s0 推断真实日期重建键,
    // 避免调用方传错 ymd 把未来节目写进"今天" (历史 bug 的双保险)
    if (programs.length && programs[0].s0) {
      var mid = programs[0].s0 + 12 * 3600;  // 首条开播+12h 约等于节目单所属日的中点
      var dReal = new Date(mid * 1000);
      var realYmd = ymdStr(dReal);
      if (realYmd !== ymd) {
        ymd = realYmd;
        key = pid + "|" + ymd;
      }
    }
    Lx.epg.cache[key] = programs;
    if (ymd === ymdStr(new Date())) {
      Lx.epg.cache[pid] = programs;  // 兼容旧键 (nowProg 等读当天)
      Lx.epg.last = { pid: pid, n: programs.length, t: Date.now() };
      if (Lx.currentPid === pid) updateNowProg();
    }
    if (Lx.currentPid === pid && Lx.epg._day === (Lx.epg._dayMap || {})[ymd]) epgRender();
  }

  /* EPG 日期偏移: 0=今天 最多+3; 面板头部按钮切换 */
  function epgDayOffset() { return Lx.epg._day || 0; }

  function epgYmdOf(off) {
    var d = new Date();
    d.setDate(d.getDate() + (off || 0));
    return ymdStr(d);
  }

  function epgCurList() {
    var key = Lx.currentPid + "|" + epgYmdOf(epgDayOffset());
    return (Lx.epg.cache || {})[key];
  }

  function epgRender() {
    var body = document.getElementById("lx-epg-body");
    if (!body) return;
    epgRenderTabs();
    if (Lx.epg._resView) { resRender(); return; }
    var pid = Lx.currentPid;
    var chEl = document.getElementById("lx-epg-ch");
    if (chEl) chEl.textContent = chNameOf(pid);
    var list = epgCurList();
    if (!list || !list.length) {
      body.innerHTML = '<div class="lx-epg-empty">节目单加载中…</div>';
      return;
    }
    var now = Math.floor(Date.now() / 1000);
    var day = epgDayOffset();
    var hs = -1, html = "";
    list.forEach(function (p, k) {
      // e0 缺失时: 只把"最后一条 s0<=now"视为正在直播 (而非所有 s0<=now)
      var live = day === 0 && p.s0 <= now && (!p.e0
        ? (k === list.length - 1) || (list[k + 1] && list[k + 1].s0 > now)
        : now < p.e0);
      var past = day === 0 && p.s0 && !live && p.s0 <= now;
      if (live && hs < 0) hs = k;
      var cls = live ? "live" : (past ? "past" : "future");
      var reservable = !past && p.s0 && p.name;   // 未来/正在播的节目可预约
      var reserved = reservable && resHas(pid, p.s0);
      html += '<div class="lx-epg-row ' + cls + '" data-pid="' + pid + '" data-s0="' + (p.s0 || 0) + '">' +
        '<span class="lx-epg-t">' + (p.start || "--") + "-" + (p.end || "--") + '</span>' +
        '<span class="lx-epg-n">' + (p.name || "") + '</span>' +
        (reservable ? '<span class="lx-epg-res' + (reserved ? " on" : "") + '" title="' +
          (reserved ? "已预约, 点击取消" : "预约开播提醒") + '">' +
          (reserved ? "已约" : "预约") + '</span>' : "") +
        '</div>';
    });
    body.innerHTML = html;
    if (hs >= 0 && body.children[hs]) {
      setTimeout(function () {
        try { body.children[hs].scrollIntoView({ block: "center" }); } catch (e) {}
      }, 30);
    }
  }

  function epgRenderTabs() {
    var tabs = document.getElementById("lx-epg-tabs");
    if (!tabs) return;
    var res = resLoad();
    var resBadge = res.length ? '<b>' + res.length + '</b>' : "";
    var html = "";
    for (var off = 0; off <= 3; off++) {
      var d = new Date();
      d.setDate(d.getDate() + off);
      var label = off === 0 ? "今天" : off === 1 ? "明天" :
        "周" + ["日", "一", "二", "三", "四", "五", "六"][d.getDay()];
      html += '<span class="lx-epg-tab' + (epgDayOffset() === off && !Lx.epg._resView ? " on" : "") + '" data-off="' + off + '">' +
        label + (off > 0 ? "<i>" + (d.getMonth() + 1) + "/" + d.getDate() + "</i>" : "") + '</span>';
    }
    html += '<span class="lx-epg-tab lx-epg-tab-res' + (Lx.epg._resView ? " on" : "") + '" data-off="res">' +
      '预约' + resBadge + '</span>';
    tabs.innerHTML = html;
  }

  /* 预约列表视图: 频道/节目/倒计时, 点击行跳频道, 点×取消 */
  function resRender() {
    var body = document.getElementById("lx-epg-body");
    if (!body) return;
    var chEl = document.getElementById("lx-epg-ch");
    if (chEl) chEl.textContent = "预约列表";
    var now = Math.floor(Date.now() / 1000);
    var list = resLoad().sort(function (a, b) { return a.s0 - b.s0; });
    if (!list.length) {
      body.innerHTML = '<div class="lx-epg-empty">暂无预约<br><span style="font-size:11px">在节目单中选择节目点"预约"即可</span></div>';
      return;
    }
    var html = "";
    list.forEach(function (r) {
      var d = new Date(r.s0 * 1000);
      var mm = Math.max(0, Math.round((r.s0 - now) / 60));
      var countdown = mm < 60 ? mm + " 分钟后" :
        Math.floor(mm / 60) + " 小时 " + (mm % 60) + " 分后";
      html += '<div class="lx-res-row" data-pid="' + r.pid + '" data-id="' + r.id + '">' +
        '<div class="lx-res-main">' +
          '<span class="lx-res-ch">' + r.ch + '</span>' +
          '<span class="lx-res-name">' + (r.name || "未知节目") + '</span>' +
          '<span class="lx-res-when">' +
            (d.getMonth() + 1) + "/" + d.getDate() + " " +
            String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0") +
            ' <em>' + countdown + '</em></span>' +
        '</div>' +
        '<span class="lx-res-x" title="取消预约">×</span>' +
        '</div>';
    });
    body.innerHTML = html;
  }

  /* 面板开着且当前台有真实 pid 时: 有缓存先渲染, 无则抓取 (当前选中的日期) */
  function epgSync() {
    if (!Lx.ui.epg || !Lx.ui.epg.classList.contains("open")) return;
    var pid = Lx.currentPid;
    if (!pid) return;
    var ymd = epgYmdOf(epgDayOffset());
    if ((Lx.epg.cache || {})[pid + "|" + ymd]) { epgRender(); return; }
    epgFetch(pid, ymd);
  }

  function epgSetDay(off) {
    Lx.epg._day = Math.max(0, Math.min(3, off || 0));
    Lx.epg._dayMap = Lx.epg._dayMap || {};
    Lx.epg._dayMap[epgYmdOf(Lx.epg._day)] = Lx.epg._day;
    var dLabel = document.getElementById("lx-epg-date");
    if (dLabel) {
      var d = new Date();
      d.setDate(d.getDate() + Lx.epg._day);
      dLabel.textContent = epgDateLabel(d);
    }
    epgRender();
    epgSync();
  }

  function openEpg() {
    cancelEpgHide();
    Lx._epgIn = false;
    // 每次打开回到今天+节目单视图 (避免停留在未来日期/预约列表)
    Lx.epg._resView = false;
    if (Lx.epg._day) epgSetDay(0);
    Lx.ui.epg.classList.add("open");
    epgSync();
    return true;
  }
  function hideEpg() {
    cancelEpgHide();
    Lx._epgIn = false;
    Lx.ui.epg.classList.remove("open");
    var pop = document.getElementById("lx-name-pop");
    if (pop) pop.classList.remove("show");
  }
  function toggleEpg() {
    return Lx.ui.epg.classList.contains("open") ? (hideEpg(), false) : (openEpg(), true);
  }

  /* 左缘滑出节目单; 指针离开左侧保持区即隐藏 (同右缘机制) */
  function epgPointer(e) {
    if (Lx.devHidden) return;
    var x = e.clientX, y = e.clientY;
    var open = Lx.ui.epg.classList.contains("open");
    if (open) {
      if (x <= EPG_ZONE) { Lx._epgIn = true; cancelEpgHide(); }
      else if (Lx._epgIn) scheduleEpgHide(250);
      return;
    }
    if (x <= EPG_EDGE) {
      if (Lx._epgArmed !== false && y > 46 && !Lx.ui.settings.classList.contains("open")) {
        Lx._epgArmed = false;
        Lx._epgIn = true;
        Lx.ui.epg.classList.add("open");
        epgSync();
      }
    } else {
      Lx._epgArmed = true;
    }
  }
  function scheduleEpgHide(ms) {
    clearTimeout(Lx._epgHideT);
    Lx._epgHideT = setTimeout(function () {
      Lx._epgIn = false;
      Lx.ui.epg.classList.remove("open");
    }, ms);
  }
  function cancelEpgHide() {
    clearTimeout(Lx._epgHideT);
  }

  function panelNav(dir) {
    var items = Array.prototype.slice.call(Lx.ui.panel.querySelectorAll(".lx-ch"));
    if (!items.length) return;
    var cur = Lx.ui.panel.querySelector(".lx-ch.focus");
    var idx = cur ? items.indexOf(cur) : -1;
    var next = clamp(idx + dir, 0, items.length - 1);
    items.forEach(function (it) { it.classList.remove("focus"); });
    items[next].classList.add("focus");
    items[next].scrollIntoView({ block: "nearest" });
  }
  function panelSelect() {
    var cur = Lx.ui.panel.querySelector(".lx-ch.focus");
    if (cur) { switchChannel(cur.dataset.pid); hidePanel(); }
  }

  function toggleSettings() { Lx.ui.settings.classList.toggle("open"); }

  /* ================= 节目实时录制 (MediaRecorder) =================
   * 只录官方 video 元素: OSD/面板/控制栏等 LX 覆盖层 UI 绝不进画面。
   * 画面: canvas 逐帧重绘 video (captureStream) — 复用黑帧看门狗同款 drawImage,
   *       实测不触发 CMG 黑帧检测。
   * 声音: AudioContext MediaElementSource (注意回连 destination 保持外放)。
   * 落盘: MediaRecorder webm 分块 -> base64 -> 桥 rec_open/rec_append/rec_close。
   * 限制: 官方切台会换 video 元素 -> 录制自动停止 (Toast 提示), 不跟随切台。 */

  var Rec = {
    on: false, rid: 0, mr: null, ac: null, srcNode: null,
    canvas: null, cctx: null, stream: null, chunks: [],
    t0: 0, timer: null, bytes: 0, frames: 0,
    video: null, vw: 0, vh: 0
  };

  function recApi() { return (window.pywebview && window.pywebview.api) ? window.pywebview.api : null; }

  function recSupported() {
    return !!(window.MediaRecorder && document.createElement("canvas").captureStream);
  }

  function recTick() {
    var el = document.getElementById("lx-rec-time");
    if (!el) return;
    var s = Math.floor((Date.now() - Rec.t0) / 1000);
    var mm = String(Math.floor(s / 60)).padStart(2, "0");
    var ss = String(s % 60).padStart(2, "0");
    el.textContent = "REC " + mm + ":" + ss + " · " + (Rec.bytes / 1048576).toFixed(1) + "MB";
  }

  function recSetUI(on) {
    var root = Lx.ui.root, btn = document.getElementById("lx-b-rec");
    var badge = document.getElementById("lx-rec-badge");
    if (root) root.classList.toggle("recording", on);
    if (btn) {
      btn.classList.toggle("rec-on", on);
      btn.title = on ? "停止录制 (R)" : "录制节目 (R)";
    }
    if (badge) badge.classList.toggle("show", on);
    if (on) {
      Rec.t0 = Date.now(); Rec.bytes = 0;
      recTick();
      Rec.timer = setInterval(recTick, 1000);
    } else {
      clearInterval(Rec.timer);
    }
  }

  function recDestroyGraph() {
    try { if (Rec.mr && Rec.mr.state !== "inactive") Rec.mr.stop(); } catch (e) {}
    Rec.mr = null;
    try { if (Rec.stream) Rec.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
    Rec.stream = null;
    // 音频源节点必须保留复用: 同一 video 元素二次 createMediaElementSource 会失败
  }

  function recEnsureAudio(v) {
    if (Rec.srcNode && Rec.video === v) return Rec.srcNode;
    try {
      if (!Rec.ac) Rec.ac = new (window.AudioContext || window.webkitAudioContext)();
      if (Rec.ac.state === "suspended") Rec.ac.resume();
      if (Rec.srcNode) { try { Rec.srcNode.disconnect(); } catch (e) {} Rec.srcNode = null; }
      // 关键: 回连 destination, 否则创建 MediaElementSource 后喇叭静音
      Rec.srcNode = Rec.ac.createMediaElementSource(v);
      Rec.srcNode.connect(Rec.ac.destination);
      Rec.video = v;
    } catch (e) { Rec.srcNode = null; }
    return Rec.srcNode;
  }

  function recStart() {
    var v = Lx.video;
    if (!v || !v.videoWidth) { toast("画面尚未就绪，稍后再录"); return; }
    if (!recSupported()) { toast("当前环境不支持录制"); return; }
    if (Rec.on) return;
    var api = recApi();
    if (!api || !api.rec_open) { toast("录制桥不可用"); return; }
    dbg("rec: start v=" + (v === (Lx._dbgLastV || null) ? "same" : "new"));

    var mime = "";
    var cands = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
    for (var i = 0; i < cands.length; i++) {
      try { if (MediaRecorder.isTypeSupported(cands[i])) { mime = cands[i]; break; } } catch (e) {}
    }
    if (!mime) { toast("不支持 webm 编码"); return; }

    // 画布: 按视频源尺寸 (不随窗口缩放, 保原分辨率)
    Rec.canvas = document.createElement("canvas");
    Rec.canvas.width = v.videoWidth;
    Rec.canvas.height = v.videoHeight;
    Rec.cctx = Rec.canvas.getContext("2d");
    Rec.vw = v.videoWidth; Rec.vh = v.videoHeight;

    var cs = Rec.canvas.captureStream(0);  // 0 = 手动帧驱动
    var hasAudio = false;
    var aSrc = recEnsureAudio(v);
    if (aSrc) {
      try {
        var dest = Rec.ac.createMediaStreamDestination();
        aSrc.connect(dest);
        cs = new MediaStream(cs.getVideoTracks().concat(dest.stream.getAudioTracks()));
        hasAudio = true;
      } catch (e) {}
    }

    try {
      Rec.mr = new MediaRecorder(cs, { mimeType: mime, videoBitsPerSecond: 6_000_000 });
    } catch (e) {
      try { Rec.mr = new MediaRecorder(cs, { mimeType: mime }); }
      catch (e2) { toast("录制器创建失败"); return; }
    }
    Rec.chunks = [];
    Rec.mr.ondataavailable = function (ev) {
      if (!ev.data || !ev.data.size) return;
      Rec.bytes += ev.data.size;
      // 大块切小 (~96KB base64 前的上限): 规避 WebView2 postMessage 体积限制
      if (ev.data.size <= 72000) Rec.chunks.push(ev.data);
      else {
        var off = 0;
        while (off < ev.data.size) {
          Rec.chunks.push(ev.data.slice(off, off + 72000));
          off += 72000;
        }
      }
      recFlush();
    };
    Rec.mr.onerror = function () { recStop(true); };

    Rec.stream = cs;
    Rec._raf = recFrame;
    Rec.mr.start(1000);

    api.rec_open(chNameOf(Lx.currentPid) || "直播").then(function (r) {
      if (!r || !r.ok) { toast("无法创建录制文件: " + (r && r.error)); recStop(true); return; }
      Rec.rid = r.id;
      Rec.on = true;
      recSetUI(true);
      toast("开始录制 · 弹窗/面板不会进画面" + (hasAudio ? "" : " (无声)"));
      recFrame();
    });
  }

  function recFrame() {
    if (!Rec.on) return;
    var v = Lx.video;
    if (!v || !v.videoWidth) { requestAnimationFrame(Rec._raf); return; }
    // 官方换 video 元素或分辨率变化: 录制停止 (webm 无法跨流续写)
    if (v !== Rec.video || v.videoWidth !== Rec.vw || v.videoHeight !== Rec.vh) {
      dbg("rec: video-changed v_same=" + (v === Rec.video) + " " + Rec.vw + "x" + Rec.vh +
          " -> " + v.videoWidth + "x" + v.videoHeight);
      toast("画面源已变化，录制已停止");
      recStop();
      return;
    }
    try { Rec.cctx.drawImage(v, 0, 0, Rec.vw, Rec.vh); } catch (e) {}
    var track = Rec.stream && Rec.stream.getVideoTracks()[0];
    if (track && track.requestFrame) track.requestFrame();
    Rec.frames++;
    requestAnimationFrame(Rec._raf);
  }

  function recFlush() {
    // 串行写盘: 上一次 append 未完成则等 (保序)。rid>0 即可写 (录制中或停止排空中)
    if (Rec._flushing || !Rec.chunks.length || !Rec.rid) return;
    var api = recApi();
    if (!api) return;
    var blob = Rec.chunks.shift();
    Rec._flushing = true;
    var fr = new FileReader();
    fr.onload = function () {
      var b64 = String(fr.result).split(",")[1] || "";
      api.rec_append(Rec.rid, b64).then(function (r) {
        Rec._appends = (Rec._appends || 0) + 1;
        Rec._written = (r && r.size) || 0;
        Rec._flushing = false;
        recFlush();
      }, function (err) {
        Rec._appendErr = String(err);
        Rec._flushing = false;
      });
    };
    fr.onerror = function () { Rec._flushing = false; };
    fr.readAsDataURL(blob);
  }

  function recStop(silent) {
    if (!Rec.on && !Rec.mr) return;
    var rid = Rec.rid;
    var bytes = Rec.bytes, frames = Rec.frames;
    Rec.on = false;
    // 先让 MediaRecorder 产出最后一拍
    try { if (Rec.mr && Rec.mr.state === "recording") Rec.mr.requestData(); } catch (e) {}
    recDestroyGraph();
    clearInterval(Rec.timer);
    recSetUI(false);
    Rec.frames = 0;
    var api = recApi();
    // 关键: 串行排空剩余分块 (含最后一拍) 后再关闭文件; rid 保持到排空完成
    function drain(i) {
      if (i > 60) return done();  // 3s 兜底
      if (Rec.chunks.length || Rec._flushing) {
        recFlush();
        setTimeout(function () { drain(i + 1); }, 50);
      } else if (i < 6) {
        // 前 300ms 即使无块也再等: mr.stop() 的最后一拍 ondataavailable 是异步派发的
        setTimeout(function () { drain(i + 1); }, 50);
      } else {
        done();
      }
    }
    function done() {
      Rec.chunks = [];
      Rec.rid = 0;
      if (api && rid) api.rec_close(rid);
      if (!silent) toast("录制已保存 · " + (bytes / 1048576).toFixed(1) + "MB / " + frames + " 帧");
    }
    drain(0);
  }

  function recToggle() { Rec.on ? recStop() : recStart(); }

  /* ================= 一键截图 (当前节目画面, 不含任何 UI) ================= */
  function shotTake() {
    var v = Lx.video;
    if (!v || !v.videoWidth) { toast("画面尚未就绪"); return; }
    try {
      var c = document.createElement("canvas");
      c.width = v.videoWidth; c.height = v.videoHeight;
      var x = c.getContext("2d");
      x.drawImage(v, 0, 0, c.width, c.height);
      var data = c.toDataURL("image/png");
      var api = recApi();
      if (!api || !api.shot_save) { toast("截图桥不可用"); return; }
      api.shot_save(chNameOf(Lx.currentPid) || "直播", String(data).split(",")[1] || "").then(function (r) {
        if (r && r.ok) toast("已截图 · " + r.name);
        else toast("截图失败: " + (r && r.error || ""));
      });
      // 白闪反馈
      var fl = document.getElementById("lx-shot-flash");
      if (fl) {
        fl.classList.remove("go");
        void fl.offsetWidth;  // 重置动画
        fl.classList.add("go");
      }
    } catch (e) { toast("截图失败: " + e); }
  }


  var idleTimer = null;
  var CTRL_ZONE = 170;    // 底部触发控制栏的区域高度 (控制栏高度 + 余量)
  var ctrlTimer = null;

  function wake() {
    if (Lx.devHidden) return;
    Lx.ui.root.classList.remove("idle");
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function () {
      Lx.ui.root.classList.add("idle");
    }, cfg.autoHide);
  }

  /* 控制栏+设置面板: 指针在底部区域时显示, 离开底部区域即隐藏 */
  function showControls() {
    cancelHideControls();
    Lx.ui.controls.classList.add("show");
    Lx.ui.root.classList.add("ctrl-on");
  }
  function scheduleHideControls() {
    clearTimeout(ctrlTimer);
    ctrlTimer = setTimeout(function () {
      Lx.ui.controls.classList.remove("show");
      Lx.ui.root.classList.remove("ctrl-on");
      Lx.ui.settings.classList.remove("open");  // 离开底部区域: 设置面板一并隐藏
    }, 900);
  }
  function cancelHideControls() {
    clearTimeout(ctrlTimer);
  }

  /* 顶栏窗口按钮 (无边框窗口) */
  function bindTopbar() {
    function wvApi() { return (window.pywebview && window.pywebview.api) ? window.pywebview.api : null; }
    function setMaxIcon(isMax) {
      var b = document.getElementById("lx-tb-max");
      if (b) b.textContent = isMax ? "\uE923" : "\uE922";
    }
    function setPinIcon(pinned) {
      var b = document.getElementById("lx-tb-pin");
      if (b) b.classList.toggle("on", !!pinned);
    }
    var a = wvApi();
    document.getElementById("lx-tb-min").addEventListener("click", function () {
      if (a && a.minimize) a.minimize();
    });
    document.getElementById("lx-tb-pin").addEventListener("click", function () {
      if (a && a.pin_toggle) {
        a.pin_toggle().then(function (r) {
          setPinIcon(r && r.pinned);
          toast(r && r.pinned ? "窗口已置顶（浮窗播放）" : "已取消置顶");
        });
      }
    });
    document.getElementById("lx-tb-max").addEventListener("click", function () {
      if (a && a.maximize_toggle) a.maximize_toggle().then(function (r) { setMaxIcon(r && r.maximized); });
      else setMaxIcon(false);
    });
    document.getElementById("lx-tb-close").addEventListener("click", function () {
      if (a && a.close_window) a.close_window();
      else window.close();
    });
    if (a && a.is_maximized) {
      setInterval(function () { a.is_maximized().then(function (r) { setMaxIcon(r && r.maximized); }); }, 2000);
    }
    if (a && a.pin_state) {
      a.pin_state().then(function (r) { setPinIcon(r && r.pinned); });
      setInterval(function () { a.pin_state().then(function (r) { setPinIcon(r && r.pinned); }); }, 3000);
    }
  }

  function togglePlay() {
    var v = Lx.video;
    if (!v) return;
    if (v.paused) { var p = v.play(); if (p && p.catch) p.catch(function(){}); }
    else { v.pause(); Lx._autoplayPending = false; }
    syncPlayBtn();
  }
  function syncPlayBtn() {
    var b = document.getElementById("lx-b-play-ico");
    if (b && Lx.video) b.innerHTML = Lx.video.paused
      ? '<path d="M8 5l12 7-12 7z"/>'
      : '<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>';
  }

  function setVolume(v) {
    v = clamp(v, 0, 1);
    cfg.volume = v; cfg.muted = false;
    if (Lx.video) { Lx.video.volume = v; Lx.video.muted = false; }
    if (Lx.ui.volRange) Lx.ui.volRange.value = Math.round(v * 100);
    if (Lx.ui.volRange2) Lx.ui.volRange2.value = Math.round(v * 100);
    syncMuteBtn(); saveCfg();
    var vn = document.getElementById("lx-vol-num");
    if (vn) vn.textContent = Math.round(v * 100);
    var vt = document.getElementById("lx-c-vol-txt");
    if (vt) vt.textContent = Math.round(v * 100);
    Lx.ui.vol.classList.add("show");
    clearTimeout(Lx.ui.vol._t);
    Lx.ui.vol._t = setTimeout(function () { Lx.ui.vol.classList.remove("show"); }, 1600);
  }

  function toggleMute() {
    cfg.muted = !cfg.muted;
    if (Lx.video) Lx.video.muted = cfg.muted;
    if (!cfg.muted && cfg.volume === 0) setVolume(0.6);
    syncMuteBtn(); saveCfg(); hideHint();
  }
  function syncMuteBtn() {
    var b = document.getElementById("lx-b-mute");
    if (b) {
      b.classList.toggle("muted", !!cfg.muted);
      b.title = cfg.muted ? "取消静音 (M)" : "静音 (M)";
    }
  }

  function handleDigit(d) {
    Lx.digits += d;
    Lx.ui.digit.textContent = Lx.digits;
    Lx.ui.digit.classList.add("show");
    clearTimeout(Lx._digitT);
    if (Lx.digits.length >= 3) commitDigits();
    else Lx._digitT = setTimeout(commitDigits, 900);
  }
  function commitDigits() {
    var n = parseInt(Lx.digits, 10);
    Lx.digits = "";
    Lx.ui.digit.classList.remove("show");
    if (n >= 1 && n <= Lx.channels.length) switchChannel(Lx.channels[n - 1].pid);
    else toast("没有频道 " + n);
  }

  function devToggle() {
    Lx.devHidden = !Lx.devHidden;
    Lx.ui.root.classList.toggle("dev-hidden", Lx.devHidden);
    toast(Lx.devHidden ? "已隐藏 LX 界面（Ctrl+D 恢复）" : "已恢复 LX 界面");
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return false; });
    }
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(ta);
    ta.select();
    var ok = document.execCommand("copy");
    ta.remove();
    return Promise.resolve(ok);
  }

  function bindEvents() {
    var root = Lx.ui.root;

    root.addEventListener("mousemove", function (e) {
      wake(); panelPointer(e); epgPointer(e); topbarPointer(e);
      if (e.clientY >= innerHeight - CTRL_ZONE) showControls();
      else scheduleHideControls();
    });
    /* 指针离开窗口: 已"进入过区域"的滑窗立即隐藏 (不等延迟) */
    document.addEventListener("mouseout", function (e) {
      if (!e.relatedTarget && !e.toElement) {
        if (Lx._panelIn) schedulePanelHide(0);
        if (Lx._epgIn) scheduleEpgHide(0);
        scheduleHideControls();
      }
    });
    root.addEventListener("mousedown", wake);

    /* 长名称悬停气泡: 指向截断的节目/预约名 (.lx-epg-n/.lx-res-name) 时显示完整文本 */
    var NAME_POP_SEL = ".lx-epg-n,.lx-res-name";
    function namePopHide() {
      var pop = document.getElementById("lx-name-pop");
      if (pop) pop.classList.remove("show");
    }
    root.addEventListener("mouseover", function (e) {
      var t = e.target.closest && e.target.closest(NAME_POP_SEL);
      var pop = document.getElementById("lx-name-pop");
      if (!pop) return;
      if (t && t.scrollWidth > t.clientWidth + 1) {  // 确实被截断
        pop.textContent = t.textContent;
        pop.classList.add("show");
        var r = t.getBoundingClientRect();
        pop.style.left = Math.max(4, Math.min(r.left, innerWidth - 440)) + "px";
        var top = r.bottom + 6;
        var ph = pop.offsetHeight || 40;
        if (top + ph > innerHeight) top = r.top - ph - 6;  // 视口内翻转
        pop.style.top = Math.max(4, top) + "px";
      } else {
        pop.classList.remove("show");
      }
    });
    root.addEventListener("mouseout", function (e) {
      var t = e.target.closest && e.target.closest(NAME_POP_SEL);
      if (t) {
        var pop = document.getElementById("lx-name-pop");
        if (pop) pop.classList.remove("show");
      }
    });
    root.addEventListener("wheel", function (e) {
      var t = e.target;
      // 面板/设置/节目单内部: 交给原生滚动 (否则音量滚轮会劫持滚动)
      if (t && t.closest && t.closest("#lx-panel,#lx-settings,#lx-epg")) {
        namePopHide();  // 滚动时收起长名气泡 (位置已失真)
        return;
      }
      e.preventDefault();
      setVolume((Lx.video ? Lx.video.volume : cfg.volume) + (e.deltaY < 0 ? 0.05 : -0.05));
    }, { passive: false });
    Lx.ui.controls.addEventListener("mouseenter", cancelHideControls);
    Lx.ui.controls.addEventListener("mouseleave", scheduleHideControls);
    Lx.ui.settings.addEventListener("mouseenter", cancelHideControls);
    Lx.ui.settings.addEventListener("mouseleave", scheduleHideControls);

    // 频道面板: 行点击切台 / 星标收藏 / 分类 tab 切换
    document.getElementById("lx-panel-body").addEventListener("click", function (e) {
      var fav = e.target.closest(".lx-ch-fav");
      if (fav) {
        e.stopPropagation();
        var on = favToggle(fav.dataset.pid);
        toast(on ? "已收藏: " + chNameOf(fav.dataset.pid) : "已取消收藏");
        renderPanel();
        return;
      }
      var item = e.target.closest(".lx-ch");
      if (!item) return;
      switchChannel(item.dataset.pid);
      hidePanel();
    });
    document.getElementById("lx-panel-tabs").addEventListener("click", function (e) {
      var t = e.target.closest(".lx-ptab");
      if (!t) return;
      Lx._panelFilter = t.dataset.f;
      renderPanel();
    });

    // EPG: 日期 tab 切换 + 预约视图 + 行内预约开关
    document.getElementById("lx-epg-tabs").addEventListener("click", function (e) {
      var t = e.target.closest(".lx-epg-tab");
      if (!t) return;
      if (t.dataset.off === "res") {
        Lx.epg._resView = !Lx.epg._resView;
        epgRender();
        return;
      }
      Lx.epg._resView = false;
      epgSetDay(parseInt(t.dataset.off, 10) || 0);
    });
    // 预约视图: 点行跳频道 / 点×取消
    document.getElementById("lx-epg-body").addEventListener("click", function (e) {
      if (e.target.classList.contains("lx-res-x")) {
        var row = e.target.closest(".lx-res-row");
        if (!row) return;
        var list = resLoad().filter(function (r) { return r.id !== row.dataset.id; });
        resSave(list);
        toast("已取消预约");
        resRender(); epgRenderTabs();
        return;
      }
      var res = e.target.closest(".lx-epg-res");
      if (res) {
        var row2 = res.closest(".lx-epg-row");
        if (!row2) return;
        var pid = row2.dataset.pid, s0 = parseInt(row2.dataset.s0, 10) || 0;
        if (!pid || !s0) return;
        var key = pid + "|" + epgYmdOf(epgDayOffset());
        var p = ((Lx.epg.cache || {})[key] || []).find(function (x) { return x.s0 === s0; });
        var on = resToggle(pid, s0, p && p.e0, p && p.name);
        toast(on ? "已预约开播提醒: " + (p ? p.name : "") : "已取消预约");
        res.classList.toggle("on", on);
        res.textContent = on ? "已约" : "预约";
        res.title = on ? "已预约, 点击取消" : "预约开播提醒";
        epgRenderTabs();
        return;
      }
      var rr = e.target.closest(".lx-res-row");
      if (rr && rr.dataset.pid) {
        switchChannel(rr.dataset.pid);
        hideEpg();
      }
    });
    // 开播提醒 Toast: 点击跳转到该频道 (点击后不再自动跳)
    Lx.ui.toast.addEventListener("click", function () {
      var pid = Lx.ui.toast._res;
      if (pid) {
        Lx.ui.toast._resClicked = true;
        switchChannel(pid);
        Lx.ui.toast.classList.remove("show");
        Lx.ui.toast._res = null;
        clearTimeout(Lx.ui.toast._resJump);
      }
    });
    bindTopbar();
    wake();

    // 双击画面 全屏/窗口 切换; 单击不再触发暂停 (空格键暂停/播放)
    var lastTap = 0;
    root.addEventListener("click", function (e) {
      var t = e.target;
      if (t.closest && t.closest("#lx-controls,#lx-nextch,#lx-panel,#lx-epg,#lx-settings,#lx-toast,#lx-hint,#lx-osd,#lx-vol,#lx-digit,#lx-topbar,#lx-win-grip,#lx-rec-badge")) return;
      var now = Date.now();
      if (now - lastTap < 350) {
        lastTap = 0;
        var a = (window.pywebview && window.pywebview.api) ? window.pywebview.api : null;
        if (a && a.fullscreen_toggle) {
          a.fullscreen_toggle().then(function (r) {
            if (r && r.ok) toast(r.fullscreen ? "已进入全屏（双击画面或 F11 退出）" : "已退出全屏");
            else toast("全屏切换失败");
          });
        } else if (document.documentElement.requestFullscreen) {
          var df = document.documentElement.requestFullscreen();
          if (df && df.catch) df.catch(function () {});
        }
      } else {
        lastTap = now;
      }
    });

    Lx.ui.volRange.addEventListener("input", function () { setVolume(this.value / 100); });
    Lx.ui.volRange2.addEventListener("input", function () { setVolume(this.value / 100); });

    Lx.ui.controls.addEventListener("click", function (e) {
      var t = e.target.closest("button");
      if (!t) return;
      switch (t.id) {
        case "lx-b-prev": stepChannel(-1); break;
        case "lx-b-next": stepChannel(1); break;
        case "lx-b-play": togglePlay(); break;
        case "lx-b-mute": toggleMute(); break;
        case "lx-b-rec": recToggle(); break;
        case "lx-b-shot": shotTake(); break;
        case "lx-b-epg": toggleEpg(); break;
        case "lx-b-panel": togglePanel(); break;
        case "lx-b-set": toggleSettings(); break;
      }
    });

    Lx.ui.settings.addEventListener("change", function (e) {
      var t = e.target;
      if (t.id === "lx-s-resume") { cfg.resumeLast = t.checked; pyStatePush({ resumeLast: t.checked }); }
      if (t.id === "lx-s-fit") { cfg.fit = t.value; styleOfficial(); }
      saveCfg();
    });

    /* 保存位置: 更改/打开 (录制与截图各自独立) */
    function dirShow(kind, dir) {
      var el2 = document.getElementById(kind === "rec" ? "lx-s-recdir-val" : "lx-s-shotdir-val");
      if (el2) { el2.textContent = dir || "--"; el2.title = dir || ""; }
    }
    function dirRefresh() {
      var a3 = (window.pywebview && window.pywebview.api) ? window.pywebview.api : null;
      if (a3 && a3.get_save_dirs) a3.get_save_dirs().then(function (r) {
        if (r && r.ok) { dirShow("rec", r.rec); dirShow("shot", r.shot); }
      });
    }
    Lx.ui.settings.addEventListener("click", function (e) {
      var id = e.target.id, kind = "";
      if (id === "lx-s-recdir-pick" || id === "lx-s-shotdir-pick") kind = id.indexOf("recdir") > 0 ? "rec" : "shot";
      else if (id === "lx-s-recdir-open" || id === "lx-s-shotdir-open") {
        kind = id.indexOf("recdir") > 0 ? "rec" : "shot";
        var a1 = (window.pywebview && window.pywebview.api) ? window.pywebview.api : null;
        if (a1 && a1.open_save_dir) a1.open_save_dir(kind);
        return;
      } else return;
      var a2 = (window.pywebview && window.pywebview.api) ? window.pywebview.api : null;
      if (!a2 || !a2.pick_save_dir) { toast("桥不可用"); return; }
      a2.pick_save_dir(kind).then(function (r) {
        if (r && r.ok) { dirShow(kind, r.dir); toast("保存位置已更改: " + r.dir); }
      });
    });
    setInterval(dirRefresh, 5000);

    document.addEventListener("keydown", function (e) {
      if (e.ctrlKey && (e.key === "d" || e.key === "D")) { e.preventDefault(); devToggle(); return; }
      if (Lx.devHidden) return;
      if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
      var panelOpen = Lx.ui.panel.classList.contains("open");
      var k = e.key;
      // 全部消费掉: 阻止官方 SPA 收到 空格/方向键/数字 等触发其内部行为
      if (/^[0-9]$/.test(k)) { e.preventDefault(); e.stopPropagation(); handleDigit(k); }
      else if (k === "ArrowUp") { e.preventDefault(); e.stopPropagation(); panelOpen ? panelNav(-1) : stepChannel(-1); }
      else if (k === "ArrowDown") { e.preventDefault(); e.stopPropagation(); panelOpen ? panelNav(1) : stepChannel(1); }
      else if (k === "PageUp") { e.preventDefault(); e.stopPropagation(); stepChannel(-1); }
      else if (k === "PageDown") { e.preventDefault(); e.stopPropagation(); stepChannel(1); }
      else if (k === "ArrowLeft") { e.preventDefault(); e.stopPropagation(); setVolume((Lx.video ? Lx.video.volume : cfg.volume) - 0.05); }
      else if (k === "ArrowRight") { e.preventDefault(); e.stopPropagation(); setVolume((Lx.video ? Lx.video.volume : cfg.volume) + 0.05); }
      else if (k === "Enter") { if (panelOpen) { e.preventDefault(); e.stopPropagation(); panelSelect(); } }
      else if (k === " ") { e.preventDefault(); e.stopPropagation(); togglePlay(); }
      else if (k === "m" || k === "M") { if (!e.ctrlKey && !e.altKey) { e.stopPropagation(); toggleMute(); } }
      else if (k === "s" || k === "S") { if (!e.ctrlKey && !e.altKey) { e.stopPropagation(); togglePanel(); } }
      else if (k === "e" || k === "E") { if (!e.ctrlKey && !e.altKey) { e.stopPropagation(); toggleEpg(); } }
      else if (k === "r" || k === "R") { if (!e.ctrlKey && !e.altKey) { e.stopPropagation(); recToggle(); } }
      else if (k === "x" || k === "X") { if (!e.ctrlKey && !e.altKey) { e.stopPropagation(); shotTake(); } }
      else if (k === "F11") {
        e.preventDefault();
        var fa = (window.pywebview && window.pywebview.api) ? window.pywebview.api : null;
        if (fa && fa.fullscreen_toggle) fa.fullscreen_toggle();
      }
      else if (k === "Escape") { hidePanel(); hideEpg(); Lx.ui.settings.classList.remove("open"); }
      wake();
    }, true);

    // 无边框窗口: 右下角缩放柄通过桥 resize 整窗
    (function () {
      var grip = document.getElementById("lx-win-grip");
      if (!grip) return;
      grip.addEventListener("pointerdown", function (e) {
        if (e.button !== 0) return;
        e.preventDefault(); e.stopPropagation();
        var baseW = innerWidth, baseH = innerHeight, sx = e.clientX, sy = e.clientY;
        var moved = false, last = 0;
        function doResize(ev) {
          var now = Date.now();
          if (now - last < 50) return;
          last = now;
          var a = (window.pywebview && window.pywebview.api) ? window.pywebview.api : null;
          if (a && a.resize_win) a.resize_win(baseW + ev.clientX - sx, baseH + ev.clientY - sy);
        }
        function onMove(ev) {
          if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 3) moved = true;
          if (moved) doResize(ev);
        }
        function onUp(ev) {
          document.removeEventListener("pointermove", onMove);
          document.removeEventListener("pointerup", onUp);
          if (moved) doResize(ev);
        }
        document.addEventListener("pointermove", onMove);
        document.addEventListener("pointerup", onUp);
      });
    })();

    // 当前节目名随节目边界自动刷新
    setInterval(function () { updateNowProg(); }, 30000);
    setInterval(function () { syncPlayBtn(); }, 2000);
  }

  /* ================= 对外 API (多端壳层) ================= */

  Lx.setChannels = function (channels) {
    Lx.channels = channels.map(function (c) {
      // 保留已由摘要收割校正过的 official (官网按钮文字), 没有才从名称推导
      var official = c.official || c.name.split(" ")[0].replace("CCTV-", "CCTV");
      return Object.assign({}, c, { official: official });
    }).filter(function (c) {
      // VIP/限免/付费台不显示
      return c.category !== "付费" && !isPayChannel(c.official || "") && !isPayChannel(c.name || "");
    });
    renderPanel(); setChLabel();
  };

  Lx.switchChannel = function (pid) { switchChannel(pid); };
  Lx.getPlayUrl = function () {
    if (Lx.playUrl) return Lx.playUrl;
    if (Lx.currentHls && Lx.currentHls.url) return Lx.currentHls.url;
    var src = Lx.video && Lx.video.currentSrc;
    return src && src.indexOf("http") === 0 ? src : "";
  };
  Lx.toast = toast;
  Lx.resTick = resTick;   // E2E/测试可手动触发预约扫描
  Lx.recToggle = recToggle;   // E2E/外壳可编程触发录制
  Lx.recState = function () {
    return { on: Rec.on, rid: Rec.rid, bytes: Rec.bytes, frames: Rec.frames,
             ac: !!Rec.ac, src: !!Rec.srcNode, mime: (Rec.mr && Rec.mr.mimeType) || "",
             appends: Rec._appends || 0, written: Rec._written || 0, appendErr: Rec._appendErr || "" };
  };

  /* ================= 启动 ================= */

  function initChannels(retries) {
    retries = retries || 0;
    if (window.pywebview && window.pywebview.api && window.pywebview.api.get_channels) {
      window.pywebview.api.get_channels().then(function (chs) {
        Lx.setChannels(chs);
        var m = location.href.match(/pid=(\d+)/);
        var urlPid = m ? m[1] : "";
        Lx.currentPid = urlPid || (chs[0] && chs[0].pid || "");
        // 跨启动状态合并 (favs/lastPid/resumeLast 存 Python 侧)
        var api2 = pyApi();
        var resumeFlow = function () {
          if (cfg.resumeLast !== false && cfg.lastPid && cfg.lastPid !== urlPid &&
              chs.some(function (c) { return c.pid === cfg.lastPid; })) {
            dbg("resume last: " + cfg.lastPid);
            setTimeout(function () { switchChannel(cfg.lastPid); }, 800);
          }
          markActive();
        };
        if (api2 && api2.get_ui_state) {
          api2.get_ui_state().then(function (st) {
            if (st && st.ok) {
              if (Array.isArray(st.favs) && st.favs.length) {
                // Python 状态为准 (localStorage 每次启动都是空的)
                cfg.favs = st.favs.filter(function (pid) {
                  return chs.some(function (c) { return c.pid === pid; });
                });
                saveCfg();
              }
              if (typeof st.resumeLast === "boolean") cfg.resumeLast = st.resumeLast;
              if (st.lastPid) cfg.lastPid = st.lastPid;
              // 预约列表跨启动恢复 (localStorage -> resLoad 可直接读)
              if (Array.isArray(st.res) && st.res.length) {
                try { localStorage.setItem(RES_KEY, JSON.stringify(st.res)); } catch (e) {}
                epgRenderTabs();  // 刷新预约 tab 徽标
              }
              var rs = document.getElementById("lx-s-resume");
              if (rs) rs.checked = cfg.resumeLast !== false;
            }
            resumeFlow();
          }).catch(resumeFlow);
        } else {
          resumeFlow();
        }
        setChLabel();
        dbg("channels=" + chs.length + " cur=" + Lx.currentPid);
        // 收割官方侧栏: 官方频道渲染晚于 SPA, 重试直到稳定拿到全量
        var lastN = -1, stable = 0, tries = 0;
        var h = setInterval(function () {
          tries++;
          var cont = document.querySelector(".tv-main-con-r-list-left");
          var cnt = cont ? cont.children.length : 0;
          var added = harvestOfficial();
          if (added > 0) {
            renderPanel(); markActive(); setChLabel();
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

  /* 首频道 playUrl 由 currentHls hook 捕获, 不再需要 dance 补抓 */

  /* 交互区清单: 命中其中任一元素的 mousedown 不允许成为窗口拖拽起点
     (pywebview easy_drag 在 window 上冒泡监听 mousedown -> 这里捕获阶段先行拦截,
      且不 preventDefault, 原生拖动/点击行为不受影响) */
  /* 交互区清单: 命中其中任一元素的 mousedown 不允许成为窗口拖拽起点
     注意: #lx-topbar 本身要可拖拽(易拖区), 只豁免其中按钮区/输入控件;
     pywebview easy_drag 在 window 上冒泡监听 mousedown -> 这里捕获阶段先行拦截,
     且不 preventDefault, 原生拖动/点击行为不受影响) */
  var DRAG_GUARD_SEL = "#lx-tb-btns,#lx-controls,#lx-vol,#lx-panel,#lx-epg," +
    "#lx-settings,#lx-toast,#lx-hint,#lx-osd,#lx-nextch,#lx-digit,#lx-rec-badge,#lx-win-grip,input,select,button";

  function installDragGuard() {
    window.addEventListener("mousedown", function (e) {
      if (e.button !== 0) return;
      var t = e.target;
      if (t && t.closest && t.closest(DRAG_GUARD_SEL)) e.stopPropagation();
    }, true);  // capture: 早于 pywebview customize.js 的 bubble 监听
  }

  function boot() {
    installHlsHooks();
    installDragGuard();
    buildUI();
    setQuality();
    syncFit();
    initChannels();
    // 兜底: 卡在加载(黑屏)时也淡出启动黑幕, 露出 OSD/提示
    setTimeout(removeBootmask, 15000);
    if (Lx.video && !Lx.video.paused) showOSD("00", "正在接入直播…", true);
  }

  if (document.readyState === "complete" || document.readyState === "interactive") {
    setTimeout(boot, 100);
  } else {
    document.addEventListener("DOMContentLoaded", function () { setTimeout(boot, 100); });
  }

  Lx.boot = boot;
})();
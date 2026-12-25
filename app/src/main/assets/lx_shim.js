/* lx_shim.js: 把 PC 端 pywebview API 协议映射到 Android LxBridge。
 * 关键差异: pywebview 返回值自动反序列化为 JS 对象,
 * 而 LxBridge (@JavascriptInterface) 只能返回字符串 -> 这里统一 JSON.parse。
 * inject.js 内部均有 try/catch 兜底, parse 失败即 reject。
 */
(function () {
  if (window.__lxShim) return;
  window.__lxShim = true;

  var bridge = window.LxBridge; // addJavascriptInterface 注入的对象

  // 全局错误上报: inject.js 早期异常会静默吞掉, 这里转发到 logcat
  window.addEventListener("error", function (e) {
    try { bridge.post_event(JSON.stringify({ ev: "jserr", msg: String(e.message), src: e.filename + ":" + e.lineno })); } catch (x) {}
  });
  window.addEventListener("unhandledrejection", function (e) {
    try { bridge.post_event(JSON.stringify({ ev: "jsrej", msg: String(e.reason) })); } catch (x) {}
  });

  function call(name, args) {
    try {
      var raw = bridge[name] && bridge[name].apply(bridge, args);
      return Promise.resolve(raw == null ? undefined : JSON.parse(raw));
    } catch (e) {
      return Promise.reject(e);
    }
  }

  var api = {
    get_channels: function () { return call("get_channels", []); },
    get_ui_state: function () { return call("get_ui_state", []); },
    set_ui_state: function (p) { return call("set_ui_state", [String(p)]); },
    post_event: function (j) { return call("post_event", [String(j)]); },
    /* 移动端专属: 亮度/系统音量/端别/PiP/听电视/重启退出 (TV 端全部安全 no-op) */
    set_brightness: function (v) { return call("set_brightness", [String(v)]); },
    get_volume: function () { return call("get_volume", []); },
    set_volume: function (v) { return call("set_volume", [String(v)]); },
    is_tv: function () { return call("is_tv", []); },
    enter_pip: function () { return call("enter_pip", []); },
    enter_listen: function (j) { return call("enter_listen", [String(j)]); },
    exit_listen: function () { return call("exit_listen", []); },
    update_listen: function (j) { return call("update_listen", [String(j)]); },
    update_listen_state: function (p) { return call("update_listen_state", [String(p)]); },
    restart_app: function () { return call("restart_app", []); },
    exit_app: function () { return call("exit_app", []); },
    request_notif_perm: function () { return call("request_notif_perm", []); },
    /* 回看: 央视网官方时移页 (仅央视 18 路, 卫视无回看源) */
    catchup_pids: function () { return call("catchup_pids", []); },
    open_catchup: function (j) { return call("open_catchup", [String(j)]); },
  };

  Object.defineProperty(window, "pywebview", {
    configurable: true,
    get: function () {
      return { api: api, __lxAndroid: true };
    },
  });
})();

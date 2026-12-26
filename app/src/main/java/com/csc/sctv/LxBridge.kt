package com.csc.sctv

import android.app.Activity
import android.app.UiModeManager
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.Log
import android.view.WindowManager
import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * JS <-> 原生 桥 (addJavascriptInterface 名: "LxBridge")
 *
 * 约定: 所有方法只返回字符串 (JS 侧 lx_shim.js 统一 JSON.parse),
 * 因此返回体必须是合法 JSON —— 布尔值直接返回 "true"/"false"。
 * 方法名被前端写死, 不要改名。
 */
class LxBridge(
    private val ctx: Context,
    private val onEvent: (String) -> Unit
) {

    companion object {
        const val TAG = "SCTV-Bridge"
        const val STATE_FILE = "lx.state.json"

        /**
         * 可回看频道: 央视频 pid -> 央视网 tv.cctv.com/live/{slug}/ 的 slug。
         * 央视网 2026-12 在线的频道页: cctv1~cctv8 / cctv10~cctv13 / cctv15~cctv17 /
         * cctv5plus / cctvjilu(CCTV-9 纪录, /live/cctv9/ 已 403) / cctvchild(CCTV-14 少儿)。
         * CGTN 系列与 4K/8K 没有对应页面, 出了也不给回看 (走 no_source)。
         */
        val CATCHUP_SLUGS: Map<String, String> = mapOf(
            "600001859" to "cctv1",
            "600001800" to "cctv2",
            "600001801" to "cctv3",
            "600001814" to "cctv4",
            "600001818" to "cctv5",
            "600001817" to "cctv5plus",
            "600108442" to "cctv6",
            "600004092" to "cctv7",
            "600001803" to "cctv8",
            "600004078" to "cctvjilu",
            "600001805" to "cctv10",
            "600001806" to "cctv11",
            "600001807" to "cctv12",
            "600001811" to "cctv13",
            "600001809" to "cctvchild",
            "600001815" to "cctv15",
            "600098637" to "cctv16",
            "600001810" to "cctv17"
        )

        /** 只允许落盘的键, 防止 JS 侧任意写文件内容 */
        private val STATE_KEYS = arrayOf(
            "lastPid", "favs", "resumeLast", "res", "volume", "muted", "chUp"
        )
    }

    private val main = Handler(Looper.getMainLooper())

    private fun stateFile() = File(ctx.filesDir, STATE_FILE)

    private fun activity(): Activity? = ctx as? Activity

    /* ===================== 版本 / 频道 / 状态 ===================== */

    @JavascriptInterface
    fun getVersion(): String = "0.1.4"

    /** 内置频道表 (assets/channels.json), 原样透传给前端 */
    @JavascriptInterface
    fun get_channels(): String = try {
        val text = ctx.assets.open("channels.json").bufferedReader(Charsets.UTF_8).use { it.readText() }
        JSONArray(text)          // 校验合法性
        text
    } catch (e: Exception) {
        Log.e(TAG, "get_channels", e)
        "[]"
    }

    /** 持久化状态 (localStorage 在 WebView 私有模式下不跨启动, 关键状态放这里) */
    @JavascriptInterface
    fun get_ui_state(): String = try {
        val f = stateFile()
        if (!f.isFile) {
            defaultState().toString()
        } else {
            val src = JSONObject(f.readText())
            JSONObject().apply {
                put("ok", true)
                put("lastPid", src.optString("lastPid", ""))
                put("favs", src.optJSONArray("favs") ?: JSONArray())
                put("resumeLast", src.optBoolean("resumeLast", true))
                put("res", src.optJSONArray("res") ?: JSONArray())
                put("chUp", src.optString("chUp", "prev"))
            }.toString()
        }
    } catch (e: Exception) {
        Log.e(TAG, "get_ui_state", e)
        defaultState().toString()
    }

    /** 合并式写入: 只接受 STATE_KEYS 中的键 */
    @JavascriptInterface
    fun set_ui_state(patch: String): String = try {
        val f = stateFile()
        val base = if (f.isFile) JSONObject(f.readText()) else JSONObject()
        val p = JSONObject(patch)
        for (k in STATE_KEYS) if (p.has(k)) base.put(k, p.get(k))
        f.writeText(base.toString())
        "{\"ok\":true}"
    } catch (e: Exception) {
        Log.e(TAG, "set_ui_state", e)
        "{\"ok\":false,\"error\":\"${e.message}\"}"
    }

    /** JS 主动上报事件 (调试信标/遮罩/起播/切台卡住), 由 Activity 决定怎么处理 */
    @JavascriptInterface
    fun post_event(json: String): String {
        Log.d(TAG, "event: $json")
        onEvent(json)
        return "{\"ok\":true}"
    }

    /* ===================== 回看 ===================== */

    /** 支持回看的 pid 列表, 前端据此决定 EPG 过去节目是否显示"回看" */
    @JavascriptInterface
    fun catchup_pids(): String = JSONArray(CATCHUP_SLUGS.keys.toList()).toString()

    /**
     * 打开回看页 (央视网官方时移页)。
     * 入参: {"pid":"600001859","name":"CCTV-1 综合"}
     * 返回: {"ok":true} / {"ok":false,"why":"no_source"}
     */
    @JavascriptInterface
    fun open_catchup(json: String): String {
        val act = activity() ?: return "{\"ok\":false,\"why\":\"no_activity\"}"
        return try {
            val o = JSONObject(json)
            val pid = o.optString("pid", "")
            val name = o.optString("name", "")
            // 点开的那一期节目: s0 = 开播时间(秒), pname = 节目名 -> 回看页打开即定位到它
            val s0 = o.optLong("s0", 0L)
            val pname = o.optString("pname", "")
            val slug = CATCHUP_SLUGS[pid] ?: return "{\"ok\":false,\"why\":\"no_source\"}"
            // 不新开 Activity: 直接在壳层盖浮层, 页面异常不牵连主进程
            (act as? MainActivity)?.openCatchupOverlay(slug, name, pname, s0)
                ?: return "{\"ok\":false,\"why\":\"no_activity\"}"
            "{\"ok\":true}"
        } catch (e: Exception) {
            Log.e(TAG, "open_catchup", e)
            "{\"ok\":false,\"why\":\"error\"}"
        }
    }

    /* ===================== 屏幕 / 音量 ===================== */

    @JavascriptInterface
    fun set_brightness(v: String): String {
        val f = v.toFloatOrNull() ?: return "{\"ok\":false}"
        val level = f.coerceIn(0.02f, 1.0f)          // 0 = 跟随系统, 避免全黑
        main.post {
            activity()?.window?.let { w ->
                val lp = w.attributes
                lp.screenBrightness = level
                w.attributes = lp
            }
        }
        return "{\"ok\":true}"
    }

    @JavascriptInterface
    fun get_volume(): String {
        val am = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        return "{\"cur\":${am.getStreamVolume(AudioManager.STREAM_MUSIC)}," +
            "\"max\":${am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)}}"
    }

    @JavascriptInterface
    fun set_volume(v: String): String {
        val n = v.toIntOrNull() ?: return "{\"ok\":false}"
        val am = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        return try {
            am.setStreamVolume(
                AudioManager.STREAM_MUSIC,
                n.coerceIn(0, am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)),
                0
            )
            "{\"ok\":true}"
        } catch (e: Exception) {
            "{\"ok\":false}"
        }
    }

    /** 遥控器端 (TELEVISION) 判定: 前端据此关闭手势/听电视/小窗入口 */
    @JavascriptInterface
    fun is_tv(): String {
        val um = ctx.getSystemService(Context.UI_MODE_SERVICE) as UiModeManager
        return (um.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION).toString()
    }

    /* ===================== 小窗 / 听电视 ===================== */

    @JavascriptInterface
    fun enter_pip(): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return "{\"ok\":false,\"why\":\"pip >= 26\"}"
        }
        main.post { activity()?.enterPictureInPictureMode() }
        return "{\"ok\":true}"
    }

    /** 听电视: 保存首帧截图 -> 启动前台服务 -> 主界面退到后台 */
    @JavascriptInterface
    fun enter_listen(json: String): String {
        val act = activity() ?: return "{\"ok\":false}"
        return try {
            val o = JSONObject(json)
            val framePath = saveFrame(o.optString("frame", ""))
            ListenService.start(act, o.optString("ch", ""), o.optString("prog", ""), framePath)
            act.moveTaskToBack(true)
            "{\"ok\":true}"
        } catch (e: Exception) {
            Log.e(TAG, "enter_listen", e)
            "{\"ok\":false}"
        }
    }

    @JavascriptInterface
    fun exit_listen(): String {
        activity()?.let { ListenService.stop(it) }
        return "{\"ok\":true}"
    }

    @JavascriptInterface
    fun update_listen(json: String): String = try {
        val o = JSONObject(json)
        val frame = saveFrame(o.optString("frame", ""))
        ListenService.updateMeta(o.optString("ch", ""), o.optString("prog", ""), frame)
        "{\"ok\":true}"
    } catch (e: Exception) {
        "{\"ok\":true}"
    }

    @JavascriptInterface
    fun update_listen_state(paused: String): String {
        ListenService.updateState(paused.toBoolean())
        return "{\"ok\":true}"
    }

    /* ===================== 重启 / 退出 / 通知权限 ===================== */

    @JavascriptInterface
    fun restart_app(): String {
        val act = activity() ?: return "{\"ok\":false}"
        main.postDelayed({
            ListenService.stop(act)
            act.finishAffinity()
            val intent = act.packageManager.getLaunchIntentForPackage(ctx.packageName)
            intent?.addFlags(
                android.content.Intent.FLAG_ACTIVITY_NEW_TASK or
                    android.content.Intent.FLAG_ACTIVITY_CLEAR_TASK
            )
            if (intent != null) ctx.startActivity(intent)
        }, 300L)
        return "{\"ok\":true}"
    }

    @JavascriptInterface
    fun exit_app(): String {
        val act = activity() ?: return "{\"ok\":false}"
        main.post {
            ListenService.stop(act)
            act.finishAffinity()
        }
        return "{\"ok\":true}"
    }

    @JavascriptInterface
    fun request_notif_perm(): String {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            main.post {
                activity()?.requestPermissions(
                    arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 1001
                )
            }
        }
        return "{\"ok\":true}"
    }

    /* ===================== 内部 ===================== */

    /** data:image/jpeg;base64,... -> files/listen_frame.jpg (通知大图) */
    private fun saveFrame(dataUrl: String): String {
        if (!dataUrl.startsWith("data:image")) return ""
        return try {
            val b64 = dataUrl.substring(dataUrl.indexOf(',') + 1)
            val bytes = Base64.decode(b64, Base64.DEFAULT)
            val f = File(ctx.filesDir, "listen_frame.jpg")
            f.writeBytes(bytes)
            f.absolutePath
        } catch (e: Exception) {
            Log.e(TAG, "saveFrame", e)
            ""
        }
    }

    private fun defaultState() = JSONObject().apply {
        put("ok", true)
        put("lastPid", "")
        put("favs", JSONArray())
        put("resumeLast", true)
        put("res", JSONArray())
        put("chUp", "prev")
    }
}

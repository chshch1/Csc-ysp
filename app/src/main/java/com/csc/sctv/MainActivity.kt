package com.csc.sctv

import android.app.Activity
import android.app.AlertDialog
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.webkit.ConsoleMessage
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import org.json.JSONObject
import java.io.BufferedReader
import java.io.File
import java.io.ByteArrayInputStream
import java.io.InputStreamReader

/**
 * 灵犀电视 (LX TV) —— 壳层主界面
 *
 * 架构: 官方央视频 TV 网页 (yangshipin.cn/tv/home) 负责鉴权/CMG 解密/解码,
 * 本 Activity 只做四件事:
 *   1. 以桌面 UA 加载官方页, 屏掉统计/广告域名 (shouldInterceptRequest)
 *   2. 页面进度 >= 55% / onPageFinished 时注入 lx_shim.js + mobile.js,
 *      由 JS 接管画面铺满、自绘 UI、遥控器/手势交互、EPG、收藏、预约
 *   3. 提供 LxBridge (JavascriptInterface) 给 JS 读写状态、控制音量/亮度、
 *      小窗、听电视前台服务、重启退出
 *   4. 看护: 原生黑幕 + 探针 (每 3~5s 读一次 video 状态) + 卡死自愈/导航看护
 */
class MainActivity : Activity() {

    companion object {
        const val TAG = "SCTV"
        const val DEFAULT_PID = "600001859"                 // CCTV-1 综合
        const val DESKTOP_UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36"
        const val PROBE_INTERVAL_MS = 3000L                  // 正常探针间隔
        const val PROBE_INTERVAL_SLOW_MS = 5000L             // 已起播后的低频探针
        const val PROBE_CALLBACK_TIMEOUT_MS = 5000L          // 探针回调超时 = 判定卡死
        const val PROBE_MAX = 200                            // 探针次数上限 (约 10 分钟)
        const val STALL_RELOAD_MS = 30000L                   // 卡死多久才允许自愈重载
        const val MAX_SELF_HEAL = 3                          // 卡死自愈次数上限
        const val MAX_NAV_HEAL = 3                           // 导航看护次数上限

        /** 埋点/统计/广告域名, 直接返回空响应, 减少官方页无谓请求与耗电 */
        val BLOCK_HOSTS = arrayOf(
            "google-analytics.com", "googletagmanager.com", "doubleclick.net",
            "googlesyndication.com", "googleadservices.com", "hm.baidu.com",
            "pos.baidu.com", "mmstat.com", "tanx.com", "growingio.com",
            "umeng.com", "cnzz.com", "sentry.io"
        )

        /** 遥控器/手柄按键: 方向、OK、回车、媒体键、音量、菜单 -> JS __lxDpad */
        private val PAD_KEYS = intArrayOf(
            KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN,
            KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT,
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER,
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_VOLUME_UP,
            KeyEvent.KEYCODE_VOLUME_DOWN, KeyEvent.KEYCODE_MENU,
            // CH+ / CH- (小米电视遥控的频道键、部分机顶盒遥控)
            KeyEvent.KEYCODE_CHANNEL_UP, KeyEvent.KEYCODE_CHANNEL_DOWN,
            // 方控/遥控上的上一曲、下一曲 (比亚迪方向盘、部分蓝牙遥控)
            KeyEvent.KEYCODE_MEDIA_NEXT, KeyEvent.KEYCODE_MEDIA_PREVIOUS
        )
    }

    private lateinit var bridge: LxBridge
    private lateinit var frame: FrameLayout
    private lateinit var nativeMask: FrameLayout
    private lateinit var web: WebView
    private lateinit var stageText: TextView

    /**
     * 前台常驻的媒体会话: 比亚迪方控的"上一曲/下一曲"是媒体键语义,
     * 系统只把媒体键派给"当前活跃的媒体会话"。听电视服务在切回前台时会被关掉,
     * 于是这些键就落到别的应用(原厂音乐)身上, 表现成"上一曲/下一曲不切台"。
     * 这里在界面可见期间自己挂一个会话兜住它们。
     */
    private var uiSession: MediaSession? = null

    /** 回看浮层 (内嵌央视网官方时移页): 不另起 Activity, 避免独立页面异常把进程带走 */
    private var ckBox: FrameLayout? = null
    private var ckWeb: WebView? = null
    private var ckFull: View? = null

    private val handler = Handler(Looper.getMainLooper())
    private var probing = false
    private var probeCount = 0
    private var probeTimeout: Runnable? = null
    private var injected = false
    private var selfHeals = 0
    private var navHeals = 0
    private var navWatch: Runnable? = null
    private var maskTimeout: Runnable? = null
    private var stallSince = 0L
    private var playingOk = false
    private var lastBackAt = 0L

    private val stallRe = Regex("stall.{0,3}true")
    private val rsRe = Regex("rs.{0,3}(\\d)")
    private val lxDeadRe = Regex("lx.{0,4}false")

    private val probeRunnable = object : Runnable {
        override fun run() {
            if (!probing) return
            if (ckBox != null) {          // 回看浮层期间不探针, 免得误判卡死重载直播页
                handler.postDelayed(this, PROBE_INTERVAL_SLOW_MS)
                return
            }
            probeCount++
            if (probeCount > PROBE_MAX) return
            val n = probeCount
            val js = "(function(){var L=window.__lxCctv;var v=document.querySelector('video');" +
                "var r={n:$n,lx:!!L};if(L){r.pid=L.currentPid;r.ch=(L.channels||[]).length;}" +
                "if(v){r.v={t:v.currentTime.toFixed(1),p:v.paused,rs:v.readyState,w:v.videoWidth};" +
                "r.src=(v.currentSrc||'').slice(0,24);r.stall=(v.readyState===0&&!v.currentSrc);}" +
                "return JSON.stringify(r);})()"

            probeTimeout?.let { handler.removeCallbacks(it) }
            val timeout = Runnable {
                if (probing) {
                    Log.w(TAG, "probe #$n callback TIMEOUT -> treat as stall")
                    selfHealCheck("{\"n\":$n,\"stall\":true,\"timeout\":true}")
                }
            }
            probeTimeout = timeout
            handler.postDelayed(timeout, PROBE_CALLBACK_TIMEOUT_MS)

            web.evaluateJavascript(js) { value ->
                if (probeTimeout === timeout) {
                    handler.removeCallbacks(timeout)
                    Log.i(TAG, "probe: $value")
                    selfHealCheck(value)
                    if (injected && value != null && lxDeadRe.containsMatchIn(value)) {
                        Log.w(TAG, "probe: __lxCctv missing -> re-inject")
                        injected = false
                        injectLx(web)
                    }
                }
            }
            handler.postDelayed(this, if (playingOk) PROBE_INTERVAL_SLOW_MS else PROBE_INTERVAL_MS)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        bridge = LxBridge(this) { ev -> handleBridgeEvent(ev) }
        nativeMask = buildNativeMask()
        frame = FrameLayout(this)

        web = buildWebView()
        frame.addView(web, FrameLayout.LayoutParams(-1, -1))
        frame.addView(nativeMask, FrameLayout.LayoutParams(-1, -1))
        setContentView(frame)

        showNativeMask(true)
        keepSystemBars()

        val home = homeUrl()
        Log.i(TAG, "UA=${web.settings.userAgentString}")
        Log.i(TAG, "loading $home")
        web.loadUrl(home)

        ListenService.attachWeb(web)

        showLastCrashIfAny()
    }

    /* ===================== 启动参数 ===================== */

    /** 首屏 URL: 用上次播放的 pid (仅纯数字), 否则回落到 CCTV-1 */
    private fun homeUrl(): String {
        return try {
            val pid = JSONObject(bridge.get_ui_state()).optString("lastPid", "")
            if (pid.isNotEmpty() && pid.all { it.isDigit() }) {
                "https://www.yangshipin.cn/tv/home?pid=$pid"
            } else {
                "https://www.yangshipin.cn/tv/home?pid=$DEFAULT_PID"
            }
        } catch (e: Exception) {
            "https://www.yangshipin.cn/tv/home?pid=$DEFAULT_PID"
        }
    }

    /* ===================== 原生加载遮罩 ===================== */

    private fun buildNativeMask(): FrameLayout {
        val dp = { v: Int -> (v * resources.displayMetrics.density).toInt() }

        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = android.view.Gravity.CENTER
            layoutParams = FrameLayout.LayoutParams(-2, -2, android.view.Gravity.CENTER)
        }
        val spinner = ProgressBar(this).apply {
            isIndeterminate = true
            layoutParams = LinearLayout.LayoutParams(dp(48), dp(48))
            indeterminateTintList = ColorStateList.valueOf(Color.parseColor("#4F7CFF"))
        }
        stageText = TextView(this).apply {
            text = "正在进入直播间…"
            textSize = 14f
            letterSpacing = 0.08f
            setTextColor(Color.parseColor("#B0C1E8"))
            layoutParams = LinearLayout.LayoutParams(-2, -2).apply { topMargin = dp(18) }
        }
        column.addView(spinner)
        column.addView(stageText)

        return FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            addView(column)
            alpha = 1f
            visibility = View.GONE
        }
    }

    private fun setStage(msg: String) {
        stageText.text = msg
    }

    private fun showNativeMask(on: Boolean) {
        maskTimeout?.let { handler.removeCallbacks(it) }
        maskTimeout = null
        if (on) {
            nativeMask.animate().cancel()
            nativeMask.alpha = 1f
            nativeMask.visibility = View.VISIBLE
            // 硬上限: 遮罩最多压 30s, 防止 JS 侧不回报导致永久黑屏
            val cap = Runnable {
                if (nativeMask.visibility == View.VISIBLE) {
                    Log.w(TAG, "native mask hard cap 30s, force off")
                    showNativeMask(false)
                }
            }
            maskTimeout = cap
            handler.postDelayed(cap, STALL_RELOAD_MS)
        } else {
            nativeMask.animate().cancel()
            nativeMask.animate().alpha(0f).setDuration(450L).withEndAction {
                if (nativeMask.alpha == 0f) nativeMask.visibility = View.GONE
            }.start()
        }
    }

    /* ===================== WebView ===================== */

    private fun buildWebView(): WebView {
        val w = WebView(this)
        with(w.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            useWideViewPort = true
            loadWithOverviewMode = true
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            userAgentString = DESKTOP_UA
            cacheMode = WebSettings.LOAD_DEFAULT
            // 注入前不加载图片: 官方页首屏图多, 先让解密链路跑起来
            loadsImagesAutomatically = false
        }
        w.setBackgroundColor(Color.BLACK)
        w.addJavascriptInterface(bridge, "LxBridge")

        w.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val host = request?.url?.host?.lowercase() ?: return null
                for (blocked in BLOCK_HOSTS) {
                    if (host == blocked || host.endsWith(".$blocked")) {
                        return WebResourceResponse(
                            "text/plain", "utf-8", ByteArrayInputStream(ByteArray(0))
                        )
                    }
                }
                return null
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                injected = false
                setStage("正在进入直播间…")
                showNativeMask(true)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                Log.i(TAG, "page finished: $url")
                if (view != null) injectLx(view)
            }

            override fun onRenderProcessGone(
                view: WebView?,
                detail: RenderProcessGoneDetail?
            ): Boolean {
                Log.e(TAG, "render process GONE -> rebuild webview")
                handler.post { rebuildWebView() }
                return true
            }
        }

        w.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                // 55% 时 DOM 已可操作, 提前注入可省 0.3~0.8s 黑屏
                if (newProgress >= 55 && view != null) injectLx(view)
            }

            override fun onConsoleMessage(msg: ConsoleMessage): Boolean {
                Log.d(TAG, "[console] ${msg.message()} @${msg.sourceId()}:${msg.lineNumber()}")
                return true
            }
        }
        return w
    }

    /** 渲染进程崩溃后整块重建 WebView (旧实例已不可用) */
    private fun rebuildWebView() {
        Log.w(TAG, "rebuild webview: reset probe/heal, reload home")
        probing = false
        injected = false
        selfHeals = 0
        stallSince = 0L
        playingOk = false
        navHeals = 0
        cancelNavWatch()
        probeTimeout?.let { handler.removeCallbacks(it) }
        probeTimeout = null

        frame.removeView(web)
        web.stopLoading()
        web.destroy()

        web = buildWebView()
        ListenService.attachWeb(web)
        frame.addView(web, 0, FrameLayout.LayoutParams(-1, -1))
        setStage("正在重新启动播放引擎…")
        showNativeMask(true)
        val home = homeUrl()
        Log.i(TAG, "rebuild loading $home")
        web.loadUrl(home)
    }

    /* ===================== JS 注入 ===================== */

    private fun injectLx(view: WebView) {
        if (injected) return
        view.evaluateJavascript(asset("lx_shim.js")) {
            view.evaluateJavascript(asset("mobile.js")) {
                Log.i(TAG, "LX mobile UI injected")
                web.settings.loadsImagesAutomatically = true
                injected = true
                if (!probing) {
                    probing = true
                    probeCount = 0
                    handler.postDelayed(probeRunnable, PROBE_INTERVAL_MS)
                }
            }
        }
    }

    private fun asset(name: String): String =
        BufferedReader(InputStreamReader(assets.open(name), Charsets.UTF_8)).use { it.readText() }

    /* ===================== 桥事件 ===================== */

    /** JS -> 原生事件: 只做进度文案与遮罩/看护, 业务逻辑全在 JS */
    private fun handleBridgeEvent(ev: String) {
        Log.d(TAG, "bridge-event: $ev")
        when {
            ev.contains("\"maskon\"") -> handler.post {
                setStage("正在进入直播间…")
                showNativeMask(true)
            }
            ev.contains("\"maskoff\"") -> handler.post { showNativeMask(false) }
            ev.contains("\"vwaiting\"") -> handler.post {
                cancelNavWatch()
                setStage("正在连接直播流…")
            }
            ev.contains("hls: source") -> handler.post { setStage("即将开播…") }
            ev.contains("\"vplaying") -> handler.post {
                cancelNavWatch()
                navHeals = 0
            }
            ev.contains("switch click") -> handler.post { armNavWatch() }
        }
    }

    /* ===================== 自愈 ===================== */

    /** 探针结果判定: 官方 video 无 readyState 且无 src = 卡死, 达阈值重载页面 */
    private fun selfHealCheck(res: String?) {
        if (res == null) return
        playingOk = rsRe.find(res)?.groupValues?.getOrNull(1)?.toIntOrNull()?.let { it >= 1 } ?: false
        val stalled = stallRe.containsMatchIn(res)
        val now = System.currentTimeMillis()
        if (stalled) {
            if (stallSince == 0L) {
                stallSince = now
                setStage("正在等待直播授权…")
                Log.i(TAG, "stall since set")
            }
            val elapsed = now - stallSince
            if (elapsed >= (selfHeals + 1) * STALL_RELOAD_MS && selfHeals < MAX_SELF_HEAL) {
                selfHeals++
                Log.w(TAG, "self-heal reload #$selfHeals (stalled ${elapsed}ms)")
                stallSince = 0L
                injected = false
                web.stopLoading()
                handler.postDelayed({ web.reload() }, 50L)
            }
        } else {
            stallSince = 0L
        }
    }

    /** 切台 20s 内没等到 vplaying = 官方 SPA 卡住, 重载页面 (最多 3 次) */
    private fun armNavWatch() {
        cancelNavWatch()
        val r = Runnable {
            navWatch = null
            if (!probing || navHeals >= MAX_NAV_HEAL) return@Runnable
            navHeals++
            Log.w(TAG, "nav-watch: switch stuck 20s -> reload #$navHeals")
            setStage("加载受阻, 正在自动恢复…")
            showNativeMask(true)
            web.stopLoading()
            handler.postDelayed({ web.reload() }, 50L)
        }
        navWatch = r
        handler.postDelayed(r, 20_000L)
    }

    private fun cancelNavWatch() {
        navWatch?.let { handler.removeCallbacks(it) }
        navWatch = null
    }


    /* ===================== 回看浮层 ===================== */

    /**
     * EPG 里点过去的节目 -> 应用内盖一层央视网官方时移页。
     * 不新开 Activity: 独立页面一旦初始化异常会直接带走整个进程 (2026-12-25 用户反馈"点回看自动退出"),
     * 浮层方案下出错最多是这一层空白, 直播还在后面, 返回即可。
     */
    fun openCatchupOverlay(slug: String, title: String, pname: String = "", s0: Long = 0L) {
        if (ckBox != null) return
        handler.post {
            try {
                val box = FrameLayout(this).apply {
                    setBackgroundColor(Color.BLACK)
                    isClickable = true          // 吃掉点击, 别让事件漏到下面的直播页
                    setOnClickListener { }
                }
                // 加载遮罩: 换台时页面里那层"XX 加载中…"在回看浮层里被 WebView 盖住了,
                // 央视网时移页要现拉页面+解密, 没有反馈会像卡死 —— 这里补同款遮罩, 页面就绪后淡出
                val loading = FrameLayout(this).apply {
                    setBackgroundColor(Color.parseColor("#E6080B14"))
                    isClickable = true
                }
                loading.addView(ProgressBar(this@MainActivity).apply {
                    indeterminateTintList = android.content.res.ColorStateList.valueOf(
                        Color.parseColor("#7DA2FF")
                    )
                }, FrameLayout.LayoutParams(dpPx(44), dpPx(44), android.view.Gravity.CENTER).apply {
                    topMargin = -dpPx(28)
                })
                loading.addView(TextView(this@MainActivity).apply {
                    text = if (pname.isNotEmpty()) "$title · $pname 加载中…" else "$title 加载中…"
                    textSize = 15f
                    setTextColor(Color.parseColor("#E8EEFF"))
                    gravity = android.view.Gravity.CENTER
                }, FrameLayout.LayoutParams(-1, -2, android.view.Gravity.CENTER).apply {
                    topMargin = dpPx(34)
                })
                loading.addView(TextView(this@MainActivity).apply {
                    text = "回看页面需要几秒, 请稍候"
                    textSize = 11.5f
                    setTextColor(Color.parseColor("#9DB4E8"))
                    gravity = android.view.Gravity.CENTER
                }, FrameLayout.LayoutParams(-1, -2, android.view.Gravity.CENTER).apply {
                    topMargin = dpPx(72)
                })

                val hideLoading = {
                    if (loading.parent != null) {
                        loading.animate().cancel()
                        loading.animate().alpha(0f).setDuration(320L).withEndAction {
                            try { box.removeView(loading) } catch (e: Exception) { }
                        }.start()
                    }
                }
                val hideLoadingOnce = { if (loading.parent != null) hideLoading() }

                val wv = buildCatchupWebView(box) { hideLoadingOnce() }
                box.addView(wv, FrameLayout.LayoutParams(-1, -1))
                box.addView(loading, FrameLayout.LayoutParams(-1, -1))

                val tip = TextView(this).apply {
                    text = (if (pname.isNotEmpty()) "回看 · $title · $pname" else "回看 · $title") +
                        "　｜　右上「节目单」选时段，返回键退出"
                    textSize = 12.5f
                    setTextColor(Color.parseColor("#E6ECFF"))
                    setBackgroundColor(Color.parseColor("#B3000000"))
                    setPadding(dpPx(12), dpPx(7), dpPx(12), dpPx(7))
                }
                box.addView(
                    tip,
                    FrameLayout.LayoutParams(-2, -2, android.view.Gravity.TOP or android.view.Gravity.START).apply {
                        leftMargin = dpPx(20); topMargin = dpPx(16)
                    }
                )
                tip.postDelayed({ tip.animate().alpha(0f).setDuration(400L).start() }, 6000L)

                val close = TextView(this).apply {
                    text = "✕ 直播"
                    textSize = 13f
                    setTextColor(Color.WHITE)
                    setBackgroundColor(Color.parseColor("#CC1E2740"))
                    setPadding(dpPx(14), dpPx(8), dpPx(14), dpPx(8))
                    isClickable = true
                    setOnClickListener { closeCatchupOverlay() }
                }
                box.addView(
                    close,
                    FrameLayout.LayoutParams(-2, -2, android.view.Gravity.TOP or android.view.Gravity.END).apply {
                        rightMargin = dpPx(20); topMargin = dpPx(16)
                    }
                )

                frame.addView(box, FrameLayout.LayoutParams(-1, -1))
                ckBox = box
                ckWeb = wv

                // 主画面让出音轨: JS 侧 ckOpen 闸门 (暂停 + 静音 + 压住 3s 续播 worker),
                // 只调 pause() 不够 —— 页面自己的续播 worker 3 秒内就会把直播顶回来
                web.evaluateJavascript(
                    "try{window.__lxCatchup&&window.__lxCatchup(true);" +
                        "var a=document.querySelectorAll('video,audio');" +
                        "for(var i=0;i<a.length;i++){a[i].muted=true;try{a[i].pause()}catch(e){}}}catch(e){}",
                    null
                )
                handler.postDelayed({ hideLoadingOnce() }, 15000L)   // 兜底: 页面再慢也别一直转圈

                // ?stime=<10 位秒> 是央视网 h5_shield.js 自己的时移入口: 它读 stime 写进
                // playerParas.st 再 createLivePlayer, 页面直接停在这期节目的起点。
                // 此前只传 slug, 打开永远是"现在", 才需要在进度条上自己拖。
                // sctv_pn 只是给页面内 catchup_crop.js 标节目名用, 页面自身不认也不影响。
                val query = if (s0 > 0) buildString {
                    append("?stime=").append(s0)
                    if (pname.isNotEmpty()) {
                        append("&sctv_pn=").append(Uri.encode(pname))
                    }
                } else ""
                val url = "https://tv.cctv.com/live/$slug/$query"
                Log.i(TAG, "catchup overlay load $url (pname=$pname s0=$s0)")
                wv.loadUrl(url)
            } catch (e: Throwable) {
                Log.e(TAG, "openCatchupOverlay failed", e)
                closeCatchupOverlay()
            }
        }
    }

    private fun closeCatchupOverlay() {
        val box = ckBox ?: return
        ckBox = null
        ckFull = null
        try {
            frame.removeView(box)
            ckWeb?.let {
                it.loadUrl("about:blank")
                it.destroy()
            }
        } catch (e: Exception) {
            Log.e(TAG, "closeCatchupOverlay", e)
        }
        ckWeb = null
        // 回直播: 解除闸门(恢复 ckOpen 前的音量/静音)再续播, 卡住交给探针/看护
        web.evaluateJavascript(
            "try{window.__lxCatchup&&window.__lxCatchup(false);" +
                "var v=document.querySelector('video');v&&v.play()}catch(e){}",
            null
        )
    }

    private fun buildCatchupWebView(host: FrameLayout, onReady: () -> Unit = {}): WebView {
        val w = WebView(this)
        with(w.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            useWideViewPort = true
            loadWithOverviewMode = true
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            userAgentString = DESKTOP_UA
            cacheMode = WebSettings.LOAD_DEFAULT
            setSupportZoom(false)
        }
        w.setBackgroundColor(Color.BLACK)

        w.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val h = request?.url?.host?.lowercase() ?: return null
                for (b in BLOCK_HOSTS) {
                    if (h == b || h.endsWith(".$b")) {
                        return WebResourceResponse(
                            "text/plain", "utf-8", ByteArrayInputStream(ByteArray(0))
                        )
                    }
                }
                return null
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                Log.i(TAG, "catchup page finished: $url")
                // 深度裁剪: 只留播放器+时移尺, 右上角换成自绘"节目单"
                view?.evaluateJavascript(asset("catchup_crop.js"), null)
                // 裁剪脚本跑完再撤遮罩, 避免露出未经裁剪的官方页
                handler.postDelayed({ onReady() }, 500L)
            }
        }

        w.webChromeClient = object : WebChromeClient() {
            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                if (view == null) { callback?.onCustomViewHidden(); return }
                (view.parent as? ViewGroup)?.removeView(view)
                ckFull = view
                host.addView(view, FrameLayout.LayoutParams(-1, -1))
            }

            override fun onHideCustomView() {
                ckFull?.let { v ->
                    ckBox?.removeView(v)
                    ckFull = null
                }
            }

            override fun onConsoleMessage(msg: ConsoleMessage): Boolean {
                Log.d(TAG, "[ck] ${msg.message()} @${msg.sourceId()}:${msg.lineNumber()}")
                return true
            }
        }
        return w
    }

    private fun dpPx(v: Int) = (v * resources.displayMetrics.density).toInt()

    /** 上次未捕获异常留痕: 启动后弹出来, 方便把堆栈反馈回来 (无则跳过) */
    private fun showLastCrashIfAny() {
        val f = File(filesDir, "last_crash.txt")
        if (!f.isFile) return
        val text = try { f.readText() } catch (e: Exception) { "" }
        try { f.delete() } catch (e: Exception) {}
        if (text.isEmpty()) return
        handler.postDelayed({
            try {
                AlertDialog.Builder(this)
                    .setTitle("上次运行异常（请截图反馈）")
                    .setMessage(text.take(2000))
                    .setPositiveButton("知道了", null)
                    .show()
            } catch (e: Exception) {
                Log.e(TAG, "showLastCrash", e)
            }
        }, 2500L)
    }

    /* ===================== 生命周期 / 输入 ===================== */

    override fun onStart() {
        super.onStart()
        if (ListenService.running) {
            ListenService.stop(this)
            web.evaluateJavascript(
                "try{window.__lxCctv&&(window.__lxCctv.listening=false)}catch(e){}", null
            )
        }
        activateUiSession()
    }

    override fun onStop() {
        // 后台且没开听电视时释放会话, 别和别的播放器抢媒体键
        if (!ListenService.running) deactivateUiSession()
        super.onStop()
    }

    override fun onPictureInPictureModeChanged(
        isInPictureInPicture: Boolean,
        newConfig: Configuration
    ) {
        super.onPictureInPictureModeChanged(isInPictureInPicture, newConfig)
        Log.i(TAG, "pip: $isInPictureInPicture")
        web.evaluateJavascript(
            "try{window.__lxDpip&&window.__lxDpip($isInPictureInPicture)}catch(e){}", null
        )
    }

    /** BACK 先交给 JS 逐级关浮窗; JS 返回 none 才走"2s 内两次退出" */
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (ckBox != null) { closeCatchupOverlay(); return }
        val now = System.currentTimeMillis()
        web.evaluateJavascript("try{window.__lxDpad&&window.__lxDpad('back')}catch(e){'none'}") { v ->
            if (v == null || v.contains("none")) {
                if (now - lastBackAt < 2000) {
                    @Suppress("DEPRECATION")
                    super.onBackPressed()
                } else {
                    lastBackAt = now
                }
            }
        }
    }

    override fun dispatchKeyEvent(ev: KeyEvent): Boolean {
        if (ev.action == KeyEvent.ACTION_DOWN) {
            val code = ev.keyCode
            Log.d(TAG, "keyevent: $code")
            if (PAD_KEYS.contains(code)) {
                web.evaluateJavascript(
                    "try{window.__lxDpad&&window.__lxDpad('key_$code')}catch(e){}", null
                )
                return true
            }
            if (code in KeyEvent.KEYCODE_0..KeyEvent.KEYCODE_9) {
                web.evaluateJavascript(
                    "try{window.__lxDpad&&window.__lxDpad('num_${code - KeyEvent.KEYCODE_0}')}catch(e){}",
                    null
                )
                return true
            }
        }
        return super.dispatchKeyEvent(ev)
    }

    /** JS 媒体指令 (与 ListenService 的 js() 同一条链路) */
    private fun mediaCmd(cmd: String) {
        Log.i(TAG, "ui media cmd $cmd")
        web.evaluateJavascript(
            "try{window.__lxMediaCmd&&window.__lxMediaCmd('$cmd')}catch(e){}", null
        )
    }

    private fun activateUiSession() {
        try {
            if (uiSession == null) {
                val s = MediaSession(this, "SctvUi")
                s.setCallback(object : MediaSession.Callback() {
                    override fun onSkipToNext() = mediaCmd("next")
                    override fun onSkipToPrevious() = mediaCmd("prev")
                    override fun onPlay() = mediaCmd("play")
                    override fun onPause() = mediaCmd("pause")

                    override fun onMediaButtonEvent(e: Intent): Boolean {
                        val ke = e.getParcelableExtra<KeyEvent>(Intent.EXTRA_KEY_EVENT)
                        if (ke != null && ke.action == KeyEvent.ACTION_DOWN) {
                            when (ke.keyCode) {
                                KeyEvent.KEYCODE_MEDIA_NEXT -> { mediaCmd("next"); return true }
                                KeyEvent.KEYCODE_MEDIA_PREVIOUS -> { mediaCmd("prev"); return true }
                            }
                        }
                        return super.onMediaButtonEvent(e)
                    }
                })
                s.setPlaybackState(
                    PlaybackState.Builder()
                        .setActions(
                            PlaybackState.ACTION_PLAY_PAUSE or
                                PlaybackState.ACTION_SKIP_TO_NEXT or
                                PlaybackState.ACTION_SKIP_TO_PREVIOUS
                        )
                        .setState(PlaybackState.STATE_PLAYING, 0L, 1f)
                        .build()
                )
                uiSession = s
            }
            // 听电视在跑时由服务那边的会话接键, 这里让位, 避免两个会话抢
            uiSession?.isActive = !ListenService.running
            Log.i(TAG, "ui session active=${uiSession?.isActive}")
        } catch (e: Throwable) {
            Log.w(TAG, "activateUiSession", e)
        }
    }

    private fun deactivateUiSession() {
        try {
            uiSession?.isActive = false
        } catch (e: Throwable) {
            Log.w(TAG, "deactivateUiSession", e)
        }
    }

    /**
     * 保留系统栏 (状态栏 + 任务栏/导航栏)。
     * 车机上原来一进来就 hide(systemBars) 进沉浸式, 全屏播放时连状态栏和底部任务栏一起没了,
     * 用户要求留着; 这里改成显式 show, 并让内容自己避让系统栏 (setDecorFitsSystemWindows = true)。
     */
    private fun keepSystemBars() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                window.setDecorFitsSystemWindows(true)
                window.insetsController?.let {
                    it.show(WindowInsets.Type.systemBars())
                    it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_DEFAULT
                }
            } else {
                @Suppress("DEPRECATION")
                window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            }
            window.statusBarColor = Color.BLACK
            window.navigationBarColor = Color.BLACK
        } catch (e: Throwable) {
            Log.w(TAG, "keepSystemBars", e)
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        // 有些车机会在切前台/退出小窗时把系统栏又隐藏掉, 拿到焦点再确认一次
        if (hasFocus) keepSystemBars()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
    }

    override fun onDestroy() {
        try { uiSession?.release() } catch (e: Throwable) { }
        uiSession = null
        probing = false
        handler.removeCallbacks(probeRunnable)
        probeTimeout?.let { handler.removeCallbacks(it) }
        web.destroy()
        super.onDestroy()
    }
}

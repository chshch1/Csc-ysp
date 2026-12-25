package com.csc.sctv

import android.app.Activity
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ProgressBar
import android.widget.TextView
import java.io.ByteArrayInputStream

/**
 * 回看页: 内嵌央视网 (tv.cctv.com) 官方直播页。
 *
 * 为什么是这个方案 (2026-12-25 实测结论):
 *   - 央视频网页端 (App 主界面套的那套) 没有任何回看/时移路由, 过去的节目只能置灰;
 *   - 央视频 App 的 7 天回看走 JCE 私有二进制协议 (jacc.ysp.cctv.cn), 社区参考实现
 *     (ysp.php) 对应旧版设备协议, 现在回看请求返回空结构, 第三方拿不到地址;
 *   - 央视网 tv.cctv.com 的时移接口需要页面内 setH5Str 生成的 tsp 签名, 裸调报
 *     T1 "由于播出安排变更, 暂不支持播放该时段内容", 但页面自己签名是正常的 ——
 *     所以把页面整个嵌进来, 由官方页面负责签名 + 取流 + HLS 播放。
 *
 * 覆盖范围: 央视 18 路 (见 LxBridge.CATCHUP_SLUGS), 卫视暂无回看源。
 */
class CatchupActivity : Activity() {

    companion object {
        const val TAG = "SCTV-Catchup"
        const val EXTRA_SLUG = "slug"
        const val EXTRA_TITLE = "title"

        private const val DESKTOP_UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36"

        /** 埋点/广告域名, 与主界面一致, 减少回看页无关请求 */
        private val BLOCK_HOSTS = arrayOf(
            "google-analytics.com", "googletagmanager.com", "doubleclick.net",
            "googlesyndication.com", "googleadservices.com", "hm.baidu.com",
            "pos.baidu.com", "mmstat.com", "tanx.com", "growingio.com",
            "umeng.com", "cnzz.com", "sentry.io"
        )
    }

    private lateinit var root: FrameLayout
    private lateinit var web: WebView
    private lateinit var loading: ProgressBar
    private lateinit var hint: TextView
    private var customView: View? = null

    private val dp = { v: Int -> (v * resources.displayMetrics.density).toInt() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val slug = intent.getStringExtra(EXTRA_SLUG)
        if (slug.isNullOrEmpty()) { finish(); return }
        val title = intent.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotEmpty() } ?: slug

        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        hideSystemBars()

        root = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }
        setContentView(root)

        web = buildWebView()
        root.addView(web, FrameLayout.LayoutParams(-1, -1))

        loading = ProgressBar(this).apply { isIndeterminate = true }
        root.addView(loading, FrameLayout.LayoutParams(dp(48), dp(48), Gravity.CENTER))

        hint = TextView(this).apply {
            text = "回看 · $title　｜　触摸拖动时间轴选时段，返回键退出"
            textSize = 13f
            setTextColor(Color.parseColor("#E6ECFF"))
            setBackgroundColor(Color.parseColor("#B3000000"))
            setPadding(dp(16), dp(9), dp(16), dp(9))
        }
        root.addView(
            hint,
            FrameLayout.LayoutParams(-2, -2, Gravity.TOP or Gravity.START).apply {
                leftMargin = dp(24); topMargin = dp(20)
            }
        )
        hint.postDelayed({ fadeHint() }, 6000L)

        val url = "https://tv.cctv.com/live/$slug/"
        Log.i(TAG, "catchup load $url")
        web.loadUrl(url)
    }

    private fun fadeHint() {
        if (!::hint.isInitialized) return
        hint.animate().cancel()
        hint.animate().alpha(0f).setDuration(500L).withEndAction {
            if (hint.alpha == 0f) hint.visibility = View.GONE
        }.start()
    }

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
            loadsImagesAutomatically = true
            setSupportZoom(false)
        }
        w.setBackgroundColor(Color.BLACK)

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

            override fun onPageFinished(view: WebView?, url: String?) {
                Log.i(TAG, "catchup page finished: $url")
                loading.visibility = View.GONE
            }

            @Deprecated("Deprecated in Java")
            override fun onReceivedError(
                view: WebView?,
                errorCode: Int,
                description: String?,
                failingUrl: String?
            ) {
                Log.w(TAG, "catchup error $errorCode $description $failingUrl")
                loading.visibility = View.GONE
                showHint("回看页加载失败（$errorCode），请检查网络后重试", sticky = true)
            }
        }

        w.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                if (newProgress >= 85 && ::loading.isInitialized) loading.visibility = View.GONE
            }

            /** 播放器点全屏: 把 custom view 铺满, 隐藏页面 */
            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                if (customView != null) { callback?.onCustomViewHidden(); return }
                if (view == null) return
                (view.parent as? android.view.ViewGroup)?.removeView(view)
                customView = view
                web.visibility = View.GONE
                root.addView(view, FrameLayout.LayoutParams(-1, -1))
            }

            override fun onHideCustomView() {
                val v = customView ?: return
                root.removeView(v)
                customView = null
                web.visibility = View.VISIBLE
            }

            override fun onConsoleMessage(msg: ConsoleMessage): Boolean {
                Log.d(TAG, "[console] ${msg.message()} @${msg.sourceId()}:${msg.lineNumber()}")
                return true
            }
        }
        return w
    }

    private fun showHint(text: String, sticky: Boolean = false) {
        if (!::hint.isInitialized) return
        hint.animate().cancel()
        hint.alpha = 1f
        hint.visibility = View.VISIBLE
        hint.text = text
        if (!sticky) hint.postDelayed({ fadeHint() }, 5000L)
    }

    /* ===================== 生命周期 / 输入 ===================== */

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (customView != null) {
            // 全屏播放中先退全屏
            val v = customView
            if (v != null) { root.removeView(v); customView = null; web.visibility = View.VISIBLE }
            return
        }
        @Suppress("DEPRECATION")
        super.onBackPressed()
    }

    override fun dispatchKeyEvent(ev: KeyEvent): Boolean {
        // 遥控器 OK/返回交给 WebView 默认处理 (页面焦点 + 点击); 这里只兜底返回键
        if (ev.action == KeyEvent.ACTION_DOWN && ev.keyCode == KeyEvent.KEYCODE_BACK) {
            onBackPressed()
            return true
        }
        return super.dispatchKeyEvent(ev)
    }

    private fun hideSystemBars() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.insetsController?.let {
                it.hide(WindowInsets.Type.systemBars())
                it.systemBarsBehavior =
                    WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = (
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    or View.SYSTEM_UI_FLAG_FULLSCREEN
                    or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                )
        }
    }

    override fun onDestroy() {
        if (::web.isInitialized) {
            web.stopLoading()
            web.destroy()
        }
        super.onDestroy()
    }
}

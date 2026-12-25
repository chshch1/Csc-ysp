package com.csc.sctv

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.graphics.drawable.Icon
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import android.webkit.WebView
import java.io.File

/**
 * 听电视: 前台服务 + MediaSession
 *
 * 设计要点: 音频解码仍在 WebView 里的官方 <video> 上, 服务本身不碰音频,
 * 只负责: 通知栏/锁屏/蓝牙耳机/车机方控的媒体键 -> JS __lxMediaCmd(cmd),
 * 并把"频道 + 节目 + 首帧截图"同步到通知; WAKE_LOCK 保证息屏后播放不被掐。
 */
class ListenService : Service() {

    companion object {
        const val TAG = "SCTV-Listen"
        const val CH_ID = "lx_listen"

        const val ACT_START = "com.csc.sctv.listen.START"
        const val ACT_PAUSE = "com.csc.sctv.listen.PAUSE"
        const val ACT_PLAY = "com.csc.sctv.listen.PLAY"
        const val ACT_PREV = "com.csc.sctv.listen.PREV"
        const val ACT_NEXT = "com.csc.sctv.listen.NEXT"
        const val ACT_STOP = "com.csc.sctv.listen.STOP"
        const val ACT_EXIT = "com.csc.sctv.listen.EXIT"

        private const val NOTIF_ID = 0x1F

        @Volatile
        var running = false
            private set

        @Volatile
        var web: WebView? = null

        /** 主界面重建 WebView 后同步给服务, 否则媒体键会打到已销毁的实例上 */
        fun attachWeb(w: WebView?) {
            web = w
        }

        private var inst: ListenService? = null
        private val main = Handler(Looper.getMainLooper())

        fun start(ctx: Context, ch: String, prog: String, framePath: String) {
            val i = Intent(ctx, ListenService::class.java).apply {
                action = ACT_START
                putExtra("ch", ch)
                putExtra("prog", prog)
                putExtra("frame", framePath)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(i)
            } else {
                ctx.startService(i)
            }
        }

        fun stop(ctx: Context) {
            ctx.startService(Intent(ctx, ListenService::class.java).apply { action = ACT_EXIT })
        }

        fun updateMeta(ch: String, prog: String, framePath: String?) {
            val s = inst ?: return
            s.ch = ch
            s.prog = prog
            if (framePath != null) s.framePath = framePath
            if (running) s.notifyNow()
        }

        fun updateState(paused: Boolean) {
            val s = inst ?: return
            s.paused = paused
            if (running) {
                s.notifyNow()
                s.updatePlaybackState()
            }
        }
    }

    private var ch = ""
    private var prog = ""
    private var framePath = ""
    private var paused = false
    private var session: MediaSession? = null
    private var wake: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    /** 执行 JS 媒体指令: play/pause/toggle/next/prev/stop */
    private fun js(cmd: String) {
        val w = web
        Log.i(TAG, "js cmd $cmd (web=${w != null})")
        main.post {
            try {
                w?.evaluateJavascript(
                    "try{window.__lxMediaCmd&&window.__lxMediaCmd('$cmd')}catch(e){}", null
                )
            } catch (e: Exception) {
                Log.w(TAG, "js eval err: ${e.message}")
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        inst = this
        running = true

        // 通知渠道
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java)
            val c = NotificationChannel(
                CH_ID, "听电视", NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "后台收听电视直播"
                setShowBadge(false)
            }
            nm.createNotificationChannel(c)
        }

        // 媒体会话: 车机方控 / 蓝牙 / 通知栏按钮都汇到这里
        val s = MediaSession(this, "LxListen")
        s.setCallback(object : MediaSession.Callback() {
            override fun onPlay() {
                js("play"); paused = false
            }

            override fun onPause() {
                js("pause"); paused = true
            }

            override fun onSkipToNext() {
                js("next")
            }

            override fun onSkipToPrevious() {
                js("prev")
            }

            override fun onMediaButtonEvent(e: Intent): Boolean {
                val ke = e.getParcelableExtra<android.view.KeyEvent>(Intent.EXTRA_KEY_EVENT)
                if (ke != null && ke.action == android.view.KeyEvent.ACTION_DOWN) {
                    when (ke.keyCode) {
                        android.view.KeyEvent.KEYCODE_HEADSETHOOK -> { js("toggle"); return true }
                        android.view.KeyEvent.KEYCODE_MEDIA_NEXT -> { js("next"); return true }
                        android.view.KeyEvent.KEYCODE_MEDIA_PREVIOUS -> { js("prev"); return true }
                        android.view.KeyEvent.KEYCODE_MEDIA_PLAY -> {
                            js("play"); paused = false; return true
                        }
                        android.view.KeyEvent.KEYCODE_MEDIA_PAUSE -> {
                            js("pause"); paused = true; return true
                        }
                    }
                }
                return super.onMediaButtonEvent(e)
            }
        })
        s.isActive = true
        session = s

        // 息屏续播: 4 小时上限, 不强引用计数
        wake = (getSystemService(PowerManager::class.java)).newWakeLock(
            PowerManager.PARTIAL_WAKE_LOCK, "LXTV:listen"
        ).apply {
            setReferenceCounted(false)
            acquire(4 * 60 * 60 * 1000L)
        }
        Log.i(TAG, "listen service created")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACT_START -> {
                ch = intent.getStringExtra("ch") ?: ""
                prog = intent.getStringExtra("prog") ?: ""
                framePath = intent.getStringExtra("frame") ?: ""
                notifyNow()
                updatePlaybackState()
            }
            ACT_PLAY -> {
                paused = false; js("play"); notifyNow(); updatePlaybackState()
            }
            ACT_PAUSE -> {
                paused = true; js("pause"); notifyNow(); updatePlaybackState()
            }
            ACT_NEXT -> js("next")
            ACT_PREV -> js("prev")
            ACT_STOP -> { js("stop"); stopSelf() }
            ACT_EXIT -> stopSelf()
        }
        return START_STICKY
    }

    private fun pi(action: String, code: Int): PendingIntent {
        val i = Intent(this, ListenService::class.java).apply { this.action = action }
        return PendingIntent.getService(this, code, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun action(icon: Int, title: String, act: String, code: Int): Notification.Action =
        Notification.Action.Builder(Icon.createWithResource(this, icon), title, pi(act, code)).build()

    /** 通知: 频道名作标题, 节目名作副标题, 首帧截图作大图, 4 个动作按钮 */
    private fun notifyNow() {
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
            Notification.Builder(this, CH_ID)
        else
            @Suppress("DEPRECATION") Notification.Builder(this)

        builder.setContentTitle(ch.ifEmpty { "听电视" })
            .setContentText(prog.ifEmpty { "正在直播" })
            .setSmallIcon(R.drawable.ic_stat_tv)
            .setShowWhen(false)
            .setOngoing(!paused)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setContentIntent(
                packageManager.getLaunchIntentForPackage(packageName)?.let {
                    PendingIntent.getActivity(
                        this, 0, it,
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                    )
                }
            )
            .addAction(action(android.R.drawable.ic_media_previous, "上一台", ACT_PREV, 1))
            .addAction(
                if (paused) action(android.R.drawable.ic_media_play, "播放", ACT_PLAY, 2)
                else action(android.R.drawable.ic_media_pause, "暂停", ACT_PAUSE, 3)
            )
            .addAction(action(android.R.drawable.ic_media_next, "下一台", ACT_NEXT, 4))
            .addAction(action(android.R.drawable.ic_menu_close_clear_cancel, "退出", ACT_EXIT, 5))

        // 首帧截图 (JS canvas -> dataURL -> jpg)
        if (framePath.isNotEmpty()) {
            try {
                val f = File(framePath)
                if (f.isFile) builder.setLargeIcon(BitmapFactory.decodeFile(f.absolutePath))
            } catch (e: Exception) {
                Log.w(TAG, "large icon: ${e.message}")
            }
        }

        session?.let {
            builder.style = Notification.MediaStyle()
                .setMediaSession(it.sessionToken)
                .setShowActionsInCompactView(0, 1, 2)
        }

        val n = builder.build()
        startForeground(NOTIF_ID, n)
    }

    private fun updatePlaybackState() {
        try {
            val st = PlaybackState.Builder()
                .setActions(
                    PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or
                        PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_STOP or
                        PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS
                )
                .setState(
                    if (paused) PlaybackState.STATE_PAUSED else PlaybackState.STATE_PLAYING,
                    PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1.0f
                )
                .build()
            session?.setPlaybackState(st)
        } catch (e: Exception) {
            // 部分车机 ROM 的 MediaSession 实现会抛, 忽略即可
        }
    }

    override fun onDestroy() {
        running = false
        inst = null
        try {
            session?.isActive = false
            session?.release()
        } catch (e: Exception) {
        }
        try {
            wake?.let { if (it.isHeld) it.release() }
        } catch (e: Exception) {
        }
        Log.i(TAG, "listen service destroyed")
        super.onDestroy()
    }
}

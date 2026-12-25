package com.csc.sctv

import android.app.Application
import android.webkit.WebView
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class LxApp : Application() {
    override fun onCreate() {
        super.onCreate()
        installCrashLogger()
        // 多进程/WebView 数据目录冲突时, 提前初始化一次可避免首个 WebView 崩溃
        try {
            WebView(this).destroy()
        } catch (e: Exception) {
        }
    }

    /**
     * 未捕获异常落盘 (files/last_crash.txt), 下次启动由 MainActivity 弹出来。
     * 侧载到车机/电视上没法连 adb 时, 这是唯一能把堆栈带回来的办法。
     */
    private fun installCrashLogger() {
        val prev = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            try {
                val sw = StringWriter()
                e.printStackTrace(PrintWriter(sw))
                val head = "time=" + SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.CHINA).format(Date()) +
                    "\nthread=" + t.name + "\n"
                File(filesDir, "last_crash.txt").writeText((head + sw.toString()).take(8000))
            } catch (x: Throwable) {
            }
            if (prev != null) prev.uncaughtException(t, e)
            else {
                android.os.Process.killProcess(android.os.Process.myPid())
                kotlin.system.exitProcess(10)
            }
        }
    }
}

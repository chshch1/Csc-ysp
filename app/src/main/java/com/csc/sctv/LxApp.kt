package com.csc.sctv

import android.app.Application
import android.webkit.WebView

class LxApp : Application() {
    override fun onCreate() {
        super.onCreate()
        // 多进程/WebView 数据目录冲突时, 提前初始化一次可避免首个 WebView 崩溃
        try {
            WebView(this).destroy()
        } catch (e: Exception) {
        }
    }
}

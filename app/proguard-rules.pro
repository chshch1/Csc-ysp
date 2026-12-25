# WebView 桥: 方法名被 @JavascriptInterface 反射调用, 混淆会直接断桥
-keepclassmembers class com.csc.sctv.LxBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.csc.sctv.LxBridge { *; }

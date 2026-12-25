// 传统 buildscript 写法：插件走 classpath，不依赖 plugins DSL 的 marker 解析，
// 离线/内网构建更稳；在线环境同样适用。
buildscript {
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        classpath("com.android.tools.build:gradle:8.6.1")
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:1.9.24")
    }
}

allprojects {
    repositories {
        google()
        mavenCentral()
    }
}

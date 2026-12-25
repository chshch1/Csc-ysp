# 舒畅电视 Sctv

央视 / 卫视直播的轻客户端：**官方央视频 TV 网页负责鉴权与 CMG 解密解码，本 App 只做壳 + 注入 UI**。
包体约 1 MB，手机、平板、电视盒子、车机通用（横屏）。

- 应用名：舒畅电视
- 英文名：Sctv
- 包名：`com.csc.sctv`
- 版本：v0.2.2（versionCode 4）

## 功能一览

| 模块 | 说明 |
|---|---|
| 频道 | 内置 56 个（18 央视 / 6 CGTN / 32 卫视），运行时从官网侧栏补齐新频道并过滤付费频道 |
| 节目单 | 官方 EPG 接口 protobuf 解析，今天 / 明天 / 未来 5 天 / 预约四个 Tab |
| 预约 | 开播前 60 秒横幅提醒，到点自动跳台，双写本地与原生 |
| 回看 | 央视 18 路：EPG 里过去的节目点开 → 内嵌央视网官方时移页（7 天）。页面经深度裁剪：只留播放器+时移尺，页头/导航/广告/右侧频道列表/分享条/画中画全部去掉，右上「节目单」抽屉承接过去节目 |
| 收藏 | 频道星标收藏，独立分类 |
| 手机手势 | 三区分区、竖滑亮度/音量/切台、双击换台/暂停、两指静音、屏幕锁 |
| 电视遥控 | 上下切台、左右音量、OK 频道列表、MENU 设置、数字键组合选台、焦点框导航 |
| 画质 | 首帧后锁最高码率；可选 `contain` / `cover` 画面模式 |
| 听电视 | 前台服务 + MediaSession，通知栏/锁屏/车机方控可控，息屏续播 |
| 小窗 | 系统画中画，退出 PiP 自动恢复全屏 UI |
| 自愈 | 黑帧看门狗 + 原生探针 + 导航看护 + 渲染进程重建，四层兜底 |

## 架构

```
MainActivity (壳)     加载官方页 / 桌面 UA / 屏蔽统计域 / 黑幕 / 探针自愈 / 按键分发
      │
回看浮层               MainActivity 内盖一层 tv.cctv.com 官方直播页（时移尺子/节目单由官方页面提供）
      │
WebView 官方页        get_live_info 鉴权 → playurl → CMG 解密 → Hls + MSE
      │
注入层 (assets)       lx_shim.js 桥协议适配 + mobile.js 自绘 UI 与全部交互
      │
LxBridge             19 个 @JavascriptInterface 方法（状态/音量/亮度/端别/小窗/听电视/退出）
      │
ListenService        前台通知 + MediaSession + WakeLock
```

## 构建

要求：JDK 17、Android SDK `platforms;android-34` + `build-tools;34.0.0`。

```bash
export JAVA_HOME=/path/to/jdk17
export ANDROID_HOME=/path/to/android-sdk
./gradlew :app:assembleDebug        # 产物 app/build/outputs/apk/debug/app-debug.apk
```

签名（覆盖升级必须用同一证书）：

```properties
# keystore.properties（已在 .gitignore，不要提交）
storeFile=/abs/path/sctv.jks
storePassword=******
keyAlias=sctv
keyPassword=******
```

```bash
./gradlew :app:assembleRelease      # 自动读取上面的配置签名
```

## 持续集成

`.github/workflows/build-apk.yml`：**只出 APK，不跑测试、不发版流水线**。

| 触发 | 行为 |
|---|---|
| push `main`（改代码，忽略 md/docs） | 构建 release 包，产物留在 Actions Artifacts（14 天） |
| 手动 `workflow_dispatch` | 同上，随时可点 |
| push tag `v*` | 构建并自动把 `Sctv-v<版本>.apk` + `.sha256` 挂到对应 Release（没有则新建） |

签名证书不进仓库，走 Actions Secrets：

| Secret | 内容 |
|---|---|
| `KEYSTORE_BASE64` | `base64 -w0 sctv-release.jks` 的单行结果 |
| `KEYSTORE_PASSWORD` | keystore 口令 |
| `KEY_ALIAS` | `sctv` |
| `KEY_PASSWORD` | key 口令 |

配置命令：

```bash
base64 -w0 sctv-release.jks | gh secret set KEYSTORE_BASE64
gh secret set KEYSTORE_PASSWORD --body '******'
gh secret set KEY_ALIAS --body 'sctv'
gh secret set KEY_PASSWORD --body '******'
```

工作流里把证书解码到 `$RUNNER_TEMP`，再生成 `keystore.properties` 供 `assembleRelease` 使用；仓库只保留这份说明，不保留任何证书文件。

## 目录

```
app/src/main/
├── AndroidManifest.xml
├── java/com/csc/sctv/
│   ├── LxApp.kt                # WebView 预初始化
│   ├── MainActivity.kt         # 加载 / 注入 / 探针自愈 / 按键 / 黑幕
│   ├── LxBridge.kt             # JS 桥 + 状态持久化 + 回看频道表
│   └── ListenService.kt        # 听电视前台服务
├── assets/
│   ├── lx_shim.js              # pywebview.api → LxBridge(JSON)
│   ├── mobile.js               # 全部业务 UI（频道/EPG/收藏/预约/手势/遥控器）
│   ├── catchup_crop.js         # 回看页深度裁剪（面包屑裁剪 + 播放器缩放 + 节目单抽屉）
│   ├── inject.js               # PC 端同源 UI，留作移植参考
│   ├── tv_patch.js             # PC 端遥控器补丁
│   └── channels.json           # 56 个频道
└── res/                        # 深色主题、自适应图标、通知小图标
```

## 修改指引

| 想改什么 | 改哪里 |
|---|---|
| 首屏频道 | `MainActivity.DEFAULT_PID` |
| 频道表 | `assets/channels.json` |
| UI 样式 / 手势 / 文案 | `assets/mobile.js`（`CSS` 常量与 `*Sheet` 渲染函数） |
| 探针节奏、自愈阈值 | `MainActivity.kt` 顶部常量 |
| 桥新增能力 | `LxBridge.kt` 加方法 + `lx_shim.js` 暴露同名函数 |
| 回看浮层样式/关闭按钮 | `MainActivity.openCatchupOverlay()` |
| 崩溃排查 | 进程异常会写 `files/last_crash.txt`，下次启动自动弹窗 |
| 通知栏按钮 | `ListenService.kt` 的 `notifyNow()` 与 `ACT_*` |

## 已知限制

- 完全依赖央视频官方页面结构，官网改版需同步调整 `mobile.js` 选择器与 EPG 接口。
- 频道 pid 为内置常量，新增频道靠运行时收割补齐。
- 原生探针最多 200 次（约 10 分钟），之后仅靠页面自身与黑帧看门狗。
- 回看只覆盖央视 18 路（央视网有官方时移页的频道）；卫视/ CGTN 无第三方可用的回看通道，点击提示"暂无回看源"。
- 回看依赖央视网页面结构，且页面为桌面版布局，遥控器操作不如触摸顺手（车机屏建议直接点）。
- 不内置、不缓存任何节目内容；无自动更新。

## 免责声明

仅复用官方网页播放器做个人观看，不破解、不转存、不二次分发受版权保护的内容；使用需遵守央视频用户协议与所在地法律法规。

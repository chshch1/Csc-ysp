<div align="center">

<img src="app/src/main/res/drawable/tv_banner.png" width="160" height="90" alt="Sctv Banner" />

# 舒畅电视 · Sctv

<p align="center">
  <strong>央视 / 卫视直播轻客户端 · 官方网页套壳 + 注入式遥控 UI</strong>
</p>

<p align="center">
  <a href="https://github.com/chshch1/Csc-ysp/releases/latest">
    <img src="https://img.shields.io/github/v/release/chshch1/Csc-ysp?label=Release&color=006874&logo=github&style=flat" alt="Release" />
  </a>
  <a href="https://developer.android.com">
    <img src="https://img.shields.io/badge/Platform-Android%206%2B-3DDC84?style=flat&logo=android" alt="Android" />
  </a>
  <a href="https://kotlinlang.org">
    <img src="https://img.shields.io/badge/Kotlin-1.9.24-7F52FF?style=flat&logo=kotlin" alt="Kotlin" />
  </a>
  <a href="https://github.com/chshch1/Csc-ysp/blob/main/LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-E91E63?style=flat" alt="License" />
  </a>
</p>

</div>

---

## 📖 项目简介

**舒畅电视（Sctv）** 是一个面向 **Android TV / 电视盒子 / 车机 / 手机** 的央视与卫视直播客户端。它不自己实现播放器，也不碰鉴权与解密：**官方央视频 TV 网页负责 `get_live_info` 鉴权、`playurl` 取流、CMG 解密与 MSE 解码，本 App 只提供外壳与一层注入式自绘 UI**，所以包体只有 ~1 MB，官网改版时页面逻辑自动跟着更新。

- **Kotlin + 原生 WebView**，零 AndroidX、零 Compose；minSdk 23、targetSdk 34，从 Android 6 的老盒子到 Android 14 车机都能装。
- **注入层全部用原生 DOM 写**（`mobile.js`）：频道面板、EPG 节目单、预约、回看、收藏、手势、遥控焦点、各类遮罩，都不依赖网页自己的按钮。
- **四层自愈**：黑帧看门狗 + 原生探针 + 导航看护 + 渲染进程重建，卡死 / 白屏能自己爬回来。
- **遥控优先**：方向键、OK、返回、菜单、数字键、CH+/CH-、上一曲/下一曲全部映射到自绘 UI，不是「拿光标去够网页按钮」。

---

## 🆕 v0.1.4 更新要点

- **方控上一曲/下一曲恢复切台**：这两个键是媒体键语义（87/88），Android 只派给当前活跃的媒体会话；原来只有「听电视」服务里建会话，而 `onStart` 一回到前台就把服务停了，键就落到别的应用上。现在前台自己挂一个 `MediaSession("SctvUi")`（`onStart` 激活 / `onStop` 无听电视时释放 / `onDestroy` release，服务在跑时自动让位），回调统一转 `__lxMediaCmd`；同时 87/88/166/167 在没有浮层时先清残留焦点再切台，并加 350ms 去重闸门，避免"按键事件 + 会话"双跳。

## 🆕 v0.1.3 更新要点

- **保留状态栏与任务栏**：原来是 `windowFullscreen=true` + `hideSystemBars()` 全沉浸，车机上连状态栏和底部任务栏一起没了。现在主题不再 `windowFullscreen`，`keepSystemBars()` 用 `setDecorFitsSystemWindows(true)` + `insetsController.show(systemBars())` 显式保留，两个栏底色调纯黑融入画面；`onWindowFocusChanged` 再确认一次，防止车机切前台后又被系统隐藏。内容自动避让两栏高度。

## 🆕 v0.1.2 更新要点

- **回看用官网自己的时移入口**：`h5_shield.js` 支持 `?stime=<10 位秒>`，读进 `playerParas.st` 再 `createLivePlayer`，页面直接停在这一期节目起点。EPG 点回看时把 `s0` 一起传下去，回看页地址变成 `https://tv.cctv.com/live/<slug>/?stime=<s0>`，不再只传 slug 停在"现在"。
- **「节目单」抽屉改成当天全天**：JSONP 请求央视网 EPG（`api.cntv.cn/epg/getEpgInfoByChannelNew`）取整日节目单，失败退回页面 `#jiemu`；点任意一档 `playerParas.st = 开播秒` + `createLivePlayer`，等价于点页面自带回看，带「回看 / 直播中 / 未播」标签、当前档高亮并自动滚到位。

## 🆕 v0.1.1 更新要点

- **回看直接落在这一期**：原来点回看只是打开官网时移播放器、停在直播位置，得自己在进度条上往左拖找节目。现在 EPG 行的开播时间（`s0`）与节目名一起传进回看页（写进 URL hash，不发服务器），页面自身的节目单渲染出来后按时间（±1 分钟）匹配到对应条目并触发它自己的「回看」，由官网逻辑跳到该节目起点；15 秒仍匹配不上则自动摊开「节目单」抽屉兜底。加载遮罩与左上提示带上节目名，抽屉里当前那期加高亮。

## 🆕 v0.1.0 更新要点

> 版本号与 tag 已归零，这是重新开始计数的首发版；下面把到此刻为止的全部能力一次说清，归零前的迭代明细见文末表格。

- **直播**：56 路频道（18 央视 / 6 CGTN / 32 卫视）直连官方 `get_live_info → playurl → CMG 解密 → MSE` 链路，首帧后锁最高码率，画面可切 `contain` / `cover`。
- **节目单与预约**：官方 EPG protobuf 解析，今天 / 明天 / 未来 5 天 / 预约四个 tab；EPG 日期并到标题右侧（`今天 12/25`）、分类台数移到分类右侧（`央视 24 台`）、「预约」文字在按钮内居中（角标绝对定位）；节目单「回看 / 预约 / 已约」统一为同一套胶囊（ID 前缀 `#lxm-root .lxm-pill` 压过全局 button reset，实测同为 52×30）。
- **回看（央视 18 路）**：EPG 里过去的节目点开即在本应用内浮层加载央视网官方时移页（7 天），不新开 Activity；深度裁剪只留播放器 + 时移尺，页面按 `min(vw/w, vh/h)` 等比放大居中，右上自绘「节目单」抽屉切时段；浮层自带「CCTV-x 加载中…」遮罩（页面 `onPageFinished` → 注入裁剪 → 再等 500ms 淡出，15 秒兜底强撤）。
- **回看不与直播串音**：回看期间走 JS 侧 `Lx.ckOpen` 闸门——主页面所有 `video/audio` 暂停并静音、`tryPlay()` 直接返回、3 秒续播 worker 与 4 秒黑帧看门狗一律跳过、另加 900ms 看护随时压回；关闭浮层时恢复原音量与静音状态再续播。
- **面板布局**：频道列表从左缘滑入、节目单从右缘滑入（设置面板仍在右侧），单击分区跟着面板走——点左屏开频道、点右屏开节目单；列表行距收紧到频道行 48px、节目单行 44px，一屏能多显示 5~6 行。
- **遥控全键覆盖**：方向、OK、返回、菜单、数字键、`CH+ / CH-`（166/167）、方控上一曲 / 下一曲（87/88）全部映射到自绘 UI；补 Android TV 桌面 **banner**（应用级 + 活动级），小米电视桌面不再拉方图标。
- **方控左右切台方向**：比亚迪车机方控 `左` 发 `MEDIA_PREVIOUS(87)`、`右` 发 `MEDIA_NEXT(88)`，按车机使用直觉定为 **右=上一个频道、左=下一个频道**，`CH+`=下一个、`CH-`=上一个；通知栏 / 锁屏 / MediaSession 的 `next` / `prev` 同步同一约定，按键路径与媒体会话路径不会方向相反。浮层打开时这两个键仍是焦点上下移动。
- **老内核兼容**：三处 `inset:0` 展开成 `top/left/right/bottom`（WebView 87 以下不认 `inset`，浮层算不出宽高，表现就是打开后只剩视频没有按钮）；`width:min()` 前面加 `vw + max-width` 兜底（79 以下忽略 `min()`）。
- **系统能力**：听电视前台服务 + MediaSession + WakeLock、系统画中画、四层自愈（黑帧看门狗 / 原生探针 / 导航看护 / 渲染进程重建）、崩溃留证（`files/last_crash.txt`）。

### 归零前的迭代记录

| 归零前版本 | 内容 |
| :--- | :--- |
| 0.1.4 | 方控左右键切台方向互换（右=上一台 / 左=下一台），三条通路同步 |
| 0.1.3 | 列表行距收紧：频道行 64→48px、节目单行 54→44px |
| 0.1.2 | 频道列表改左缘滑入、节目单改右缘滑入，手势分区同步 |
| 0.1.1 | 修回看时直播仍在后台出声（续播 worker / 黑帧恢复顶回 pause）→ `ckOpen` 闸门 |
| 0.2.7 | 回看浮层补「加载中」遮罩，页面就绪淡出 + 15s 兜底 |
| 0.2.6 | 遥控补 `CH+/CH-`、上一曲 / 下一曲切台；补 Android TV banner |
| 0.2.5 | 老内核兼容：`inset:0` → 四边展开，`min()` 宽度加兜底 |
| 0.2.4 | 节目单「预约」与「回看」统一胶囊（压过全局 button reset） |
| 0.2.3 | EPG 日期移到标题右侧、预约文字居中、频道台数移到右侧 |
| 0.2.2 | 回看页深度裁剪（只留播放器 + 自绘节目单抽屉），预约按钮风格对齐回看 |
| 0.2.1 | 回看改为应用内浮层（修「点回看自动退出」），崩溃留证 |
| 0.2.0 | 新增回看（内嵌央视网官方时移页，央视 18 路） |

## ✨ 功能

### 频道与节目单

- **56 路内置频道**：18 央视 / 6 CGTN / 32 卫视（`assets/channels.json`），运行时从官网侧栏收割补充，并过滤付费频道。
- **EPG 节目单**：官方 EPG 接口 protobuf 解析，今天 / 明天 / 未来 5 天 / 预约四个 tab；当前节目高亮，过去节目可回看，未来节目可预约。
- **数字键直达**：1.6 秒内组合输入台号（如 `0` `5` → 第 5 台）。
- **分类与收藏**：央视 / 卫视 / 收藏三个分类，台数直接显示在分类右侧；收藏星标双写本地。

### 回看

- **央视 18 路**：EPG 里过去的节目 → 应用内盖一层央视网官方时移页（7 天回看），不新开 Activity（独立页面初始化异常会把进程带走，用户反馈「点回看自动退出」后改成浮层）。
- **深度裁剪**：`catchup_crop.js` 用面包屑法只保留 `.jiemuguanwang18950_zhibo_ind01` 那条 DOM 链（实测隐藏 59 个节点，页头 / 页脚 / 导航 / 二维码 / 右侧频道列表全清），`.video_left` 居中 + `#player` 按 `min(vw/w, vh/h)` 等比 `zoom`。
- **打开即定位**：EPG 行的开播时间作为 `?stime=<秒>` 传给央视网时移页（`h5_shield.js` 自己认这个参数），页面起播即停在这一期节目起点。
- **自绘「节目单」抽屉**：JSONP 取央视网 EPG 当天全天节目单（接口失败退回页面 `#jiemu li`），点一档即 `playerParas.st` + `createLivePlayer` 跳播，当前档高亮；2.5s 轮询 + `MutationObserver` 抗播放器重建，自建节点标 `data-sctv-own` 避免被自家裁剪逻辑隐藏。
- **卫视 / CGTN 无回看源**：第三方拿不到可用时移通道（央视频 App 的 7 天回看走 JCE 私有协议，第三方请求返回空结构；央视网 `vdn` 接口要页面内 `setH5Str` 生成的 `tsp` 签名），点击提示「暂无回看源」。

### 预约

- 开播前 60 秒横幅提醒（带「去观看」），到点自动跳台；预约表本地与原生双写，节目单右上角显示条数角标。

### 操作方式

| 场景 | 手机 / 平板 | 电视遥控 / 车机 |
| :--- | :--- | :--- |
| 换台 | 上下滑 / 频道面板 | 上 / 下、`CH+ / CH-`、方控左 / 右（上一曲 / 下一曲） |
| 音量与亮度 | 左半屏竖滑亮度、右半屏竖滑音量 | 左 / 右、音量键 |
| 暂停 | 双击画面、两指静音 | OK（控制条）、播放暂停键 |
| 面板 | 点按顶栏 / 侧滑 | OK 开频道列表、MENU 开设置、返回逐层退出 |
| 选台 | 数字键盘 | 数字键 1.6 秒组合 |

### 遥控器按键映射

| 按键 | 无浮层 | 有浮层（频道 / 节目单 / 设置） |
| :--- | :--- | :--- |
| 上 / 下 | 切台（带台标 OSD） | 焦点上下移动 |
| 左 / 右 | 音量 | 焦点左右；焦点在 tab 上时切分类 |
| OK / 回车 | 打开频道列表 | 激活焦点（切台、回看、预约） |
| 返回 | 清焦点 → 退出对话框 → 退出 | 清焦点 → 关浮层 |
| 菜单（三横线） | 设置面板 | 关浮层 |
| 数字 0-9 | 输台号直达 | 同左 |
| CH+ / 方控左（上一曲键） | 下一个频道 | 焦点下移 |
| CH- / 方控右（下一曲键） | 上一个频道 | 焦点上移 |
| 播放暂停 / 音量+− | 播放暂停、系统音量 | 同左 |

语音键（小米遥控语音键、比亚迪「小迪」）与主页键不接管：前者是厂商私有入口，后者交回系统回桌面。

### 画面与音频

- **画质**：首帧后锁最高码率；可选 `contain`（完整）/ `cover`（铺满）。
- **听电视**：前台服务 + MediaSession + WakeLock，通知栏 / 锁屏 / 车机方控可控，息屏续播。
- **小窗**：系统画中画（Android 8+），退出 PiP 自动恢复全屏 UI。

### 自愈与排障

- **黑帧看门狗**：定时截图取亮度，连续黑帧触发重载。
- **原生探针**：读页面 `video.currentTime` 判断是否真在播，卡住则重建渲染进程；最多 200 次（约 10 分钟），之后交给页面自身与看门狗。
- **崩溃留证**：全局未捕获异常写 `files/last_crash.txt`，下次启动弹窗展示。

## 🏗️ 目录结构

```text
Sctv_Android/
├── app/
│   ├── src/main/
│   │   ├── AndroidManifest.xml        清单：横屏、Leanback 入口、banner、前台服务
│   │   ├── java/com/csc/sctv/
│   │   │   ├── LxApp.kt               Application：WebView 预初始化、崩溃钩子
│   │   │   ├── MainActivity.kt        壳：加载官方页 / 注入 / 探针自愈 / 按键分发 / 回看浮层
│   │   │   ├── LxBridge.kt            19 个 @JavascriptInterface：状态、音量、亮度、端别、小窗、听电视、回看频道表
│   │   │   └── ListenService.kt       听电视前台服务：通知 + MediaSession + WakeLock
│   │   ├── assets/
│   │   │   ├── lx_shim.js             pywebview.api → LxBridge 的 JSON 桥适配
│   │   │   ├── mobile.js              全部自绘 UI：频道 / EPG / 预约 / 收藏 / 手势 / 遥控焦点 / 遮罩
│   │   │   ├── catchup_crop.js        回看页深度裁剪 + 自绘节目单抽屉
│   │   │   ├── inject.js              PC 端同源 UI（留作移植参考，不参与运行）
│   │   │   ├── tv_patch.js            PC 端遥控器补丁（同上）
│   │   │   └── channels.json          56 路频道表 {pid,name,cat}
│   │   └── res/                       深色主题、自适应图标、TV banner、通知小图标
│   └── build.gradle.kts               minSdk 23 / targetSdk 34 / 签名读 keystore.properties
├── docs/                              功能分析 + 各版本发布说明
├── dist/                              本地构建产物（Sctv-vX.Y.Z.apk）
└── .github/workflows/build-apk.yml    只构建 APK 的工作流
```

---

## 🛠️ 技术栈

| 模块 | 方案 |
| :--- | :--- |
| 语言 | Kotlin 1.9.24（AGP 8.6.1 / Gradle 8.14.3），零 AndroidX、零 Compose |
| 播放 | 官方页面自带的 CMG 解密 + HLS + MSE，App 不介入解码 |
| 外壳 | 原生 `WebView` + 桌面 UA，`shouldInterceptRequest` 屏蔽统计 / 广告域（google-analytics、doubleclick、hm.baidu、umeng…） |
| 注入层 | 原生 DOM + CSS 字符串拼装，`window.__lxDpad` 统一收遥控键，自绘 `outline` 焦点框 |
| 桥接 | `@JavascriptInterface` 返回 JSON 字符串，JS 侧 `lx_shim.js` 统一 `JSON.parse` |
| 存储 | `SharedPreferences`：音量、亮度、画面模式、收藏、预约、切台方向 |
| 平台 | minSdk 23 / targetSdk 34；Leanback 入口 + 320×180 banner，适配 Android TV 与小米电视桌面 |
| 签名 | `sctv-release.jks`（alias `sctv`），SHA-256 `dbc1a9b198e928b82bda39d58c470d638690fa3ba861b272cc895102451dcd81` |
| CI | `build-apk.yml`：push / tag / 手动，只出 APK，证书走 Actions Secrets |

---

## 🚀 构建与运行

要求：JDK 17、Android SDK `platforms;android-34` + `build-tools;34.0.0`。

```bash
export JAVA_HOME=/path/to/jdk17
export ANDROID_HOME=/path/to/android-sdk

./gradlew :app:assembleDebug      # 产物 app/build/outputs/apk/debug/app-debug.apk
./gradlew :app:assembleRelease    # 读 keystore.properties 自动签名
```

签名配置放工程根目录（已在 `.gitignore`，不要提交）：

```properties
# keystore.properties
storeFile=/abs/path/sctv-release.jks
storePassword=******
keyAlias=sctv
keyPassword=******
```

### 持续集成

`.github/workflows/build-apk.yml`：**只出 APK，不跑测试、不发版流水线**。

| 触发 | 行为 |
| :--- | :--- |
| push `main`（忽略 `**/*.md`、`docs/**`） | 构建 release 包，留在 Actions Artifacts（14 天） |
| 手动 `workflow_dispatch` | 同上，随时可点 |
| push tag `v*` | 构建并把 `Sctv-v<版本>.apk` + `.sha256` 挂到对应 Release（没有则新建） |

证书不进仓库，走 Actions Secrets：

| Secret | 内容 |
| :--- | :--- |
| `KEYSTORE_BASE64` | `base64 -w0 sctv-release.jks` 的单行结果 |
| `KEYSTORE_PASSWORD` | keystore 口令 |
| `KEY_ALIAS` | `sctv` |
| `KEY_PASSWORD` | key 口令 |

```bash
base64 -w0 sctv-release.jks | gh secret set KEYSTORE_BASE64
gh secret set KEYSTORE_PASSWORD --body '******'
gh secret set KEY_ALIAS --body 'sctv'
gh secret set KEY_PASSWORD --body '******'
```

工作流把证书解码到 `$RUNNER_TEMP` 再生成 `keystore.properties`，仓库里不留任何证书文件。

---

## 📦 安装与使用

1. 从 [Releases](https://github.com/chshch1/Csc-ysp/releases/latest) 取 `Sctv-v<版本>.apk`，或用 CI Artifacts 里的包。
2. `adb install -r Sctv-v<版本>.apk`，或拷到 U 盘用电视的文件管理器安装（需允许安装未知来源）。
3. 打开后等首屏：黑幕 → 「CCTV-1 加载中…」→ 播放器。
4. 遥控：OK 开频道列表、MENU 进设置、返回逐层退出；手机：上下滑换台、左右半屏调音量亮度。
5. 覆盖安装必须沿用同一份 `sctv-release.jks`，否则系统拒绝升级。

---

## 🔗 关联仓库

- [TV-Store](https://github.com/chshch1/TV-Store)：Android TV 侧载应用商店，同作者、同一套 README / 发版风格。
- [Csc-TV](https://github.com/chshch1/Csc-TV)：IPTV 播放列表、EPG 节目单与频道台标仓库。
- [Byd-Lx](https://github.com/chshch1/Byd-Lx)：比亚迪车机版洛雪音乐，同为车机侧载二开项目。

---

## ⚠️ 免责声明

本应用不内置、不缓存、不转存任何节目内容，播放能力完全来自官方网页；仅用于个人设备观看，不破解、不二次分发受版权保护的内容。使用需遵守央视频用户协议与所在地法律法规。

## 📄 许可证

[MIT License](LICENSE)。

## 📚 更多文档

- [功能分析](docs/功能分析.md)：逆向分析原包后的能力拆解与实现路径。
- [发布说明 v0.1.4](docs/发布说明_v0.1.4.md)：方控上一曲/下一曲恢复切台（前台常驻媒体会话）。
- [发布说明 v0.1.3](docs/发布说明_v0.1.3.md)：全屏播放保留状态栏与任务栏。
- [发布说明 v0.1.2](docs/发布说明_v0.1.2.md)：回看改用官网 `?stime=` 时移入口，节目单抽屉取当天全天。
- [发布说明 v0.1.1](docs/发布说明_v0.1.1.md)：回看打开即定位到点开的那一期节目。
- [发布说明 v0.1.0](docs/发布说明_v0.1.0.md)：首发能力清单、已知限制与归零前的迭代记录。

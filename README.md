# AI Ask

AI Ask 是 Hai Framework `1.0.0-beta.42` fullstack 应用。桌面端使用 Tauri 2，支持模型平台、翻译、划词、Markdown 和 Todo 便签。Android 端使用 Capacitor，支持模型平台和两类便签。两个客户端共用 Supabase 账号、平台目录和同步数据。

从 [GitHub Releases](https://github.com/200hub/ai-ask/releases/latest) 下载与系统和芯片匹配的安装包。Windows 使用 `.exe`，macOS 使用 `.dmg`，Linux 可选 AppImage 或 Debian / Ubuntu 的 `.deb`，Android 使用固定发布证书签名的 APK。

## 工程结构

```text
ai-ask/
├─ apps/
│  ├─ ai-ask-desktop/       # Vite + Svelte + Tauri 桌面端
│  │  ├─ src/lib/pages/     # Hash 路由页面
│  │  ├─ src-tauri/         # 原生窗口、划词、凭据库、退出保存
│  │  └─ e2e/               # Windows 验收与测试夹具
│  └─ ai-ask-android/       # Vite + Svelte + Capacitor，原生工程在 android/
├─ packages/
│  ├─ ai-ask-contract/      # 共享 schema / typed API，独立构建并导出 dist
│  ├─ ai-ask-shared/        # 平台目录、Todo、Markdown 与中英日韩文案
│  └─ ai-ask-serv/          # Hai Serv / IAM / Reldb 服务
│     ├─ config/_*.yml     # Core、DB、Cache、IAM、Serv、Reach
│     ├─ src/server/        # 生命周期、procedures、业务服务
│     ├─ messages/          # 密码重置页面文本
│     └─ data/              # 本地运行数据，不提交 Git
├─ scripts/                # Hai 环境与原生构建入口、工程检查
├─ .env / .env.dev / .env.test / .env.prod
├─ hai.json                # Hai build 目标
└─ pnpm-workspace.yaml
```

根目录承担 workspace 编排。Supabase 适配器和自建 Hai API 共用 `ai-ask-contract` 的便签行与平台配置 Schema。自建服务通过 `@h-ai/api-client` 调用，并用 Hai YAML Schema 和 `core.module.createRuntime` 管理初始化、失败回滚与关闭。

本机持久化、子 Webview、快捷键和系统凭据库由 Tauri 管理；窗口位置留在当前设备。界面继续使用纯 CSS、自定义属性、深浅主题和四语言 `i18n.t()`。

未完成的待办在桌面、手机和 Android 小组件中按本地日期显示剩余天数。剩余 3 天内和今天到期用橙色提示，超期用红色显示天数，完成后撤下提示。

单击待办文字可只编辑该条，按 Enter 保存，按 Esc 取消。切换任务或移出便签时自动保存。双击待办文字进入完整编辑并定位到该条，双击空白处或按 F2 可直接新增。将鼠标移到任务上或用键盘聚焦该行，即可调整优先级、截止日期或添加子任务。输入子任务后可以直接切换父任务、排序或筛选，已输入的文字会归入原父任务。手动排序时，将六点手柄拖到另一任务中间可成为其子任务，拖到上下边缘可放在目标同级。子任务随父项一起移动。完整编辑时，在已有任务上按回车可继续输入同级任务。文字输入框有焦点时，鼠标移出便签仍可继续输入。点击「完成编辑」可保存草稿并回到查看模式。点击便签右上角的关闭按钮时会先提示确认，确认后保存并关闭窗口。已关联账号的便签在底部显示本机修改是否已同步。在「设置 → 桌面便签」中，点击便签列表右上角的同步状态可跳到云同步设置。

Windows 便签按显示器工作区和缩放恢复位置。显示器切换或远程桌面连接变化时，便签会等显示布局稳定后再定位。远程桌面单独保存窗口位置，切回本地时恢复对应物理屏的记录。

## Android

- 「便签」可离线新建 Markdown 或 Todo 便签。点标题进入详情，可修改标题、颜色和正文，或确认删除整张便签。Todo 详情中点标题直接改名，按完成键或移开焦点保存，点标题旁的调色板选择颜色。点「新增待办」添加，点任务文字编辑或删除，点方框切换完成状态。编辑任务时按回车保存并继续输入同级任务，已有子任务仍跟随原任务。点「保存」结束录入。
- 「隐藏已完成」同时作用于列表和详情，仍有未完成子项时保留父项。「排序」显示全部任务，使用上下箭头移动。便签顺序按账号保存在本机，清单内可用箭头调整同级顺序，或按住六点手柄拖到另一任务中部成为子任务，拖到上下边缘则成为同级。整组移动，层级与顺序随正文同步。
- 允许通知后，截止日按手机当地时间上午 9 点汇总提醒。当天 9 点后新增的到期任务会尽快提醒，省电策略可能延迟通知。在详情右上角「…」中点「截止日 09:00 提醒」检查通知授权。改期、清除日期、完成、删除、切换账号或收到同步数据后，按本机最新清单重新安排。未同步的远端修改需待手机收到后才能生效。不写入系统日历。
- 打开便签后点顶部蓝色「添加小组件」，按系统提示将当前便签固定到桌面。
- 长按 Android 桌面空白处，在「小组件 → AI Ask → 便签」中点选一张普通便签或待办。可以添加多个。长按组件后拖动边框调整宽高，默认 3×2，应用没有设置最大尺寸。5×4 需要桌面支持至少 5 列，且有足够连续空位。点击标题打开对应便签，支持重新配置的启动器也可长按更换便签。
- 组件跟随便签的标题、颜色和「隐藏已完成」。切换排序不会显示已隐藏的任务，进度仍按全部任务统计。在便签详情右上角「…」中打开「桌面小组件背景透明」，本机绑定这张便签的组件都会显示壁纸，关闭后恢复便签颜色。打开后可在深浅背景上预览文字颜色、文字描边和组件边框。自动描边会为深色字配白边、浅色字配黑边。关闭透明后再次打开会保留上次设置。
- 在待办组件点「＋」新增任务。点文字可改名称、优先级、截止日期，也可确认删除。删除父任务会一并删除子任务。点方框直接完成或撤销。点标题旁的排序图标，在原顺序、优先级、截止日期之间切换。子任务跟随父任务，排序只影响当前组件。
- 修改先保存到本机并刷新组件，随后自动同步，离线修改会在恢复连接后重试。组件摘要可直接从手机桌面看到，退出或切换账号后隐藏原账号内容。
- 点「模型」直接打开最近使用的已启用平台，首次按平台目录顺序打开。横滑顶部小图标切换厂商，最近使用的顺序只保存在本机。右上角可管理平台，或在浏览器中打开当前平台。内嵌网页与应用使用独立的 WebView 配置，可能需要重新登录。系统 WebView 不支持隔离或网站限制内嵌登录时，可使用浏览器入口。
- 从 beta.23 起，Android 使用独立的原生工作区，不导入旧版 IndexedDB 数据。旧版用户升级前请先同步重要便签，升级后重新登录同一账号拉取。应用私有目录保留同一版本的两份数据，写入和校验都成功后才切换版本。主文件损坏时读取同版本副本，两份都不可用时停止加载，不会用空库覆盖。卸载或清除应用数据会同时删除本机副本。
- 在「同步」中登录或注册 AI Ask 同步账号。Android 和 Windows 均使用内置同步服务，客户端不提供地址或同步方式选择。官方服务注册后即可登录，无需验证邮箱。请填写本人可用的邮箱。登录会将本机未关联的便签归入当前账号。已登录时，应用在打开、恢复联网和编辑保存后尝试同步，也可点「立即同步」。登录凭据通过 Hai Capacitor 保存在 Android Keystore 支持的安全存储中。
- 桌面和 Android 依据上次共同版本合并独立修改，例如电脑改标题、手机勾选任务，或两端分别勾选不同待办。如果两端改了同一处，原便签保留云端版本，本机版本会同步为「冲突副本」。删除遇到未同步编辑时保留已编辑的内容。无法确定共同版本时也会保留冲突副本。
- Android 登录后不再启动常驻同步服务，通知栏仅在允许提醒且有到期待办时提示。后台同步依赖应用进程，系统挂起或结束进程后，重新打开应用补拉。尚未同步到本机的修改不能提前影响本机提醒。
- Supabase 在开启两张同步表的 Realtime publication 后按账号通知其他设备。离线时暂停自动检查，恢复联网或回到前台时补拉。桌面端和 Android 前台在自建 Hai 服务或通知断线时每 5 秒检查一次，订阅确认后每分钟核对一次。Android 进程在后台可运行时保留实时订阅，订阅正常时每 5 分钟核对一次，自建 Hai 服务或通知断线时每分钟检查一次。系统休眠可能延迟更新。自建 Hai 服务只接受 `/notes/reconcile` 和 `/platforms/reconcile` 写入。新建时传入空版本，修改和删除时必须携带读取时的版本。版本不匹配时服务返回当前快照，由客户端重新合并。
- 同一模型平台的启用状态、排序和预加载等设置分别合并。两端同时改动同一项时，保留云端已确认的值。离线设备不会重新创建已删除的自定义平台。旧版无版本校验的写入接口已移除，旧客户端需升级才能上传。

打包需要 JDK 21、Android SDK Platform 36、Build Tools 35.0.0 和 `adb`。从根目录运行以下命令，Hai 会打印调试 APK 的归档路径：

```powershell
pnpm build:android --debug
adb install -r <调试 APK 路径>
adb shell am start -n com.hai.aiask.android.debug/com.hai.aiask.android.MainActivity
```

桌面和 Android 的发布构建从 `.env.prod` 读取同一个 Supabase 项目。Android 的「同步」页也可指定项目 URL 和 Publishable Key。调试包使用独立应用标识，正式分发使用发布签名和递增的 Android 版本号 `aiAskVersionCode`。

GitHub Actions 从同一个提交构建桌面安装包和 Android 正式包 `ai-ask-android-<version>.apk`。从 beta.15 开始，正式包使用应用标识 `com.hai.aiask.android` 和固定签名，后续版本可直接覆盖升级。

beta.14 调试版和正式版可同时安装，各自保留本机数据。要迁移便签，请保留旧版，在旧版登录并完成同步，然后在正式版登录同一账号，确认便签已经出现后再卸载旧版。

连接本机 Hai 开发服务时，启动 `pnpm dev:serv`，执行 `adb reverse tcp:1422 tcp:1422`，在调试包中选择 Hai Serv 并填写 `http://127.0.0.1:1422/api/v1`。

Hai `1.0.0-beta.42` 已修复 Android SecureStorage 插件代理导致的启动等待问题。

## 开发运行

要求 Node.js 满足 `^22.23.4 || ^24.22.1 || ^26.12.1`、pnpm 12.18.0、Rust stable 与本机 Tauri SDK。Windows 需 C++ 构建工具和 WebView2。

```powershell
pnpm install
pnpm tauri dev
```

根 `tauri` 入口先构建共享契约，再进入桌面 workspace；Vite 由 Tauri 启动，默认端口 1420。只有桌面本地功能时无需启动云端。

需要本机云同步服务时，另开终端运行：

```powershell
pnpm dev:serv
```

开发服务的完整 API 地址为 `http://127.0.0.1:1422/api/v1`。开发版通过构建环境的 `PUBLIC_API_BASE` 连接本地服务。发布版只使用内置的 Supabase 项目。

同步支持 Markdown 和待办便签。待办便签的任务、子任务、完成状态、优先级和截止日期会随便签内容同步。

同一同步开关也会同步 AI 平台配置，包括平台列表、启用状态、顺序、各平台的预加载设置以及自定义平台的网址和图标。本机已有的平台设置会加入首次同步的账号，已有的云端设置优先。含登录凭据的网址和本机图标保留在本机。退出登录后回到本机平台配置。

`pnpm dev` 同时启动服务和桌面 Vite，适合不另起 Tauri 的前端开发；不要同时启动两个占用 1420 的 Vite 实例。便签窗口、原生凭据和退出行为须在 Tauri 内验收。

## Supabase 云同步

发布版连接 [AI Ask Supabase 项目](https://jgmstgqtnfrzlranycvc.supabase.co)。用同一个 Supabase 账号登录桌面和 Android，以同步 Markdown、Todo 便签和平台配置。已有 Supabase 项目可应用 [同步表和版本保护 SQL](packages/ai-ask-serv/migrations/supabase-sync.sql)。SQL 复用 `desktop_notes`，并为平台配置建立单独的 RLS 表。

`PUBLIC_SUPABASE_URL` 和 `PUBLIC_SUPABASE_KEY` 是分发给客户端的公开参数。构建只接受 Supabase Publishable Key 或旧版 anon key。同步表拒绝匿名请求，经认证的会话只能读写自己的行。两端的登录凭据保存在操作系统安全存储。 [Supabase 密钥说明](https://supabase.com/docs/guides/getting-started/api-keys)

**忘记密码**时，请从注册邮箱写信到 [i@sunisle.org](mailto:i@sunisle.org) 联系管理员。不要发送密码、验证码、便签内容或重置链接。收到管理员私下回复的一次性链接后，在 `200hub.github.io/ai-ask/reset-password/` 设置新密码，再回到 AI Ask 登录。

官方 Supabase 项目在 Authentication → Sign In / Providers 中开启新用户注册和邮箱登录，关闭 Confirm email。管理员可按[账号找回指引](docs/account-recovery.md)处理重置请求。自建 Supabase 项目可继续使用[邮件模板](packages/ai-ask-shared/recovery/email.html)，需按自己的部署地址调整链接并[配置发信服务](https://supabase.com/docs/guides/auth/auth-smtp)。自建 Hai 服务使用自己的 SMTP 和 `/reset-password` 页面。

## 配置

公共环境文件提交 Git，私密覆盖放 `.env.local` 或 `.env.<mode>.local`。Hai 的优先级为进程、模式私有、共享私有、模式公共、公共基础、YAML。文件 mode 使用 dev/test/prod，Core 环境值使用 development/test/production。

- `PUBLIC_SUPABASE_URL` / `PUBLIC_SUPABASE_KEY`：桌面和 Android 的生产同步项目公开配置。
- `PUBLIC_SUPABASE_RECOVERY_EMAIL`：上述项目的公开管理员邮箱，供客户端和重置页显示。自建项目请改成自己的地址或留空以使用邮件自助重置。此项只影响界面，不修改 Supabase Auth 的发信权限。
- `PUBLIC_API_BASE`：自建 Hai API 的公开地址。Android 也可通过 `public/runtime-config.js` 提供该默认地址。
- `HAI_CORE_*`：应用显示名、版本、环境、语言和日志。
- `HAI_DB_DATABASE`：SQLite 路径，相对于 `packages/ai-ask-serv`，默认 `./data/ai-ask.sqlite`。
- `HAI_SERV_*`：HTTP 监听、API 与 CORS；来源白名单为逗号分隔字符串。
- `HAI_IAM_PASSWORDRESET_*` / `HAI_REACH_*`：可选密码重置和 SMTP，私密凭据只在服务端注入。

开发和测试使用单进程 SQLite/内存缓存。`pnpm start` / `start:prod` 运行构建产物并加载 `.env.prod`，生产使用 PostgreSQL 和 Redis，需要按实际部署注入连接地址与私密凭据，不能把开发 SQLite/内存会话当生产配置。完整字段见 [.env.example](.env.example) 和 [服务包说明](packages/ai-ask-serv/README.md)。

## 框架与桌面更新

Hai 依赖与 `.agents/skills` 固定到同一发布版本，CLI 模板来源记录在 `.agents/hai-framework.json`。IAM 路由复用 `serv.createIamProcedures`，用户资料与角色由框架在同一事务中更新。项目约束见 [AGENTS.md](AGENTS.md)，上一轮升级见 [beta.35 升级记录](docs/framework-upgrade-beta35.md)。

桌面更新采用新版 Hai 模板与官方 Tauri 签名更新插件。自动更新偏好控制后台检查与下载，安装需要用户确认，并先保存所有便签。产品公钥和固定 beta 更新地址已写入正式构建配置，GitHub 签名 Secrets 与公开变量已配置。私钥只用于独立签名步骤，不进入源码或安装包；发布页保留手动下载入口。首次签名发布及旧版本迁移说明见 [自动更新配置](docs/desktop-updates.md)。

Markdown 预览默认阻止外部图片请求，可按当前便签或划词结果手动显示和隐藏；内联图片和原始内容保留。

## 构建与验证

```powershell
pnpm check:workspace  # 结构、版本及依赖边界
pnpm check           # 契约构建、各 workspace 类型检查
pnpm check:i18n      # 四语言 JSON key 一致
pnpm lint            # 工程脚本、各 workspace、Rust fmt/clippy
pnpm test            # 契约、桌面、Android、服务端、Rust
pnpm test:ci         # 版本传播、签名更新产物与发布流水线
pnpm build           # Hai compile 目标，按依赖构建全部 workspace
pnpm build:desktop   # Hai Tauri 桌面打包
pnpm build:android --debug # Hai Android 调试 APK
```

服务从 `dist/index.js` 启动，前端从桌面 `dist/index.html` 加载；本机辅助页面使用 `index.html#/sticky-note`、`#/toolbar`、`#/toolbar-result`。不依赖 SvelteKit SSR 或开发服务器路径回退。

Windows 原生 E2E 使用独立标识与数据目录：

```powershell
powershell -ExecutionPolicy Bypass -File apps/ai-ask-desktop/e2e/run-windows.ps1
```

根 `package.json` 是发布版本来源，`pnpm version:sync` 同步 workspace、Cargo、应用常量及 Core 配置；`pnpm release:validate` 校验一致性。重构验收结果和未验证边界见 [验证记录](docs/validation-status.md)。

## 自建 Hai 服务的 beta.38 数据基线

beta.38 服务以全新数据库和缓存为基线。开发和测试使用新建的 SQLite 数据库与内存缓存，生产使用全新的 PostgreSQL 数据库与 Redis 缓存。beta.35 的服务端账号、云端便签和会话状态不在本次升级中迁移。参见 [服务包说明](packages/ai-ask-serv/README.md)。

Tauri 使用既有应用标识、本地便签格式及操作系统凭据命名。

## 许可证

本项目采用 MIT，见 [LICENSE](LICENSE)。Hai Framework 依赖采用其各自的 Apache-2.0 许可证。

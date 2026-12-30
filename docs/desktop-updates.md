# 桌面签名自动更新

桌面端从 `0.0.1-beta.13` 开始使用产品签名密钥和固定更新通道。安装包及各版本说明见 [GitHub Releases](https://github.com/200hub/ai-ask/releases)。

## 产品配置

- 信任根：`apps/ai-ask-desktop/src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey`，本地正式构建与 CI 共用。
- 固定更新源：`https://github.com/200hub/ai-ask/releases/download/desktop-updates/latest.json`。
- 强制签名版本校验，禁止降级；签名更新副本独立生成，构建步骤不取得私钥。
- GitHub Secrets：`TAURI_SIGNING_PRIVATE_KEY`、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。
- GitHub Variables：`TAURI_UPDATE_PUBLIC_KEY`、`TAURI_UPDATE_FEED_URL`，已回读验证与提交配置一致。
- 公钥文本 SHA-256：`0bbb6f0288025e3ce392621888061f0340913d59814643c82e07e4145d99ab01`。

私钥已用随机密码加密。本机恢复副本位于 `C:\Users\gudao\.config\ai-ask\release-signing`，目录禁止继承权限，仅当前用户、SYSTEM 和管理员可访问，包含加密私钥、公钥、密码及配置元数据。请将该目录另行安全备份；不要将内容复制到 Git、公开环境文件或日志。后续发布沿用同一身份；直接更换公钥会使已安装客户端无法信任新签名。

## 更新线路与校验

两个客户端先连接 GitHub。版本检查超过 6 秒、请求失败或发布信息无法解析时，使用第三方 GH-Proxy 重新请求，备选检查上限为 15 秒。主站正常返回当前已是最新版本时停止检查。安装包也从 GitHub 开始下载，访问失败、连接停滞或连续 10 秒平均速度低于 64 KiB/s 时从备选地址重新下载一次。切换时丢弃未完成的内容。两条线路都失败时可在设置中重试。

| 资源 | 主地址 | 备选地址 |
| --- | --- | --- |
| 桌面清单 | `https://github.com/200hub/ai-ask/releases/download/desktop-updates/latest.json` | `https://gh-proxy.com/https://github.com/200hub/ai-ask/releases/download/desktop-updates/latest.json` |
| Android 发布信息 | `https://api.github.com/repos/200hub/ai-ask/releases/latest` | `https://gh-proxy.com/https://api.github.com/repos/200hub/ai-ask/releases/latest` |
| 两端的安装包 | `https://github.com/200hub/ai-ask/releases/download/v<版本>/<文件名>` | 在左侧完整地址前加 `https://gh-proxy.com/` |

备选地址由客户端从固定仓库的公开路径生成。第三方可以看到访问者 IP、应用版本和文件名。发布工作流仍只向 GitHub 上传，清单和公钥配置沿用现有发布校验。桌面端保留用户的系统或自定义代理设置，并由 Tauri 插件验证安装包签名和签名中的版本。任何线路都不能关闭签名校验。

Android 正式签名包使用已有的 SemVer 规则选择新版，在应用私有缓存中下载，限制为 128 MiB。完成后核对文件长度、GitHub 的 SHA-256、包名、版本名、递增的构建号及随应用固定的 `android/release-cert.sha256`。系统安装器仅在用户点击后获得已核验 APK 的临时读取权限。更新完成或缓存损坏时，下次检查清理不再适用的文件。下载状态与账号和便签数据相互独立。

## 发布与更新顺序

1. 将新版本提交合并到 `main`，或推送与源码版本匹配的 `v版本号` 标签。Release 工作流根据版本选择桌面构建目标，另行构建 Android。
2. 工作流校验该版本要求的全部桌面签名，把安装包和清单上传到草稿，成功后公开为普通 GitHub Release。后续 beta 也遵循此规则。发布任务串行比较 SemVer，最新应用版本显示 Latest，补发旧版本不会取代它。已有标签缺少 Release 时会补建，已公开版本可以重复运行通道检查。
3. 常规发布有七个手动下载项。Windows x64 / ARM64 的安装程序和 Linux x64 AppImage 同时用于自动更新。Linux 另提供 DEB，macOS 分别提供 Intel 和 Apple 芯片的 DMG，Android 提供固定签名的正式 APK。自动更新还需两份 macOS `.app.tar.gz` 和一份 `latest.json`，各目标的签名均内嵌在清单中。
4. 独立任务从已公开版本取得清单，按 SemVer 和源提交先后更新固定的 `desktop-updates` 预发布通道。旧版本清单使用的下载地址继续有效，失败后可重跑工作流修复通道。

仅 `0.0.1-beta.34` 跳过 Intel Mac。该版包含六个安装包、Apple 芯片的更新压缩包及四个桌面目标的签名清单，共八个附件。Intel Mac 用户可继续使用 [beta.33](https://github.com/200hub/ai-ask/releases/tag/v0.0.1-beta.33)。工作流在签名前核验 Mac 可执行文件架构。前后版本仍校验五个目标，任一必需文件缺失都会阻止发布。

GitHub 首页 Latest 供用户下载，桌面客户端从固定通道读取签名清单。正式打包且携带该公钥的应用启用自动更新。Windows 安装程序、macOS 安装后的 `.app` 和 Linux AppImage 支持插件更新，DEB 用户可从发布页下载新版。

Android 构建完成后，工作流使用仓库 Actions Secrets 中的固定密钥签名，对照 `apps/ai-ask-android/android/release-cert.sha256` 校验证书指纹，并检查正式应用标识、版本号及调试标志。每版递增 `aiAskVersionCode`。

用户允许自动更新时可后台检查及下载，安装仍需确认。安装前必须收到所有便签编辑器的保存回执，保存失败或取消时不退出。

## 首次迁移与验收边界

旧 beta.12 安装包没有本次新增的信任根和固定通道，需要从发布页手动安装首个签名版本。此后的版本沿用同一密钥，通过上述通道更新。

本机已使用产品身份和官方 Tauri CLI 对惰性测试文件签名，并通过同一产物校验逻辑验证公私钥、密码和版本绑定；测试文件未上传、未执行。常规回归另覆盖实际官方插件下载、篡改拒绝、错误版本拒绝及安装前保存。五平台线上构建、首份公开 feed、真实系统安装器升级仍以首次发布后的实机验收为准。

## 本轮验证

- `pnpm check`：桌面 0 错误、0 警告；三个工作区包类型检查通过。
- `pnpm lint`：根脚本、工作区、Rust fmt/clippy 均通过。
- `pnpm test`：415 项通过（桌面 321、契约 3、服务端 28、Rust 62、官方插件签名集成 1）；依赖显式外部 PostgreSQL/Redis 的 1 项本轮按条件跳过，前序真实数据库通过记录保留在框架升级文档中。
- `pnpm test:ci`：13/13，通过实际 CLI 签名与临时 Git 历史验证通道版本顺序、祖先关系、错 key/错版本/篡改拒绝及配置漂移；24 个 workflow Bash 步骤额外通过语法检查。
- `pnpm build`：通过；保留前序已记录的 Markdown/document worker 体积提示。
- 根 `pnpm tauri dev`：独立身份及数据目录下，原生/UI 均为 beta.13，Hash 主窗正常，debug 更新不可用，优雅退出码 0、页面错误为空。[报告](../test-results/hai-beta13-dev/tauri-dev.json)。用户已安装实例保持运行，隔离实例的默认快捷键因此出现占用提示，本次不计为快捷键注册验收。
- 产品密钥签名校验：[本机报告](../test-results/updater-product-signing/verification.json)；测试文件未上传、未执行安装器。

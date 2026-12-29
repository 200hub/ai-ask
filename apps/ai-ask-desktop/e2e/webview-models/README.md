# AI Ask 的 WebView2 对话原型

这是 Windows 桌面端的独立验证工具。安装版保持运行，验证宿主使用自己的 Tauri 应用标识，在同一 WebView2 配置和浏览器进程中新建测试页。不会接管用户当前打开的标签，也不启动 Chrome、Edge、Playwright、CDP 或本地 HTTP 服务。它只验证网页会话和进程内的 OpenAI Chat Completions 流式事件，尚未给外部程序提供 HTTP API。

## 实站记录

2026-12-29，Windows，AI Ask 0.0.1-beta.33。三个子页的 `CoreWebView2.BrowserProcessId` 均为安装版的 `25732`。没有进行手动登录。进程相同能证明运行时复用，网站是否已有登录态需要另行判断。

首次只读检查时，传入的目录多了一层 `EBWebView`，出现临时 WebView2 进程 `33232`。检查发现 PID 不符，发送问题前已退出。改传父目录后，所有发送问题的测试均匹配安装版进程。最终版本还会在加载测试网站前检查宿主 PID。

| 站点 | 会话表现 | 两轮结果 | 流式证据 |
| --- | --- | --- | --- |
| DeepSeek | 首次打开已有历史会话入口，未见登录按钮，直接创建新对话。未核验账号身份 | 两次首行八位数都正确，第二轮问题未附带首轮内容 | 两轮 XHR 都在上游结束前交付了正文，首行与新渲染的回答一致 |
| 千问国内版 | www.qianwen.com 显示登录入口，以访客测试 | 第一轮未匹配校验码，第二轮要求验证，已停止 | 第一轮读到 5 批数据并交付 3 段，首段在流关闭前 1355 ms 到达。仅确认网络增量，未确认正文正确 |
| 豆包 | www.doubao.com 显示登录入口 | 第一轮即被次数限制，已停止 | HTTP 200，流内错误码 `710022002`，无可验收正文 |

### DeepSeek 复测

| 轮次 | 首段耗时 | 最后一段耗时 | 首段到达时已读批数 / 总批数 | 正文段数 | 距浏览器记录的请求结束 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 首问 | 12787 ms | 13698 ms | 173 / 189 | 16 | 1031 ms |
| 追问 | 6239 ms | 6972 ms | 72 / 81 | 10 | 725 ms |

耗时从填入问题前开始，含页面交互和等待。最后一列以浏览器资源计时的 `responseEnd` 减去调用方收到首段的时刻。读到的批次和正文段数均不等同于 token 数。每轮只有一次观测，不能据此比较模型速度。

本机的 `test-results/webview-models/` 保存了这次验证的结果。复核 DeepSeek 看 `live6.log`，千问看 `live3.log`，豆包看 `live2.log`，本地对照看 `fixture5.log` 和 `fixture6.log`。它们分别来自不同轮次的原型，早期版本的 `live` 只表示收到网络增量。各站遇到限制后没有为补齐新字段再次请求。

## 运行

在装有工作区依赖、Rust、WebView2 和桌面构建工具的 Windows 上，用 PowerShell 7 在仓库根目录执行。除 `Build` 外，需要从默认安装目录启动普通版 AI Ask。第一次构建会获取并校验指定版本的解析器，后续复用本机缓存。

```powershell
$probe = './apps/ai-ask-desktop/e2e/webview-models/run.ps1'

# 编译验证宿主，不运行
& $probe -Mode Build

# 本地对照，不打开模型网站
& $probe -Mode Fixture

# 默认只检查网站首页状态，不发消息
& $probe -Mode Inspect

# 在指定平台新建短码对话，会发送真实问题
& $probe -Mode Live -Sites deepseek

# 下面两家可在登录后单独复测
& $probe -Mode Live -Sites qianwen,doubao
```

`Live` 会使用网页已有会话，可能消耗额度并留下测试记录。发现已有草稿、会话路径变化、登录对话框或安全验证时停止对应测试。只关闭自己的子页，不清理网站数据。结果中的 `complete` 表示任务结束，`results` 表示各站是否通过所选模式。有一站未通过，脚本就返回失败。`Inspect` 成功仅表示可检查页面。

## 验证方法与限制

- `run.ps1` 在忽略的测试目录内编译最小宿主，复用桌面端的 WebView 管理代码，禁用外部弹窗，校验原有运行时 PID。宿主不加载便签、账号同步或应用配置。
- `client.mjs` 复用平台目录、输入模板、`ChildWebviewProxy` 和原生 `run_selection_injection`。首轮生成随机八位数，第二轮只发送追问。在发送前核对同一网页和会话路径。两轮均需正确返回短码并通过流式判定。
- `watch.js` 只在测试发送期间观察允许站点的回答请求。网站自行处理登录和发送，原型不导出 Cookie、令牌或请求头。验证日志只保留状态、数量和时间。
- `page.js` 读取 fetch 响应副本或 XHR 进度，`client.mjs` 以进程内 `ReadableStream` 交付 `chat.completion.chunk` 和 `[DONE]`。首段到达后必须有新的上游读取并产生更多正文。网页动画、单次整包回放和只收到结束标志均不作为实时证据。DeepSeek 观察到生成状态和正文混在一起，因此用本轮页面新出现的八位数字与响应对齐。正式支持任意问题还需要通用的正文识别。
- `fixture.mjs` 在宿主本地页面模拟三种响应格式，验证盲追问、会话丢失保护、增量与累计文本、跨分段的表情、错误短码、整包拆分和豆包流内错误。模拟数据不能验证真实登录、网站选择器或平台可用性。
- `gateway.mjs` 只复用 [Token-Free Gateway 的固定提交](https://github.com/andeya/token-free-gateway/tree/769399b720f2826038d91df4cb6b5236735c220c) 中三家解析器和 OpenAI SSE 工具。各文件按 SHA-256 校验，[MIT 许可证](https://github.com/andeya/token-free-gateway/blob/769399b720f2826038d91df4cb6b5236735c220c/LICENSE) 随缓存保存。未引入该项目的浏览器管理、账号管理或服务进程。

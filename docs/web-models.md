# 网页模型与本机 API

## 在 AI Ask 中提问

1. 打开桌面端左侧顶部的「统一对话」，选择 DeepSeek、千问或豆包。
2. 输入问题，按 Enter 发送。Shift + Enter 换行。网站需要登录或安全验证时，点「打开网页版」，在网站完成操作后回到统一对话重试。
3. 模型间独立保留当前窗口的草稿和对话。点「新对话」清空当前模型的本地上下文。停止接收会关闭专用页面，网站可能已经收到问题或消耗额度。

统一对话依赖网页本身的权限和配额。对话仅在本次应用运行期间保留，不写入便签、账号同步或本地聊天库。网站可能保存历史记录。关闭 AI Ask 主窗口到托盘后，进程可继续运行。要停止外部调用，请关闭本机 API 或退出应用。

## 用其他客户端访问

打开「统一对话 → 本机 API」。默认关闭，默认端口为 17653，可在关闭时改为 1024 至 65535。开启后，分别点击地址、密钥、模型 ID 复制到支持 Chat Completions 的客户端。每次开启都会生成临时密钥，停止后失效。持有该密钥的本机程序可使用当前登录会话发送问题，请只交给可信客户端。

| 配置项 | 取值 |
| --- | --- |
| Base URL | `http://127.0.0.1:17653/v1`，以面板实际端口为准 |
| 鉴权 | `Authorization: Bearer <密钥>` |
| 模型 ID | `deepseek`、`qianwen`、`doubao` |
| 模型列表 | `GET /v1/models`，表示可选平台，不代表登录或额度状态 |
| 文本对话 | `POST /v1/chat/completions`，支持普通 JSON 和 SSE 流式回复 |

例如在 PowerShell 7 中，设好仅当前进程可用的 `AI_ASK_KEY` 后可以执行以下请求。不要把密钥写进代码、版本库或共享日志。

```powershell
$base = 'http://127.0.0.1:17653/v1'
$headers = @{ Authorization = "Bearer $env:AI_ASK_KEY" }
Invoke-RestMethod "$base/models" -Headers $headers
$body = @{
  model = 'deepseek'
  messages = @(@{role='user'; content='用一句话解释日食。'})
  stream = $false
} | ConvertTo-Json -Depth 6
$reply = Invoke-RestMethod "$base/chat/completions" -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $body
$reply.choices[0].message.content
```

将 `stream` 设为 `true` 并用支持 SSE 的客户端读取 `choices[0].delta.content`。成功结束时先返回 `finish_reason=stop`，再返回 `[DONE]`。首段之前的失败按 HTTP 状态码和 `error.code` 返回，首段之后的失败通过 SSE 的 `error` 对象返回。不要把仅有结束标志的请求视为成功。

## 兼容范围

- 只支持 [Chat Completions 文本消息](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)。接受 user、assistant、system、developer 角色，以及字符串和 text 内容块。最后一条须为 user。单次最多 128 条消息，请求体上限 256 KiB，网页实际输入不超过 64000 个 UTF-16 代码单元。
- 调用方应传完整历史。历史和最近一次请求逐条匹配时，只向原网页追加本轮问题。没有匹配会话、代理改变或网页闲置 3 分钟后，使用新的网页会话，将历史作为文本上下文发送。角色按文本提供，无法提供独立的系统权限层级。每个模型同一时间接受一个请求，桌面和外部 API 分开管理上下文。
- 不提供 Responses API、工具调用、附件、结构化输出或准确的 token 用量。网页自行决定采样、推理模式和输出长度，无法保证客户端的生成参数生效。只支持需要文本对话的客户端，不能作为依赖原生工具调用的智能体后端。
- 服务只绑定 IPv4 回环地址，检查 Host 和 Bearer 密钥，拒绝带 Origin 或 Sec-Fetch-Site 的网页请求。未授权返回 401，来源不符返回 403，模型不存在返回 404，格式错误返回 400，超限返回 413，同一模型占用或网站限额返回 429。网站要求登录或验证时检查 `login` 或 `challenge`，超时检查 `timeout`。不会自动绕过验证或重复发送。
- 桌面端按需加载对话界面和子页，复用现有平台目录、代理、ChildWebviewProxy、原生注入通道和 Markdown 渲染。只在独立模型页观察本次点击产生的回答流，不读取登录令牌。应用提供网页输入、流式解码、会话管理和本机 HTTP 适配。流格式参考 [Token-Free Gateway](https://github.com/andeya/token-free-gateway/tree/769399b720f2826038d91df4cb6b5236735c220c/src/providers)，[MIT 许可证](../apps/ai-ask-desktop/public/licenses/token-free-gateway.txt)随应用分发。

## Windows 验收

[统一对话首页](web-models/01-chat.png) · [DeepSeek 实站回复及 API 面板](web-models/03-reply.png) · [900 × 600 深色窗口](web-models/04-small-dark.png)

这组原生截图来自 2026-12-29 的 Windows WebView2 验收。截图中的端口由测试临时分配，密钥始终以掩码显示。

| 检查 | 本次结果 |
| --- | --- |
| 同一 WebView2 运行时 | 安装版和验证宿主均为 PID 25732，无调试端口 |
| Windows x64 本地编译 | 与 `3e00033` 对照，采用相同的 Cargo release 参数和内嵌前端资源。EXE 从 9,502,208 增至 9,630,720 字节，增加 125.5 KiB，约 1.35% |
| 前端加载 | 新页面按需加载，页面 JS 和 CSS 合计约 38.6 kB，gzip 约 13.2 kB |
| DeepSeek 桌面界面 | 实站问答成功，约 5.50 秒观察到首段，约 6.24 秒完成 |
| DeepSeek HTTP | 流式请求首段 14.188 秒，末段 15.199 秒，客户端分 15 次读取。第二轮以普通 JSON 返回正确的八位数 |
| 访问控制与关闭 | 无密钥返回 401。通过界面停止接口后，测试进程可立即重新绑定同一端口 |
| 千问国内版与豆包 | 本地输入和分段解析用例通过。访客原型分别遇到验证和次数限制，登录后的实站效果待确认 |

以上时间为一次观测，包含网站加载、推理和生成耗时。HTTP 追问按标准客户端方式发送完整历史。桌面端匹配到当前网页会话后，实际只提交新的问题。

先运行 `pnpm build`，并保持默认安装位置的 AI Ask 在运行。以下命令使用独立应用标识和数据目录，检查 WebView2 进程号。它们不启动额外浏览器或调试端口。

```powershell
$qa = './apps/ai-ask-desktop/e2e/gateway/run.ps1'
& $qa -Mode Check
& $qa -Mode Live
```

`Check` 检查界面、草稿隔离、接口开关、鉴权、列表、端口释放和窗口布局，不向模型发送消息。`Live` 还会向 DeepSeek 发送一个界面问题和两轮 API 测试问题，可能留下网站记录。主窗口原生截图位于 `test-results/gateway/shots/<模式>/`。验收宿主仅用于测试，不能作为发布包。千问、豆包的本地解析与网页输入测试见 `src/lib/__tests__/gateway*.test.ts`，真实登录后的验收需在对应网站会话下另行完成。

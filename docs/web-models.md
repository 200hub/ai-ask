# 网页模型与本机 API

## 在 AI Ask 中提问

统一对话是桌面端的可选功能。首次使用或从没有此开关的版本升级时，默认关闭。在「设置 → 通用」打开「启用统一对话」后，首页和侧栏会显示入口，知识库也会显示「问 AI」。开关保存在本机，重启后沿用。普通平台网页、翻译和便签可独立使用。

1. 打开桌面端左侧顶部的「统一对话」，选择 DeepSeek、千问或豆包。
2. 输入问题，按 Enter 发送。Shift + Enter 换行。网站需要登录或安全验证时，点「打开网页版」，在网站完成操作后回到统一对话重试。
3. 模型间独立保留当前窗口的草稿和对话。点「新对话」清空当前模型的本地上下文。停止接收会关闭专用页面，网站可能已经收到问题或消耗额度。

独立体验版使用单独的 WebView2 目录，首次使用需要在该版本内登录相应网站。未登录的 DeepSeek 跳转到登录页时，统一对话会[显示登录提示并保留原问题](knowledge/deepseek.png)。点提示旁的「打开网页版」，登录后返回「统一对话」检查输入框，再按发送。网站账号和 AI Ask 云同步账号分别管理。

统一对话依赖网页本身的权限和配额。对话仅在本次应用运行期间保留，不写入便签、账号同步或本地聊天库。网站可能保存历史记录。将主窗口隐藏到托盘后，本机 API 仍可继续运行。仅需停止外部调用时，关掉本机 API 即可。

关闭「启用统一对话」会停止接收回答、关闭专用网页和本机 API、使临时密钥失效，并清空本次统一对话及其草稿。先复制需要保留的内容。关闭不会撤回网站已收到的问题，也不会删除知识库文档或退出网站账号。重新启用后，本机 API 仍须手动开启。刷新主窗口也会释放端口和临时会话，但保留统一对话开关。

## 用其他客户端访问

打开「统一对话 → 本机 API」。默认关闭，默认端口为 17653，可在关闭时改为 1024 至 65535。开启后，分别点击地址、密钥、模型 ID 复制到支持 Chat Completions 或 Responses API 的客户端。每次开启都会生成临时密钥，停止后失效。持有该密钥的本机程序可使用当前登录会话发送问题，请只交给可信客户端。

| 配置项 | 取值 |
| --- | --- |
| Base URL | `http://127.0.0.1:17653/v1`，以面板实际端口为准 |
| 鉴权 | `Authorization: Bearer <密钥>` |
| 模型 ID | `deepseek`、`qianwen`、`doubao` |
| 模型列表 | `GET /v1/models`，表示可选平台，不代表登录或额度状态 |
| 聊天 | `POST /v1/chat/completions`，支持 JSON、SSE 和函数调用 |
| 响应 | `POST /v1/responses`，支持文本、函数调用和后续结果 |
| 会话 | `GET /v1/responses/{id}` 获取本次服务缓存的响应，`DELETE` 删除该响应 |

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

## 调用函数与连续响应

函数由客户端声明、授权、执行并回传。模型只收到函数描述和本轮上下文。网页不直接执行本机程序。工具描述、参数和回传数据会进入网页模型，请勿在其中放入密钥。客户端应再次核对函数名、完整参数和业务权限。

在上述 PowerShell 示例中使用同一个本机地址和 Bearer 密钥。以下示例用本地固定测试数据执行一个函数。

```powershell
$uri = 'http://127.0.0.1:17653/v1/responses'
$headers = @{ Authorization = "Bearer $env:AI_ASK_KEY" }
function Invoke-AskResponse($body) {
  Invoke-RestMethod -Uri $uri -Headers $headers -Method Post -ContentType 'application/json; charset=utf-8' -Body ($body | ConvertTo-Json -Depth 12)
}
$first = Invoke-AskResponse @{
  model = 'deepseek'
  input = '请通过 read_sample 查询 blue 对应的数字。收到函数结果后只输出数字。'
  tools = @(@{
    type = 'function'
    name = 'read_sample'
    description = '读取颜色编号'
    parameters = @{
      type = 'object'
      properties = @{ color = @{ type = 'string'; enum = @('blue') } }
      required = @('color')
      additionalProperties = $false
    }
  })
  tool_choice = 'required'
  parallel_tool_calls = $false
}
$call = $first.output[0]
if ($call.type -ne 'function_call' -or $call.name -ne 'read_sample' -or ($call.arguments | ConvertFrom-Json).color -ne 'blue') {
  throw 'Unexpected tool call'
}
$next = Invoke-AskResponse @{
  model = 'deepseek'
  previous_response_id = $first.id
  input = @(@{ type = 'function_call_output'; call_id = $call.call_id; output = '3851' })
}
$next.output[0].content[0].text
```

- Responses 接受字符串或消息数组，可附加 `instructions`。同一模型用 `previous_response_id` 续接，新的请求单独提供本轮指令。默认在内存中保留最近 32 个响应，总计约 4 MiB 的内容预算，超出后先移除最旧的记录。关闭接口后清除。使用 `store:false` 时请自行回传历史。删除本地响应不会删除网站侧的聊天记录。
- Responses 流式事件包括 `response.created`、`response.output_text.delta`、`response.function_call_arguments.delta`、对应的完成事件以及 `response.completed` 或 `response.failed`。调用方按 `sequence_number` 读取。
- Chat Completions 的函数声明放在 `tools[].function` 中。收到 `finish_reason=tool_calls` 后保留助手消息，并按返回的 ID 追加 `role=tool` 和 `tool_call_id`。Responses 则使用扁平函数声明、`function_call` 和 `function_call_output`。
- 两类接口均接受 `auto`、`required`、`none` 或指定函数的 `tool_choice`。网页采用提示词和 JSON 适配。普通文本可实时转发。疑似工具 JSON、代码围栏及强制调用需要完整校验后才发送参数。未声明函数、缺失必填项、基本类型不符或强制调用失败返回 `invalid_tool_call`。不保证任意网页模型均能遵守调用格式，不提供完整的严格 JSON Schema 验证。

## 兼容范围

- [Chat Completions 文本消息](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)。接受 user、assistant、system、developer 角色，以及字符串和 text 内容块。最后一条须为 user 或对应的工具结果。单次最多 128 条消息，请求体上限 256 KiB，网页实际输入不超过 64000 个 UTF-16 代码单元。
- 调用方应传完整历史。历史和最近一次请求逐条匹配时，只向原网页追加本轮问题。没有匹配会话、代理改变或网页闲置 3 分钟后，使用新的网页会话，将历史作为文本上下文发送。角色按文本提供，无法提供独立的系统权限层级。每个模型同一时间接受一个请求，桌面和外部 API 分开管理上下文。
- 不提供内置搜索等托管工具、附件、独立的结构化输出模式或准确的 token 用量。网页自行决定采样、推理模式和输出长度，无法保证客户端的生成参数生效。
- 服务只绑定 IPv4 回环地址，检查 Host 和 Bearer 密钥，拒绝带 Origin 或 Sec-Fetch-Site 的网页请求。未授权返回 401，来源不符返回 403，模型不存在返回 404，格式错误返回 400，超限返回 413，同一模型占用或网站限额返回 429。网站要求登录或验证时检查 `login` 或 `challenge`，超时检查 `timeout`。不会自动绕过验证或重复发送。
- 桌面端按需加载对话界面和子页，复用现有平台目录、代理、ChildWebviewProxy、原生注入通道和 Markdown 渲染。只在独立模型页观察本次点击产生的回答流，不读取登录令牌。应用提供网页输入、流式解码、会话管理和本机 HTTP 适配。流格式参考 [Token-Free Gateway](https://github.com/andeya/token-free-gateway/tree/769399b720f2826038d91df4cb6b5236735c220c/src/providers)，[MIT 许可证](../apps/ai-ask-desktop/public/licenses/token-free-gateway.txt)随应用分发。

### 网页回复异常

同一模型正在生成时，并发请求会收到 `429 busy`。停止接收后，应用识别到断开就会释放该模型，旧页面迟到的回包不会关闭新会话。中断的回答不会标成完成，也不支持从某个字符继续下载。需要继续原对话时，Responses 客户端可用最近一次已完成且仍在缓存中的 `previous_response_id` 发起新的问题。豆包页面将多行历史拆成段落时，应用先还原段落间的换行，核对内容一致后才发送。

本机 API 的开关只表示本机端口是否在监听。网站登录、验证、限流与网页加载状态仍由各平台决定。请先在当前实例的网页版检查登录状态。原生层确认尚未执行脚本时会再等一次页面加载，发送回执超时后不会自动重发。

统一对话和本机 API 只接收本次请求的回答。豆包同时下发显示文本和朗读文本时，只读取显示文本，保留原文中的重复字和数字。千问国内版按累计快照新增的部分输出，过滤网页操作按钮。网站在 HTTP 200 中返回登录、验证或限流提示时，客户端仍会收到相应的错误。先到网页版完成网站要求的操作，并检查问题是否已发送，再决定是否手动重试。

如果网络流没有提供正文，DeepSeek 和千问可以从当前页面恢复纯文本。页面必须新增一对消息，问题与本次输入完全匹配，并能唯一定位已结束的回答。DeepSeek 还需显示完成工具栏。恢复的文字不保留原始 Markdown，也不算实时输出。已经输出部分正文后发生中断，应用会保留这些片段并报告失败。遇到登录、验证、限流或服务端拒绝时停止，不拼接旧回答。

验收流式输出时，请用较长的问题，记录收到每个非空正文片段的时间和总长度，并检查结束事件。短回答可能只有一个片段，单看 HTTP 200、事件数量或界面打字效果无法证明实时输出。验收多轮对话时，第一轮给出随机代号并要求不要复述，第二轮只问代号。使用 Responses 时，第二轮只传入上一轮的 `previous_response_id`、同一个模型和新问题，核对返回值与首次代号完全相同。

## Windows 验收

运行 `pnpm build` 后，在仓库根目录用 PowerShell 7 执行以下命令。这两项使用独立配置和 WebView2 目录，无需启动安装版或登录网站。第一项检查入口、开关、端口和鉴权，第二项用临时 Markdown 文件检查知识库、桌面钉选和「问 AI」草稿。

```powershell
pwsh -File apps/ai-ask-desktop/e2e/gateway/run.ps1 -Mode Check
pwsh -File apps/ai-ask-desktop/e2e/gateway/run.ps1 -Mode Knowledge
```

### 在正在运行的独立体验版上复测

开启体验版的本机 API，在任务管理器确认该窗口的进程 ID。使用 PowerShell 7.2 或更高版本运行以下命令，按提示输入当前端口和密钥。脚本只访问指定进程监听的 IPv4 回环地址，不启动浏览器，不读取网站凭据。

```powershell
$appId = [int](Read-Host 'Preview process ID')
$port = [int](Read-Host 'Preview API port')
./apps/ai-ask-desktop/e2e/gateway/check-live-api.ps1 -ProcessId $appId -Port $port -Model qianwen
```

每次选择一个模型，可用 `deepseek`、`qianwen` 或 `doubao`。一次完整测试会在网站发送三条真实消息，可能消耗额度并保留对话。脚本先检查未授权请求、两轮 Responses 和缓存回读，再检查 Chat Completions 长文。成功时报告各段到达时间和累计长度。长文至少收到三段非空正文，首尾相隔至少 500 毫秒，并符合首尾校验，才算观察到持续输出。未通过时检查实际响应，模型未按指定格式作答也会导致校验失败。网站要求验证时脚本会停止，请在相同体验版的网页完成验证。验收结束后关闭本机 API。

### 隔离验收宿主

`0.0.1-beta.34` 在 Windows 隔离宿主中复用了独立体验版 3 的 WebView2 登录态。通过本机 Responses API 并发向 DeepSeek 和豆包询问不同树种的四季拍摄建议，分别收到 37、39 段非空正文，首末段相隔 2.212 秒、6.324 秒。两边回读均与流式结果一致，第二轮只通过 `previous_response_id` 关联上下文，均答对各自的树名。以上是单次实测。千问国内版因上轮触发网站验证，本轮未请求。

在[本机 API 面板](knowledge/08-api.png)开启服务后，使用 DeepSeek 实站完成了两次 Responses 函数调用验收。客户端核对函数名和参数，回传随机八位数，再核对流式续答。两次均返回正确数字。首次续答收到 26 个文本增量，首段 3.803 秒，总计 5.365 秒。第二次收到 11 个文本增量，首段 4.311 秒，总计 5.170 秒。

加入[知识库](knowledge-base.md)、主题和扩展接口后，本机 Windows x64 release 程序为 9,790,464 字节，比初版网关增加 156 KiB。以下表格保留初版网关的对照数据。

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

以下实站模式会使用默认安装位置的 AI Ask 已登录的网站会话。需要先运行 `pnpm build`，并保持该应用在运行。验收宿主使用独立应用标识和配置目录，检查 WebView2 进程号，不启动额外浏览器或调试端口。如需完全隔离安装版，请只使用上方的 `Check` 和 `Knowledge`。

```powershell
$qa = './apps/ai-ask-desktop/e2e/gateway/run.ps1'
& $qa -Mode Live
& $qa -Mode Tools
```

`Check` 检查界面、草稿隔离、接口开关、鉴权、列表、端口释放和窗口布局，不向模型发送消息。`Live` 还会向 DeepSeek 发送一个界面问题和两轮 API 测试问题，可能留下网站记录。`Tools` 对 DeepSeek 执行上述两轮 Responses 函数验收。`Knowledge` 仅测试隔离目录和桌面界面。主窗口原生截图位于 `test-results/gateway/shots/<模式>/`。验收宿主仅用于测试，不能作为发布包。三家平台的本地解析与网页输入测试见 `src/lib/__tests__/gateway*.test.ts`。

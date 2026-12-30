#requires -Version 7.2
# 仅在用户主动指定的本机进程上执行。每次向一个网站发两轮问题及一次长文请求，会留下网站记录。
param(
  [Parameter(Mandatory)][ValidateSet('deepseek','qianwen','doubao')][string]$Model,
  [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$ProcessId,
  [ValidateRange(1024,65535)][int]$Port = 17653,
  [SecureString]$Key
)
$ErrorActionPreference = 'Stop'
$listener = @(Get-NetTCPConnection -LocalPort $Port -State Listen)
if ($listener.Count -ne 1 -or $listener[0].LocalAddress -ne '127.0.0.1' -or $listener[0].OwningProcess -ne $ProcessId) {
  throw 'Unexpected local API listener'
}
$handler = [Net.Http.HttpClientHandler]::new()
$handler.UseProxy = $false
$handler.AllowAutoRedirect = $false
$client = [Net.Http.HttpClient]::new($handler)
$client.BaseAddress = [Uri]"http://127.0.0.1:$Port/v1/"
$client.Timeout = [TimeSpan]::FromSeconds(130)

function Invoke-AnswerStream([string]$Path, [hashtable]$Body) {
  $Body.model = $Model
  $Body.stream = $true
  $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Post, $Path)
  $request.Content = [Net.Http.StringContent]::new(($Body | ConvertTo-Json -Depth 9 -Compress), [Text.Encoding]::UTF8, 'application/json')
  $start = Get-Date -Format 'HH:mm:ss'
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $reader = $reply = $null
  $answer = [Text.StringBuilder]::new()
  $arrivals = [Collections.Generic.List[long]]::new()
  $lengths = [Collections.Generic.List[int]]::new()
  $chat = $Path -eq 'chat/completions'
  $done = $stop = $false
  $responseId = ''
  try {
    $reply = $client.SendAsync($request, [Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
    if (!$reply.IsSuccessStatusCode) {
      $code = ($reply.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json).error.code
      if ($code -notmatch '^[a-z_]{1,32}$') { $code = 'unavailable' }
      throw "$Model $Path HTTP $([int]$reply.StatusCode) $code"
    }
    if ($reply.Content.Headers.ContentType.MediaType -ne 'text/event-stream') { throw 'Expected SSE' }
    $reader = [IO.StreamReader]::new($reply.Content.ReadAsStreamAsync().GetAwaiter().GetResult(), [Text.UTF8Encoding]::new($false, $true))
    while ($true) {
      $line = $reader.ReadLineAsync().WaitAsync([TimeSpan]::FromSeconds(128)).GetAwaiter().GetResult()
      if ($null -eq $line) { break }
      if (!$line.StartsWith('data:')) { continue }
      $at = $clock.ElapsedMilliseconds
      $data = $line.Substring(5).Trim()
      if ($done) { throw 'Unexpected data after terminal event' }
      if ($chat -and $data -eq '[DONE]') { $done = $true; continue }
      $event = $data | ConvertFrom-Json -Depth 32
      if ($event.error -or $event.type -eq 'response.failed') { throw 'Stream failed' }
      $delta = ''
      if ($chat) {
        if ($event.model -ne $Model) { throw 'Wrong model' }
        $delta = $event.choices[0].delta.content
        if ($event.choices[0].finish_reason -eq 'stop') { $stop = $true }
      } elseif ($event.type -eq 'response.output_text.delta') {
        $delta = $event.delta
      } elseif ($event.type -eq 'response.completed') {
        $completed = $event.response
        $responseId = $completed.id
        $done = $completed.status -eq 'completed' -and $completed.model -eq $Model
        $stop = $completed.output[0].content[0].text -ceq $answer.ToString()
      }
      if ($delta) {
        $null = $answer.Append($delta)
        $arrivals.Add($at)
        $lengths.Add($answer.Length)
      }
    }
    if (!$done -or !$stop -or !$arrivals.Count) { throw 'Incomplete response' }
    if ($answer.ToString() -match '\[\[inline_action_|\[\(doc_common_card_|<think>|<tool_call>') { throw 'Control markup detected' }
    $clock.Stop()
    if (!$chat) {
      if ($responseId -notmatch '^resp_[a-zA-Z0-9_-]+$') { throw 'Invalid response ID' }
      $cached = $client.GetStringAsync("responses/$responseId").GetAwaiter().GetResult() | ConvertFrom-Json -Depth 32
      if ($cached.status -ne 'completed' -or $cached.output[0].content[0].text -cne $answer.ToString() -or $cached.previous_response_id -cne $Body.previous_response_id) {
        throw 'Stored response or parent does not match'
      }
    }
    # 只输出收包时间与长度，不打印密钥、正文和会话 ID。
    return @{
      id = $responseId
      text = $answer.ToString()
      metrics = [ordered]@{
        model = $Model; route = $Path; start = $start; status = [int]$reply.StatusCode
        stop = $stop; terminal = $done; eof = $true; type = $reply.Content.Headers.ContentType.MediaType
        ok = $true; control = $false; chunks = $arrivals.Count; chars = $answer.Length; totalMs = $clock.ElapsedMilliseconds
        firstMs = $arrivals[0]; lastMs = $arrivals[-1]; elapsed = $arrivals.ToArray(); lengths = $lengths.ToArray()
      }
    }
  } finally {
    if ($reader) { $reader.Dispose() }
    if ($reply) { $reply.Dispose() }
    $request.Dispose()
  }
}

try {
  $probe = $client.GetAsync('models').GetAwaiter().GetResult()
  try {
    if ([int]$probe.StatusCode -ne 401) { throw 'Expected unauthorized response' }
  } finally { $probe.Dispose() }
  if (!$Key) { $Key = Read-Host 'Local API key' -AsSecureString }
  $secret = [Net.NetworkCredential]::new('', $Key).Password
  $client.DefaultRequestHeaders.Authorization = [Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer', $secret)
  $secret = $null
  $models = $client.GetStringAsync('models').GetAwaiter().GetResult() | ConvertFrom-Json
  if ($Model -notin $models.data.id) { throw 'Model unavailable' }

  # 同时验证相邻相同数字、首轮隐藏代号、第二轮只按 ID 追问。
  $marker = '77' + (Get-Random -Minimum 100000 -Maximum 1000000)
  $first = Invoke-AnswerStream 'responses' @{
    store = $true
    input = "本轮标记为 $marker，记住它但不要在回答里写出。请用三句话介绍如何按季节整理摄影笔记。"
  }
  if ($first.text.Contains($marker)) { throw 'The first answer revealed the marker' }
  $first.metrics.firstHidden = $true
  $first.metrics.retrieved = $true
  [pscustomobject]$first.metrics
  $next = Invoke-AnswerStream 'responses' @{
    previous_response_id = $first.id; store = $true
    input = '我上一条消息中的八位标记是什么？只输出这八个数字。'
  }
  if ($next.text.Trim() -cne $marker) { throw 'Follow-up marker mismatch' }
  $next.metrics.recalled = $true
  $next.metrics.linked = $true
  [pscustomobject]$next.metrics

  # 长文首尾均设置校验点，避免误把短句、结束标志或单次桥接拆包当作持续输出。
  $number = [string](Get-Random -Minimum 10000000 -Maximum 100000000)
  $prompt = "请先原样写出 $number 这八个数字独占一行，然后写一篇面向初学者的摄影笔记，共十二条，依次编号第1条到第12条，每条至少六十个汉字，从光线、构图、对焦等角度举具体例子。直接给出正文，不要问候，不用表格，最后一行另写「完毕」。"
  $long = Invoke-AnswerStream 'chat/completions' @{ messages = @(@{ role = 'user'; content = $prompt }) }
  $metrics = $long.metrics
  $metrics.echo = $long.text.TrimStart().StartsWith($number)
  $metrics.completeText = $long.text.TrimEnd().EndsWith('完毕')
  $metrics.spanMs = $metrics.lastMs - $metrics.firstMs
  $metrics.streamed = $metrics.chunks -ge 3 -and $metrics.spanMs -ge 500
  [pscustomobject]$metrics
  if (!$metrics.echo -or !$metrics.completeText -or !$metrics.streamed) { throw 'Long-form streaming not confirmed' }
} finally {
  $client.Dispose()
}

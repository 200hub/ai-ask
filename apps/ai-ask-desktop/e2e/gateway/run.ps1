param([ValidateSet('Check','Live','Chat','Build','Knowledge','Tools')][string]$Mode='Check')
$ErrorActionPreference='Stop'
$desktop=(Resolve-Path "$PSScriptRoot/../..").Path
$repo=(Resolve-Path "$desktop/../..").Path
$src="$desktop/src-tauri"
$work="$repo/test-results/gateway"
$offline=$Mode -in 'Check','Knowledge'
$dest="$work/qa/apps/ai-ask-desktop"
$out="$dest/src-tauri"
$null=New-Item -ItemType Directory -Force -Path $out,"$work/shots","$work/isolated","$dest/src/lib/gateway","$dest/src/lib/utils"
Copy-Item "$repo/package.json" "$work/qa" -Force
foreach ($file in 'src','tests','icons','capabilities','Cargo.toml','Cargo.lock','build.rs','tauri.conf.json') {
  Copy-Item "$src/$file" -Destination $out -Recurse -Force
}
Copy-Item "$desktop/src/lib/gateway/watch.js" "$dest/src/lib/gateway" -Force
Copy-Item "$desktop/src/lib/utils/context-menu.js" "$dest/src/lib/utils" -Force
Copy-Item "$desktop/dist" -Destination $dest -Recurse -Force
# 网站登录态仍由现有 WebView2 持有，应用云账号使用完全独立的凭据服务名。
(Get-Content "$src/src/cloud_credentials.rs" -Raw).Replace('com.200hub.aiask.hai-session','com.200hub.aiask.e2e.gateway.session') | Set-Content "$out/src/cloud_credentials.rs" -Encoding utf8
Copy-Item "$PSScriptRoot/acceptance.rs" "$out/src/" -Force
$code=(Get-Content "$out/src/lib.rs" -Raw).Replace('mod gateway;', "mod gateway;" + [Environment]::NewLine + 'mod acceptance;')
$code=$code.Replace('gateway::gateway_start,','acceptance::gateway_acceptance, gateway::gateway_start,')
$code=$code.Replace('update::init(&handle)?;', 'let _ = &handle;').Replace('shortcuts::initialize(&handle);','')
$code=$code.Replace('global_selection::start_global_selection_monitor(app.handle().clone());','')
# 密钥仅留在测试进程内，供 Rust 侧独立 HTTP 客户端发起验收。
(Get-Content "$src/src/gateway.rs" -Raw).Replace('Ok(Endpoint { key, port })','*crate::acceptance::TEST_KEY.lock().unwrap() = Some(key.clone()); Ok(Endpoint { key, port })') | Set-Content "$out/src/gateway.rs" -Encoding utf8
$code | Set-Content "$out/src/lib.rs" -Encoding utf8
Copy-Item "$PSScriptRoot/driver.js" "$dest/dist/gateway-test.js" -Force
(Get-Content "$desktop/dist/index.html" -Raw).Replace('</body>','<script type="module" src="./gateway-test.js"></script></body>') | Set-Content "$dest/dist/index.html" -Encoding utf8
$config=Get-Content "$src/tauri.conf.json" -Raw | ConvertFrom-Json -AsHashtable
$config.identifier='com.200hub.aiask.e2e.gateway'
$config.productName='AI Ask Gateway QA'
# 每次用无统一对话配置的独立目录启动，防止历史开关、预加载或开机启动设置干扰验收。
$profile=(New-Item -ItemType Directory -Path "$work/isolated/$Mode-$([guid]::NewGuid())").FullName
$config.app.appDirectoriesOverride=$profile
@{app_config=@{preloadDefaultPlatforms=$false;selectionToolbarEnabled=$false;autoUpdateEnabled=$false}} |
  ConvertTo-Json | Set-Content -LiteralPath "$profile/config.json" -Encoding utf8
$config.app.windows[0].title='AI Ask Gateway QA'
$config.app.windows[0].visible=$false
$config.app.windows[0].devtools=$false
$config | ConvertTo-Json -Depth 20 | Set-Content "$out/tauri.conf.json" -Encoding utf8
$vars='TAURI_CONFIG','CARGO_TARGET_DIR','CARGO_PROFILE_DEV_OPT_LEVEL','CARGO_PROFILE_DEV_DEBUG','CARGO_PROFILE_DEV_BUILD_OVERRIDE_OPT_LEVEL','WEBVIEW2_USER_DATA_FOLDER','GATEWAY_QA_DIR','GATEWAY_QA_PID','GATEWAY_QA_MODE'
$before=@{}
foreach($key in $vars){$before[$key]=[Environment]::GetEnvironmentVariable($key)}
try {
  $env:TAURI_CONFIG=$null
  if (!$env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR="$repo/test-results/webview-models/target" }
  $env:CARGO_PROFILE_DEV_OPT_LEVEL='0'
  $env:CARGO_PROFILE_DEV_DEBUG='0'
  $env:CARGO_PROFILE_DEV_BUILD_OVERRIDE_OPT_LEVEL='0'
  cargo build --locked --quiet --features tauri/custom-protocol --manifest-path "$out/Cargo.toml" -j 6
  if ($LASTEXITCODE){throw 'Test host compilation failed'}
  if ($Mode -eq 'Build'){return}
  if ($env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS -or $env:WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER){throw 'Unexpected WebView2 debug settings'}
  if ($offline) {
    $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $profile 'WebView'
    $env:GATEWAY_QA_PID=$null
  } else {
    $app=Get-Process -Name ai-ask | Where-Object Path -EQ (Join-Path $env:LOCALAPPDATA 'AI Ask/ai-ask.exe')
    if (!$app){throw 'Start the normal installed application first'}
    $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $env:LOCALAPPDATA 'com.200hub.aiask'
    $runtime=@(Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe' AND ParentProcessId=$($app.Id)" | Where-Object {$_.CommandLine.Contains("$env:WEBVIEW2_USER_DATA_FOLDER\EBWebView") -and $_.CommandLine -notmatch 'remote-debugging'})
    if ($runtime.Count -ne 1) {throw 'No unambiguous existing runtime'}
    $env:GATEWAY_QA_PID=$runtime[0].ProcessId
  }
  $env:GATEWAY_QA_DIR=(New-Item -ItemType Directory -Path "$work/shots/$Mode" -Force).FullName
  $env:GATEWAY_QA_MODE=$Mode
  # Windows 会锁定运行中的文件。验收独立副本，保留 Cargo 输出供单测重新链接。
  $hostExe=Join-Path $work 'AI-Ask-Gateway-QA.exe'
  Copy-Item -LiteralPath "$env:CARGO_TARGET_DIR/debug/ai-ask.exe" -Destination $hostExe -Force
  & $hostExe
  if ($LASTEXITCODE){throw 'Gateway checks failed'}
} finally {
  foreach($key in $vars){[Environment]::SetEnvironmentVariable($key,$before[$key])}
}

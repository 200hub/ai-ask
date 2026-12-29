param(
  [ValidateSet('Inspect','Live','Fixture','Build')][string]$Mode = 'Inspect',
  [ValidateSet('deepseek','qianwen','doubao')][string[]]$Sites = @('deepseek','qianwen','doubao')
)
$ErrorActionPreference = 'Stop'
$Sites = @($Sites | Select-Object -Unique)
if (!$Sites.Count) { throw 'Specify at least one site.' }
$desktop = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$repo = (Resolve-Path (Join-Path $desktop '../..')).Path
$native = Join-Path $desktop 'src-tauri'
$work = Join-Path $repo 'test-results/webview-models'
$target = Join-Path $work 'apps/ai-ask-desktop/src-tauri'
$assets = Join-Path $work 'apps/ai-ask-desktop/dist'
$null = New-Item -ItemType Directory -Force -Path $target,$assets,"$target/src/webview","$work/isolated"
Copy-Item -LiteralPath "$repo/package.json" -Destination $work -Force
'fn main() { tauri_build::build() }' | Set-Content "$target/build.rs" -Encoding utf8
foreach ($file in 'Cargo.lock','Cargo.toml','src/main.rs','src/proxy.rs','src/utils.rs','src/webview/initial_load.rs') {
  Copy-Item -LiteralPath "$native/$file" -Destination "$target/$file" -Force
}
if (!(Test-Path "$target/icons")) { Copy-Item -LiteralPath "$native/icons" -Destination $target -Recurse }
Copy-Item -LiteralPath "$PSScriptRoot/host.rs" -Destination "$target/src/lib.rs" -Force
# 禁止原型将新窗口转交系统浏览器。其余部分使用当前检出的桌面代码。
$code = Get-Content -LiteralPath "$native/src/webview.rs" -Raw
$popup = 'open_new_window_in_browser(&webview_id_new_window, &url);'
if (!$code.Contains($popup)) { throw 'Check external window policy in webview.rs' }
Copy-Item -LiteralPath "$PSScriptRoot/watch.js" -Destination "$target/src/watch.js" -Force
$null = New-Item -ItemType Directory -Force -Path "$target/../src/lib/gateway"
Copy-Item -LiteralPath "$desktop/src/lib/gateway/watch.js" -Destination "$target/../src/lib/gateway/" -Force
$hook = 'if should_use_desktop_user_agent(&payload.id, &payload.url) {'
if (!$code.Contains($hook)) { throw 'Check WebView initialization in webview.rs' }
$code = $code.Replace($hook, 'builder = builder.initialization_script(include_str!("watch.js"));' + [Environment]::NewLine + $hook)
$code.Replace($popup,'let _ = (&webview_id_new_window, &url);') | Set-Content "$target/src/webview.rs" -Encoding utf8
$config = @{
  productName = 'AI Ask WebView Trial'
  version = '../../../package.json'
  identifier = 'com.200hub.aiask.e2e.webmodels'
  build = @{ frontendDist = '../dist' }
  app = @{
    appDirectoriesOverride = "$work/isolated"
    windows = @(@{label='main';visible=$false;devtools=$false; title='AI Ask WebView Trial'})
  }
}
$config | ConvertTo-Json -Depth 10 | Set-Content "$target/tauri.conf.json" -Encoding utf8
$buildEnv = @('TAURI_CONFIG','CARGO_PROFILE_DEV_OPT_LEVEL','CARGO_PROFILE_DEV_DEBUG','CARGO_PROFILE_DEV_BUILD_OVERRIDE_OPT_LEVEL','CARGO_TARGET_DIR','WEBVIEW2_USER_DATA_FOLDER')
$previous = @{}
foreach ($key in $buildEnv) { $previous[$key] = [Environment]::GetEnvironmentVariable($key) }
try {
  $env:TAURI_CONFIG=$null
  $env:CARGO_PROFILE_DEV_OPT_LEVEL='0'
  $env:CARGO_PROFILE_DEV_DEBUG='0'
  $env:CARGO_PROFILE_DEV_BUILD_OVERRIDE_OPT_LEVEL='0'
  $env:CARGO_TARGET_DIR=Join-Path $work 'target'
  $profile = Join-Path $env:LOCALAPPDATA 'com.200hub.aiask/EBWebView'
  $expectedPid=0
  if ($Mode -ne 'Build') {
    $installed = Get-Process -Name ai-ask -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq (Join-Path $env:LOCALAPPDATA 'AI Ask/ai-ask.exe') }
    if (!$installed -or !$installed.Id -or $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS -or $env:WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER) { throw 'Start the ordinary, non-debug AI Ask application first.' }
    $runtime = @(Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe' AND ParentProcessId=$($installed.Id)" | Where-Object { $_.CommandLine.Contains($profile) -and $_.CommandLine -notmatch 'remote-debugging' })
    if ($runtime.Count -ne 1) { throw 'No unambiguous existing AI Ask WebView2 runtime.' }
    $expectedPid=$runtime[0].ProcessId
  }
  node "$PSScriptRoot/build.mjs" $assets $Mode $expectedPid ($Sites -join ',')
  if ($LASTEXITCODE) { throw 'Web client build failed' }
  cargo build --quiet --locked --features tauri/custom-protocol --manifest-path "$target/Cargo.toml" -j 7
  if ($LASTEXITCODE) { throw 'Isolated host build failed' }
  if ($Mode -eq 'Build') { return }
  if (!(Get-Process -Id $expectedPid -ErrorAction SilentlyContinue)) { throw 'The shared runtime closed.' }
  # WebView2 会自动追加 EBWebView，传入宿主的数据目录。
  $env:WEBVIEW2_USER_DATA_FOLDER = Split-Path -Parent $profile
  & "$work/target/debug/ai-ask.exe"
  if ($LASTEXITCODE) { throw 'One or more checks failed. See the per-site results above.' }
} finally {
  foreach ($key in $buildEnv) { [Environment]::SetEnvironmentVariable($key, $previous[$key]) }
}

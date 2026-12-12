# 仅供管理员在可信电脑交互运行。先核实账号归属，不在命令行、环境变量或客户端中保存密钥。
$ErrorActionPreference = 'Stop'
$email = (Read-Host 'Verified account email').Trim()
if ($email -notmatch '^[^@\s]+@[^@\s]+$') { throw 'Enter a single email address.' }

# 固定生产项目，不允许从工作区配置或命令行改写接收密钥的站点。
$endpoint = 'https://jgmstgqtnfrzlranycvc.supabase.co/auth/v1/admin/generate_link'
$secret = Read-Host 'Supabase secret key (sb_secret_...)' -AsSecureString
try {
    $key = [System.Net.NetworkCredential]::new('', $secret).Password.Trim()
    if ($key -notmatch '^sb_secret_[\w-]+$') { throw 'Expected a Supabase secret key.' }
    $body = @{ type = 'recovery'; email = $email } | ConvertTo-Json -Compress
    try {
        $result = Invoke-RestMethod -Method Post -Uri $endpoint -Headers @{ apikey = $key } `
            -ContentType 'application/json; charset=utf-8' -Body $body -MaximumRedirection 0 -TimeoutSec 20
    }
    catch {
        throw 'Could not generate the link. Check the account, project key and network.'
    }
    if ($result.email -ne $email -or $result.verification_type -ne 'recovery' -or !$result.hashed_token) {
        throw 'Unexpected recovery response. No link was displayed.'
    }
    Write-Host 'Private one-time link. Send only to the verified account owner:'
    Write-Host ('https://200hub.github.io/ai-ask/reset-password/#type=recovery&token_hash=' +
        [Uri]::EscapeDataString($result.hashed_token))
}
finally {
    $secret.Dispose()
    $key = $result = $null
}

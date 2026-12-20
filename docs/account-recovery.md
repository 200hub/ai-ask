# 注册确认和密码重置

Android 和 Windows 发布版共用 Supabase Auth。注册后从邮件打开链接，点击「确认邮箱」，再回应用登录。忘记密码时输入邮箱并点击「忘记密码」，收到邮件后在浏览器设置新密码。重置申请的成功提示不表示该邮箱一定有账号。

用已确认的邮箱重复注册时，应用提示「该邮箱已注册，请直接登录或找回密码。」并返回登录表单，保留邮箱、清空密码。请使用原密码登录或点击「忘记密码」，无需等待新的注册确认邮件。

## 上线配置

1. 在 [Resend](https://resend.com/domains) 验证发信域名，创建仅允许该域名发信的 API Key。关闭链接追踪，避免重写一次性链接。
2. 确认 GitHub Actions 的 Publish password recovery page 已发布 [验证页面](https://200hub.github.io/ai-ask/reset-password/)。注册和重置共用这个地址。如果更换站点，同步修改函数中的固定网址与测试。
3. 使用已登录的 Supabase CLI，在仓库根目录运行以下命令。函数由 Auth Hook 签名鉴权，平台 JWT 校验在 supabase/config.toml 中单独关闭。

   ```powershell
   Set-Location packages/ai-ask-serv
   supabase functions deploy send-email --project-ref jgmstgqtnfrzlranycvc
   ```

4. 在 Supabase 控制台 Authentication → Hooks 中创建 [Send Email Hook](https://supabase.com/docs/guides/auth/auth-hooks/send-email-hook)，选择 HTTPS，地址填写 `https://jgmstgqtnfrzlranycvc.supabase.co/functions/v1/send-email`，生成签名密钥。
5. 在 Edge Functions → Secrets 中配置下表三项。启用 Hook，在 Authentication → Sign In / Providers 中启用 Email、允许注册并打开 **Confirm email**。无需 SMTP。仅部署代码或推送 Git 不会修改该设置。

| Secret | 内容 |
| --- | --- |
| SEND_EMAIL_HOOK_SECRET | Hook 生成的完整密钥，包含 `v1,whsec_` 前缀 |
| RESEND_API_KEY | Resend 发信密钥 |
| RESEND_FROM | 已验证域名下的发件人，例如 `AI Ask <account@example.com>` |

密钥只存于服务端。函数仅处理 signup、recovery，其他类型会被拒绝。启用其他邮件登录或邀请功能前，请补齐对应处理。两端在注册前检查 Auth 是否要求确认，若仍自动确认则停止注册。该检查只约束新版客户端，服务端必须打开 Confirm email 才能对所有客户端强制验证。

## 验收

使用自有测试邮箱注册，确认未验证时无法登录。只打开邮件链接不应消耗凭据，点击确认后应能在两端登录。再申请重置，设置新密码，验证旧密码和已用链接失效、新密码可用。失败时检查 Supabase Auth 和 Resend 投递状态，勿记录邮件链接、密码或令牌。

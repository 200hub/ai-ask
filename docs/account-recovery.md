# AI Ask 同步账号找回

官方服务注册时不要求验证邮箱。Supabase 自动确认的邮箱只能作为账号标识，不能单独证明申请人是原用户。

## 用户操作

从注册邮箱发信至 [i@sunisle.org](mailto:i@sunisle.org)，说明要重置 AI Ask 同步账号密码。请勿发送密码、验证码、重置链接或便签内容。收到管理员的私信后，核对链接域名为 `200hub.github.io`，路径为 `/ai-ask/reset-password/`，设置新密码并回到应用登录。

## 管理员操作

1. 在 [Authentication → Users](https://supabase.com/dashboard/project/jgmstgqtnfrzlranycvc/auth/users) 查找注册邮箱。核实申请人对原账号的控制权，例如使用既有可信联系渠道或仍登录的设备核对。不要仅凭来信地址或对方报出的邮箱重置。无法核实时暂停处理。不要删除或重建用户，否则新账号无法访问原账号的数据。
2. 在 [Project Settings → API Keys](https://supabase.com/dashboard/project/jgmstgqtnfrzlranycvc/settings/api-keys) 找到该项目的 **Secret key**，以 `sb_secret_` 开头。仅在可信管理员电脑上使用。不要放入客户端、仓库、工单或聊天。
3. 在项目根目录打开 PowerShell，运行下方命令。按提示输入核实过的注册邮箱，再输入项目 Secret key。密钥输入时不会显示。请关闭终端录屏、日志或转录。

   ```powershell
   .\scripts\New-RecoveryLink.ps1
   ```

4. 脚本调用 [Supabase Auth Admin](https://supabase.com/docs/reference/javascript/auth-admin-generatelink) 生成一次性恢复链接，不会自动发信。把终端显示的完整链接（包括 `#` 后的部分）私下发送到已核实的原注册邮箱。链接等同临时登录凭据，不要公开、转发给其他人或写入日志。处理后关闭终端并清理剪贴板。
5. 用户自行设置新密码。链接过期时请重新核实后再生成。管理员无须知道用户密码。控制台的 **Send password recovery** 仍依赖[邮件投递](https://supabase.com/docs/guides/auth/auth-smtp)，普通用户无法依赖内置邮件服务收信。

脚本仅用于 AI Ask 官方生产项目，不随桌面或 Android 安装包分发。自建服务应使用自己的项目、管理员和恢复页面。

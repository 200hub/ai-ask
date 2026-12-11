import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.hai.aiask.android',
  appName: 'AI Ask',
  webDir: 'dist',
  // 调试桥也不能把认证请求、同步正文或安全存储参数写进 logcat。
  loggingBehavior: 'none',
  plugins: {
    // 使用原生 HTTPS 请求访问已配置的 Hai 服务，复用 typed client 的认证协议。
    CapacitorHttp: { enabled: true },
    SystemBars: { initialViewportFitValueHint: 'cover' },
  },
}

export default config

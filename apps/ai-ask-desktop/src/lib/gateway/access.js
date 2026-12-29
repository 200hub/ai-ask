// 在平台网页中独立执行。登录跳转可能先于表单渲染，也可能让原会话脚本失效。
export function pageAccess() {
  const visible = selector => Array.from(document.querySelectorAll(selector))
    .some(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
  if (visible('iframe[src*="captcha"],[id*="captcha" i],[class*="captcha" i]'))
    return 'challenge'
  if (/^\/(?:sign[_-]?in|login)(?:\/|$)/i.test(location.pathname)
    || visible('input[type="tel"],[role="dialog"] input[autocomplete="one-time-code"],iframe[src*="/login"]')) {
    return 'login'
  }
  return ''
}

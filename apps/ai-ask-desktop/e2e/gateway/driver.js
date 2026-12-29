// 仅在隔离验收宿主中运行，不将测试入口编译进发布版。
const invoke = (action, args = null) => window.__TAURI_INTERNALS__.invoke('gateway_acceptance', { action, args })
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const find = selector => document.querySelector(selector)
async function capture(name) {
  await delay(450)
  await invoke('screenshot', name)
}
async function until(fn, reason, max = 15000) {
  const start = Date.now()
  while (!fn()) {
    if (Date.now() - start > max)
      throw new Error(reason)
    await delay(120)
  }
}

function fill(selector, value) {
  const node = find(selector)
  node.value = value
  node.dispatchEvent(new Event('input', { bubbles: true }))
}

async function check() {
  const mode = await invoke('start')
  await until(() => find('.sidebar .platform-list button'), 'sidebar')
  await delay(1500)
  find('.sidebar .platform-list button').click()
  await until(() => find('.gateway .model'), 'gateway')
  await capture('01-chat')
  find('.gateway .hints button').click()
  await delay(150)
  const draft = find('.gateway textarea').value
  find('.gateway .models button:nth-child(2)').click()
  await delay(150)
  if (!draft || find('.gateway textarea').value)
    throw new Error('mixed-draft')
  find('.gateway .models button:first-child').click()
  await delay(150)
  if (find('.gateway textarea').value !== draft)
    throw new Error('lost-draft')
  fill('.gateway textarea', '')
  find('.gateway .api').click()
  await until(() => find('.gateway .toggle'), 'panel')
  await capture('05-api-off')
  const port = 21000 + Math.floor(Math.random() * 8000)
  fill('.gateway input', String(port))
  await delay(120)
  find('.gateway .toggle').click()
  await until(() => find('.gateway .toggle[aria-checked="true"]'), 'api-start')
  await capture('02-api')
  if (mode === 'Chat' || mode === 'Live') {
    const started = Date.now()
    fill('.gateway textarea', '简要介绍春夏秋冬四个季节。请按季节分成四条，每条用一句话介绍一种代表性的花，突出花名，不要写开场白。')
    await delay(150)
    find('.gateway .send').click()
    await until(() => find('.gateway .partial, .gateway .markdown-content, .gateway .failure'), 'chat-timeout', 120000)
    const first = Date.now() - started
    await until(() => find('.gateway .markdown-content,.gateway .failure'), 'chat-end', 120000)
    const text = find('.gateway .markdown-content')?.textContent || ''
    const valid = ['春', '夏', '秋', '冬'].every(season => text.includes(season))
    await invoke('record', { first, total: Date.now() - started, valid, length: text.length, punctuation: /[。！]$/.test(text.trim()), failure: Boolean(find('.gateway .failure')) })
    await capture('03-reply')
    if (!valid)
      throw new Error('chat')
  }
  await invoke('http', { port, live: mode === 'Live' })
  await invoke('resize')
  document.documentElement.classList.add('dark')
  await capture('04-small-dark')
  if (find('.gateway').scrollWidth > find('.gateway').clientWidth + 1)
    throw new Error('overflow')
  find('.gateway .toggle').click()
  await until(() => find('.gateway .toggle[aria-checked="false"]'), 'api-stop')
  await invoke('closed', { port })
  find('.gateway .tools button').click()
  await until(() => find('.gateway .empty'), 'reset')
  return true
}

check().catch(async (err) => {
  const code = String(err?.message || err)
  await invoke('record', { error: /^[\w-]{1,35}$/.test(code) ? code : 'unknown' })
  await capture('error').catch(() => {})
  return false
}).then(ok => invoke('finish', ok))

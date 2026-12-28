import { mount } from 'svelte'
import { passwordRecovery as en } from '../messages/en-US.json'
import { passwordRecovery as ja } from '../messages/ja-JP.json'
import { passwordRecovery as ko } from '../messages/ko-KR.json'
import { passwordRecovery as zh } from '../messages/zh-CN.json'
import { readRecoveryLink, readSignupLink } from './recovery'
import Recovery from './Recovery.svelte'
import './style.css'

const system = window.matchMedia('(prefers-color-scheme: dark)')
document.documentElement.classList.toggle('dark', system.matches)
system.addEventListener('change', event => document.documentElement.classList.toggle('dark', event.matches))
const url = new URL(window.location.href)
const link = readRecoveryLink(url)
const signup = readSignupLink(url)
const invalid = !link && Boolean(url.hash || url.search)
history.replaceState(null, '', window.location.pathname)
// 邮箱在已有标签页打开另一封恢复邮件时，使用新链接重新建立独立会话。
window.addEventListener('hashchange', () => {
  if (location.hash)
    location.reload()
})
const messages: Record<string, typeof zh> = { en, ja, ko, zh }
const language = navigator.languages.map(value => value.split('-')[0]).find(value => Object.hasOwn(messages, value)) ?? 'zh'
const labels = messages[language]
document.documentElement.lang = language
document.title = signup ? labels.confirmEmail : labels.title
mount(Recovery, { target: document.getElementById('recovery')!, props: { signup, link, invalid, labels } })

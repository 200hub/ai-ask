/**
 * 在已激活的主窗口复制划词文本，保留系统拒绝写入时的原始错误。
 * @example await copyTextToClipboard('Hello')
 */
export async function copyTextToClipboard(text: string): Promise<void> {
  if (!text)
    return
  const clipboard = globalThis.navigator?.clipboard
  if (!clipboard?.writeText)
    throw new Error('Clipboard API unavailable')
  await clipboard.writeText(text)
}

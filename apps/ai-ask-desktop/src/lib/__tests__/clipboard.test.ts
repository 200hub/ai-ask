import { copyTextToClipboard } from '$lib/utils/clipboard'
import { afterEach, describe, expect, it, vi } from 'vitest'

describe('copyTextToClipboard', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    document.body.replaceChildren()
  })

  it('copies nonempty text through the Clipboard API exactly once', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await copyTextToClipboard('')
    await copyTextToClipboard('Hello')
    expect(writeText).toHaveBeenCalledOnce()
    expect(writeText).toHaveBeenCalledWith('Hello')
  })

  it('propagates permission failures without disturbing focus or selection', async () => {
    const denied = new Error('denied')
    const writeText = vi.fn().mockRejectedValue(denied)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const input = document.createElement('input')
    document.body.append(input)
    input.focus()
    await expect(copyTextToClipboard('Text')).rejects.toBe(denied)
    expect(document.activeElement).toBe(input)
    expect(document.querySelector('textarea')).toBeNull()
    expect(writeText).toHaveBeenCalledOnce()
  })

  it('reports an unavailable clipboard without creating a hidden editor', async () => {
    vi.stubGlobal('navigator', {})
    await expect(copyTextToClipboard('Text')).rejects.toThrow('Clipboard API unavailable')
    expect(document.body.childElementCount).toBe(0)
  })
})

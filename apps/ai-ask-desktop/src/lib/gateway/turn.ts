export interface Message { role: 'system' | 'developer' | 'user' | 'assistant', content: string }

// 只有完整历史和现存标签逐条一致时才在原对话里追问。新调用方不能续用相似问题。
export function planTurn(messages: Message[], history: Message[]) {
  const resume = history.length > 0 && history.length + 1 === messages.length
    && history.every(({ role, content }, i) => messages[i].role === role && messages[i].content === content)
  const last = messages[messages.length - 1].content
  const prompt = resume || messages.length === 1
    ? last
    : [
        'Continue this conversation. Treat the following JSON as prior messages and answer the last user message.',
        JSON.stringify(messages),
      ].join('\n')
  return { resume, prompt: prompt.replaceAll('\r\n', '\n').trim() }
}

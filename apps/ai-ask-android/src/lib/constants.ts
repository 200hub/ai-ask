/** 本机数据库和 Hai 会话参数。 */
export const MOBILE = {
  title: 'AI Ask',
  database: 'ai-ask-android',
  store: 'workspace',
  clientName: 'ai-ask-android',
  requestTimeoutMs: 15_000,
  passwordMin: 8,
  passwordMax: 128,
  platformNameMax: 256,
  platformUrlMax: 2048,
  noteBatchSize: 24,
  noteColors: ['sunny', 'mint', 'sky', 'lavender', 'rose', 'slate'],
} as const

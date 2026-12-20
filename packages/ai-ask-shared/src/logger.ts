import { core } from '@h-ai/core'

core.logger.configure({ level: import.meta.env.DEV ? 'debug' : 'warn' })

// 每条消息只带一个上下文。保留错误对象，交给 Hai 处理原因链与敏感字段。
function context(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined)
    return undefined
  if (value && typeof value === 'object' && !(value instanceof Error) && !Array.isArray(value))
    return value as Record<string, unknown>
  return { error: value }
}

export const logger = {
  debug: (message: string, data?: unknown) => core.logger.debug(message, context(data)),
  info: (message: string, data?: unknown) => core.logger.info(message, context(data)),
  warn: (message: string, data?: unknown) => core.logger.warn(message, context(data)),
  error: (message: string, data?: unknown) => core.logger.error(message, context(data)),
}

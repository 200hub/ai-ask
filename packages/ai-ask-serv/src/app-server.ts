import type { CoreConfig } from '@h-ai/core'
import type { ServConfig } from '@h-ai/serv'
import { cache } from '@h-ai/cache'
import { core } from '@h-ai/core'
import { iam } from '@h-ai/iam'
import { serv } from '@h-ai/serv'
import { syncContract } from 'ai-ask-contract'
import { PASSWORD_RESET, passwordResetPage } from './server/password-reset.js'
import { createNotesProcedures } from './server/procedures/notes-procedures.js'
import { createPlatformConfigProcedures } from './server/procedures/platform-config-procedures.js'

export function createServerApp() {
  const config = core.config.getOrThrow<ServConfig>('serv')
  const coreConfig = core.config.getOrThrow<CoreConfig>('core')
  const { rateLimit, ...http } = config.http
  const cors = config.cors
  const security = serv.createRuntimeSecurityPolicy({
    environment: coreConfig.env,
    corsOrigin: cors !== false && cors.origin,
    nativeOrigins: cors === false ? undefined : cors.nativeOrigins,
  })
  if (config.transport !== false)
    throw new Error('Application transport encryption is not enabled in the desktop client')

  return serv.createApp({
    contract: syncContract,
    procedures: { iam: serv.createIamProcedures({ iam }), notes: createNotesProcedures(), platforms: createPlatformConfigProcedures() },
    auth: { iam },
    http: {
      ...http,
      rateLimit: rateLimit && {
        ...rateLimit,
        store: core.access.createCacheRateLimitStore(cache, {
          namespace: 'ai-ask:serv',
          allowMemory: coreConfig.env !== 'production',
        }),
      },
      docs: security.exposeApiDocs ? http.docs : false,
      openapi: security.exposeApiDocs ? http.openapi : false,
    },
    cors: cors !== false && { ...cors, origin: security.allowOrigin },
    middlewares: [{ path: PASSWORD_RESET.PATH, middleware: passwordResetPage }],
  })
}

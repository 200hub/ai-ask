import type { ServContext } from '@h-ai/serv'
import { serv } from '@h-ai/serv'
import { platformConfigContract } from 'ai-ask-contract'
import { syncPlatformConfigs } from '../platform-config-service.js'

export function createPlatformConfigProcedures() {
  return serv.implement(platformConfigContract).context<ServContext>().route('sync').auth().handle(({ input, context }) => syncPlatformConfigs(context.session.userId, input.changes)).route('reconcile').auth().handle(({ input, context }) => syncPlatformConfigs(context.session.userId, input.changes)).build()
}

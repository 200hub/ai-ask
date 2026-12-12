import { apiContract } from '@h-ai/api-contract'
import { z } from 'zod'

const platformPreferences = {
  enabled: z.boolean(),
  sortOrder: z.number().int().nonnegative(),
  preload: z.boolean(),
}

const credentialParameter = /^(?:api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|token|password|client[-_]?secret|authorization)$/i

export const platformConfigUrlSchema = z.string().max(2048).refine((value) => {
  try {
    const url = new URL(value)
    const fragmentParams = new URLSearchParams(url.hash.slice(url.hash.indexOf('?') + 1).replace(/^#/, ''))
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
      && ![...url.searchParams.keys(), ...fragmentParams.keys()].some(key => credentialParameter.test(key))
  }
  catch {
    return false
  }
})

export const platformConfigSettingsSchema = z.discriminatedUnion('isCustom', [
  z.object({ isCustom: z.literal(false), ...platformPreferences }),
  z.object({
    isCustom: z.literal(true),
    ...platformPreferences,
    name: z.string().min(1).max(256),
    url: platformConfigUrlSchema,
    icon: platformConfigUrlSchema.optional(),
    userAgent: z.string().max(1024).optional(),
    selectionToolbarAvailable: z.boolean().optional(),
  }),
])

export const platformConfigRowSchema = z.object({
  id: z.string().max(200).regex(/^[\w.-]+$/),
  updatedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  settings: platformConfigSettingsSchema.nullable(),
})

export const PLATFORM_CONFIG_SYNC_BATCH_SIZE = 100
export type PlatformConfigRow = z.infer<typeof platformConfigRowSchema>
export type PlatformConfigSettings = z.infer<typeof platformConfigSettingsSchema>
const guardedPlatformSchema = platformConfigRowSchema.extend({ expectedUpdatedAt: platformConfigRowSchema.shape.updatedAt.nullable() })
export type GuardedPlatformWrite = z.infer<typeof guardedPlatformSchema>

export const platformConfigContract = {
  sync: apiContract.route({ method: 'POST', path: '/platforms/sync' })
    .input(z.object({ changes: z.array(platformConfigRowSchema).max(PLATFORM_CONFIG_SYNC_BATCH_SIZE) }))
    .output(apiContract.haiResultSchema(z.array(platformConfigRowSchema))),
  reconcile: apiContract.route({ method: 'POST', path: '/platforms/reconcile' })
    .input(z.object({ changes: z.array(guardedPlatformSchema).max(PLATFORM_CONFIG_SYNC_BATCH_SIZE) }))
    .output(apiContract.haiResultSchema(z.array(platformConfigRowSchema))),
}

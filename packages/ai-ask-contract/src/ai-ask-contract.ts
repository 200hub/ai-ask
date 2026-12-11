import { apiContract } from '@h-ai/api-contract'
import { notesContract } from './notes-contract.js'
import { platformConfigContract } from './platform-config-contract.js'

/** 工程统一契约，包含标准 IAM 与便签业务接口。 */
export const syncContract = apiContract.create({
  iam: apiContract.iam,
  notes: notesContract,
  platforms: platformConfigContract,
})

export type AiAskContract = typeof syncContract

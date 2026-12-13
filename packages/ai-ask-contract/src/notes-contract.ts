import { apiContract } from '@h-ai/api-contract'
import { z } from 'zod'
import { noteRowSchema, notesReconcileInputSchema } from './notes-schemas.js'

export const notesContract = {
  list: apiContract.route({ method: 'POST', path: '/notes/list' })
    .input(z.object({}))
    .output(apiContract.haiResultSchema(z.array(noteRowSchema))),
  reconcile: apiContract.route({ method: 'POST', path: '/notes/reconcile' })
    .input(notesReconcileInputSchema)
    .output(apiContract.haiResultSchema(z.array(noteRowSchema))),
}

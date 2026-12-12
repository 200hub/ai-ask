import { BUILT_IN_AI_PLATFORMS } from 'ai-ask-shared/platforms'
import { expect, it } from 'vitest'
import { modelOrder, recentModels } from '../src/lib/home'

it('selects the most recently used enabled model without touching the synced order', () => {
  const [a, b, c] = BUILT_IN_AI_PLATFORMS
  const catalog = [c, { ...b, enabled: false }, a]
  expect(modelOrder(catalog, []).map(x => x.id)).toEqual([a.id, c.id])
  const recent = recentModels(JSON.stringify([b.id, 'gone', a.id, c.id, 3]), c.id)
  expect(recent).toEqual([c.id, b.id, 'gone', a.id])
  expect(modelOrder(catalog, recent).map(x => x.id)).toEqual([c.id, a.id])
  expect(catalog.map(x => x.id)).toEqual([c.id, b.id, a.id])
  expect(recentModels('bad')).toEqual([])
  expect(modelOrder([], recent)).toEqual([])
})

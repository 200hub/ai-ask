import { capacitor } from '@h-ai/capacitor'
import { expect, it, vi } from 'vitest'

const secureStorage = vi.hoisted(() => {
  const items = new Map<string, string>()
  return {
    getItem: async (key: string) => items.get(key) ?? null,
    setItem: async (key: string, value: string) => { items.set(key, value) },
    removeItem: async (key: string) => { items.delete(key) },
    // 原生 Capacitor 代理会对未知成员返回一个方法包装器。
    then: vi.fn((_resolve: unknown, reject: (reason: Error) => void) => reject(new Error('SecureStorage.then()'))),
  }
})

vi.mock('@capacitor/core', async (load) => {
  const actual = await load<typeof import('@capacitor/core')>()
  return { ...actual, Capacitor: { ...actual.Capacitor, isNativePlatform: () => true } }
})
vi.mock('@aparajita/capacitor-secure-storage', () => ({ SecureStorage: secureStorage }))

it('calls the native token store without awaiting the plugin proxy', async () => {
  const storage = capacitor.createTokenStorage()
  await expect(storage.getAccessToken()).resolves.toBeNull()
  await storage.setAccessToken('access-fixture')
  await storage.setRefreshToken('refresh-fixture')
  await expect(storage.getAccessToken()).resolves.toBe('access-fixture')
  await expect(storage.getRefreshToken()).resolves.toBe('refresh-fixture')
  await storage.clear()
  await expect(storage.getAccessToken()).resolves.toBeNull()
  await expect(storage.getRefreshToken()).resolves.toBeNull()
  expect(secureStorage.then).not.toHaveBeenCalled()
})

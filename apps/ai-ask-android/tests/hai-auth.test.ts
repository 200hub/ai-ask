import { expect, it, vi } from 'vitest'
import { CloudService } from '../src/lib/cloud'

// 在认证动作层模拟外部账号待绑定。密码登录的 HTTP 契约只接受完整会话。
vi.mock('@h-ai/api-client', async (load) => {
  const { apiClient } = await load<typeof import('@h-ai/api-client')>()
  return {
    apiClient: {
      create: apiClient.create,
      tokenStorage: apiClient.tokenStorage,
      createAuthActions: () => ({
        login: async () => ({
          success: true,
          data: { bindingRequired: true, ticket: 'pending', username: 'fixture', expiresAt: Date.now() + 60000 },
        }),
      }),
    },
  }
})

it('does not start a sync session with an external binding ticket', async () => {
  const cloud = new CloudService()
  const settings = { provider: 'hai', server: 'https://sync.example.test/api/v1', publicKey: '' } as const
  const { client } = await cloud.connect(settings.server)
  try {
    const login = cloud.authenticate(settings, 'user@example.test', 'Example123!', false)
    await expect(login).rejects.toMatchObject({ key: 'desktopNotes.auth.bindingRequired' })
    expect(await cloud.hasCredentials()).toBe(false)
  }
  finally {
    await client.close()
  }
})

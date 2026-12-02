/**
 * The SDK's partner helpers agree with the server: a member token the SDK signs is one
 * Unity Chant accepts, and a webhook Unity Chant signs is one the SDK verifies.
 */
import { describe, it, expect } from 'vitest'
import crypto from 'crypto'
import { signMemberToken, verifyWebhook, embedUrl } from '../../../../packages/sdk/src/partner'
import { verifyPluginToken } from '@/lib/embed-plugin-auth'

const SECRET = 'partner-secret'

describe('partner kit', () => {
  it('signs member tokens the server accepts — and only with the right secret', () => {
    const t = signMemberToken({ userId: 'm-42', username: 'Ada' }, SECRET)
    expect(verifyPluginToken(t, SECRET)).toMatchObject({ userId: 'm-42', username: 'Ada' })
    expect(verifyPluginToken(t, 'wrong-secret')).toBeNull()
  })
  it('expired tokens are refused', () => {
    expect(verifyPluginToken(signMemberToken({ userId: 'm', username: 'A' }, SECRET, -10), SECRET)).toBeNull()
  })
  it('verifies webhooks signed the way the server signs them (lib/webhooks.ts), refuses tampering', () => {
    const body = JSON.stringify({ event: 'winner_declared', timestamp: new Date().toISOString(), data: { deliberationId: 'c1', chantMode: 'fast', winnerText: 'Dolores Park' } })
    const sig = crypto.createHmac('sha256', SECRET).update(body).digest('hex')
    expect(verifyWebhook(body, sig, SECRET)?.data.winnerText).toBe('Dolores Park')
    expect(verifyWebhook(body.replace('Dolores', 'Bernal'), sig, SECRET)).toBeNull()
    expect(verifyWebhook(body, null, SECRET)).toBeNull()
  })
  it('builds the embed URL the embed route reads', () => {
    expect(embedUrl({ baseUrl: 'https://uc.example/', communitySlug: 'my town', chantId: 'abc', memberToken: 'x.y' }))
      .toBe('https://uc.example/embed/my%20town/abc?pluginToken=x.y')
  })
})

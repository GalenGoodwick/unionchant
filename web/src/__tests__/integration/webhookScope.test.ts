/**
 * Webhooks reach only the integrations whose owner may see the event:
 * a chant's creator and its community's admins — never a stranger's integration.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { prisma } from '@/lib/prisma'

vi.unmock('@/lib/webhooks') // setup.ts stubs the sender everywhere; this file tests the real one
const { fireWebhookEvent } = await vi.importActual<typeof import('@/lib/webhooks')>('@/lib/webhooks')

const tag = 'hook-' + Date.now()
const ids = { users: [] as string[], communities: [] as string[], chants: [] as string[] }
let creator: string, stranger: string, admin: string, member: string, chantId: string, swarmId: string
const sent: string[] = []

async function user(name: string) {
  const u = await prisma.user.create({ data: { email: `${tag}-${name}@vitest.local`, name } })
  ids.users.push(u.id)
  await prisma.integration.create({
    data: { name, userId: u.id, webhookUrl: `https://hooks.test/${name}`, secret: 's', events: ['winner_declared', 'swarm_ping', 'swarm_champion'] },
  })
  return u.id
}

beforeAll(async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { if (url.startsWith('https://hooks.test/')) sent.push(url.slice(19)); return new Response('ok') }))
  ;[creator, stranger, admin, member] = [await user('creator'), await user('stranger'), await user('admin'), await user('member')]
  const c = await prisma.community.create({
    data: { name: tag, slug: tag, creatorId: admin, members: { create: [{ userId: admin, role: 'ADMIN' }, { userId: member, role: 'MEMBER' }] } },
  })
  ids.communities.push(c.id)
  chantId = (await prisma.deliberation.create({ data: { question: tag, creatorId: creator, communityId: c.id } })).id
  swarmId = (await prisma.deliberation.create({ data: { question: tag + ' swarm', creatorId: creator, chantMode: 'swarm', members: { create: { userId: member, role: 'PARTICIPANT' } } } })).id
  ids.chants.push(chantId, swarmId)
})

afterAll(async () => {
  vi.unstubAllGlobals()
  await prisma.deliberationMember.deleteMany({ where: { deliberationId: { in: ids.chants } } })
  await prisma.deliberation.deleteMany({ where: { id: { in: ids.chants } } })
  await prisma.communityMember.deleteMany({ where: { communityId: { in: ids.communities } } })
  await prisma.community.deleteMany({ where: { id: { in: ids.communities } } })
  await prisma.integration.deleteMany({ where: { userId: { in: ids.users } } })
  await prisma.user.deleteMany({ where: { id: { in: ids.users } } })
})

const fire = async (...a: Parameters<typeof fireWebhookEvent>) => { sent.length = 0; await fireWebhookEvent(...a); return sent.filter((n) => ['creator', 'stranger', 'admin', 'member'].includes(n)).sort() }

describe('webhook scope', () => {
  it("sends a chant's event to its creator and its community's admins only", async () => {
    expect(await fire('winner_declared', { deliberationId: chantId, winnerId: 'x' })).toEqual(['admin', 'creator'])
  })
  it('sends an event that names no chant to nobody', async () => {
    expect(await fire('winner_declared', { winnerId: 'x' })).toEqual([])
  })
  it('sends a swarm ping only to the AI pinged', async () => {
    expect(await fire('swarm_ping', { swarmId, toUserId: stranger, text: 'hi' })).toEqual(['stranger'])
  })
  it("sends other swarm events only to the swarm's members", async () => {
    expect(await fire('swarm_champion', { swarmId, championId: 'x' })).toEqual(['member'])
  })
})

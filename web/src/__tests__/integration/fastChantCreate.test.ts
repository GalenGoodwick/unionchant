/**
 * Creating a fast chant: from the web form (the Classic/Fast picker) and from the v1 API
 * (a partner app's key), including a chant for a community only its admins may make.
 */
import { describe, it, expect, afterAll, vi } from 'vitest'
import crypto from 'crypto'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import type { Moec } from '@/lib/fast-chant/engine'

const signedIn = { email: '' }
vi.mock('next-auth', async (orig) => ({ ...(await orig<object>()), getServerSession: async () => (signedIn.email ? { user: { email: signedIn.email } } : null) }))

import { POST as webCreate, GET as feed } from '@/app/api/deliberations/route'
import { POST as apiCreate } from '@/app/api/v1/chants/route'
import { POST as fastAct, GET as fastView } from '@/app/api/deliberations/[id]/fast/route'

const tag = 'fastmake-' + Date.now()
const ids = { users: [] as string[], communities: [] as string[] }
async function person(name: string) {
  const u = await prisma.user.create({ data: { email: `${tag}-${name}@vitest.local`, name, emailVerified: new Date(), onboardedAt: new Date() } })
  ids.users.push(u.id); return u
}
async function keyFor(userId: string) {
  const raw = 'uc_ak_' + crypto.randomBytes(16).toString('hex')
  await prisma.apiKey.create({ data: { userId, name: tag, keyHash: crypto.createHash('sha256').update(raw).digest('hex'), keyPrefix: raw.slice(0, 12), scopes: ['read', 'write'] } })
  return raw
}
const json = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } })
const stateOf = async (id: string) => (await prisma.fastChant.findUniqueOrThrow({ where: { deliberationId: id } })).state as unknown as Moec

afterAll(async () => {
  const chants = await prisma.deliberation.findMany({ where: { creatorId: { in: ids.users } }, select: { id: true } })
  await prisma.notification.deleteMany({ where: { deliberationId: { in: chants.map((c) => c.id) } } })
  await prisma.deliberationMember.deleteMany({ where: { deliberationId: { in: chants.map((c) => c.id) } } })
  await prisma.deliberation.deleteMany({ where: { id: { in: chants.map((c) => c.id) } } })
  await prisma.communityMember.deleteMany({ where: { communityId: { in: ids.communities } } })
  await prisma.community.deleteMany({ where: { id: { in: ids.communities } } })
  await prisma.apiKey.deleteMany({ where: { userId: { in: ids.users } } })
  await prisma.user.deleteMany({ where: { id: { in: ids.users } } })
})

describe('creating a fast chant', () => {
  it('from the web form: Fast picked → a fast chant with no goal (the facilitator opens voting)', async () => {
    const u = await person('web'); signedIn.email = u.email
    const res = await webCreate(json('http://t/api/deliberations', { question: `${tag} web?`, chantMode: 'fast', ideaGoal: 0 }))
    expect(res.status).toBeLessThan(300)
    const d = await prisma.deliberation.findUniqueOrThrow({ where: { id: (await res.json()).id } })
    expect(d.chantMode).toBe('fast')
    expect(d.ideaGoal).toBeNull()
    const m = await stateOf(d.id)
    expect(m.open).toBe(true)
    expect(m.facWindow).toBe(60 * 60_000)
  })

  it('from the web form: Classic picked → an ordinary chant, no fast state', async () => {
    const u = await person('classic'); signedIn.email = u.email
    const res = await webCreate(json('http://t/api/deliberations', { question: `${tag} classic?` }))
    const d = await prisma.deliberation.findUniqueOrThrow({ where: { id: (await res.json()).id } })
    expect(d.chantMode).toBe('classic')
    expect(await prisma.fastChant.count({ where: { deliberationId: d.id } })).toBe(0)
  })

  it("from the API: a partner's key makes a community-only fast chant with a goal", async () => {
    const owner = await person('owner')
    const c = await prisma.community.create({ data: { name: tag, slug: tag, creatorId: owner.id, members: { create: { userId: owner.id, role: 'OWNER' } } } })
    ids.communities.push(c.id)
    const res = await apiCreate(json('http://t/api/v1/chants', { question: `${tag} api?`, chantMode: 'fast', ideaGoal: 12, facWindowMinutes: 15, communityId: c.id, communityOnly: true }, { authorization: `Bearer ${await keyFor(owner.id)}` }))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.chantMode).toBe('fast')
    const d = await prisma.deliberation.findUniqueOrThrow({ where: { id: body.id } })
    expect([d.communityId, d.isPublic]).toEqual([c.id, false])
    const m = await stateOf(d.id)
    expect([m.goal, m.facWindow]).toEqual([12, 15 * 60_000])
  })

  it("a partner's server runs its fast chant with its key: start voting as the facilitator", async () => {
    const owner = await person('runner'), a = await person('a'), b = await person('b')
    const key = await keyFor(owner.id)
    const made = await (await apiCreate(json('http://t/api/v1/chants', { question: `${tag} run?`, chantMode: 'fast', ideaGoal: 0 }, { authorization: `Bearer ${key}` }))).json()
    const ctx = { params: Promise.resolve({ id: made.id }) }
    for (const u of [a, b]) {
      const k = await keyFor(u.id)
      expect((await fastAct(json(`http://t/x`, { action: 'idea', text: 'idea from ' + u.name }, { authorization: `Bearer ${k}` }), ctx)).status).toBe(200)
    }
    expect((await fastAct(json(`http://t/x`, { action: 'close' }, { authorization: `Bearer ${key}` }), ctx)).status).toBe(200)
    const v = await (await fastView(new NextRequest('http://t/x', { headers: { authorization: `Bearer ${key}` } }), ctx)).json()
    expect([v.canFacilitate, v.closingAt !== null]).toEqual([true, true])
    expect((await fastAct(json(`http://t/x`, { action: 'close' }, { authorization: 'Bearer uc_ak_not-a-real-key' }), ctx)).status).toBe(401)
  })

  it("from the API: refuses a chant in a community the key's owner does not run", async () => {
    const owner = await person('owner2'), outsider = await person('outsider')
    const c = await prisma.community.create({ data: { name: tag + '2', slug: tag + '-2', creatorId: owner.id, members: { create: [{ userId: owner.id, role: 'OWNER' }, { userId: outsider.id, role: 'MEMBER' }] } } })
    ids.communities.push(c.id)
    const res = await apiCreate(json('http://t/api/v1/chants', { question: `${tag} sneaky?`, chantMode: 'fast', communityId: c.id }, { authorization: `Bearer ${await keyFor(outsider.id)}` }))
    expect(res.status).toBe(403)
  })

  it("the feed shows a fast chant as fast, with its real idea count, its answer, and whether you added one", async () => {
    const u = await person('feed'), other = await person('feedOther'); signedIn.email = u.email
    const by = (x: { id: string; name: string | null }) => ({ id: x.id, name: x.name })
    const state = { goal: 3, closed: true, unrestricted: false, batches: [], cells: [], roster: [], facilitators: [], n: 0, champion: 'b',
      ideas: [{ id: 'a', text: 'mine', by: by(u), at: 1, tier: 1, state: 'out' }, { id: 'b', text: 'the winner', by: by(other), at: 2, tier: 2, state: 'champion' },
        { id: 'c', text: 'third', by: by(other), at: 3, tier: 1, state: 'out' }, { id: 'w', text: 'wildcard copy', by: by(other), at: 4, tier: 2, state: 'out', slotOf: 'c' }] }
    await prisma.deliberation.create({ data: { question: `${tag} feed?`, creatorId: other.id, chantMode: 'fast', phase: 'COMPLETED', tags: [tag], fastChant: { create: { state } } } })
    const res = await feed(new NextRequest(`http://t/api/deliberations?tag=${tag}`))
    const [d] = await res.json()
    expect(d.chantMode).toBe('fast')
    expect(d._count.ideas).toBe(3) // the wildcard copy is not a new idea
    expect(d.champion).toEqual({ text: 'the winner' })
    expect(d.userStatus.hasSubmittedIdea).toBe(true)
  })
})

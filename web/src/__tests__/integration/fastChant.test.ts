/**
 * Fast chant (chantMode "fast") through its real route against a real database:
 * the rev lock under simultaneous writers, a whole chant from ideas to an answer,
 * private access, the facilitator's window, and the classic routes refusing it.
 */
import { describe, it, expect, afterAll, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { newFastState } from '@/lib/fast-chant/store'
import type { Moec } from '@/lib/fast-chant/engine'
import type { Prisma } from '@prisma/client'

// who is asking = the x-test-user header (stands in for a session / embed token)
vi.mock('@/lib/simulator-auth', () => ({
  resolveSimulatorUser: async (req: NextRequest) => {
    const { prisma: db } = await import('@/lib/prisma')
    const id = req.headers.get('x-test-user')
    const u = id ? await db.user.findUnique({ where: { id }, select: { id: true, email: true, name: true, image: true } }) : null
    return u ? { authenticated: true, user: { ...u, source: 'session' } } : { authenticated: false, error: 'Unauthorized', status: 401 }
  },
}))

import { GET, POST } from '@/app/api/deliberations/[id]/fast/route'
import { POST as classicIdea } from '@/app/api/deliberations/[id]/ideas/route'

const users: string[] = []
const chants: string[] = []
const tag = 'fast-' + Date.now()

async function people(n: number) {
  const out: string[] = []
  for (let i = 0; i < n; i++) {
    const u = await prisma.user.create({ data: { email: `${tag}-${users.length}@vitest.local`, name: `P${users.length}` } })
    users.push(u.id); out.push(u.id)
  }
  return out
}
async function fastChant(creatorId: string, goal: number, opts: { isPublic?: boolean; facWindowMinutes?: number } = {}) {
  const d = await prisma.deliberation.create({
    data: {
      question: `${tag} what next?`, creatorId, chantMode: 'fast', isPublic: opts.isPublic ?? true,
      members: { create: { userId: creatorId, role: 'CREATOR' } },
      fastChant: { create: { state: newFastState({ goal, facWindowMinutes: opts.facWindowMinutes }, Date.now()) as unknown as Prisma.InputJsonValue } },
    },
  })
  chants.push(d.id)
  return d.id
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
async function post(chant: string, user: string, body: Record<string, unknown>) {
  const res = await POST(new NextRequest(`http://t/api/deliberations/${chant}/fast`, { method: 'POST', body: JSON.stringify(body), headers: { 'x-test-user': user } }), ctx(chant))
  return { status: res.status, json: await res.json() }
}
async function view(chant: string, user?: string) {
  const res = await GET(new NextRequest(`http://t/api/deliberations/${chant}/fast`, { headers: user ? { 'x-test-user': user } : {} }), ctx(chant))
  return { status: res.status, json: await res.json() }
}
const state = async (chant: string) => (await prisma.fastChant.findUniqueOrThrow({ where: { deliberationId: chant } }))

afterAll(async () => {
  await prisma.notification.deleteMany({ where: { deliberationId: { in: chants } } })
  await prisma.deliberationMember.deleteMany({ where: { deliberationId: { in: chants } } })
  await prisma.deliberation.deleteMany({ where: { id: { in: chants } } }) // FastChant rows cascade
  await prisma.user.deleteMany({ where: { id: { in: users } } })
})

describe('fast chant', () => {
  it('loses nothing when 100 people submit at the same instant (writers queue on the row)', async () => {
    const [host, ...rest] = await people(100)
    const id = await fastChant(host, 0) // no goal: gathering stays open
    const results = await Promise.all([host, ...rest].map((u, i) => post(id, u, { action: 'idea', text: `idea number ${i}` })))
    expect(results.filter((r) => r.status !== 200)).toEqual([])
    const row = await state(id)
    const m = row.state as unknown as Moec
    expect(m.ideas.length).toBe(100)
    expect(new Set(m.ideas.map((i) => i.by.id)).size).toBe(100)
    expect(row.rev).toBe(100)
    expect(await prisma.deliberationMember.count({ where: { deliberationId: id } })).toBe(100)
  }, 60_000)

  it('runs a whole chant: ideas → tables → one answer, with everyone acting at once', async () => {
    const crowd = await people(12)
    const id = await fastChant(crowd[0], 12)
    await Promise.all(crowd.map((u, i) => post(id, u, { action: 'idea', text: `proposal ${i}` })))
    const d1 = await prisma.deliberation.findUniqueOrThrow({ where: { id } })
    expect(d1.phase).toBe('VOTING') // the goal closed gathering and tier 1 formed

    let champion = null
    for (let round = 0; round < 60 && !champion; round++) {
      await Promise.all(crowd.map(async (u) => {
        const v = (await view(id, u)).json
        if (v.champion) { champion = v.champion; return }
        if (v.seat && !v.seat.voted) {
          const opts = [...v.seat.ideas, v.seat.slot].filter(Boolean).map((i: { id: string }) => i.id)
          // everyone leans the same way: the lowest-numbered proposal is the crowd's favourite
          const ranked = opts.slice().sort((a: string, b: string) => {
            const n = (x: string) => Number(v.seat.ideas.concat(v.seat.slot || []).find((i: { id: string }) => i.id === x)?.text.replace(/\D/g, '') ?? 99)
            return n(a) - n(b)
          })
          const points = ranked.length > 1 ? { [ranked[0]]: 7, [ranked[1]]: 3 } : { [ranked[0]]: 10 }
          await post(id, u, { action: 'vote', batchId: v.seat.batch, points })
        } else if (!v.seat && v.open?.length) {
          await post(id, u, { action: 'seat' })
        }
      }))
      // a stuck tier (someone wandered off) is the facilitator's to move along
      if (round > 0 && round % 15 === 0) await post(id, crowd[0], { action: 'advance' })
    }
    expect(champion).not.toBeNull()
    expect((champion as unknown as { text: string }).text).toBe('proposal 0')
    const d2 = await prisma.deliberation.findUniqueOrThrow({ where: { id } })
    expect(d2.phase).toBe('COMPLETED')
    expect(d2.completedAt).not.toBeNull()
  }, 120_000)

  it('keeps a private fast chant hidden from non-members', async () => {
    const [host, stranger] = await people(2)
    const id = await fastChant(host, 5, { isPublic: false })
    expect((await view(id, stranger)).status).toBe(404)
    expect((await post(id, stranger, { action: 'idea', text: 'let me in' })).status).toBe(404)
    expect((await view(id, host)).status).toBe(200)
  })

  it("opens a community-only fast chant to the community's members (a partner app's members)", async () => {
    const [host, member, stranger] = await people(3)
    const c = await prisma.community.create({ data: { name: tag, slug: tag, creatorId: host, members: { create: [{ userId: host, role: 'OWNER' }, { userId: member, role: 'MEMBER' }] } } })
    const id = await fastChant(host, 5, { isPublic: false })
    await prisma.deliberation.update({ where: { id }, data: { communityId: c.id } })
    expect((await post(id, member, { action: 'idea', text: 'from the community' })).status).toBe(200)
    expect((await view(id, member)).status).toBe(200)
    expect((await view(id, stranger)).status).toBe(404)
    await prisma.deliberation.update({ where: { id }, data: { communityId: null } })
    await prisma.communityMember.deleteMany({ where: { communityId: c.id } })
    await prisma.community.delete({ where: { id: c.id } })
  })

  it('lets only the facilitator move it along until their window lapses', async () => {
    const [host, a, b] = await people(3)
    const id = await fastChant(host, 0, { facWindowMinutes: 60 })
    await post(id, a, { action: 'idea', text: 'first' })
    await post(id, b, { action: 'idea', text: 'second' })
    const early = await post(id, a, { action: 'close' })
    expect(early.status).toBe(400)
    expect(early.json.error).toMatch(/only a facilitator/)
    // the window runs out
    const row = await state(id)
    const m = row.state as unknown as Moec
    m.facAt = Date.now() - 61 * 60_000
    await prisma.fastChant.update({ where: { deliberationId: id }, data: { state: m as unknown as Prisma.InputJsonValue } })
    const late = await post(id, a, { action: 'close' })
    expect(late.status).toBe(200)
    expect((await view(id, host)).json.closingAt).not.toBeNull()
  })

  it('turns the classic routes away from a fast chant', async () => {
    const [host] = await people(1)
    const id = await fastChant(host, 5)
    const res = await classicIdea(new NextRequest(`http://t/api/deliberations/${id}/ideas`, { method: 'POST', body: JSON.stringify({ text: 'x' }) }), ctx(id))
    expect(res.status).toBe(409)
    expect((await res.json()).fast).toBe(true)
  })

  it('refuses a person who is not signed in', async () => {
    const [host] = await people(1)
    const id = await fastChant(host, 5)
    const res = await POST(new NextRequest(`http://t/api/deliberations/${id}/fast`, { method: 'POST', body: JSON.stringify({ action: 'idea', text: 'anon' }) }), ctx(id))
    expect(res.status).toBe(401)
  })
})

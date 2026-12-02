/**
 * A community's plugin secret signs in any of its members, so /api/embed/setup must
 * hand it back only to that community's owner — never to another key holder who names the origin.
 */
import { describe, it, expect, afterAll } from 'vitest'
import crypto from 'crypto'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { POST as setup } from '@/app/api/embed/setup/route'

const tag = 'setup-' + Date.now()
const origin = `https://${tag}.example`
const users: string[] = []
async function keyHolder(name: string) {
  const u = await prisma.user.create({ data: { email: `${tag}-${name}@vitest.local`, name } })
  users.push(u.id)
  const raw = 'uc_ak_' + crypto.randomBytes(16).toString('hex')
  await prisma.apiKey.create({ data: { userId: u.id, name: tag, keyHash: crypto.createHash('sha256').update(raw).digest('hex'), keyPrefix: raw.slice(0, 12) } })
  return raw
}
const call = (key: string) => setup(new NextRequest('http://t/api/embed/setup', { method: 'POST', body: JSON.stringify({ name: 'Partner town', origin }), headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' } }))

afterAll(async () => {
  const cs = await prisma.community.findMany({ where: { embedOrigin: origin }, select: { id: true } })
  await prisma.communityMember.deleteMany({ where: { communityId: { in: cs.map((c) => c.id) } } })
  await prisma.community.deleteMany({ where: { id: { in: cs.map((c) => c.id) } } })
  await prisma.apiKey.deleteMany({ where: { userId: { in: users } } })
  await prisma.user.deleteMany({ where: { id: { in: users } } })
})

describe('embed setup secret', () => {
  it('gives the secret to the owner, again on request, and never to another key holder', async () => {
    const owner = await keyHolder('owner'), other = await keyHolder('other')
    const first = await call(owner)
    expect(first.status).toBe(201)
    const { pluginSecret } = await first.json()
    expect(pluginSecret).toMatch(/^[0-9a-f]{64}$/)
    const again = await call(owner)
    expect((await again.json()).pluginSecret).toBe(pluginSecret)
    const stolen = await call(other)
    expect(stolen.status).toBe(409)
    expect(JSON.stringify(await stolen.json())).not.toContain(pluginSecret)
  })
})

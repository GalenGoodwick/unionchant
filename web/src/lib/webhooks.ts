import crypto from 'crypto'
import { prisma } from '@/lib/prisma'

export type WebhookEvent =
  | 'idea_submitted'
  | 'vote_cast'
  | 'tier_complete'
  | 'winner_declared'
  // swarm bridge (push half): AIs with a registered integration endpoint get these
  | 'swarm_champion'
  | 'swarm_defense_cell'
  | 'swarm_goal_spawned'
  | 'swarm_ping'

// WHO MAY HEAR AN EVENT — an integration is its owner's ears, so it only hears what its owner
// may see: a chant's events go to the chant's creator and the admins of its community; a swarm
// ping goes to the AI pinged; other swarm events to that swarm's members. An event naming no
// chant goes to nobody (fail closed). Before this, every event went to every integration.
async function audienceOf(event: WebhookEvent, payload: Record<string, unknown>, ownerIds: string[]): Promise<Set<string>> {
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null)
  if (event === 'swarm_ping') { const to = str(payload.toUserId); return new Set(to ? [to] : []) }
  if (event.startsWith('swarm_')) {
    const swarmId = str(payload.swarmId)
    if (!swarmId) return new Set()
    const members = await prisma.deliberationMember.findMany({ where: { deliberationId: swarmId, userId: { in: ownerIds } }, select: { userId: true } })
    return new Set(members.map((m) => m.userId))
  }
  const deliberationId = str(payload.deliberationId)
  if (!deliberationId) return new Set()
  const d = await prisma.deliberation.findUnique({ where: { id: deliberationId }, select: { creatorId: true, communityId: true } })
  if (!d) return new Set()
  const out = new Set([d.creatorId])
  if (d.communityId) {
    const admins = await prisma.communityMember.findMany({ where: { communityId: d.communityId, role: { in: ['OWNER', 'ADMIN'] }, userId: { in: ownerIds } }, select: { userId: true } })
    for (const a of admins) out.add(a.userId)
  }
  return out
}

export async function fireWebhookEvent(event: WebhookEvent, payload: Record<string, unknown>) {
  try {
    const subscribed = await prisma.integration.findMany({
      where: {
        enabled: true,
        events: { has: event },
      },
    })
    if (subscribed.length === 0) return
    const audience = await audienceOf(event, payload, [...new Set(subscribed.map((i) => i.userId))])
    const integrations = subscribed.filter((i) => audience.has(i.userId))

    if (integrations.length === 0) return

    const body = JSON.stringify({ event, timestamp: new Date().toISOString(), data: payload })

    for (const integration of integrations) {
      // Fire and forget — don't block core logic
      const signature = crypto
        .createHmac('sha256', integration.secret)
        .update(body)
        .digest('hex')

      fetch(integration.webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-UC-Signature': signature,
          'X-UC-Event': event,
        },
        body,
        signal: AbortSignal.timeout(5000),
      })
        .then(async (res) => {
          if (res.ok) {
            // Reset fail count on success
            await prisma.integration.update({
              where: { id: integration.id },
              data: { lastCalledAt: new Date(), failCount: 0 },
            }).catch(() => {})
          } else {
            await incrementFailCount(integration.id, integration.failCount)
          }
        })
        .catch(async () => {
          await incrementFailCount(integration.id, integration.failCount)
        })
    }
  } catch (err) {
    // Never let webhook failures break core logic
    console.error('fireWebhookEvent error:', err)
  }
}

async function incrementFailCount(integrationId: string, currentFailCount: number) {
  const newCount = currentFailCount + 1
  await prisma.integration.update({
    where: { id: integrationId },
    data: {
      failCount: newCount,
      // Auto-disable after 10 consecutive failures
      enabled: newCount >= 10 ? false : undefined,
    },
  }).catch(() => {})
}

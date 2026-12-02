// FAST CHANT STORE — one FastChant row per chant holds the whole engine state (engine.ts).
// Dockstar keeps a chant in one process's memory; Unity Chant runs on many serverless
// instances at once, so every write is guarded by `rev`: read, change, then
// "update where rev = what I read". A clash means someone else wrote first — read again
// and redo the change (the engine is deterministic given its inputs, so a redo is safe).

import { prisma } from '@/lib/prisma'
import type { Prisma } from '@prisma/client'
import { fresh, stageOf, type Moec } from './engine'

const RETRIES = 8
// presence is kept by writing `seen`; polls arrive every ~2 s per person, so a read only
// saves a fresher `seen` once it is this stale. Well inside PRESENT_MS (2 min).
export const SEEN_EVERY_MS = 30_000

export class FastClash extends Error {}

export type FastChantSettings = { goal: number; facWindowMinutes?: number }

/** The engine state for a new fast chant. goal 0 = no goal (the facilitator closes gathering). */
export function newFastState(s: FastChantSettings, now: number): Moec {
  const m = fresh(s.goal === 0 ? 0 : Number(s.goal) || 25)
  // the facilitator's window: minutes, clamped to a week; 0 = never; missing = an hour (as Dockstar)
  const mins = s.facWindowMinutes === undefined ? 60 : Math.max(0, Math.min(Number(s.facWindowMinutes) || 0, 7 * 24 * 60))
  m.facWindow = mins * 60_000
  m.facAt = now
  return m
}

/** Parse the settings a create request sends for a fast chant. */
export function fastSettingsOf(body: { ideaGoal?: unknown; facWindowMinutes?: unknown }): FastChantSettings {
  const goal = body.ideaGoal === 0 || body.ideaGoal === '0' ? 0 : Math.max(2, Math.min(Number(body.ideaGoal) || 25, 5000))
  const w = body.facWindowMinutes
  return { goal, facWindowMinutes: w === undefined || w === null || w === '' ? undefined : Number(w) }
}

export async function createFastChant(tx: Prisma.TransactionClient, deliberationId: string, s: FastChantSettings, now = Date.now()) {
  return tx.fastChant.create({ data: { deliberationId, state: newFastState(s, now) as unknown as Prisma.InputJsonValue } })
}

export async function readFast(deliberationId: string): Promise<{ m: Moec; rev: number } | null> {
  const row = await prisma.fastChant.findUnique({ where: { deliberationId } })
  return row ? { m: row.state as unknown as Moec, rev: row.rev } : null
}

/**
 * Change a chant under the lock. `change` gets a fresh copy each attempt and returns
 * `{ save, value }`; nothing is written unless save is true. Throws FastClash after
 * RETRIES lost races (the caller answers 503 — the person's panel simply retries).
 */
export async function withFast<T>(
  deliberationId: string,
  change: (m: Moec, rev: number) => { save: boolean; value: T } | Promise<{ save: boolean; value: T }>,
): Promise<{ value: T; m: Moec; saved: boolean } | null> {
  for (let i = 0; i < RETRIES; i++) {
    const got = await readFast(deliberationId)
    if (!got) return null
    const { save, value } = await change(got.m, got.rev)
    if (!save) return { value, m: got.m, saved: false }
    const r = await prisma.fastChant.updateMany({
      where: { deliberationId, rev: got.rev },
      data: { state: got.m as unknown as Prisma.InputJsonValue, rev: { increment: 1 } },
    })
    if (r.count === 1) {
      await syncPhase(deliberationId, got.m)
      return { value, m: got.m, saved: true }
    }
    await new Promise((res) => setTimeout(res, 5 + Math.random() * 20 * (i + 1)))
  }
  throw new FastClash('busy — try again')
}

// Keep the Deliberation row's phase honest so feeds, cards and listings read a fast chant
// like any other: gathering = SUBMISSION, tables = VOTING, an answer = COMPLETED.
async function syncPhase(deliberationId: string, m: Moec) {
  const phase = m.champion || m.tie ? 'COMPLETED' : m.closed ? 'VOTING' : 'SUBMISSION'
  const tier = Math.max(1, stageOf(m).tier || 1)
  await prisma.deliberation.updateMany({
    where: { id: deliberationId, chantMode: 'fast', NOT: { phase, currentTier: tier } },
    data: { phase, currentTier: tier, ...(phase === 'COMPLETED' ? { completedAt: new Date() } : {}) },
  })
}

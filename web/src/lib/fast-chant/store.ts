// FAST CHANT STORE — one FastChant row per chant holds the whole engine state (engine.ts).
// Dockstar keeps a chant in one process's memory; Unity Chant runs on many serverless
// instances at once, so writers queue on the row: a write locks it (SELECT … FOR UPDATE),
// changes it and lets go. Optimistic read-and-retry lost writes when a room pressed at once
// (14 of 30 simultaneous ideas gave up) — a queue never does. Reads that change nothing
// never lock. `rev` counts writes.

import { prisma } from '@/lib/prisma'
import type { Prisma } from '@prisma/client'
import { fresh, stageOf, type Moec } from './engine'

// how long a writer may wait in the queue / hold the row. A whole room voting at once
// queues ~150 short writes; each holds the row for a few milliseconds.
const QUEUE_WAIT_MS = 10_000
const HOLD_MS = 20_000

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
 * Change a chant under the row lock. `change` gets the state and returns `{ save, value }`;
 * nothing is written unless save is true. It first runs on an unlocked read — a read that
 * changes nothing (most polls) returns without ever locking — and runs again on the locked
 * row when it does save, so it must start from scratch each call (reset anything it collects).
 * Throws FastClash when the queue is too long (the caller answers 503; the panel retries).
 */
export async function withFast<T>(
  deliberationId: string,
  change: (m: Moec, rev: number) => { save: boolean; value: T } | Promise<{ save: boolean; value: T }>,
): Promise<{ value: T; m: Moec; saved: boolean } | null> {
  const peek = await readFast(deliberationId)
  if (!peek) return null
  const first = await change(peek.m, peek.rev)
  if (!first.save) return { value: first.value, m: peek.m, saved: false }
  let out: { value: T; m: Moec; saved: boolean } | null
  try {
    out = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ state: unknown; rev: number }[]>`SELECT "state", "rev" FROM "FastChant" WHERE "deliberationId" = ${deliberationId} FOR UPDATE`
      if (!rows.length) return null
      const m = rows[0].state as Moec
      const { save, value } = await change(m, rows[0].rev)
      if (save) await tx.fastChant.update({ where: { deliberationId }, data: { state: m as unknown as Prisma.InputJsonValue, rev: { increment: 1 } } })
      return { value, m, saved: save }
    }, { maxWait: QUEUE_WAIT_MS, timeout: HOLD_MS })
  } catch (e) {
    const code = (e as { code?: string }).code
    if (code === 'P2028' || code === 'P2024') throw new FastClash('busy — try again') // queue/pool timeout
    throw e
  }
  if (out?.saved) await syncPhase(deliberationId, out.m)
  return out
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

// POINTS — the one allocation math: a person spreads a budget of whole points
// across a set of options. A mass-open-ended-choice table spends 10 across its
// five ideas; a poll spends 1 (one pick). Server and client both read this file
// so the rules can't drift. Self-contained (no imports) so node's test runner
// loads it directly: tests/points.test.mjs.

export const BUDGET = 10

export type Idea = { id: string; text: string; by: { id: string; name: string }; at: number }
export type Allocation = Record<string, number> // ideaId -> points

export function spent(a: Allocation): number {
  let n = 0
  for (const v of Object.values(a)) n += v
  return n
}

// the most this idea can hold: what it has plus what's left. The slider's hard
// cap: the budget never goes negative and nothing rebalances behind your back.
export function capFor(a: Allocation, ideaId: string, budget = BUDGET): number {
  return (a[ideaId] || 0) + (budget - spent(a))
}

// move one idea's points, clamped to [0, cap] and whole numbers. Returns a new
// allocation; zero entries are dropped so the stored shape stays small.
export function setPoints(a: Allocation, ideaId: string, v: number, budget = BUDGET): Allocation {
  const n = Math.max(0, Math.min(Math.round(Number(v) || 0), capFor(a, ideaId, budget)))
  const out: Allocation = { ...a }
  if (n > 0) out[ideaId] = n
  else delete out[ideaId]
  return out
}

// a vote is complete when it spends exactly the budget, in whole points, only
// on ideas that exist. Returns null when valid, else the reason (shown as-is).
export function checkVote(a: unknown, ideaIds: string[], budget = BUDGET): string | null {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return 'a vote is a set of points per idea'
  const known = new Set(ideaIds)
  if (known.size < 2) return 'there must be at least two options'
  let total = 0
  for (const [id, v] of Object.entries(a as Record<string, unknown>)) {
    if (!known.has(id)) return "that's not one of the options"
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > budget) return 'points are whole numbers from 0 to ' + budget
    total += v
  }
  if (total !== budget) return budget === 1 ? 'pick one' : `spend exactly ${budget} points (you have ${total})`
  return null
}

// strip points from ideas that no longer exist. A vote that drops below the
// budget this way stops counting until its owner re-spends it.
export function prune(a: Allocation, ideaIds: string[]): Allocation {
  const known = new Set(ideaIds)
  const out: Allocation = {}
  for (const [id, v] of Object.entries(a)) if (known.has(id) && v > 0) out[id] = v
  return out
}

// totals over complete votes only, in slot order, plus how many people voted.
export function tally(votes: Iterable<Allocation>, ideaIds: string[], budget = BUDGET): { totals: Record<string, number>; voters: number } {
  const totals: Record<string, number> = {}
  for (const id of ideaIds) totals[id] = 0
  let voters = 0
  for (const raw of votes) {
    const a = prune(raw, ideaIds)
    if (spent(a) !== budget) continue
    voters++
    for (const [id, v] of Object.entries(a)) totals[id] += v
  }
  return { totals, voters }
}

// submit unlocks when every idea has been seen and the budget is spent exactly.
export function canSubmit(seen: Set<string> | string[], ideaIds: string[], a: Allocation, budget = BUDGET): boolean {
  const s = seen instanceof Set ? seen : new Set(seen)
  return ideaIds.length >= 2 && ideaIds.every((id) => s.has(id)) && checkVote(a, ideaIds, budget) === null
}

// Fast mode for Unity Chant: Dockstar's Factory Chant engine, copied byte-for-byte from
// dockstar fable/deploy-2 src/app/dockstar/moec.ts (blob 4b9c5fd5). Keep the two in step:
// change the rules in one place, copy across, and run `npm run test:fast` + `fuzz:fast` in both.

// MASS OPEN ENDED CHOICE — engine v6: factory democracy, people flow (spec: docs/fast-chant-pipeline.md).
// Galen, Oct 2 2026: gather ideas until the goal; then everyone sits, votes, and
// moves to a new table on their own as soon as they lock in — nobody waits for a
// whole group. Tier 1 is wrapped up before tier 2; the batch with the fewest
// tables is dealt first.
//
//   IDEA    a submitted answer (several per person, 30 seconds apart)
//   BATCH   2–4 ideas that compete + the WILDCARD, a fifth place; one winner comes out
//   TABLE   (a cell) one batch and the people judging it right now: up to five seats,
//           one chat room. When you lock in you may take your next table at once;
//           your vote stays here and can move until the batch decides
//   TIER    a round; tier t+1 holds tier t's winners
//   ROSTER  the people in the chant; PRESENT = a device input in the last 2 minutes
//
// Voting starts when the idea goal is reached (or the facilitator shifts from
// gathering to sorting): tier 1 is planned from a known count — even batches, no
// tails, no catch-up. Seating: the batch with the fewest tables, lowest tier
// first, oldest first; never a batch whose ideas you judged in that tier. A TABLE WITH A
// SEAT FREE ALWAYS COMES FIRST — the fullest, anywhere (Oct 25); your own idea and ideas
// you judged in an earlier tier are avoided only among those. You
// join the fullest table of that batch with a seat free, or open one if the
// batch may have more (the range: ceil(people who count ÷ 5 ÷ batches in the
// tier); the final's tier plans one batch, so it gets a table for everyone).
// A table is done when everyone at it has voted and it is full — or nobody who
// counts could still join it. A batch decides, no clock,
// when every table of it is done and it has had the tables it may have (or no one
// is left to take it), or when someone who voted there calls it. A seat without
// a vote goes after two minutes without input. The facilitator unsticks: force a
// batch, shift to sorting — 15-second grace each.
//
// Pure + self-contained (import type only). `now` is always passed in.

import type { Allocation } from './points'

export const CELL = 5          // seats at a table
export const IDEAS = 4         // most ideas a batch holds (the fifth place is the wildcard)
export const MAX_PROPOSALS = 1 // wildcard proposals one person may make in a batch: one
export const OVERFLOW = 0      // (no extra seats — kept for the panel's wording)
export const BUDGET = 10       // points per vote
export const IDEA_GAP_MS = 30_000  // one person's ideas come at least this far apart
export const SMALL = 3             // (what a small table is, for the panel's wording — a table waits for company while anyone who counts could still join)
export const CUE_QUIET_MS = 60_000 // nothing has happened in a chant for this long → its facilitators are cued
export const TEXT_MAX = 500        // an idea's (or a wildcard proposal's) longest text (Galen, Oct 10: 500)
export const GRACE_MS = 15_000     // a facilitator's close / force gives people this long to finish (15 seconds)
export const PRESENT_MS = 120_000  // PRESENT = a device input (touch, key, scroll) in the last 2 minutes

export type Idea = { id: string; text: string; by: { id: string; name: string }; at: number; tier: number; state: 'waiting' | 'batched' | 'out' | 'champion'
  slotOf?: string; history?: { text: string; by: { id: string; name: string }; at: number }[] // slotOf: written in that batch's wildcard place · history: its earlier texts
  tied?: number      // it tied for first in its batch at this tier and lost the tie-break
  wild?: 'tie' | 'runner'; from?: string // (a fifth place) it arrived as a WILDCARD: a copy of idea `from`
  wildAt?: number }  // (an idea that is out) it was taken as a wildcard into this tier
export type Proposal = { id: string; text: string; by: { id: string; name: string }; at: number; need: number; shown: string[]; yes: string[]; adopted?: number } // shown: the cells whose chat carries it · need: the threshold when it was proposed
export type SlotResult = { outcome: 'pending' | 'adopted'; batch: string; proposal: string; by: string; cells: string[]; backers: string[] } // cells: where to (re)post its chat entry
export type Batch = { id: string; tier: number; ideas: string[]; decided: boolean; winners: string[]; at: number
  forceAt?: number; auto?: boolean // a notice is running (the facilitator's, or from a call) · auto: it was a call, not the facilitator
  slot?: string; proposals?: Proposal[]; tries?: Record<string, number> } // slot: the wildcard's idea id (once it has a text) · proposals: the texts circulating for it
export type Cell = { id: string; batch: string; seats: string[]; votes: Record<string, Allocation>; locked: boolean; at: number; table?: string } // seats: everyone who sat here (voted or choosing) · table: (engine v5 chants) the standing table it belonged to
export type Member = { id: string; name: string; seen: number; panel?: number } // seen: last device input · panel: last time their panel asked (it's open)
export type Moec = {
  goal: number; closed: boolean; closeAt?: number; unrestricted: boolean
  ideas: Idea[]; batches: Batch[]; cells: Cell[]; roster: Member[]
  facilitators: string[]; champion?: string; n: number
  // THE FACILITATOR'S WINDOW (Galen, Oct 18): set at creation (default an hour; 0 = never). If no facilitator has
  // moved the chant along for this long, ANYONE present may — shift to voting, or advance the tier. facAt: the
  // last time a facilitator (or, once the window lapsed, anyone) moved it; the clock restarts from there.
  facWindow?: number; facAt?: number
  open?: boolean // NO IDEA GOAL: submissions stay open until the facilitator closes them
  tie?: string[] // the FINAL ended level: these ideas share the answer (champion is the first of them)
  actedAt?: number; live?: number // the last idea / vote / proposal / yes, and how many were present then (the stage's heat)
  tables?: unknown[] // (engine v5 chants carried standing tables; ignored)
}
export type Rand = () => number
// A PERSON'S ID is a key in records (votes). It comes from their browser, so it is
// never trusted: a name every object already has ("constructor", "__proto__",
// "toString"…) would read as "already voted". Such ids can't take part, and
// lookups only ever see what was really put there.
export const okId = (u: unknown): u is string => typeof u === 'string' && u.trim().length > 0 && u.length <= 40 && !(u in Object.prototype)
const has = (o: object | undefined, k: string) => !!o && Object.prototype.hasOwnProperty.call(o, k)
const NOT_YOU = "that name can't take part — pick another"

type Check = (a: unknown, ids: string[]) => string | null

export const fresh = (goal: number, _opts: { editMs?: number } = {}): Moec => ({ goal: goal === 0 ? 0 : Math.max(1, Math.min(Math.round(goal) || 25, 5000)), ...(goal === 0 ? { open: true } : {}), closed: false, unrestricted: false, ideas: [], batches: [], cells: [], roster: [], facilitators: [], n: 0 })
const nid = (m: Moec, p: string) => p + (m.n++).toString(36)

// ── the plan ────────────────────────────────────────────────────────────────
// batches of at most IDEAS ideas, spread evenly: 3–4 from 6 up, never below 2
export function groupSizes(n: number, max = IDEAS): number[] {
  if (n <= 0) return []
  const k = Math.ceil(n / max), base = Math.floor(n / k), extra = n % k
  return Array.from({ length: k }, (_, i) => base + (i < extra ? 1 : 0))
}
export const batchesAt = (m: Moec, t: number) => m.batches.filter((b) => b.tier === t)
export const poolAt = (m: Moec, t: number, _now = Infinity) => m.ideas.filter((i) => i.tier === t && i.state === 'waiting').sort((a, b) => a.at - b.at)
const idea = (m: Moec, id: string) => m.ideas.find((i) => i.id === id)!
// the ideas people submitted (wildcard texts live in m.ideas too, but aren't submissions)
export const submitted = (m: Moec) => m.ideas.filter((i) => !i.slotOf)
// what competes in a batch: its ideas, and its wildcard once someone has written in it
export const candidates = (b: Batch) => (b.slot ? [...b.ideas, b.slot] : b.ideas)
// how many ideas tier 1 is planned for: the goal — or, with no goal, what has come in
export const goalOf = (m: Moec) => (m.closed ? submitted(m).length : m.open ? Math.max(submitted(m).length, 2 * IDEAS) : m.goal)
// how many ideas tier t holds: the goal at tier 1; after that, the ACTUAL winners of
// the tier below's decided batches plus one for each batch still to decide there
export function expected(m: Moec, t: number): number {
  if (t <= 1) return goalOf(m)
  const below = batchesAt(m, t - 1)
  const pending = plan(m, t - 1).length - below.filter((b) => b.decided).length
  // (a final that ended in a tie holds several winners, but nothing goes up from it)
  return below.reduce((s, b) => s + (b.decided ? (m.tie && b.winners.some((id) => m.tie!.includes(id)) ? 1 : b.winners.length) : 0), 0) + pending
}
// tier t's batch sizes: the batches already formed, then the rest split evenly
export function plan(m: Moec, t: number): number[] {
  const bs = batchesAt(m, t)
  const rest = expected(m, t) - bs.reduce((s, b) => s + b.ideas.length, 0)
  return [...bs.map((b) => b.ideas.length), ...(rest > 0 ? groupSizes(rest) : [])]
}
export function structure(m: Moec): number[][] {
  const out: number[][] = []
  for (let t = 1; t < 40 && expected(m, t) > 1; t++) out.push(plan(m, t))
  return out
}
// the final: the one batch of the last planned tier
export const isFinal = (m: Moec, b: Batch) => plan(m, b.tier).length === 1 && structure(m).length === b.tier

// ── the roster ──────────────────────────────────────────────────────────────
export function touch(m: Moec, userId: string, name: string, now: number): void {
  if (!okId(userId)) return
  const r = m.roster.find((x) => x.id === userId)
  if (r) { r.seen = Math.max(r.seen, now); if (name) r.name = name } else m.roster.push({ id: userId, name: name || 'someone', seen: now })
}
export const present = (m: Moec, now: number) => m.roster.filter((r) => now - r.seen <= PRESENT_MS)
// someone just DID something (an idea, a vote, a proposal, a yes)
const acted = (m: Moec, now: number) => { m.actedAt = now; m.live = present(m, now).length }
// WHO COUNTS — everyone PRESENT (Galen, Oct 17 2026, after the first real room: seats always
// equal people present; 12 authors of 24 present had made one table a batch and 9 people watched).
// `took` (written an idea, or voted) stays for the record; it no longer gates seats or tables.
export function took(m: Moec): Set<string> {
  const s = new Set<string>()
  for (const i of m.ideas) if (!i.slotOf) s.add(i.by.id)
  for (const c of m.cells) for (const u of Object.keys(c.votes)) s.add(u)
  return s
}
export const active = (m: Moec, now: number) => present(m, now)

// ── batches + cells ─────────────────────────────────────────────────────────
const cellsOf = (m: Moec, b: Batch) => m.cells.filter((c) => c.batch === b.id)
const batchOf = (m: Moec, c: Cell) => m.batches.find((b) => b.id === c.batch)!
export const votesIn = (m: Moec, b: Batch) => cellsOf(m, b).reduce((s, c) => s + Object.keys(c.votes).length, 0)
export function tallyOf(m: Moec, b: Batch): Record<string, number> {
  const t: Record<string, number> = {}
  for (const id of candidates(b)) t[id] = 0
  for (const c of cellsOf(m, b)) for (const a of Object.values(c.votes)) for (const [id, v] of Object.entries(a)) if (has(t, id)) t[id] += v
  return t
}
// who is at a table and hasn't voted there yet
const choosing = (c: Cell) => c.seats.filter((u) => !has(c.votes, u))
const seatedVoting = (m: Moec, b: Batch) => cellsOf(m, b).flatMap(choosing)

// THE WINNER of a batch: the idea with the most points. ONE idea goes up in the
// batch's own place, so a tier never grows past its plan. IN A TIE nobody is
// knocked out by it: one tied idea takes the place, the others go up too — into
// WILDCARD places of the next tier (see the wildcard). Which one takes the
// place is the backup tie-breaker: former points, then chance.
export type TieFacts = { prior?: Record<string, number> }
export function winnersOf(tally: Record<string, number>, ideas: string[], rand: Rand, facts: TieFacts = {}): string[] {
  let tied = ideas
  for (const by of [tally, facts.prior || {}]) {
    const top = Math.max(...tied.map((id) => by[id] || 0))
    tied = tied.filter((id) => (by[id] || 0) === top)
    if (tied.length === 1) return tied
  }
  return [tied[Math.floor(rand() * tied.length)]]
}
// what a batch's candidates earned before it (in the decided batches they were in)
export function tieFacts(m: Moec, b: Batch): Required<TieFacts> {
  const prior: Record<string, number> = {}
  for (const id of candidates(b)) prior[id] = 0
  const batch = new Map(m.batches.map((x) => [x.id, x]))
  for (const c of m.cells) {
    if (c.batch === b.id || !batch.get(c.batch)?.decided) continue
    for (const a of Object.values(c.votes)) for (const [id, v] of Object.entries(a)) if (has(prior, id) && v > 0) prior[id] += v
  }
  return { prior }
}
// everything an idea has earned so far, in every decided batch it was in
const earned = (m: Moec, id: string) => {
  const done = new Set(m.batches.filter((b) => b.decided).map((b) => b.id))
  let n = 0
  for (const c of m.cells) if (done.has(c.batch)) for (const a of Object.values(c.votes)) n += a[id] > 0 ? a[id] : 0
  return n
}

function decide(m: Moec, b: Batch, rand: Rand, now: number) {
  const tally = tallyOf(m, b)
  const top = Math.max(...candidates(b).map((id) => tally[id] || 0))
  // THE FINAL is the one batch where a tie STANDS: nothing is above it to narrow
  // for, so ideas level on points share the answer (shown as a tie on the result)
  const level = candidates(b).filter((id) => (tally[id] || 0) === top)
  b.decided = true; b.forceAt = undefined; b.auto = undefined // (open proposals lapse with their batch)
  for (const c of cellsOf(m, b)) c.locked = true
  if (top > 0 && level.length > 1 && plan(m, b.tier).length === 1) {
    const { prior } = tieFacts(m, b)
    b.winners = level.sort((x, y) => prior[y] - prior[x] || idea(m, x).at - idea(m, y).at) // (order only: they are equal)
    for (const id of candidates(b)) idea(m, id).state = b.winners.includes(id) ? 'champion' : 'out'
    m.tie = b.winners; m.champion = b.winners[0]
    return
  }
  b.winners = winnersOf(tally, candidates(b), rand, tieFacts(m, b))
  for (const id of candidates(b)) {
    const i = idea(m, id)
    if (b.winners.includes(id)) { i.tier = b.tier + 1; i.state = 'waiting' } else { i.state = 'out'; if (top > 0 && (tally[id] || 0) === top) i.tied = b.tier }
  }
  if (level.length > 1) seatTies(m, b.tier, rand, now)
  form(m, rand, now)
}

// ── THE INDEX ───────────────────────────────────────────────────────────────
// One pass over the state answering "who has judged what" and "where is everyone"
// by lookup. A snapshot: build it, read from it, throw it away at the first change.
export type Index = {
  m: Moec; now: number; present: Moec['roster']; active: Moec['roster'] // active: present AND has taken part — the people who count
  cells: Map<string, Cell[]>            // batch → its cells
  seat: Map<string, Cell>               // person → the open table they are choosing at
  inBatch: Map<string, Set<string>>     // person → the batches they sat or voted in
  judged: Map<string, Set<string>>      // person:tier → the ideas they've judged there
  wrote: Map<string, Set<string>>       // person → the ideas they wrote
  deals: Map<number, number>            // tier → tables a batch may have (dealsAllowed, worked out once per snapshot)
}
export function index(m: Moec, now: number): Index {
  const ix: Index = { m, now, present: present(m, now), active: active(m, now), cells: new Map(), seat: new Map(), inBatch: new Map(), judged: new Map(), wrote: new Map(), deals: new Map() }
  for (const i of m.ideas) { const w = ix.wrote.get(i.by.id); if (w) w.add(i.id); else ix.wrote.set(i.by.id, new Set([i.id])) }
  const batch = new Map(m.batches.map((b) => [b.id, b]))
  for (const c of m.cells) {
    const b = batch.get(c.batch)!
    const cs = ix.cells.get(b.id); if (cs) cs.push(c); else ix.cells.set(b.id, [c])
    for (const u of c.seats) { let s = ix.inBatch.get(u); if (!s) ix.inBatch.set(u, s = new Set()); s.add(b.id) }
    if (!b.decided) for (const u of choosing(c)) if (!ix.seat.has(u)) ix.seat.set(u, c)
    for (const u of Object.keys(c.votes)) {
      const k = u + ':' + b.tier
      let set = ix.judged.get(k); if (!set) ix.judged.set(k, set = new Set())
      for (const id of b.ideas) set.add(id)
    }
  }
  return ix
}
const cellsX = (ix: Index, b: Batch) => ix.cells.get(b.id) || []
const judgedX = (ix: Index, u: string, b: Batch) => { const j = ix.judged.get(u + ':' + b.tier); return !!j && b.ideas.some((id) => j.has(id)) }
const inBatchX = (ix: Index, u: string, b: Batch) => !!ix.inBatch.get(u)?.has(b.id)

// ── seating ─────────────────────────────────────────────────────────────────
export const votingOpen = (m: Moec, _t = 1) => m.closed
// THE RANGE — how many tables a batch may have: the people who count, five to a
// table, spread over the batches planned in its tier (at least one). The final's
// tier plans one batch, so the final gets a table for everyone.
export function dealsAllowed(m: Moec, b: Batch, at?: Index | number): number {
  if (at && typeof at === 'object') { // a snapshot: once per tier (plan() walks every tier below — 150 people × every batch made this the hot path)
    let d = at.deals.get(b.tier)
    if (d === undefined) at.deals.set(b.tier, d = Math.max(1, Math.ceil(at.active.length / (CELL * Math.max(1, plan(m, b.tier).length)))))
    return d
  }
  const people = typeof at === 'number' ? active(m, at).length : Math.max(m.live ?? 0, took(m).size) // no clock: the last known room
  return Math.max(1, Math.ceil(people / (CELL * Math.max(1, plan(m, b.tier).length))))
}
// may this person sit at this batch? not decided, not being completed, never a batch
// whose ideas they judged in that tier, not one they are already in — and a seat:
// a table with room, or room for another table
function canSit(m: Moec, u: string, b: Batch, ix: Index): boolean {
  if (b.decided || b.forceAt || judgedX(ix, u, b) || inBatchX(ix, u, b)) return false
  const cs = cellsX(ix, b)
  return cs.some((c) => c.seats.length < CELL) || cs.length < dealsAllowed(m, b, ix)
}
// is anyone who counts still able to sit at b — now, or once they finish where they are?
function takersLeft(m: Moec, b: Batch, ix: Index): boolean {
  return ix.active.some((p) => !judgedX(ix, p.id, b) && !inBatchX(ix, p.id, b) && !b.decided)
}
// could anyone who counts, not seated anywhere, still join THIS table?
function joinersFor(m: Moec, c: Cell, b: Batch, ix: Index): boolean {
  if (c.seats.length >= CELL) return false
  return ix.active.some((p) => !ix.seat.has(p.id) && !judgedX(ix, p.id, b) && !inBatchX(ix, p.id, b))
}
// a table is DONE when everyone at it has voted and it is full — or nobody who
// counts could still join it (so a table of one or two can decide once the room
// has emptied, and people arriving one at a time still fill a table to five)
function cellDone(m: Moec, c: Cell, b: Batch, ix: Index): boolean {
  if (choosing(c).length) return false
  return Object.keys(c.votes).length >= CELL || !joinersFor(m, c, b, ix)
}
// THE NEXT BATCH for a person (Galen, Oct 25: "make sure cells in a chant fill up to 5 first before new people or repeat voters are sent to
// the next batch"): ANY TABLE WITH A SEAT FREE that they may sit at comes before a new table opens anywhere — the fullest first, then the
// lowest tier, then the oldest. Their own idea, and ideas they judged in an earlier tier, are avoided only BETWEEN tables with room (and
// between new tables) — never by opening a new table while a seat stands empty. With no seat free: the batch with the fewest tables, lowest
// tier first (tier 1 is wrapped up before tier 2), oldest first
export function nextFor(m: Moec, u: string, ix: Index): Batch | null {
  if (!m.closed || m.champion) return null
  const can = m.batches.filter((b) => canSit(m, u, b, ix))
  const fill = (b: Batch) => Math.max(-1, ...cellsX(ix, b).filter((c) => c.seats.length < CELL).map((c) => c.seats.length)) // the fullest open table's seats (-1: none open)
  const withRoom = can.filter((b) => fill(b) >= 0)
  let pool = withRoom.length ? withRoom : can
  const own = (b: Batch) => !!ix.wrote.get(u) && b.ideas.some((id) => ix.wrote.get(u)!.has(id))
  const clean = pool.filter((b) => !own(b)); if (clean.length) pool = clean
  const seen = (b: Batch) => b.ideas.some((id) => { for (let k = 1; k < b.tier; k++) if (ix.judged.get(u + ':' + k)?.has(id)) return true; return false })
  const unseen = pool.filter((b) => !seen(b)); if (unseen.length) pool = unseen
  return pool.sort((x, y) => fill(y) - fill(x) || x.tier - y.tier || cellsX(ix, x).length - cellsX(ix, y).length || x.at - y.at)[0] || null
}
// your open seat: the table you are choosing at (sat, not voted, batch still open)
export const seatOf = (m: Moec, u: string) => m.cells.find((c) => !c.locked && c.seats.includes(u) && !has(c.votes, u) && !batchOf(m, c).decided) || null
export type Seat = { cell: Cell; batch: Batch }
// SIT — take your next table: the batch nextFor() picks (or the one asked for, if
// you may), at its fullest table with a seat free, else a new table of it
export function seat(m: Moec, u: string, now: number, batchId?: string): Seat | string {
  if (!okId(u)) return NOT_YOU
  if (m.champion) return 'this choice is decided'
  if (!m.closed) return m.open ? 'voting starts when the facilitator shifts to sorting' : 'voting starts when the idea goal is reached'
  touch(m, u, '', now)
  const held = seatOf(m, u)
  if (held && (!batchId || held.batch === batchId)) return { cell: held, batch: batchOf(m, held) }
  const ix = index(m, now)
  let b: Batch | null
  if (batchId) { b = m.batches.find((x) => x.id === batchId) || null; if (!b || !canSit(m, u, b, ix)) return 'that batch has no seat for you' }
  else b = nextFor(m, u, ix)
  if (!b) return 'no table is open for you right now'
  if (held) held.seats = held.seats.filter((x) => x !== u) // (asked for another batch: the unvoted seat is given up)
  let c = cellsX(ix, b).filter((x) => x.seats.length < CELL).sort((x, y) => y.seats.length - x.seats.length)[0] || null
  if (!c) { c = { id: nid(m, 'c'), batch: b.id, seats: [], votes: {}, locked: false, at: now }; m.cells.push(c) }
  c.seats.push(u)
  return { cell: c, batch: b }
}
export function leave(m: Moec, u: string): string | null {
  const c = seatOf(m, u)
  if (!c) return 'you have no open seat'
  c.seats = c.seats.filter((x) => x !== u)
  if (!c.seats.length && !Object.keys(c.votes).length) m.cells = m.cells.filter((x) => x !== c)
  return null
}

// WHEN A BATCH DECIDES — no clock. It needs at least one vote, and then:
//   · every table of it is done, and it has had the tables it may have — or no
//     one who counts is left to take it
//   · or someone who voted there CALLED IT (the move-along button)
// If people are still choosing when it is called or forced, they get the 15-second
// notice first and their votes count. (returns true when it decided)
const notice = (b: Batch, now: number) => { if (!b.forceAt) { b.forceAt = now + GRACE_MS; b.auto = true } }
function maybeDecide(m: Moec, b: Batch, rand: Rand, now: number, ix: Index): boolean {
  if (b.decided) return false
  if (b.forceAt) { // a notice is running: once everyone it was for has voted, nothing is left to wait for
    if (b.auto && !seatedVoting(m, b).length) { decide(m, b, rand, now); return true }
    return false
  }
  if (!votesIn(m, b)) return false
  const cs = cellsX(ix, b)
  if (!cs.every((c) => cellDone(m, c, b, ix))) return false
  if (cs.length < dealsAllowed(m, b, ix) && takersLeft(m, b, ix)) return false
  decide(m, b, rand, now)
  return true
}
// CALL IT (the move-along button) — anyone who has voted in a batch can call it:
// the batch decides with the votes that are in (people still choosing get the notice)
export function callIt(m: Moec, u: string, batchId: string, now: number, rand: Rand = Math.random): string | null {
  if (!okId(u)) return NOT_YOU
  tick(m, now, rand)
  const b = m.batches.find((x) => x.id === batchId)
  if (!b || b.decided) return 'this batch is decided'
  if (b.forceAt) return 'it is already being completed'
  if (!cellsOf(m, b).some((c) => has(c.votes, u))) return 'vote in this batch first'
  touch(m, u, '', now); acted(m, now)
  if (seatedVoting(m, b).length) notice(b, now); else decide(m, b, rand, now)
  return null
}

// THE WILDCARD — the fifth place of a batch above tier 1. It keeps good ideas
// from being knocked out too soon. Filled FIRST WITH TIES (an idea that tied for
// first in its batch below and didn't take the batch's place; more ties than
// places → what each has earned so far, then chance), THEN WITH RUNNERS-UP by
// points. Each idea is dealt once. It sits as a copy (the original stays out),
// competes like any idea, and can be rewritten by a wildcard proposal.
export type Wild = { idea: Idea; why: 'tie' | 'runner'; pts: number }
export function wildcardsFor(m: Moec, t: number): Wild[] {
  const out: Wild[] = []
  for (const b of batchesAt(m, t - 1)) {
    if (!b.decided) continue
    const pts = tallyOf(m, b)
    for (const id of candidates(b)) {
      const i = idea(m, id), p = pts[id] || 0
      if (b.winners.includes(id) || i.state !== 'out' || i.wildAt !== undefined || p <= 0) continue
      out.push({ idea: i, why: i.tied === b.tier ? 'tie' : 'runner', pts: p })
    }
  }
  return out
}
export function wildcardFor(m: Moec, t: number, rand: Rand = Math.random): Wild | null {
  const all = wildcardsFor(m, t)
  const ties = all.filter((w) => w.why === 'tie')
  if (ties.length) {
    const score = new Map(ties.map((w) => [w.idea.id, earned(m, w.idea.id)]))
    const top = Math.max(...score.values())
    const level = ties.filter((w) => score.get(w.idea.id) === top)
    return level[Math.floor(rand() * level.length)]
  }
  return all.sort((x, y) => y.pts - x.pts || x.idea.at - y.idea.at)[0] || null
}
function put(m: Moec, b: Batch, w: Wild, now: number): void {
  w.idea.wildAt = b.tier
  if (b.slot) { const sl = idea(m, b.slot); const was = sl.from ? m.ideas.find((i) => i.id === sl.from) : null; if (was) was.wildAt = undefined; Object.assign(sl, { text: w.idea.text, by: w.idea.by, at: now, wild: w.why, from: w.idea.id }); return }
  const id = nid(m, 's')
  m.ideas.push({ id, text: w.idea.text, by: w.idea.by, at: now, tier: b.tier, state: 'batched', slotOf: b.id, history: [], wild: w.why, from: w.idea.id })
  b.slot = id
}
function dealWild(m: Moec, b: Batch, rand: Rand, now: number): void {
  if (b.tier < 2 || b.slot) return
  const w = wildcardFor(m, b.tier, rand)
  if (w) put(m, b, w, now)
}
// A TIE JUST HAPPENED at tier t: its ideas that didn't take the place go to the
// wildcard places of tier t+1 batches that ALREADY formed — an empty one first,
// else one holding a runner-up that nobody has judged yet
function seatTies(m: Moec, t: number, rand: Rand, now: number): void {
  for (const b of batchesAt(m, t + 1)) {
    if (b.decided || b.forceAt) continue
    const sl = b.slot ? idea(m, b.slot) : null
    const free = !sl || (sl.wild === 'runner' && !sl.history?.length && votesIn(m, b) === 0 && !(b.proposals || []).length)
    if (!free) continue
    const w = wildcardFor(m, t + 1, rand)
    if (!w || w.why !== 'tie') return
    put(m, b, w, now)
  }
}

// FORM — make every batch whose planned ideas are waiting; stops at the champion.
// Tier 1 forms all at once when submissions close (the count is known); above it,
// a batch forms when the winners it is planned for have come up.
export function form(m: Moec, rand: Rand = Math.random, now = 0): void {
  if (!m.closed) return
  for (let guard = 0; guard < 100000 && !m.champion; guard++) {
    let made = false
    for (let t = 1; t < 40; t++) {
      const exp = expected(m, t)
      if (exp === 0) break
      const pool = poolAt(m, t, now)
      if (exp === 1 && pool.length === 1) { m.champion = pool[0].id; pool[0].state = 'champion'; return }
      const next = plan(m, t)[batchesAt(m, t).length]
      if (!next || pool.length < next) continue
      const ideas = pool.slice(0, next)
      const b: Batch = { id: nid(m, 'b'), tier: t, ideas: ideas.map((i) => i.id), decided: false, winners: [], at: m.n }
      for (const i of ideas) i.state = 'batched'
      m.batches.push(b)
      made = true
      if (ideas.length === 1) { decide(m, b, rand, now); continue } // a lone idea with no rivals needs no vote
      dealWild(m, b, rand, now)
    }
    if (!made) return
  }
}

// ── ideas ───────────────────────────────────────────────────────────────────
// when this person may submit next: their ideas come IDEA_GAP_MS apart
export const nextIdeaAt = (m: Moec, u: string) => Math.max(0, ...submitted(m).filter((i) => i.by.id === u).map((i) => i.at)) + IDEA_GAP_MS
export function addIdea(m: Moec, i: { id: string; text: string; by: { id: string; name: string }; at: number }, rand: Rand = Math.random, now = i.at): string | null {
  tick(m, now, rand)
  if (!okId(i.by.id) || !okId(i.id)) return NOT_YOU
  if (m.closed || m.closeAt || m.champion) return 'idea submissions are closed'
  if (!m.open && submitted(m).length >= m.goal) return 'the idea goal is reached'
  const mine = submitted(m).filter((x) => x.by.id === i.by.id)
  if (mine.length && now < nextIdeaAt(m, i.by.id)) return `another idea in ${Math.ceil((nextIdeaAt(m, i.by.id) - now) / 1000)} seconds`
  if (m.ideas.some((x) => !x.slotOf && x.text.trim() === i.text.trim())) return 'that idea is already in'
  m.ideas.push({ ...i, at: now, tier: 1, state: 'waiting' })
  touch(m, i.by.id, i.by.name, now); acted(m, now)
  if (!m.open && submitted(m).length >= m.goal) { m.closed = true; m.closeAt = undefined; form(m, rand, now) }
  return null
}
// EDIT — your idea can be changed until someone has voted on it. No clock.
export function canEdit(m: Moec, i: Idea): boolean {
  if (i.slotOf || i.tier !== 1 || m.champion) return false
  if (i.state === 'waiting') return true
  if (i.state !== 'batched') return false
  const b = m.batches.find((x) => !x.decided && x.ideas.includes(i.id))
  return !!b && !b.forceAt && votesIn(m, b) === 0
}
export function editIdea(m: Moec, userId: string, ideaId: string, text: string | null, _now = 0): string | null {
  const i = m.ideas.find((x) => x.id === ideaId)
  if (!i || i.by.id !== userId) return 'not your idea'
  if (!canEdit(m, i)) return "people have started voting on it — it can't change now"
  const t = String(text ?? '').trim().slice(0, TEXT_MAX)
  if (!t) return 'write the idea first'
  if (m.ideas.some((x) => x !== i && !x.slotOf && x.text.trim() === t && x.state !== 'out')) return 'that idea is already in'
  i.text = t
  return null
}
export function removeIdea(m: Moec, ideaId: string): string | null {
  const i = m.ideas.find((x) => x.id === ideaId)
  if (!i) return 'no such idea'
  if (i.state !== 'waiting' || i.tier !== 1 || i.slotOf || m.closed) return 'it is already in a batch'
  m.ideas = m.ideas.filter((x) => x !== i)
  return null
}

// VOTE — at the table you are choosing at (or, with batchId, any open batch you
// have voted in: VOTES DON'T LOCK until the batch is decided). Having voted, you
// may take your next table at once; this one keeps your vote.
export function vote(m: Moec, u: string, a: Allocation, check: Check, rand: Rand = Math.random, now = 0, batchId?: string): string | null {
  if (!okId(u)) return NOT_YOU
  tick(m, now, rand)
  const want = (x: Cell) => !batchId || x.batch === batchId
  let c = m.cells.find((x) => want(x) && !x.locked && x.seats.includes(u) && !has(x.votes, u) && !batchOf(m, x).decided) || null
  if (!c) c = [...m.cells].reverse().find((x) => want(x) && has(x.votes, u) && !batchOf(m, x).decided) || null
  if (!c) return m.cells.some((x) => want(x) && has(x.votes, u)) ? 'this table has closed — votes are final' : 'take a seat first'
  const b = batchOf(m, c)
  const why = check(a, candidates(b))
  if (why) return why
  c.votes[u] = a
  touch(m, u, '', now); acted(m, now)
  maybeDecide(m, b, rand, now, index(m, now))
  return null
}

// ── the wildcard's text (proposals) ─────────────────────────────────────────
// who has points in the wildcard, and how many (they're told when its text changes)
export function backersOf(m: Moec, b: Batch): Record<string, number> {
  const out: Record<string, number> = {}
  if (!b.slot) return out
  for (const c of cellsOf(m, b)) for (const [u, al] of Object.entries(c.votes)) if (al[b.slot] > 0) out[u] = al[b.slot]
  return out
}
function setSlotText(m: Moec, b: Batch, text: string, by: { id: string; name: string }, now: number) {
  if (!b.slot) { const id = nid(m, 's'); m.ideas.push({ id, text, by, at: now, tier: b.tier, state: 'batched', slotOf: b.id, history: [] }); b.slot = id; return }
  const sl = idea(m, b.slot)
  ;(sl.history ||= []).push({ text: sl.text, by: sl.by, at: sl.at })
  sl.text = text; sl.by = by; sl.at = now
}
const myCell = (m: Moec, b: Batch, u: string) => cellsOf(m, b).slice().reverse().find((c) => c.seats.includes(u) || has(c.votes, u)) || null
// the batch's people (seated or voted at any of its tables) who are live right now
export function liveIn(m: Moec, b: Batch, now: number): string[] {
  const inIt = new Set(cellsOf(m, b).flatMap((c) => [...c.seats, ...Object.keys(c.votes)]))
  return present(m, now).map((p) => p.id).filter((u) => inIt.has(u))
}
// THE BATCH THRESHOLD — yes from more than half of the batch's live people; for a
// proposal never below what it was when proposed
export const thresholdOf = (m: Moec, b: Batch, now: number) => Math.floor(liveIn(m, b, now).length / 2) + 1
export const needOf = (m: Moec, b: Batch, p: Proposal, now: number) => Math.max(p.need, thresholdOf(m, b, now))
export const openProposals = (b: Batch): Proposal[] => (b.decided ? [] : (b.proposals || []).filter((p) => !p.adopted))
export const leading = (b: Batch): Proposal | null => openProposals(b).sort((x, y) => y.yes.length - x.yes.length || x.at - y.at)[0] || null
function settle(m: Moec, b: Batch, p: Proposal, cells: string[], now: number): SlotResult {
  const backers = Object.keys(backersOf(m, b))
  const adopted = p.yes.length >= needOf(m, b, p, now)
  if (adopted) { setSlotText(m, b, p.text, p.by, now); p.adopted = now }
  return { outcome: adopted ? 'adopted' : 'pending', batch: b.id, proposal: p.id, by: p.by.id, cells, backers }
}
// PROPOSE — a wildcard proposal. It's posted in your table's chat; you count as its first yes.
export function propose(m: Moec, u: string, name: string, batchId: string, text: string, now: number, rand: Rand = Math.random): SlotResult | string {
  if (!okId(u)) return NOT_YOU
  tick(m, now, rand)
  const b = m.batches.find((x) => x.id === batchId)
  if (!b || b.decided) return 'this batch is decided'
  if (b.forceAt) return 'this batch is being completed — no new proposals'
  const cell = myCell(m, b, u)
  if (!cell) return 'take a seat in this batch first'
  if (((b.tries || {})[u] || 0) >= MAX_PROPOSALS) return 'you have made your proposal for this batch — one each'
  const t = String(text || '').trim().slice(0, TEXT_MAX)
  if (!t) return 'write it first'
  if (candidates(b).some((id) => idea(m, id).text.trim() === t) || openProposals(b).some((p) => p.text === t)) return 'that text is already in this batch'
  ;(b.tries ||= {})[u] = (b.tries[u] || 0) + 1
  touch(m, u, name, now); acted(m, now)
  const p: Proposal = { id: nid(m, 'p'), text: t, by: { id: u, name: name || 'someone' }, at: now, need: thresholdOf(m, b, now), shown: [], yes: [u] }
  ;(b.proposals ||= []).push(p)
  reach(m, b)
  return settle(m, b, p, [...p.shown], now)
}
// REACH — a proposal is shown at EVERY table of its batch, at once. Returns what
// is newly shown where, so the server can post the chat entries.
export function reach(m: Moec, b: Batch): { proposal: string; cells: string[] }[] {
  const tables = cellsOf(m, b).filter((c) => c.seats.length || Object.keys(c.votes).length).map((c) => c.id)
  const out: { proposal: string; cells: string[] }[] = []
  for (const p of openProposals(b)) {
    const fresh = tables.filter((id) => !p.shown.includes(id))
    if (fresh.length) { p.shown.push(...fresh); out.push({ proposal: p.id, cells: fresh }) }
  }
  return out
}
// YES — anyone in the batch can say yes (or ignore it). A yes reposts the entry at their table with the new count.
export function answer(m: Moec, u: string, batchId: string, proposalId: string, now: number, rand: Rand = Math.random): SlotResult | string {
  if (!okId(u)) return NOT_YOU
  tick(m, now, rand)
  const b = m.batches.find((x) => x.id === batchId)
  const p = b ? openProposals(b).find((x) => x.id === proposalId) : null
  if (!b || !p) return 'that proposal is no longer open'
  const cell = myCell(m, b, u)
  if (!cell) return 'take a seat in this batch first'
  if (p.yes.includes(u)) return 'you have said yes to this one'
  p.yes.push(u)
  touch(m, u, '', now); acted(m, now)
  const fresh = (reach(m, b).find((x) => x.proposal === p.id)?.cells || []).filter((id) => id !== cell.id)
  return settle(m, b, p, [cell.id, ...fresh], now)
}

// ── the facilitator (the unsticker) ─────────────────────────────────────────
// force a batch: everyone choosing there gets GRACE_MS to lock in, then it decides
export function forceBatch(m: Moec, batchId: string, now: number): string | null {
  const b = m.batches.find((x) => x.id === batchId)
  if (!b || b.decided) return 'no open batch with that id'
  if (b.forceAt && !b.auto) return 'already counting down'
  b.forceAt = b.forceAt && b.auto ? Math.min(b.forceAt, now + GRACE_MS) : now + GRACE_MS; b.auto = undefined
  return null
}
// ADVANCE THE TIER (Galen, Oct 18: the facilitator's button is per TIER, not per batch): every open batch of the
// lowest tier still deciding gets the grace, then decides with the votes it has
export function forceTier(m: Moec, now: number): { tier: number; batches: string[] } | string {
  if (m.champion) return 'this choice is decided'
  if (!m.closed) return 'voting has not started yet'
  const open = m.batches.filter((b) => !b.decided)
  if (!open.length) return 'nothing is open to advance'
  const tier = Math.min(...open.map((b) => b.tier))
  const batches: string[] = []
  for (const b of open.filter((x) => x.tier === tier)) if (!forceBatch(m, b.id, now)) batches.push(b.id)
  return batches.length ? { tier, batches } : 'this tier is already counting down'
}
export const FAC_WINDOW_DEF = 60 * 60_000
// has the facilitator's window run out? (no window, or 0, never runs out — chants made before Oct 18 included)
export const facLapsed = (m: Moec, now: number): boolean => !!m.facWindow && now - (m.facAt ?? 0) >= m.facWindow
export const facOpensAt = (m: Moec): number | null => (m.facWindow ? (m.facAt ?? 0) + m.facWindow : null)
// shift from gathering to sorting: anyone writing gets GRACE_MS to submit, then voting starts
export function closeSubmissions(m: Moec, now: number): string | null {
  if (m.champion) return 'this choice is decided'
  if (m.closed || m.closeAt) return 'submissions are already closing'
  m.closeAt = now + GRACE_MS
  return null
}

// TICK — apply what has run out. Every read and write calls it. Returns the
// batches a force couldn't decide (still no votes).
export function tick(m: Moec, now: number, rand: Rand = Math.random): string[] {
  return tickReport(m, now, rand).failed
}
export function tickReport(m: Moec, now: number, rand: Rand = Math.random): { failed: string[]; moved: { user: string; to: string | null }[] } {
  const failed: string[] = [], moved: { user: string; to: string | null }[] = []
  if (m.closeAt && now >= m.closeAt) {
    m.closeAt = undefined
    if (submitted(m).length) { m.closed = true; form(m, rand, now) }
  }
  // a seat without a vote goes after two minutes without input; a table nobody sat at goes with it
  const seenAt = new Map(m.roster.map((r) => [r.id, r.seen]))
  const openBatch = new Set(m.batches.filter((b) => !b.decided).map((b) => b.id))
  for (const c of m.cells) if (openBatch.has(c.batch)) c.seats = c.seats.filter((u) => has(c.votes, u) || now - (seenAt.get(u) ?? 0) <= PRESENT_MS)
  m.cells = m.cells.filter((c) => c.seats.length || Object.keys(c.votes).length || !openBatch.has(c.batch))
  for (const b of [...m.batches]) {
    if (b.decided || !b.forceAt || now < b.forceAt) continue
    if (votesIn(m, b) > 0) decide(m, b, rand, now)
    else { b.forceAt = undefined; failed.push(b.id) }
  }
  form(m, rand, now)
  let ix = index(m, now)
  for (const b of [...m.batches]) if (maybeDecide(m, b, rand, now, ix)) ix = index(m, now)
  return { failed, moved }
}

// ── what people and the audit see ───────────────────────────────────────────
export type BatchState = {
  state: 'decided' | 'completing' | 'voting' | 'waiting for voters' | 'stuck' | 'not open yet'
  cells: number; locked: number; min: number; max: number; votes: number; seatedVoting: number; couldJoin: number
}
export function batchState(m: Moec, b: Batch, now: number, ix: Index = index(m, now)): BatchState {
  const cs = cellsX(ix, b)
  const done = cs.filter((c) => cellDone(m, c, b, ix)).length
  const base = { cells: cs.length, locked: done, min: 1, max: dealsAllowed(m, b, ix), votes: cs.reduce((n, c) => n + Object.keys(c.votes).length, 0), seatedVoting: seatedVoting(m, b).length, couldJoin: b.decided ? 0 : ix.active.filter((p) => canSit(m, p.id, b, ix)).length }
  const state: BatchState['state'] = b.decided ? 'decided' : b.forceAt ? 'completing' : !m.closed ? 'not open yet'
    : base.seatedVoting ? 'voting' : base.couldJoin ? 'waiting for voters' : 'stuck'
  return { state, ...base }
}
// a batch is STUCK when it needs votes and nobody who counts could sit at it
export function stuck(m: Moec, b: Batch, now: number, ix: Index = index(m, now)): boolean {
  if (b.decided || !m.closed || b.forceAt) return false
  return !seatedVoting(m, b).length && !takersLeft(m, b, ix)
}
// YOUR TRAIL — every table you have sat at, in order (the strip by the ★: go back and look)
export type Trail = { cell: string; batch: string; tier: number; number: number; decided: boolean; voted: boolean; at: number }
export function trailOf(m: Moec, u: string): Trail[] {
  return m.cells.filter((c) => c.seats.includes(u) || has(c.votes, u)).sort((x, y) => x.at - y.at).map((c) => {
    const b = batchOf(m, c)
    return { cell: c.id, batch: b.id, tier: b.tier, number: batchesAt(m, b.tier).indexOf(b) + 1, decided: b.decided, voted: has(c.votes, u), at: c.at }
  })
}
export function actionsFor(m: Moec, u: string, now: number, ix: Index = index(m, now)) {
  const next = ix.seat.has(u) ? null : nextFor(m, u, ix)
  return {
    submit: !m.closed && !m.closeAt && !m.champion,
    nextIdeaAt: nextIdeaAt(m, u),
    closingAt: m.closeAt ?? null,
    seated: ix.seat.get(u) || null,
    open: next ? [{ id: next.id, tier: next.tier }] : [], // a table is open for you: take it
    decided: !!m.champion,
  }
}
// ── the shape of the whole thing ────────────────────────────────────────────
export type Stage = {
  status: 'submissions' | 'voting' | 'complete'; ideas: number; goal: number; people: number; tier: number; tiers: number; planned: number; decided: number
  live: number; at: number
}
export function stageOf(m: Moec): Stage {
  const st = structure(m)
  return {
    status: m.champion ? 'complete' : m.closed ? 'voting' : 'submissions',
    ideas: submitted(m).length, goal: m.closed ? submitted(m).length : m.open ? 0 : m.goal, people: m.roster.length,
    tier: m.batches.reduce((t, b) => Math.max(t, b.tier), 1), tiers: Math.max(1, st.length),
    planned: st.reduce((n, t) => n + t.length, 0), decided: m.batches.filter((b) => b.decided).length,
    live: m.live || 0, at: m.actedAt || 0,
  }
}
export const progressOf = (s: Stage) => Math.min(1, s.status === 'complete' ? 1 : s.status === 'voting' ? s.decided / Math.max(1, s.planned) : s.goal > 0 ? s.ideas / s.goal : 0)
export const HEAT = 0.6, CLOSE = 0.8, HEAT_HALF_MS = 10 * 60_000
export function weightOf(s: Stage, now: number): number {
  const people = Math.log10(s.people + 1)
  const age = Math.max(0, now - s.at)
  const heat = s.at && s.status !== 'complete' ? Math.min(1, Math.log10(s.live + 1) / Math.max(1, people)) * Math.pow(0.5, age / HEAT_HALF_MS) : 0
  const close = s.status === 'voting' ? progressOf(s) : 0
  return people + HEAT * heat + CLOSE * close
}
// WAITING — what the chant is waiting on, for someone with nothing to do right now
//   on: 'ideas'  voting hasn't started — it needs this many more ideas (or the facilitator's shift)
//       'votes'  the tier's open batches are being judged; your next table opens when one has a seat for you
//       'help'   open batches need votes and nobody who counts can sit at them
// null = nothing to explain (you are choosing, or a table is open for you, or it's decided)
export type Waiting = {
  on: 'ideas' | 'votes' | 'help'; tier: number; tiers: number; here: number
  ideasToGo: number
  batches: { decided: number; open: number; planned: number }
  votesToGo: number; voting: number
  next: { tier: number; afterBatches: number } | null
  voted: boolean
}
export function waitingOf(m: Moec, u: string, now: number, ix: Index = index(m, now)): Waiting | null {
  if (m.champion || ix.seat.has(u)) return null
  if (m.closed && nextFor(m, u, ix)) return null // (a table is open: take it)
  const st = structure(m), here = ix.present.length
  const base = { tiers: Math.max(1, st.length), here, ideasToGo: 0, votesToGo: 0, voting: 0, next: null, voted: false }
  if (!m.closed) return { ...base, on: 'ideas', tier: 1, ideasToGo: m.open ? 0 : Math.max(0, m.goal - submitted(m).length), batches: { decided: 0, open: 0, planned: plan(m, 1).length } }
  let t = 1
  for (; t <= st.length; t++) if (batchesAt(m, t).some((b) => !b.decided) || batchesAt(m, t).length < plan(m, t).length) break
  t = Math.min(t, Math.max(1, st.length))
  const bs = batchesAt(m, t), open = bs.filter((b) => !b.decided)
  const voting = open.reduce((n, b) => n + seatedVoting(m, b).length, 0)
  const canMove = open.some((b) => seatedVoting(m, b).length || takersLeft(m, b, ix))
  const size = plan(m, t + 1)[batchesAt(m, t + 1).length]
  return {
    ...base, on: open.length && !canMove ? 'help' : 'votes', tier: t,
    batches: { decided: bs.filter((b) => b.decided).length, open: open.length, planned: Math.max(plan(m, t).length, bs.length) },
    votesToGo: open.reduce((n, b) => n + Math.max(0, CELL - votesIn(m, b)), 0), voting,
    next: t < st.length && size ? { tier: t + 1, afterBatches: Math.max(0, size - poolAt(m, t + 1, now).length) } : null,
    voted: [...(ix.judged.get(u + ':' + t) || [])].length > 0,
  }
}
// CUES — the facilitator is TOLD when the chant needs them: once nothing has
// happened for CUE_QUIET_MS, what is holding it up and what would move it
export type Cue = { kind: 'complete' | 'close' | 'people'; batches: string[]; tier: number; votes: number; ideas: number }
export function cuesFor(m: Moec, now: number, ix: Index = index(m, now)): Cue[] {
  if (m.champion || now - (m.actedAt || 0) < CUE_QUIET_MS) return []
  const out: Cue[] = [], ideas = submitted(m).length
  const open = m.batches.filter((b) => !b.decided && !b.forceAt && m.closed)
  const idle = open.filter((b) => !seatedVoting(m, b).length && !takersLeft(m, b, ix))
  const some = idle.filter((b) => votesIn(m, b) > 0), none = idle.filter((b) => votesIn(m, b) === 0)
  if (some.length) out.push({ kind: 'complete', batches: some.map((b) => b.id), tier: Math.min(...some.map((b) => b.tier)), votes: some.reduce((n, b) => n + votesIn(m, b), 0), ideas })
  if (!m.closed && !m.closeAt && ideas >= 2) out.push({ kind: 'close', batches: [], tier: 1, votes: 0, ideas })
  if (none.length && !some.length) out.push({ kind: 'people', batches: none.map((b) => b.id), tier: Math.min(...none.map((b) => b.tier)), votes: 0, ideas })
  return out
}
// THE RESULT — the final batch's ideas in order of points (the top five), and whether first place is shared
export type Result = { tie: boolean; of: number; top: { id: string; text: string; by: string; points: number; place: number; fluid: boolean }[] }
export function resultOf(m: Moec): Result | null {
  if (!m.champion) return null
  const won = m.tie || [m.champion]
  const b = [...m.batches].reverse().find((x) => x.decided && candidates(x).includes(m.champion!))
  const pts = b ? tallyOf(m, b) : {}
  const ids = b ? candidates(b).slice().sort((x, y) => Number(won.includes(y)) - Number(won.includes(x)) || (pts[y] || 0) - (pts[x] || 0) || won.indexOf(x) - won.indexOf(y)) : [m.champion]
  let place = 0, last = NaN
  return {
    tie: won.length > 1, of: submitted(m).length,
    top: ids.slice(0, 5).map((id, k) => { const i = idea(m, id), p = pts[id] || 0; if (p !== last || (k > 0 && !won.includes(id) && place === 1 && won.length === k)) { place = k + 1; last = p } return { id, text: i.text, by: i.by.name, points: p, place, fluid: !!i.slotOf } }),
  }
}
// THE MAP — the whole structure, tier by tier: every batch's state, which are yours
// (you sat or voted there) and which hold your idea. States: d decided · v voting
// (has votes) · o open (no votes yet) · . planned (its ideas aren't all in yet)
export const MAP_DOTS = 150
export type MapTier = { tier: number; planned: number; decided: number; voting: number; open: number; cells: string | null; mine: number[]; idea: number[] }
export function mapOf(m: Moec, userId: string): MapTier[] {
  return structure(m).map((p, k) => {
    const t = k + 1, bs = batchesAt(m, t)
    const state = (b: Batch) => (b.decided ? 'd' : votesIn(m, b) > 0 ? 'v' : 'o')
    const states = bs.map(state)
    const planned = Math.max(p.length, bs.length)
    return {
      tier: t, planned, decided: states.filter((x) => x === 'd').length, voting: states.filter((x) => x === 'v').length, open: states.filter((x) => x === 'o').length,
      cells: planned <= MAP_DOTS ? states.join('') + '.'.repeat(planned - bs.length) : null,
      mine: bs.flatMap((b, i) => (cellsOf(m, b).some((c) => c.seats.includes(userId) || has(c.votes, userId)) ? [i] : [])),
      idea: bs.flatMap((b, i) => (candidates(b).some((id) => idea(m, id).by.id === userId) ? [i] : [])),
    }
  })
}
// LOOK — one batch, read only: what competed there and what came out of it
export function lookAt(m: Moec, tier: number, index: number) {
  const b = batchesAt(m, tier)[index]
  if (!b) return null
  return {
    tier, index, kind: 'main', decided: b.decided, votes: votesIn(m, b), cells: cellsOf(m, b).length,
    ideas: candidates(b).map((id) => { const i = idea(m, id); return { text: i.text, by: i.by.name, fluid: !!i.slotOf, won: b.winners.includes(id) } }),
  }
}
export { cellsOf, batchOf }

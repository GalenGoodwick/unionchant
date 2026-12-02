// engine v6 — factory democracy, people flow (docs/moec-pipeline.md). Each test is one of Galen's rules.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  fresh, editIdea, canEdit, groupSizes, structure, plan, addIdea, removeIdea, seat, leave, vote, forceBatch, closeSubmissions,
  tick, stuck, actionsFor, batchesAt, cellsOf, touch, winnersOf, expected, batchState, propose, answer, seatOf, trailOf, nextFor, index, resultOf, waitingOf, okId, isFinal, goalOf, callIt, dealsAllowed, forceTier, facLapsed, facOpensAt, active, nextIdeaAt, votesIn,
  cuesFor, CUE_QUIET_MS, present, stageOf, weightOf, progressOf, HEAT, CLOSE, HEAT_HALF_MS, mapOf, lookAt, candidates, tallyOf, thresholdOf, leading, CELL, GRACE_MS, IDEAS, IDEA_GAP_MS, PRESENT_MS, SMALL, MAX_PROPOSALS, reach, wildcardFor, votingOpen,
} from '../../lib/fast-chant/engine.ts'
import { checkVote } from '../../lib/fast-chant/points.ts'

function seeded(n = 1) { return () => { n = (n * 16807) % 2147483647; return (n - 1) / 2147483646 } }
const T0 = 1_000_000
const LATER = 120_000 + 1000 // after PRESENT_MS: the idea authors have gone quiet, only the sitters count
const idea = (i, by = 'a' + i) => ({ id: 'i' + i, text: 'idea ' + i, by: { id: by, name: by }, at: T0 + i })
const num = (id) => +id.replace(/\D/g, '')
const all10 = (id) => ({ [id]: 10 })
const byId = (m, id) => m.ideas.find((i) => i.id === id)
const batchOfSeat = (m, u) => { const c = seatOf(m, u); return c ? m.batches.find((x) => x.id === c.batch) : null }
// n ideas from n different people, goal n → closed, tier 1 formed
function chant(n, rand = seeded(), goal = n) { const m = fresh(goal); for (let i = 0; i < n; i++) addIdea(m, idea(i), rand, T0 + i); return m }
// sit u down and back the lowest-numbered idea at their table's batch
function sitVote(m, u, rand, now = T0) {
  touch(m, u, u, now)
  const s = seat(m, u, now); if (typeof s === 'string') return s
  return vote(m, u, all10([...candidates(s.batch)].sort((x, y) => num(x) - num(y))[0]), checkVote, rand, now)
}
// everyone keeps voting until the chant is decided (or nothing moves)
function run(m, people, rand, now = T0, rounds = 400) {
  for (let r = 0; r < rounds && !m.champion; r++) {
    let moved = false
    for (const u of people) { if (sitVote(m, u, rand, now) === null) moved = true }
    now += 1000; tick(m, now, rand)
    if (!moved && !m.batches.some((b) => b.forceAt)) break
  }
  return now
}

test('constants: tables of five, batches of four, ideas thirty seconds apart', () => {
  assert.equal(CELL, 5); assert.equal(IDEAS, 4); assert.equal(IDEA_GAP_MS, 30_000); assert.equal(MAX_PROPOSALS, 1)
})
test('the plan: even batches of 3–4, tiers down to one', () => {
  assert.deepEqual(groupSizes(25), [4, 4, 4, 4, 3, 3, 3])
  assert.deepEqual(groupSizes(5), [3, 2]); assert.deepEqual(groupSizes(6), [3, 3]); assert.deepEqual(groupSizes(8), [4, 4])
  const m = fresh(25)
  assert.deepEqual(structure(m), [[4, 4, 4, 4, 3, 3, 3], [4, 3], [2]])
  assert.equal(expected(m, 2), 7); assert.equal(expected(m, 3), 2); assert.equal(expected(m, 4), 1)
})

// ── ideas ───────────────────────────────────────────────────────────────────
test('several ideas each, thirty seconds apart; the same text once', () => {
  const m = fresh(25), rand = seeded()
  assert.equal(addIdea(m, idea(0, 'me'), rand, T0), null)
  assert.match(addIdea(m, idea(1, 'me'), rand, T0 + 5000), /another idea in 25 seconds/)
  assert.equal(nextIdeaAt(m, 'me'), T0 + IDEA_GAP_MS)
  assert.equal(addIdea(m, idea(1, 'me'), rand, T0 + IDEA_GAP_MS), null)
  assert.match(addIdea(m, { ...idea(2, 'other'), text: 'idea 1' }, rand, T0 + 1), /already in/)
  assert.equal(addIdea(m, idea(3, 'other'), rand, T0 + 1), null, 'the gap is per person')
})
test('nothing forms and nobody sits until the goal is reached; then tier 1 forms all at once', () => {
  const m = fresh(25), rand = seeded()
  for (let i = 0; i < 24; i++) addIdea(m, idea(i), rand, T0 + i)
  assert.equal(m.closed, false); assert.equal(batchesAt(m, 1).length, 0); assert.equal(votingOpen(m), false)
  assert.match(seat(m, 'a0', T0), /idea goal is reached/)
  addIdea(m, idea(24), rand, T0 + 24)
  assert.equal(m.closed, true)
  assert.deepEqual(batchesAt(m, 1).map((b) => b.ideas.length), [4, 4, 4, 4, 3, 3, 3], 'every tier-1 batch formed, no tail')
  assert.match(addIdea(m, idea(25), rand, T0 + 30), /closed/)
})
test('no goal: the facilitator closes (15 s grace) and voting starts on what came in', () => {
  const m = fresh(0), rand = seeded()
  assert.equal(m.open, true); assert.equal(goalOf(m), 8)
  for (let i = 0; i < 11; i++) addIdea(m, idea(i), rand, T0 + i)
  assert.equal(m.closed, false); assert.match(seat(m, 'a0', T0), /facilitator shifts/)
  assert.equal(closeSubmissions(m, T0 + 20), null)
  assert.match(addIdea(m, idea(11), rand, T0 + 21), /closed/, 'nothing arrives during the grace')
  tick(m, T0 + 20 + GRACE_MS, rand)
  assert.equal(m.closed, true); assert.equal(goalOf(m), 11)
  assert.deepEqual(batchesAt(m, 1).map((b) => b.ideas.length), [4, 4, 3])
})
test('one idea wins outright; two to four ideas are one batch, the final', () => {
  const one = fresh(1), rand = seeded(); addIdea(one, idea(0), rand, T0); assert.equal(one.champion, 'i0')
  const m = chant(3, rand); assert.equal(batchesAt(m, 1).length, 1); assert.ok(isFinal(m, batchesAt(m, 1)[0]))
})
test('an idea can be edited until someone has voted on it; removed only before the close', () => {
  const m = fresh(8), rand = seeded()
  addIdea(m, idea(0, 'me'), rand, T0)
  assert.equal(editIdea(m, 'me', 'i0', 'better'), null); assert.match(editIdea(m, 'you', 'i0', 'x'), /not your idea/)
  assert.equal(removeIdea(m, 'i0'), null)
  for (let i = 0; i < 8; i++) addIdea(m, idea(i), rand, T0 + 100 + i)
  assert.ok(canEdit(m, byId(m, 'i0')), 'in a batch with no vote yet')
  assert.match(removeIdea(m, 'i0'), /already in a batch/)
  sitVote(m, 'z', rand, T0 + LATER)
  const b = m.batches.find((x) => votesIn(m, x) > 0)
  assert.ok(b && b.ideas.every((id) => !canEdit(m, byId(m, id))), "a vote freezes the batch's ideas")
})

// ── seats flow ──────────────────────────────────────────────────────────────
test('sitting down: the first opens a table; five share it; the sixth sits at another batch (fewest tables first)', () => {
  const m = chant(25), now = T0 + LATER
  const s0 = seat(m, 'p0', now); assert.equal(typeof s0, 'object')
  for (let k = 1; k < 5; k++) { const s = seat(m, 'p' + k, now); assert.equal(s.cell.id, s0.cell.id, 'same table') }
  const s5 = seat(m, 'p5', now); assert.notEqual(s5.batch.id, s0.batch.id, 'a batch with no table yet comes first')
  assert.deepEqual([...s0.cell.seats].sort(), ['p0', 'p1', 'p2', 'p3', 'p4'])
  assert.equal(seat(m, 'p0', now).cell.id, s0.cell.id, 'sitting again is the same seat')
  const sw = seat(m, 'p0', now, s5.batch.id); assert.equal(sw.batch.id, s5.batch.id, 'asking for another batch moves you'); assert.ok(!s0.cell.seats.includes('p0'), 'the unvoted seat is given up')
})
test('tables fill to five FIRST (Oct 25): a seat free at a table beats a new table — even one holding your own idea; the fullest table first', () => {
  const m = chant(25), now = T0 + LATER
  const s0 = seat(m, 'p0', now); seat(m, 'p1', now)
  const b0 = s0.batch, author = byId(m, b0.ideas[0]).by.id // the author of an idea at that table
  const s = seat(m, author, now)
  assert.equal(s.cell.id, s0.cell.id, 'the author takes the empty seat at the table with their own idea rather than opening a new table')
  for (let k = 2; k < 4; k++) assert.equal(seat(m, 'p' + k, now).cell.id, s0.cell.id)
  assert.equal(s0.cell.seats.length, 5, 'full')
  const n1 = seat(m, 'q0', now); assert.notEqual(n1.cell.id, s0.cell.id, 'only a full table sends the next person to a new one')
  const n2 = seat(m, 'q1', now); assert.equal(n2.cell.id, n1.cell.id, 'and the next fills that one')
})
test('the fullest open table anywhere comes first — a repeat voter fills a waiting table before another opens', () => {
  const m = chant(25), rand = seeded(), now = T0 + LATER
  for (let k = 0; k < 5; k++) seat(m, 'p' + k, now) // table A: full
  const a = seat(m, 'r0', now); seat(m, 'r1', now); seat(m, 'r2', now) // table B: 3
  const c = seat(m, 'x0', now, m.batches.find((b) => b.tier === 1 && b.id !== a.batch.id && b.id !== batchOfSeat(m, 'p0').id).id) // table C: 1 (asked for)
  assert.equal(vote(m, 'p0', all10(batchOfSeat(m, 'p0').ideas[0]), checkVote, rand, now), null)
  const next = seat(m, 'p0', now + 1)
  assert.equal(next.cell.id, a.cell.id, 'p0 (a repeat voter) joins the 3-seat table, not the 1-seat one, and no new table opens')
  assert.notEqual(next.cell.id, c.cell.id)
})
test('after locking in you take your next table at once — nobody waits for the whole group', () => {
  const m = chant(25), rand = seeded(), now = T0 + LATER
  for (let k = 0; k < 5; k++) seat(m, 'p' + k, now)
  const b0 = batchOfSeat(m, 'p0')
  assert.equal(vote(m, 'p0', all10(b0.ideas[0]), checkVote, rand, now), null)
  assert.equal(seatOf(m, 'p0'), null, 'p0 has voted: no open seat')
  const a = actionsFor(m, 'p0', now + 1); assert.equal(a.open.length, 1, 'a table is open for p0 right away')
  const s = seat(m, 'p0', now + 1); assert.notEqual(s.batch.id, b0.id, 'a different batch')
  assert.ok(cellsOf(m, b0)[0].votes.p0, "p0's vote stays at the first table")
  assert.equal(b0.decided, false, 'the first table still has four choosing')
})
test('never the same ideas twice in a tier; your own idea and ideas seen below are avoided, not forbidden', () => {
  const m = chant(8), rand = seeded(), now = T0 + LATER
  const s = seat(m, 'a0', now); assert.ok(!s.batch.ideas.includes('i0'), 'the other batch first')
  vote(m, 'a0', all10(s.batch.ideas[0]), checkVote, rand, now)
  const s2 = seat(m, 'a0', now + 1); assert.ok(s2.batch.ideas.includes('i0'), 'then their own batch, with points allowed')
  assert.equal(vote(m, 'a0', all10('i0'), checkVote, rand, now + 1), null)
  const s3 = seat(m, 'a0', now + 2); assert.equal(s3.batch.tier, 2, 'both tier-1 batches judged (alone, nobody else counts): the final is next')
})
test('the trail: every table you sat at, in order, with whether you voted and whether it decided', () => {
  const m = chant(8), rand = seeded(), now = T0 + LATER
  sitVote(m, 'p0', rand, now); sitVote(m, 'p0', rand, now + 1)
  const tr = trailOf(m, 'p0')
  assert.equal(tr.length, 2); assert.ok(tr[0].at <= tr[1].at); assert.ok(tr.every((t) => t.voted && t.tier === 1))
  assert.deepEqual(tr.map((t) => t.number).sort(), [1, 2])
})

// ── deciding ────────────────────────────────────────────────────────────────
test('one table of five decides its batch when the fifth has voted', () => {
  const m = chant(25), rand = seeded(), now = T0 + LATER
  for (let k = 0; k < 5; k++) seat(m, 'p' + k, now)
  const b = batchOfSeat(m, 'p0')
  for (let k = 0; k < 4; k++) vote(m, 'p' + k, all10(b.ideas[0]), checkVote, rand, now)
  assert.equal(b.decided, false, 'one is still choosing')
  vote(m, 'p4', all10(b.ideas[1]), checkVote, rand, now)
  assert.equal(b.decided, true); assert.equal(b.winners.length, 1); assert.equal(dealsAllowed(m, b), 1)
})
test('a table under three waits for company while people who count are unseated; alone it decides', () => {
  const m = chant(8), rand = seeded(), now = T0 + LATER
  for (let k = 4; k < 8; k++) touch(m, 'a' + k, 'a' + k, now) // four authors (they count) are here, not seated
  seat(m, 'p0', now); const b = batchOfSeat(m, 'p0')
  vote(m, 'p0', all10(b.ideas[0]), checkVote, rand, now)
  assert.equal(b.decided, false, 'p0 alone, but a4–a7 are here and could still join')
  touch(m, 'p0', 'p0', now + PRESENT_MS + 1); tick(m, now + PRESENT_MS + 1, rand)
  assert.equal(b.decided, true, 'a4–a7 gone quiet: nobody could join, the one vote decides')
})
test('the range: with more people the final gets a table for everyone and waits for them', () => {
  const m = chant(8), rand = seeded(), now = T0 + LATER
  const people = Array.from({ length: 10 }, (_, k) => 'p' + k)
  for (const u of people) sitVote(m, u, rand, now) // five at each tier-1 batch: both decide
  tick(m, now + 2, rand)
  const fin = batchesAt(m, 2)[0]
  assert.ok(fin && isFinal(m, fin)); assert.equal(dealsAllowed(m, fin, now + 2), 2, 'ten who count → two tables of five')
  for (const u of people.slice(0, 5)) sitVote(m, u, rand, now + 3)
  assert.equal(fin.decided, false, 'one table done; the other five have not sat')
  for (const u of people.slice(5)) sitVote(m, u, rand, now + 4)
  assert.equal(fin.decided, true); assert.ok(m.champion)
})
test('nobody left: a batch with votes moves on when no one who counts could still sit at it', () => {
  const m = chant(8), rand = seeded(), now = T0 + LATER
  for (let k = 0; k < 3; k++) seat(m, 'p' + k, now)
  const b = batchOfSeat(m, 'p0')
  vote(m, 'p0', all10(b.ideas[0]), checkVote, rand, now)
  assert.equal(b.decided, false, 'p1 and p2 are still choosing')
  touch(m, 'p0', 'p0', now + PRESENT_MS + 5000)
  tick(m, now + PRESENT_MS + 5000, rand) // p1, p2 silent for two minutes: their seats go
  assert.equal(b.decided, true, 'the one vote in decides it')
})
test('call it: anyone who voted moves a batch along; people still choosing get the notice', () => {
  const m = chant(8), rand = seeded(), now = T0 + LATER
  for (let k = 0; k < 4; k++) seat(m, 'p' + k, now)
  const b = batchOfSeat(m, 'p0')
  assert.match(callIt(m, 'p0', b.id, now), /vote in this batch first/)
  vote(m, 'p0', all10(b.ideas[0]), checkVote, rand, now)
  assert.equal(callIt(m, 'p0', b.id, now), null)
  assert.ok(b.forceAt === now + GRACE_MS && b.auto, 'the 15-second notice for the three still choosing')
  vote(m, 'p1', all10(b.ideas[1]), checkVote, rand, now + 1000)
  tick(m, now + GRACE_MS, rand)
  assert.equal(b.decided, true); assert.equal(tallyOf(m, b)[b.ideas[1]], 10, 'a vote during the notice counts')
})
test('votes do not lock: you can move your points in a batch until it decides', () => {
  const m = chant(8), rand = seeded(), now = T0 + LATER
  for (let k = 0; k < 2; k++) seat(m, 'p' + k, now)
  const b = batchOfSeat(m, 'p0')
  vote(m, 'p0', all10(b.ideas[0]), checkVote, rand, now)
  assert.equal(vote(m, 'p0', all10(b.ideas[1]), checkVote, rand, now + 1, b.id), null)
  assert.equal(tallyOf(m, b)[b.ideas[1]], 10); assert.equal(tallyOf(m, b)[b.ideas[0]], 0)
})
test('the facilitator: force needs a vote, close has a grace', () => {
  const m = chant(8), rand = seeded(), now = T0 + LATER
  seat(m, 'p0', now); seat(m, 'p1', now); const b = batchOfSeat(m, 'p0')
  assert.equal(forceBatch(m, b.id, now), null)
  assert.deepEqual(tick(m, now + GRACE_MS, rand), [b.id], 'no vote by the deadline: it fails and stays open')
  vote(m, 'p0', all10(b.ideas[0]), checkVote, rand, now + GRACE_MS + 1)
  assert.equal(forceBatch(m, b.id, now + GRACE_MS + 2), null)
  tick(m, now + 2 * GRACE_MS + 2, rand)
  assert.equal(b.decided, true, 'decided with the one vote; p1 was choosing')
  assert.match(forceBatch(m, 'nope', now), /no open batch/)
})

// ── people sort ─────────────────────────────────────────────────────────────
test('a seat without a vote goes after two minutes without input; votes stay', () => {
  const m = chant(25), rand = seeded(), now = T0 + LATER
  for (let k = 0; k < 5; k++) seat(m, 'p' + k, now)
  const c = seatOf(m, 'p0'), b = batchOfSeat(m, 'p0')
  vote(m, 'p0', all10(b.ideas[0]), checkVote, rand, now)
  for (let k = 1; k < 5; k++) touch(m, 'p' + k, 'p' + k, now + PRESENT_MS + 1000)
  touch(m, 'p0', 'p0', now)
  tick(m, now + PRESENT_MS + 1000, rand)
  assert.equal(c.votes.p0[b.ideas[0]], 10, 'the vote stays'); assert.ok(c.seats.includes('p0'), 'a voter keeps their place')
  seat(m, 'p1', now + PRESENT_MS + 1000); // p1 is at a table and goes quiet
  touch(m, 'p1', 'p1', now + PRESENT_MS + 1000)
  tick(m, now + 2 * PRESENT_MS + 2000, rand)
  assert.equal(seatOf(m, 'p1'), null, 'the unvoted seat went')
})
test('leave: you give up the seat you had not voted in; an empty table goes', () => {
  const m = chant(8), now = T0 + LATER
  seat(m, 'p0', now); seat(m, 'p1', now)
  const c = seatOf(m, 'p1')
  assert.equal(leave(m, 'p1'), null); assert.equal(seatOf(m, 'p1'), null); assert.ok(!c.seats.includes('p1'))
  assert.match(leave(m, 'p1'), /no open seat/)
  assert.equal(leave(m, 'p0'), null); assert.equal(m.cells.length, 0, 'the empty table goes')
})

// ── wildcard, ties, result ──────────────────────────────────────────────────
test('the wildcard: above tier 1 the fifth place starts as the best runner-up', () => {
  const m = chant(25), rand = seeded(), now = T0 + LATER
  const people = Array.from({ length: 30 }, (_, k) => 'p' + k)
  for (let r = 0; r < 12 && !batchesAt(m, 2).length; r++) for (const u of people) { // votes split 7/3 so losers earn points
    touch(m, u, u, now + r); const s = seat(m, u, now + r); if (typeof s === 'string' || !s.cell) continue
    const b = m.batches.find((x) => x.id === s.cell.batch), ids = [...b.ideas].sort((x, y) => num(x) - num(y))
    vote(m, u, { [ids[0]]: 7, [ids[1]]: 3 }, checkVote, rand, now + r)
  }
  const t2 = batchesAt(m, 2)
  assert.ok(t2.length >= 1, 'tier 2 formed')
  const b = t2[0]
  assert.ok(b.slot, 'has a wildcard'); const w = byId(m, b.slot)
  assert.equal(w.wild, 'runner'); assert.equal(candidates(b).length, b.ideas.length + 1)
})
test('a tie below the final: one idea takes the place, the other goes up as a wildcard', () => {
  const m = chant(8), rand = seeded(), now = T0 + LATER
  seat(m, 'p0', now); seat(m, 'p1', now)
  const dealt = batchOfSeat(m, 'p0')
  vote(m, 'p0', all10(dealt.ideas[0]), checkVote, rand, now); vote(m, 'p1', all10(dealt.ideas[1]), checkVote, rand, now)
  assert.equal(dealt.decided, true); assert.equal(dealt.winners.length, 1, "one goes up in the batch's place")
  const loser = dealt.ideas.slice(0, 2).find((id) => !dealt.winners.includes(id))
  assert.equal(byId(m, loser).tied, 1)
  seat(m, 'p0', now + 1); seat(m, 'p1', now + 1); const nb = batchOfSeat(m, 'p0'); assert.ok(nb && nb !== dealt, 'the next batch')
  vote(m, 'p0', all10(nb.ideas[0]), checkVote, rand, now + 1); vote(m, 'p1', all10(nb.ideas[0]), checkVote, rand, now + 1)
  const fin = batchesAt(m, 2)[0]
  assert.ok(fin && fin.slot); assert.equal(byId(m, fin.slot).from, loser); assert.equal(byId(m, fin.slot).wild, 'tie')
})
test('a tie in the final stands; the result shows the top five with a shared first place', () => {
  const m = chant(4), rand = seeded(), now = T0 + LATER // one batch: the final
  seat(m, 'p0', now); seat(m, 'p1', now)
  vote(m, 'p0', all10('i0'), checkVote, rand, now); vote(m, 'p1', all10('i1'), checkVote, rand, now)
  assert.ok(m.champion); assert.deepEqual([...m.tie].sort(), ['i0', 'i1'])
  const r = resultOf(m)
  assert.equal(r.tie, true); assert.equal(r.of, 4); assert.equal(r.top.length, 4)
  assert.deepEqual(r.top.filter((x) => x.place === 1).map((x) => x.id).sort(), ['i0', 'i1'])
})
test('wildcard proposals: posted to every table of the batch; adopted past half the live people', () => {
  const m = chant(8), rand = seeded(), now = T0 + LATER
  const people = Array.from({ length: 10 }, (_, k) => 'p' + k)
  for (const u of people) sitVote(m, u, rand, now)
  tick(m, now + 2, rand)
  const fin = batchesAt(m, 2)[0]; assert.ok(fin, 'both tier-1 batches decided: the final formed')
  for (const u of people) seat(m, u, now + 3)
  assert.equal(cellsOf(m, fin).length, 2, 'two tables of five at the final')
  const r = propose(m, 'p0', 'p0', fin.id, 'a better wording', now + 11)
  assert.equal(r.outcome, 'pending'); assert.equal(r.cells.length, 2, 'shown at both tables at once')
  assert.match(propose(m, 'p0', 'p0', fin.id, 'again', now + 12), /one each/)
  const need = thresholdOf(m, fin, now + 11)
  assert.equal(need, Math.floor(10 / 2) + 1)
  let last
  for (let k = 1; k < need; k++) last = answer(m, 'p' + k, fin.id, leading(fin).id, now + 12)
  assert.equal(last.outcome, 'adopted'); assert.equal(byId(m, fin.slot).text, 'a better wording')
  assert.deepEqual(reach(m, fin), [], 'nothing new to show')
})

// ── the whole thing ─────────────────────────────────────────────────────────
test('25 ideas, 25 people who keep voting: it runs to one answer with nobody facilitating', () => {
  const m = chant(25), rand = seeded(7)
  const people = Array.from({ length: 25 }, (_, k) => 'a' + k)
  run(m, people, rand, T0 + LATER)
  assert.ok(m.champion, 'decided'); assert.ok(resultOf(m).top.length >= 2)
  assert.ok(m.batches.every((b) => b.decided))
  for (const b of m.batches) assert.ok(cellsOf(m, b).length <= Math.ceil(25 / 5 / plan(m, b.tier).length) + 1, 'no batch past its range')
})
test('100 ideas, 40 people: four tiers, done', () => {
  const m = chant(100, seeded(3)), rand = seeded(11)
  const people = Array.from({ length: 40 }, (_, k) => 'p' + k)
  run(m, people, rand, T0 + LATER)
  assert.ok(m.champion); assert.equal(structure(m).length, 4)
})
test('a chant where people come and go still finishes', () => {
  const m = chant(40, seeded(5)), rand = seeded(13)
  let now = T0 + LATER
  for (let r = 0; r < 300 && !m.champion; r++) {
    const here = Array.from({ length: 12 }, (_, k) => 'q' + ((k + r) % 20))
    for (const u of here) sitVote(m, u, rand, now)
    now += 20_000; tick(m, now, rand)
  }
  assert.ok(m.champion)
})
test('small chants: 5, 6, 7 and 9 ideas finish', () => {
  for (const n of [5, 6, 7, 9]) {
    const m = chant(n, seeded(n)), rand = seeded(n + 1)
    run(m, ['x0', 'x1', 'x2', 'x3', 'x4', 'x5', 'x6'], rand, T0 + LATER)
    assert.ok(m.champion, n + ' ideas decided')
  }
})

// ── what people see ─────────────────────────────────────────────────────────
test('waiting: before the start it says how many ideas to go; once it starts a seat is open', () => {
  const m = fresh(8), rand = seeded()
  addIdea(m, idea(0), rand, T0)
  const w = waitingOf(m, 'a0', T0)
  assert.equal(w.on, 'ideas'); assert.equal(w.ideasToGo, 7)
  for (let i = 1; i < 8; i++) addIdea(m, idea(i), rand, T0 + i)
  assert.equal(waitingOf(m, 'a0', T0 + 10), null, 'a seat is open: nothing to explain')
  seat(m, 'a0', T0 + LATER); assert.equal(waitingOf(m, 'a0', T0 + LATER), null, 'choosing')
})
test('cues: after a quiet minute the facilitator hears what is stuck', () => {
  const m = chant(8), rand = seeded(), now = T0 + LATER
  seat(m, 'p0', now); const b = batchOfSeat(m, 'p0')
  vote(m, 'p0', all10(b.ideas[0]), checkVote, rand, now)
  assert.equal(b.decided, true, 'alone at the table: it decides with one vote')
  const b2 = batchesAt(m, 1).find((x) => !x.decided); assert.ok(b2)
  assert.deepEqual(cuesFor(m, now + 2), [], 'not quiet yet')
  assert.deepEqual(cuesFor(m, now + CUE_QUIET_MS + 1), [], 'p0 is still here and could sit at the other batch: nothing to cue')
  const cues = cuesFor(m, now + CUE_QUIET_MS + PRESENT_MS + 1)
  assert.ok(cues.some((c) => c.kind === 'people' && c.batches.includes(b2.id)), 'everyone gone: a batch with no vote needs people')
  const m2 = fresh(25); addIdea(m2, idea(0), rand, T0); addIdea(m2, idea(1), rand, T0 + 1)
  assert.ok(cuesFor(m2, T0 + CUE_QUIET_MS + 2).some((c) => c.kind === 'close'))
})
test('the audit: batch states', () => {
  const m = chant(8), rand = seeded(), now = T0 + LATER
  const [b0, b1] = batchesAt(m, 1)
  seat(m, 'p0', now)
  const dealt = batchOfSeat(m, 'p0'), other = dealt === b0 ? b1 : b0
  assert.equal(batchState(m, dealt, now).state, 'voting'); assert.equal(batchState(m, other, now).state, 'waiting for voters', 'p0 counts (present) and sits here once done at the other table — not stuck')
  vote(m, 'p0', all10(dealt.ideas[0]), checkVote, rand, now)
  assert.equal(batchState(m, dealt, now).state, 'decided')
  assert.equal(batchState(m, other, now).state, 'waiting for voters', 'p0 could sit at it now')
  const m2 = fresh(8); assert.equal(batchState(m2, { id: 'x', tier: 1, ideas: [], decided: false, winners: [] }, now).state, 'not open yet')
  assert.equal(stuck(m, other, now), false)
})
test('the stage, its weight and progress', () => {
  const m = fresh(8), rand = seeded()
  let s = stageOf(m); assert.equal(s.status, 'submissions'); assert.equal(progressOf(s), 0)
  for (let i = 0; i < 4; i++) addIdea(m, idea(i), rand, T0 + i)
  s = stageOf(m); assert.equal(progressOf(s), 0.5)
  for (let i = 4; i < 8; i++) addIdea(m, idea(i), rand, T0 + i)
  s = stageOf(m); assert.equal(s.status, 'voting'); assert.equal(s.planned, 3); assert.equal(s.tiers, 2)
  const w0 = weightOf(s, T0 + 10), later = weightOf(s, T0 + 10 + HEAT_HALF_MS)
  assert.ok(w0 > later, 'heat cools'); assert.ok(w0 <= Math.log10(9) + HEAT + CLOSE)
  run(m, ['p0', 'p1', 'p2'], rand, T0 + LATER)
  assert.equal(stageOf(m).status, 'complete'); assert.equal(progressOf(stageOf(m)), 1)
})
test('the map and a look at one batch', () => {
  const m = chant(8), rand = seeded(), now = T0 + LATER
  seat(m, 'p0', now); const b = batchOfSeat(m, 'p0')
  vote(m, 'p0', all10(b.ideas[0]), checkVote, rand, now)
  const map = mapOf(m, 'p0')
  assert.equal(map.length, 2); assert.equal(map[0].decided, 1); assert.deepEqual(map[0].mine, [batchesAt(m, 1).indexOf(b)], 'the batch p0 judged')
  assert.deepEqual(mapOf(m, 'a0')[0].idea, [batchesAt(m, 1).findIndex((x) => x.ideas.includes('i0'))])
  const look = lookAt(m, 1, batchesAt(m, 1).indexOf(b))
  assert.equal(look.decided, true); assert.equal(look.ideas.filter((i) => i.won).length, 1); assert.equal(lookAt(m, 9, 0), null)
})
test('actions: submit until the start; a seat is open once it starts; your table and seat', () => {
  const m = fresh(8), rand = seeded()
  let a = actionsFor(m, 'p0', T0); assert.equal(a.submit, true); assert.deepEqual(a.open, [])
  for (let i = 0; i < 8; i++) addIdea(m, idea(i), rand, T0 + i)
  a = actionsFor(m, 'p0', T0 + 10); assert.equal(a.submit, false); assert.equal(a.open.length, 1); assert.equal(a.open[0].tier, 1)
  seat(m, 'p0', T0 + LATER)
  a = actionsFor(m, 'p0', T0 + LATER + 1); assert.deepEqual(a.open, []); assert.ok(a.seated)
})
test('ids that are built-in names cannot take part', () => {
  const m = chant(8), rand = seeded()
  assert.equal(okId('constructor'), false); assert.equal(okId('__proto__'), false); assert.equal(okId('alice'), true)
  assert.match(seat(m, 'constructor', T0), /can't take part/); assert.match(vote(m, 'toString', {}, checkVote, rand, T0), /can't take part/)
  assert.match(addIdea(m, idea(9, 'hasOwnProperty'), rand, T0), /can't take part/)
})
test('who counts: present people who took part', () => {
  const m = chant(8), rand = seeded(), now = T0 + LATER
  seat(m, 'look', now)
  assert.equal(active(m, now).some((p) => p.id === 'look'), true, 'present = counts (Galen, Oct 17: seats always equal people present)')
  sitVote(m, 'look', rand, now)
  assert.equal(active(m, now).some((p) => p.id === 'look'), true)
  assert.equal(present(m, now + PRESENT_MS + 1).length, 0)
})
test('winnersOf: most points, then former points, then chance', () => {
  const rand = seeded()
  assert.deepEqual(winnersOf({ a: 5, b: 9 }, ['a', 'b'], rand), ['b'])
  assert.deepEqual(winnersOf({ a: 5, b: 5 }, ['a', 'b'], rand, { prior: { a: 1, b: 3 } }), ['b'])
  const w = winnersOf({ a: 5, b: 5 }, ['a', 'b'], rand); assert.equal(w.length, 1)
})
test('the wildcard of a tier-2 batch is the runner-up with the most points', () => {
  const m = chant(8), rand = seeded(), now = T0 + LATER
  seat(m, 'p0', now); let b = batchOfSeat(m, 'p0')
  vote(m, 'p0', { [b.ideas[0]]: 7, [b.ideas[1]]: 3 }, checkVote, rand, now)
  const runner = b.ideas[1]
  seat(m, 'p0', now + 1); b = batchOfSeat(m, 'p0'); assert.ok(b)
  vote(m, 'p0', { [b.ideas[0]]: 6, [b.ideas[1]]: 4 }, checkVote, rand, now + 1)
  const fin = batchesAt(m, 2)[0]
  assert.equal(byId(m, fin.slot).from, b.ideas[1], 'the runner-up with the most points (4 > 3)')
  assert.equal(wildcardFor(m, 2, rand)?.idea.id, runner, 'the next one waiting')
  assert.equal(votesIn(m, fin), 0)
})

// THE FIRST REAL ROOM (Oct 17 2026): 12 wrote ideas, 24 were present — the engine dealt one table a
// batch and 9 people watched. The law since: seats always equal people present; overflow = parallel
// tables of the same batch; batches stay 3–4 ideas; tables stay five.
test('seats equal people present: 24 present, 12 authors → two tables a batch, everyone sits at tier 1', () => {
  const m = chant(12), rand = seeded(), now = T0 + 100 // authors still present; 12 more arrive and only watch
  for (let g = 0; g < 12; g++) touch(m, 'g' + g, 'g' + g, now)
  assert.equal(m.closed, true); assert.equal(present(m, now).length, 24)
  const tier1 = batchesAt(m, 1); assert.equal(tier1.length, 3, '12 ideas → 3 batches of 4')
  for (const b of tier1) assert.equal(dealsAllowed(m, b, now), 2, '24 present / (5 × 3 batches) → 2 tables a batch')
  const everyone = [...Array(12).keys()].map((i) => 'a' + i).concat([...Array(12).keys()].map((g) => 'g' + g))
  const seated = everyone.filter((u) => typeof seat(m, u, now) !== 'string')
  assert.equal(seated.length, 24, 'nobody waits: 6 tables × 5 = 30 seats for 24 people')
  const cells = tier1.flatMap((b) => cellsOf(m, b)); assert.equal(cells.length, 5, '24 people fill tables to five before opening another: 5+5+5+5+4')
  for (const b of tier1) { const n = cellsOf(m, b).length; assert.ok(n >= 1 && n <= 2, 'one or two tables a batch') }
})

// THE FACILITATOR'S WINDOW + ADVANCE THE TIER (Galen, Oct 18 2026)
test('advance the tier: every open batch of the lowest deciding tier gets the grace, then decides with its votes', () => {
  const m = chant(12), rand = seeded(), now = T0 + 100
  assert.equal(typeof forceTier(fresh(8), now), 'string', 'nothing to advance before voting')
  const tier1 = batchesAt(m, 1); assert.equal(tier1.length, 3)
  sitVote(m, 'v0', rand, now)
  const r = forceTier(m, now)
  assert.equal(typeof r, 'object'); assert.equal(r.tier, 1); assert.equal(r.batches.length, tier1.filter((b) => !b.decided).length)
  for (const b of tier1) if (!b.decided) assert.ok(b.forceAt && b.forceAt > now, 'counting down')
  assert.match(forceTier(m, now), /already counting down/)
})
test('the window: never lapses without one; lapses after it; restarts from facAt', () => {
  const m = chant(8), now = T0
  assert.equal(facLapsed(m, now + 10 * 3600_000), false, 'no window (older chants): only the facilitator')
  m.facWindow = 3600_000; m.facAt = now
  assert.equal(facLapsed(m, now + 3599_999), false)
  assert.equal(facLapsed(m, now + 3600_000), true)
  assert.equal(facOpensAt(m), now + 3600_000)
  m.facAt = now + 3600_000
  assert.equal(facLapsed(m, now + 3600_001), false, 'an advance restarts the clock')
  m.facWindow = 0; assert.equal(facLapsed(m, now + 99 * 3600_000), false, '0 = never')
})

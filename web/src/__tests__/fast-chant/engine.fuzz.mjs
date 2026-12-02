// BREAK IT — random people do random things (valid and not) to a chant, and
// after EVERY step the rules that must always hold are checked.
//   node --experimental-strip-types tests/moec.fuzz.mjs        (RUNS=200 STEPS=400)
import * as E from '../../lib/fast-chant/engine.ts'
import { checkVote } from '../../lib/fast-chant/points.ts'

const RUNS = +(process.env.RUNS || 200), STEPS = +(process.env.STEPS || 400), SEED = +(process.env.SEED || 1)
const ODD = ['constructor', '__proto__', 'toString', 'hasOwnProperty', '', ' ', '0', 'null', 'a:1', 'x'.repeat(40)] // ids that trip up careless lookups
const found = new Map()
const fail = (run, step, act, why) => { const k = why.replace(/[0-9]+/g, '#').replace(/"[^"]*"/g, '"…"').slice(0, 110); if (!found.has(k)) found.set(k, { n: 0, first: `seed ${run} step ${step} after ${act}: ${why}` }); found.get(k).n++ }

function check(m, now) {
  const out = [], batch = new Map(m.batches.map((b) => [b.id, b])), idea = new Map(m.ideas.map((i) => [i.id, i]))
  if (idea.size !== m.ideas.length) out.push('two ideas share an id')
  if (batch.size !== m.batches.length) out.push('two batches share an id')
  for (const i of E.submitted(m)) for (const j of E.submitted(m)) if (i !== j && i.by.id === j.by.id && Math.abs(i.at - j.at) < E.IDEA_GAP_MS) out.push('one person has two ideas less than thirty seconds apart')
  if (E.submitted(m).length > m.goal && !m.closed) out.push(`more ideas (${E.submitted(m).length}) than the goal (${m.goal})`)
  const inOpen = new Map()
  for (const b of m.batches) {
    if (b.ideas.length > E.IDEAS) out.push(`a batch holds ${b.ideas.length} ideas`)
    if (b.ideas.length < 1) out.push('a batch holds no ideas')
    if (new Set(b.ideas).size !== b.ideas.length) out.push('an idea is in a batch twice')
    for (const id of E.candidates(b)) { if (!idea.has(id)) out.push('a batch names an idea that does not exist'); if (!b.decided) { if (inOpen.has(id)) out.push('an idea is in two open batches'); inOpen.set(id, b.id) } }
    if (b.decided) {
      if (!b.winners.length) out.push('a decided batch has no winner')
      if (b.winners.length > 1 && !(m.tie && b.winners.every((w) => m.tie.includes(w)))) out.push(`a batch below the final sent ${b.winners.length} ideas up`)
      for (const w of b.winners) if (!E.candidates(b).includes(w)) out.push('a winner that was not in its batch')
      for (const c of E.cellsOf(m, b)) if (!c.locked) out.push('a decided batch has an open table')
    } else if (b.winners.length) out.push('an open batch already has a winner')
    if (b.slot) { const s = idea.get(b.slot); if (!s || s.slotOf !== b.id) out.push('a wildcard that belongs to another batch') }
  }
  const dealt = m.ideas.filter((i) => i.wild && i.from).map((i) => i.from)
  // (a displaced runner-up may be dealt again — but never sit in two places at once)
  const live = m.ideas.filter((i) => i.wild && i.from && !batch.get(i.slotOf)?.decided).map((i) => i.from)
  if (new Set(live).size !== live.length) out.push('one idea sits in two wildcard places at once')
  const judged = new Map()
  for (const c of m.cells) {
    const b = batch.get(c.batch); if (!b) { out.push('a table without a batch'); continue }
    if (c.seats.length > 2 * E.CELL) out.push(`a table seats ${c.seats.length}`)
    if (new Set(c.seats).size !== c.seats.length) out.push('someone sits twice at one table')
    const nv = Object.keys(c.votes).length
    if (nv > 2 * E.CELL) out.push(`a table has ${nv} votes`) // (people who voted keep their place; joiners add to it)
    if (nv >= E.CELL && !c.locked) out.push('a full table is not locked')
    if (Object.values(c.holds || {}).filter((t) => t > now).length > E.HOLDS) out.push('too many held seats at a table')
    for (const [u, a] of Object.entries(c.votes)) {
      let sum = 0
      for (const [id, v] of Object.entries(a)) { if (!Number.isInteger(v) || v < 0) out.push(`a vote of ${v}`); if (!E.candidates(b).includes(id)) out.push('points on an idea outside the batch'); sum += v }
      if (sum > E.BUDGET) out.push(`${sum} points from one person at one table`)
      const k = u + '\u0000' + b.tier, seen = judged.get(k) || new Set()
      for (const id of b.ideas) {
        const borrowed = b.kind === 'catchup' && idea.get(id)?.revived === b.tier // (a catch-up's borrowed runner-up may be judged again when nobody else can take the seat)
        if (seen.has(id) && !borrowed) out.push(`${JSON.stringify(u)} judged an idea twice in tier ${b.tier}`)
        if (!borrowed) seen.add(id)
      }
      judged.set(k, seen)
    }
  }
  for (const i of m.ideas) {
    if (i.state === 'batched' && !i.slotOf && !m.batches.some((b) => !b.decided && b.ideas.includes(i.id))) out.push('an idea says it is in a batch and is in none')
    if (i.state === 'waiting' && inOpen.has(i.id)) out.push('an idea waits and is in a batch at once')
  }
  if (m.champion) {
    if (idea.get(m.champion)?.state !== 'champion') out.push('the answer is not marked as the answer')
    if (E.stageOf(m).status !== 'complete') out.push('decided, but the stage says otherwise')
    if (!E.resultOf(m) || !E.resultOf(m).top.length) out.push('decided, with no result')
    if (m.batches.some((b) => !b.decided && E.cellsOf(m, b).some((c) => !c.locked))) out.push('decided, with a table still open')
  }
  if (m.ideas.filter((i) => i.state === 'champion').length > (m.tie?.length || 1)) out.push('more answers than the tie allows')
  const st = E.structure(m)
  st.forEach((p, k) => { if (E.batchesAt(m, k + 1).length > p.length) out.push(`tier ${k + 1} has more batches than planned`) })
  try { const copy = JSON.parse(JSON.stringify(m)); if (JSON.stringify(copy) !== JSON.stringify(m)) out.push('the state does not survive being saved') } catch (e) { out.push('the state cannot be saved: ' + e.message) }
  if (Object.getPrototypeOf({}) !== Object.prototype || {}.polluted !== undefined) out.push('the shared object prototype was changed')
  return out
}

let steps = 0, finished = 0, threw = 0
for (let run = SEED; run < SEED + RUNS; run++) {
  let s = run * 7919; const rand = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646 }
  const pick = (a) => a[Math.floor(rand() * a.length)], int = (n) => Math.floor(rand() * n)
  const goal = pick([1, 2, 3, 5, 8, 9, 16, 24, 40]), crowd = goal + int(12)
  const people = Array.from({ length: crowd }, (_, k) => (rand() < 0.08 ? pick(ODD) : 'p' + k))
  const m = E.fresh(goal, { editMs: pick([0, 0, 10_000]) }); let now = 1_000_000
  const gone = new Set() // people who fell out: they never act again
  const someBatch = () => (m.batches.length && rand() < 0.9 ? pick(m.batches).id : pick(['', 'nope', 'constructor']))
  const pts = (u) => {
    const c = E.seatOf(m, u), b = c && m.batches.find((x) => x.id === c.batch), ids = b ? E.candidates(b) : ['i0']
    const r = rand()
    if (r < 0.55) { const a = {}; let left = 10; for (const id of ids) { const v = int(left + 1); if (v) a[id] = v; left -= v } ; return a }
    if (r < 0.65) return { [pick(ids)]: 11 }
    if (r < 0.72) return { [pick(ids)]: -3 }
    if (r < 0.78) return { [pick(ids)]: 2.5 }
    if (r < 0.84) return { notAnIdea: 5 }
    if (r < 0.88) return JSON.parse('{"__proto__": 5}')
    if (r < 0.92) return { [pick(ids)]: '7' }
    if (r < 0.95) return null
    return Object.fromEntries(ids.map((id) => [id, 10]))
  }
  for (let step = 0; step < STEPS; step++) {
    let u = pick(people); for (let k = 0; k < 5 && gone.has(u); k++) u = pick(people)
    const r = gone.has(u) ? 0.999 : rand(); let act = ''
    try {
      if (r < 0.18) { act = 'idea'; E.addIdea(m, { id: 'i' + m.ideas.length + '_' + int(1e6), text: pick(['a', 'b', ' ', 'x'.repeat(280), 'same']), by: { id: u, name: u }, at: now }, rand, now) }
      else if (r < 0.22) { act = 'edit'; const i = pick(m.ideas.length ? m.ideas : [{ id: 'none' }]); E.editIdea(m, pick([u, i.by?.id ?? u]), i.id, pick([null, 'new text ' + int(99), '', ' ', 'same'])) }
      else if (r < 0.24) { act = 'remove idea'; if (m.ideas.length) E.removeIdea(m, pick(m.ideas).id) }
      else if (r < 0.42) { act = 'seat'; E.seat(m, u, now, rand() < 0.3 ? someBatch() : undefined) }
      else if (r < 0.46) { act = 'leave'; E.leave(m, u) }
      else if (r < 0.72) { act = 'vote'; E.vote(m, u, pts(u), checkVote, rand, now, rand() < 0.3 ? someBatch() : undefined) }
      else if (r < 0.77) { act = 'propose'; E.propose(m, u, u, someBatch(), pick(['merge them', 'same', '', 'x'.repeat(400)]), now, rand) }
      else if (r < 0.82) { act = 'yes'; const b = m.batches.find((x) => x.proposals?.length); E.answer(m, u, b ? b.id : someBatch(), b ? pick(b.proposals).id : 'nope', now, rand) }
      else if (r < 0.855) { act = 'call it'; E.callIt(m, u, someBatch(), now, rand) }
      else if (r < 0.89) { act = 'complete a batch'; E.forceBatch(m, someBatch(), now) }
      else if (r < 0.905) { act = 'close submissions'; E.closeSubmissions(m, now) }
      else if (r < 0.96) { act = 'look'; E.mapOf(m, u); E.waitingOf(m, u, now); E.cuesFor(m, now); E.actionsFor(m, u, now); E.lookAt(m, 1 + int(4), int(8)); for (const b of m.batches) E.batchState(m, b, now) }
      else if (r < 0.965) { act = 'people drop in'; for (let k = 0; k < 1 + int(6); k++) { const n = 'late' + int(1e6); people.push(n); E.touch(m, n, n, now); if (rand() < 0.7) E.seat(m, n, now) } }
      else if (r < 0.972) { act = 'people fall out'; for (let k = 0; k < 1 + int(people.length / 2); k++) gone.add(pick(people)) }
      else if (r < 0.98) { act = 'a rush for one table'; const b = m.batches.find((x) => !x.decided); if (b) for (let k = 0; k < 12; k++) { const n = pick(people); E.touch(m, n, n, now); E.seat(m, n, now, b.id) } }
      else { act = 'time passes'; now += pick([1000, 5000, 16_000, 61_000, 200_000]); E.touch(m, pick(people), '', now) }
      E.tick(m, now, rand)
    } catch (e) { threw++; fail(run, step, act, 'it threw: ' + String(e.message).split('\n')[0]) ; break }
    steps++
    for (const why of check(m, now)) fail(run, step, act, why)
    now += int(3000)
  }
  // LIVENESS — from wherever that left it: submissions close, everyone votes, the facilitator completes what stalls. It must end.
  try {
    if (!m.champion && E.submitted(m).length) {
      if (!m.closed) { E.closeSubmissions(m, now); now += E.GRACE_MS + 1; E.tick(m, now, rand) }
      for (let round = 0; round < 80 && !m.champion; round++) {
        for (const u of people) { if (gone.has(u)) continue; E.touch(m, u, u, now); const c = E.seat(m, u, now); if (typeof c !== 'string' && c.cell) { const b = m.batches.find((x) => x.id === c.cell.batch); E.vote(m, u, { [pick(E.candidates(b))]: 10 }, checkVote, rand, now) } }
        for (const b of m.batches) if (!b.decided && !b.forceAt) E.forceBatch(m, b.id, now)
        now += E.GRACE_MS + 1; E.tick(m, now, rand)
      }
      // (what's left with no vote in it and nobody who may vote there is ABANDONED — that is allowed to hang)
      const canGo = m.batches.some((b) => !b.decided && E.votesIn(m, b) > 0) || people.some((u) => !gone.has(u) && E.actionsFor(m, u, now).open.length > 0)
      if (!m.champion && canGo) fail(run, STEPS, 'the run to the end', `it never reached an answer (${people.filter((u) => !gone.has(u)).length} people left, ${E.submitted(m).length} ideas, ${m.batches.filter((b) => !b.decided).length} batches open, ${m.batches.filter((b) => !b.decided && !E.votesIn(m, b)).length} of them without a vote)`)
      for (const why of check(m, now)) fail(run, STEPS, 'the run to the end', why)
    }
    if (m.champion) finished++
  } catch (e) { threw++; fail(run, STEPS, 'the run to the end', 'it threw: ' + String(e.message).split('\n')[0]) }
}
console.log(`${RUNS} chants · ${steps} random steps · ${finished} reached an answer · ${threw} crashed`)
if (!found.size) console.log('no rule was broken')
for (const [k, v] of [...found].sort((a, b) => b[1].n - a[1].n)) console.log(`✖ ${String(v.n).padStart(5)}×  ${k}\n          first: ${v.first}`)
process.exit(found.size ? 1 : 0)

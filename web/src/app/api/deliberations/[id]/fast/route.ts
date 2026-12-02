import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { resolveSimulatorUser } from '@/lib/simulator-auth'
import { verifyApiKey, requireScope } from '@/app/api/v1/auth'
import { checkDeliberationAccess } from '@/lib/privacy'
import { fireWebhookEvent } from '@/lib/webhooks'
import {
  addIdea, editIdea, canEdit, removeIdea, seat, leave, vote, propose, answer, forceBatch, closeSubmissions, tickReport, touch, present, batchState, index,
  actionsFor, structure, expected, batchesAt, tallyOf, cellsOf, candidates, backersOf, submitted, leading, needOf, stageOf, mapOf, lookAt, resultOf, waitingOf, okId, trailOf, dealsAllowed,
  GRACE_MS, IDEA_GAP_MS, PRESENT_MS, TEXT_MAX, forceTier, facLapsed, facOpensAt, type Moec, type Batch, type Idea,
} from '@/lib/fast-chant/engine'
import { checkVote, prune } from '@/lib/fast-chant/points'
import { withFast, FastClash, SEEN_EVERY_MS } from '@/lib/fast-chant/store'

// FAST CHANT — chantMode "fast": Dockstar's Factory Chant (engine v6, src/lib/fast-chant/engine.ts,
// spec docs/fast-chant-pipeline.md) inside Unity Chant. Ported from dockstar's api/dockstar/moec/route.ts:
// the same actions and the same view, with Unity Chant's sign-in (web session · embed token · plugin
// token), private-chant access, notifications and webhooks in place of Dockstar's spaces.
// GET: the board as one person sees it (reads count you as present, and apply run-out countdowns).
// POST: idea · edit · unidea · seat · leave · vote · propose · yes — and for facilitators:
// force/call (a batch, 15 s grace) · advance (the tier) · close (gathering, 15 s grace) · facilitate.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Note = { user: string; text: string }
type Chant = { id: string; question: string; creatorId: string; isPublic: boolean; chantMode: string }

async function chantOf(id: string): Promise<Chant | null> {
  const d = await prisma.deliberation.findUnique({ where: { id }, select: { id: true, question: true, creatorId: true, isPublic: true, chantMode: true } })
  return d && d.chantMode === 'fast' ? d : null
}

// the creator always can, and whoever they handed control to
const canFacilitate = (m: Moec, creatorId: string, userId: string) => !!userId && (userId === creatorId || m.facilitators.includes(userId))
const involved = (m: Moec) => new Set([...m.ideas.map((i) => i.by.id), ...m.roster.map((r) => r.id)])

// the wildcard's text per open batch — to tell its backers when it changes
const slotSnap = (m: Moec) => new Map(m.batches.filter((b) => !b.decided).map((b) => [b.id, b.slot ? m.ideas.find((i) => i.id === b.slot)?.text || '' : '']))
function tellBackers(notes: Note[], m: Moec, before: Map<string, string>, q: string, actor: string) {
  for (const b of m.batches) {
    const was = before.get(b.id); if (!was || b.decided) continue
    const text = b.slot ? m.ideas.find((i) => i.id === b.slot)?.text || '' : ''
    if (text !== was) for (const u of Object.keys(backersOf(m, b))) if (u !== actor) notes.push({ user: u, text: `"${q}": the wildcard you backed has a new text — your points stay with it; move them if you like` })
  }
}
// a countdown started by a call: tell whoever is still choosing there
const noticed = (m: Moec) => new Set(m.batches.filter((b) => b.forceAt && b.auto).map((b) => b.id))
function tellTables(notes: Note[], m: Moec, was: Set<string>) {
  for (const b of m.batches) if (b.forceAt && b.auto && !was.has(b.id)) for (const c of cellsOf(m, b)) if (!c.locked) for (const p of c.seats) if (!Object.hasOwn(c.votes, p)) notes.push({ user: p, text: `${GRACE_MS / 1000} seconds to lock in — your batch was called.` })
}
// apply countdowns and keep the tables flowing; report whether anything changed
function settle(notes: Note[], m: Moec, q: string, now: number): boolean {
  const sig = () => m.batches.filter((b) => b.decided).length + ':' + m.closed + ':' + m.batches.filter((b) => b.forceAt).length + ':' + m.cells.length + ':' + m.cells.map((c) => c.seats.length + '/' + Object.keys(c.votes).length).join(',')
  const before = sig(), snap = slotSnap(m), was = noticed(m)
  tickReport(m, now)
  tellTables(notes, m, was)
  tellBackers(notes, m, snap, q, '')
  return before !== sig()
}
// presence without a write per poll: only a seen-time this stale (or a new person) is worth saving
function freshen(m: Moec, userId: string, name: string, at: number): boolean {
  if (!userId || !okId(userId)) return false
  const r = m.roster.find((x) => x.id === userId)
  const worth = !r || at - r.seen >= SEEN_EVERY_MS || (!!name && r.name !== name)
  if (worth) touch(m, userId, name, at)
  return worth
}

// the in-app notices, after the write landed (never for a lost race)
async function deliver(notes: Note[], deliberationId: string) {
  if (!notes.length) return
  const seen = new Set<string>()
  const rows = notes.filter((n) => { const k = n.user + '\n' + n.text; if (seen.has(k)) return false; seen.add(k); return true })
    .map((n) => ({ userId: n.user, type: 'DELIBERATION_UPDATE' as const, title: n.text, deliberationId }))
  await prisma.notification.createMany({ data: rows }).catch((e) => console.error('fast chant notices:', e))
}

// WHO IS DOING WHAT asks every person's next move — worked out at most once a second per chant per instance
const activityCache = new Map<string, { at: number; list: unknown }>()
function activityOf<T>(id: string, now: number, make: () => T): T {
  const c = activityCache.get(id)
  if (c && now - c.at < 1000) return c.list as T
  const list = make(); activityCache.set(id, { at: now, list }); return list
}

// who is asking: a web session, a member's embed/plugin token — or an API key (a partner's server
// acting as the key's owner, e.g. the creator starting voting or advancing a tier)
async function whoAsks(req: NextRequest, write: boolean): Promise<{ ok: true; user: { id: string; email: string | null; name: string | null } } | { ok: false; res: NextResponse }> {
  if (req.headers.get('authorization')?.startsWith('Bearer uc_ak_')) {
    const k = await verifyApiKey(req)
    if (!k.authenticated) return { ok: false, res: k.response }
    if (write) { const no = requireScope(k.scopes, 'write'); if (no) return { ok: false, res: no } }
    return { ok: true, user: k.user }
  }
  const who = await resolveSimulatorUser(req)
  return who.authenticated ? { ok: true, user: who.user } : { ok: false, res: NextResponse.json({ error: who.error }, { status: who.status }) }
}

const busy = () => NextResponse.json({ error: 'busy — try again' }, { status: 503, headers: { 'Retry-After': '1' } })

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const u = req.nextUrl
  const who = await whoAsks(req, false)
  if (!who.ok && req.headers.get('authorization')?.startsWith('Bearer uc_ak_')) return who.res // a bad key is an error, not a visitor
  const me = who.ok ? who.user : null
  const chant = await chantOf(id)
  if (!chant) return NextResponse.json({ error: 'no such fast chant' }, { status: 404 })
  if (!chant.isPublic) { const a = await checkDeliberationAccess(id, me?.email); if (!a.allowed) return NextResponse.json({ error: 'no such fast chant' }, { status: 404 }) }
  const userId = me?.id || ''
  const name = (me?.name || '').slice(0, 24)
  // presence = real device input: the panel reports how long it's been idle
  const idle = Math.min(Math.max(Number(u.searchParams.get('idle')) || 0, 0), 24 * 3600_000)
  const look = String(u.searchParams.get('look') || '')
  const q = chant.question
  const notes: Note[] = []
  let got
  try {
    got = await withFast(id, (m) => {
      notes.length = 0
      const now = Date.now()
      if (look) return { save: false, value: now }
      const fresher = freshen(m, userId, name, now - idle)
      const moved = settle(notes, m, q, now)
      return { save: fresher || moved, value: now }
    })
  } catch (e) { if (e instanceof FastClash) return busy(); throw e }
  if (!got) return NextResponse.json({ error: 'no such fast chant' }, { status: 404 })
  if (got.saved) await deliver(notes, id)
  const { m } = got
  const now = got.value
  // LOOK — one batch of the map, read only
  if (look) { const [t, i] = look.split(':').map(Number); return NextResponse.json({ look: /^\d{1,3}:\d{1,7}$/.test(look) ? lookAt(m, t, i) : null }) }

  const st = stageOf(m)
  const ix = index(m, now) // one pass for the whole audit
  const byId = new Map<string, Idea>(m.ideas.map((i) => [i.id, i]))
  const act = actionsFor(m, userId, now, ix)
  const batchOfCell = (cid: string) => m.batches.find((b) => b.id === cid)!
  // your seat: the table you are choosing at — else the latest table you voted at that is still open
  const s = act.seated || [...m.cells].reverse().find((c) => Object.hasOwn(c.votes, userId) && !batchOfCell(c.batch).decided) || null
  const sb = s ? batchOfCell(s.batch) : null
  const lastCell = [...m.cells].reverse().find((c) => Object.hasOwn(c.votes, userId) && batchOfCell(c.batch).decided)
  const lb = lastCell ? batchOfCell(lastCell.batch) : null
  const card = (p: NonNullable<Batch['proposals']>[number] | null | undefined, b: Batch) => p ? {
    id: p.id, text: p.text, by: p.by, yes: p.yes.length, need: needOf(m, b, p, now), saidYes: p.yes.includes(userId),
    state: p.adopted ? 'adopted' : b.decided ? 'closed' : 'open',
  } : null
  const names = new Map(m.roster.map((r) => [r.id, r.name]))
  const nameOf = (pid: string) => names.get(pid) || 'someone'
  const fac = canFacilitate(m, chant.creatorId, userId)
  return NextResponse.json({
    question: q, hostId: chant.creatorId, facilitators: m.facilitators, canFacilitate: fac, me: userId || null,
    // THE FACILITATOR'S WINDOW: when it lapses, anyone here may move the chant along
    facWindow: m.facWindow ?? 0, facOpensAt: facOpensAt(m), canAdvance: fac || facLapsed(m, now),
    goal: m.closed ? submitted(m).length : m.goal, closed: m.closed, closingAt: m.closeAt ?? null, unrestricted: m.unrestricted,
    ideaCount: submitted(m).length, present: present(m, now).length, now,
    stage: st, map: mapOf(m, userId),
    tiers: structure(m).map((p, k) => { const bs = batchesAt(m, k + 1); return { tier: k + 1, planned: p.length, formed: bs.length, decided: bs.filter((b) => b.decided).length, expected: expected(m, k + 1) } }),
    open: act.open,
    canSubmit: act.submit, nextIdeaAt: act.nextIdeaAt, ideaGap: IDEA_GAP_MS / 1000,
    trail: trailOf(m, userId).map((t) => { const c = m.cells.find((x) => x.id === t.cell)!, bb = batchOfCell(t.batch); return { ...t, room: t.cell, ideas: candidates(bb).map((iid) => byId.get(iid)), slot: bb.slot ?? null, mine: prune(c.votes[userId] || {}, candidates(bb)), tally: bb.decided ? tallyOf(m, bb) : null, winners: bb.winners, seats: c.seats.length, votes: Object.keys(c.votes).length } }),
    seat: s && sb ? {
      cell: s.id, room: s.id, batch: sb.id, tier: sb.tier, kind: 'main', voted: Object.hasOwn(s.votes, userId),
      callable: false, // calling a batch is the facilitator's, never a voter's
      number: batchesAt(m, sb.tier).indexOf(sb) + 1, of: Math.max(batchesAt(m, sb.tier).length, structure(m)[sb.tier - 1]?.length || 0),
      ideas: sb.ideas.map((iid) => byId.get(iid)), slot: sb.slot ? byId.get(sb.slot) : null,
      lockedIn: s.seats.filter((p) => Object.hasOwn(s.votes, p)).map((p) => ({ id: p, name: nameOf(p) })),
      choosing: s.seats.filter((p) => !Object.hasOwn(s.votes, p)).map((p) => ({ id: p, name: nameOf(p) })),
      tables: cellsOf(m, sb).length, tablesAllowed: dealsAllowed(m, sb),
      proposals: (sb.proposals || []).map((p) => card(p, sb)), leading: card(leading(sb), sb),
      seats: s.seats.length, votes: Object.keys(s.votes).length, forceAt: sb.forceAt ?? null,
    } : null,
    mine: s && sb ? prune(s.votes[userId] || {}, candidates(sb)) : {},
    last: lb ? { batch: lb.id, tier: lb.tier, decided: lb.decided, ideas: candidates(lb).map((iid) => byId.get(iid)), tally: tallyOf(m, lb), winners: lb.winners } : null,
    myIdeas: submitted(m).filter((i) => i.by.id === userId).map((i) => ({ ...i, editable: canEdit(m, i) })),
    recent: submitted(m).slice(-12).reverse(),
    ideas: submitted(m).slice().reverse().map((i) => ({ id: i.id, text: i.text, by: i.by.name, at: i.at, tier: i.tier, state: i.state })),
    champion: m.champion ? byId.get(m.champion) : null, result: resultOf(m), waiting: waitingOf(m, userId, now, ix), grace: GRACE_MS / 1000,
    audit: m.batches.map((b) => ({
      id: b.id, tier: b.tier, kind: 'main', ideas: b.ideas.length, ...batchState(m, b, now, ix),
      winner: b.winners.length ? b.winners.map((wid) => byId.get(wid)?.text).join(' · ') : undefined, forceAt: b.forceAt ?? null,
    })),
    tablesNow: m.cells.filter((c) => !batchOfCell(c.batch).decided).map((c) => ({ id: c.id, size: c.seats.length, busy: c.seats.some((p) => !Object.hasOwn(c.votes, p)) })),
    activity: activityOf(id, now, () => m.roster.map((r) => {
      const here = now - r.seen <= PRESENT_MS, c = ix.seat.get(r.id)
      const satSomewhere = m.cells.some((x) => x.seats.includes(r.id))
      const doing = !here ? 'away' : !m.closed ? (submitted(m).some((i) => i.by.id === r.id) ? 'added ideas' : 'reading') : m.champion ? 'done'
        : c ? 'choosing' : actionsFor(m, r.id, now, ix).open.length ? (satSomewhere ? 'between tables' : 'not seated yet') : (satSomewhere ? 'waiting for a table' : 'not seated yet')
      return { id: r.id, name: nameOf(r.id), doing }
    }).sort((a, b) => Number(a.doing === 'away') - Number(b.doing === 'away')).slice(0, 80)),
    people: [...names].map(([pid, nm]) => ({ id: pid, name: nm })).filter((p) => p.id !== chant.creatorId).slice(0, 60),
  })
}

type Body = { action?: string; text?: string; ideaId?: string; batchId?: string; proposalId?: string; target?: string; points?: unknown }

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  let b: Body
  try { b = await req.json() } catch { return NextResponse.json({ error: 'bad json' }, { status: 400 }) }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return NextResponse.json({ error: 'bad json' }, { status: 400 })
  const who = await whoAsks(req, true)
  if (!who.ok) return who.res
  const userId = who.user.id
  if (!okId(userId)) return NextResponse.json({ error: "that account can't take part" }, { status: 400 })
  const chant = await chantOf(id)
  if (!chant) return NextResponse.json({ error: 'no such fast chant' }, { status: 404 })
  if (!chant.isPublic) { const a = await checkDeliberationAccess(id, who.user.email); if (!a.allowed) return NextResponse.json({ error: 'no such fast chant' }, { status: 404 }) }
  const name = (who.user.name || 'someone').slice(0, 24)
  const q = chant.question

  const notes: Note[] = []
  const extra: Record<string, unknown> = {}
  let hooks: { idea?: { id: string; text: string }; champion?: { id: string; text: string } } = {}
  let got
  try {
    got = await withFast(id, (m) => {
      notes.length = 0; hooks = {}; for (const k of Object.keys(extra)) delete extra[k]
      const now = Date.now()
      const hadChampion = !!m.champion
      touch(m, userId, name, now)
      settle(notes, m, q, now)
      const fac = canFacilitate(m, chant.creatorId, userId)
      // the window lapsed: anyone present may shift to voting or advance the tier — never the per-batch tools.
      // Whoever moves it restarts the clock, so the facilitator gets a fresh window for the next step.
      const lapsed = !fac && facLapsed(m, now)
      const mayAdvance = fac || lapsed
      const moved = () => { m.facAt = now; if (lapsed) for (const p of involved(m)) if (p !== userId) notes.push({ user: p, text: `"${q}": ${name} moved it along — the facilitator had gone quiet` }) }
      const was = index(m, now)
      const before = new Map([...involved(m)].map((p) => [p, actionsFor(m, p, now, was)]))
      const snap = slotSnap(m), wasNoticed = noticed(m)
      const warnBatch = (t: Batch | undefined, why: string) => { if (t) for (const c of cellsOf(m, t)) for (const p of c.seats) if (!Object.hasOwn(c.votes, p)) notes.push({ user: p, text: `${GRACE_MS / 1000} seconds to lock in — ${why}` }) }

      let err: string | null = 'unknown action'
      switch (b.action) {
        case 'idea': {
          const text = String(b.text || '').trim().slice(0, TEXT_MAX)
          const iid = Math.random().toString(36).slice(2, 8)
          err = text ? addIdea(m, { id: iid, text, by: { id: userId, name }, at: now }, Math.random, now) : 'write the idea first'
          if (!err) hooks.idea = { id: iid, text }
          extra.count = submitted(m).length; extra.goal = m.goal
          break
        }
        case 'edit': err = editIdea(m, userId, String(b.ideaId || ''), String(b.text ?? '')); break
        case 'unidea': {
          const i = m.ideas.find((x) => x.id === b.ideaId)
          err = !i ? 'no such idea' : i.by.id !== userId && !fac ? 'only its author or a facilitator can take it out' : removeIdea(m, i.id)
          break
        }
        case 'seat': {
          const st = seat(m, userId, now, b.batchId || undefined); err = typeof st === 'string' ? st : null
          if (typeof st !== 'string') extra.cell = st.cell.id
          break
        }
        case 'leave': err = leave(m, userId); break
        case 'vote': err = vote(m, userId, b.points as never, checkVote, Math.random, now, b.batchId || undefined); break
        case 'propose': {
          const r = propose(m, userId, name, String(b.batchId || ''), String(b.text || ''), now)
          if (typeof r === 'string') err = r; else { err = null; extra.outcome = r.outcome }
          break
        }
        case 'yes': {
          const r = answer(m, userId, String(b.batchId || ''), String(b.proposalId || ''), now)
          if (typeof r === 'string') err = r; else { err = null; extra.outcome = r.outcome }
          break
        }
        case 'call':
        case 'force': { // decide with the votes that are in — a facilitator tool (voters never call a table)
          if (!fac) { err = 'only a facilitator can complete a batch'; break }
          const target = m.batches.find((x) => x.id === b.batchId)
          err = forceBatch(m, String(b.batchId || ''), now)
          if (!err) { warnBatch(target, 'this batch is being completed'); m.facAt = now }
          break
        }
        case 'advance': { // ADVANCE THE TIER — the facilitator's button, anyone's once the window lapses
          if (!mayAdvance) { err = 'only a facilitator can advance the tier (anyone can once the facilitator has been quiet long enough)'; break }
          const r = forceTier(m, now)
          if (typeof r === 'string') { err = r; break }
          err = null
          moved()
          for (const bid of r.batches) warnBatch(m.batches.find((x) => x.id === bid), `tier ${r.tier} is being advanced`)
          break
        }
        case 'close': {
          if (!mayAdvance) { err = 'only a facilitator can shift to voting (anyone can once the facilitator has been quiet long enough)'; break }
          if (lapsed && submitted(m).length < 2) { err = 'it needs at least two ideas first'; break }
          err = closeSubmissions(m, now)
          if (!err) { moved(); for (const p of involved(m)) if (p !== userId) notes.push({ user: p, text: `"${q}": idea gathering ends in ${GRACE_MS / 1000} seconds — then voting begins` }) }
          break
        }
        case 'facilitate': {
          if (userId !== chant.creatorId) { err = 'only the creator hands out facilitator control'; break }
          const t = String(b.target || '').slice(0, 40)
          if (!t) { err = 'who?'; break }
          m.facilitators = m.facilitators.includes(t) ? m.facilitators.filter((x) => x !== t) : [...m.facilitators, t]
          notes.push({ user: t, text: m.facilitators.includes(t) ? `you're a facilitator of "${q}"` : `you're no longer a facilitator of "${q}"` })
          err = null
          break
        }
      }
      if (err) return { save: false, value: err }
      tellTables(notes, m, wasNoticed)
      announce(notes, m, before, q, userId, now)
      tellBackers(notes, m, snap, q, userId)
      if (!hadChampion && m.champion) { const c = m.ideas.find((i) => i.id === m.champion); if (c) hooks.champion = { id: c.id, text: c.text } }
      return { save: true, value: null as string | null }
    })
  } catch (e) { if (e instanceof FastClash) return busy(); throw e }
  if (!got) return NextResponse.json({ error: 'no such fast chant' }, { status: 404 })
  if (got.value) return NextResponse.json({ error: got.value }, { status: 400 })

  // after the write landed: membership, notices, webhooks
  await prisma.deliberationMember.upsert({
    where: { deliberationId_userId: { deliberationId: id, userId } },
    update: { lastActiveAt: new Date() },
    create: { deliberationId: id, userId, role: userId === chant.creatorId ? 'CREATOR' : 'PARTICIPANT' },
  }).catch(() => {})
  await deliver(notes, id)
  if (hooks.idea) fireWebhookEvent('idea_submitted', { deliberationId: id, chantMode: 'fast', ideaId: hooks.idea.id, text: hooks.idea.text, userId })
  if (b.action === 'vote') fireWebhookEvent('vote_cast', { deliberationId: id, chantMode: 'fast', userId, batchId: b.batchId ?? null })
  if (hooks.champion) fireWebhookEvent('winner_declared', { deliberationId: id, chantMode: 'fast', question: q, winnerId: hooks.champion.id, winnerText: hooks.champion.text, result: resultOf(got.m) })
  return NextResponse.json({ ok: true, ...extra })
}

// the in-app notice for everyone else: voting started (sit down), a table is open, or the answer
function announce(notes: Note[], m: Moec, before: Map<string, ReturnType<typeof actionsFor>>, q: string, actor: string, now: number) {
  const ix = index(m, now)
  for (const p of involved(m)) {
    if (p === actor) continue
    const was = before.get(p), is = actionsFor(m, p, now, ix)
    if (is.decided && !was?.decided) { notes.push({ user: p, text: `"${q}" is decided` }); continue }
    if (is.open.length && !was?.open.length && !is.seated) notes.push({ user: p, text: m.cells.some((c) => c.seats.includes(p)) ? `"${q}": a table is open for you (tier ${is.open[0].tier})` : `"${q}": voting has started — sit at a table` })
  }
}

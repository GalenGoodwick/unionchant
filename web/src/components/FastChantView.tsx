'use client'

// FAST CHANT — the screen for chantMode "fast" (Dockstar's Factory Chant, src/lib/fast-chant).
// One panel that follows you through the chant: add ideas → sit at a table → spend 10 points →
// lock in → take the next table → the answer. Polls /api/deliberations/[id]/fast every 2 s.
// Used by the docked chant in the feed and by ChantSimulator (the /embed route).
// First slice: the wildcard proposals, the map and your trail of tables are still to come.

import { useCallback, useEffect, useRef, useState } from 'react'
import { BUDGET, spent, setPoints, capFor, type Allocation } from '@/lib/fast-chant/points'

type Idea = { id: string; text: string; by: { id: string; name: string } | string; tier?: number; state?: string; slotOf?: string; editable?: boolean }
type Person = { id: string; name: string }
type Seat = {
  cell: string; batch: string; tier: number; voted: boolean; number: number; of: number
  ideas: Idea[]; slot: Idea | null; lockedIn: Person[]; choosing: Person[]; forceAt: number | null
}
type View = {
  question: string; canFacilitate: boolean; canAdvance: boolean; facWindow: number; facOpensAt: number | null
  goal: number; closed: boolean; closingAt: number | null; ideaCount: number; present: number; now: number
  stage: { status: 'submissions' | 'voting' | 'complete'; tier: number; tiers: number; planned: number; decided: number }
  open: { tier: number }[]; canSubmit: boolean; nextIdeaAt: number | null
  seat: Seat | null; mine: Allocation
  myIdeas: Idea[]; ideas: { id: string; text: string; by: string }[]
  champion: Idea | null; result: { tie: boolean; of: number; top: { id: string; text: string; by: string; points: number; place: number }[] } | null
  waiting: { on: 'ideas' | 'votes' | 'help'; tier: number; tiers: number; here: number; ideasToGo: number; batches: { decided: number; open: number; planned: number }; votesToGo: number; voted: boolean } | null
  grace: number
}

const mins = (ms: number) => (ms >= 3600_000 ? `${Math.round(ms / 3600_000)} h` : `${Math.max(1, Math.round(ms / 60_000))} min`)

export default function FastChantView({ id, authToken, signedIn = true }: { id: string; authToken?: string | null; signedIn?: boolean }) {
  const [v, setV] = useState<View | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [points, setPts] = useState<Allocation>({})
  const [busy, setBusy] = useState(false)
  const [clock, setClock] = useState(Date.now())
  const lastInput = useRef(Date.now())
  const seatRef = useRef<string | null>(null)

  const call = useCallback((url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    if (authToken) headers.set('Authorization', `Bearer ${authToken}`)
    if (init.body) headers.set('Content-Type', 'application/json')
    return fetch(url, { ...init, headers })
  }, [authToken])

  const load = useCallback(async () => {
    const idle = Date.now() - lastInput.current
    const res = await call(`/api/deliberations/${id}/fast?idle=${idle}`).catch(() => null)
    if (!res) return
    if (res.status === 503) return // a busy moment: the next poll catches up
    const data = await res.json().catch(() => null)
    if (!res.ok || !data) { setErr(data?.error || 'could not load this chant'); return }
    setV(data)
    // a new table: start from what you already spent there (votes can move until the batch decides)
    const key = data.seat ? data.seat.cell : null
    if (key !== seatRef.current) { seatRef.current = key; setPts(data.mine || {}) }
  }, [call, id])

  useEffect(() => {
    load()
    const t = setInterval(load, 2000)
    const c = setInterval(() => setClock(Date.now()), 1000)
    const touch = () => { lastInput.current = Date.now() }
    window.addEventListener('pointerdown', touch); window.addEventListener('keydown', touch)
    return () => { clearInterval(t); clearInterval(c); window.removeEventListener('pointerdown', touch); window.removeEventListener('keydown', touch) }
  }, [load])

  const act = async (body: Record<string, unknown>) => {
    setBusy(true); setErr(null)
    try {
      const res = await call(`/api/deliberations/${id}/fast`, { method: 'POST', body: JSON.stringify(body) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { setErr(res.status === 503 ? 'busy moment — try again' : data.error || 'that did not work'); return false }
      await load()
      return true
    } finally { setBusy(false) }
  }

  if (!v) return <div className="py-6 text-center text-muted-light text-sm font-mono animate-pulse">{err || 'Loading...'}</div>

  const s = v.seat
  const options = s ? [...s.ideas, ...(s.slot ? [s.slot] : [])] : []
  const left = BUDGET - spent(points)
  const canLock = !!s && left === 0 && options.length >= 2 && !busy
  const changed = !!s && s.voted && JSON.stringify(points) !== JSON.stringify(v.mine)
  const ideaWait = v.nextIdeaAt ? Math.max(0, Math.ceil((v.nextIdeaAt - clock) / 1000)) : 0
  const closingIn = v.closingAt ? Math.max(0, Math.ceil((v.closingAt - clock) / 1000)) : 0
  const forceIn = s?.forceAt ? Math.max(0, Math.ceil((s.forceAt - clock) / 1000)) : 0

  const status = v.stage.status === 'complete' ? 'Decided'
    : v.stage.status === 'voting' ? `Voting · tier ${v.stage.tier} of ${v.stage.tiers} · ${v.stage.decided} of ${v.stage.planned} groups decided`
    : v.goal ? `Gathering ideas · ${v.ideaCount} of ${v.goal}` : `Gathering ideas · ${v.ideaCount} so far`

  return (
    <div className="space-y-3" data-interactive>
      <div className="flex items-start gap-2 text-xs font-mono">
        <span className={`mt-1 w-2 h-2 shrink-0 rounded-full ${v.stage.status === 'complete' ? 'bg-success' : v.stage.status === 'voting' ? 'bg-warning animate-pulse' : 'bg-accent animate-pulse'}`} />
        <span className="flex-1 min-w-0 text-foreground">{status}</span>
        <span className="shrink-0 whitespace-nowrap text-muted-light">{v.present} here</span>
      </div>

      {err && <div className="px-3 py-2 rounded-lg bg-error/10 border border-error/20 text-xs text-error">{err}</div>}

      {/* THE ANSWER */}
      {v.champion && v.result && (
        <div className="p-3 rounded-lg bg-success/10 border border-success/25">
          <p className="text-[11px] uppercase tracking-wide text-success font-semibold mb-1">{v.result.tie ? 'A tie at the top' : 'The answer'} · from {v.result.of} ideas</p>
          <p className="text-base text-foreground font-serif leading-snug">{v.champion.text}</p>
          <ol className="mt-3 space-y-1">
            {v.result.top.map((t) => (
              <li key={t.id} className="flex gap-2 text-xs">
                <span className="font-mono text-muted-light w-4">{t.place}</span>
                <span className="flex-1 text-foreground/90">{t.text} <span className="text-muted-light">— {t.by}</span></span>
                <span className="font-mono text-muted-light">{t.points} pts</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* GATHERING */}
      {!v.closed && !v.champion && (
        <div className="p-3 rounded-lg bg-surface/90 border border-accent/20">
          {closingIn > 0 && <p className="text-xs text-warning mb-2">Gathering ends in {closingIn} s — then the tables open.</p>}
          {signedIn ? (
            <>
              <textarea value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={500} rows={2} placeholder="Your idea"
                className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm text-foreground placeholder:text-muted-light focus:outline-none focus:border-accent" />
              <button disabled={busy || !draft.trim() || !v.canSubmit || ideaWait > 0}
                onClick={async () => { if (await act({ action: 'idea', text: draft })) setDraft('') }}
                className="mt-2 w-full bg-accent hover:bg-accent-hover text-white px-4 py-2 rounded-lg text-sm font-medium disabled:opacity-40 transition-colors">
                {ideaWait > 0 ? `Another idea in ${ideaWait} s` : 'Add idea'}
              </button>
            </>
          ) : <p className="text-xs text-muted">Sign in to add an idea.</p>}
          {v.myIdeas.length > 0 && (
            <ul className="mt-3 space-y-1">
              {v.myIdeas.map((i) => (
                <li key={i.id} className="flex items-start gap-2 text-xs">
                  <span className="flex-1 text-foreground/90">{i.text}</span>
                  <button onClick={() => act({ action: 'unidea', ideaId: i.id })} className="text-muted-light hover:text-error font-mono">remove</button>
                </li>
              ))}
            </ul>
          )}
          {v.ideas.length > 0 && (
            <details className="mt-3">
              <summary className="text-xs text-muted cursor-pointer">All ideas so far ({v.ideas.length})</summary>
              <ul className="mt-2 space-y-1 max-h-48 overflow-y-auto">
                {v.ideas.map((i) => <li key={i.id} className="text-xs text-foreground/80">{i.text} <span className="text-muted-light">— {i.by}</span></li>)}
              </ul>
            </details>
          )}
        </div>
      )}

      {/* YOUR TABLE */}
      {s && !v.champion && (
        <div className="p-3 rounded-lg bg-surface/90 border border-warning/25">
          <div className="flex items-baseline gap-2 mb-1">
            <p className="text-xs font-semibold text-warning uppercase tracking-wide">Your table</p>
            <p className="text-[11px] text-muted-light font-mono">tier {s.tier} · group {s.number} of {s.of}</p>
          </div>
          <p className="text-[11px] text-muted mb-2">
            {s.lockedIn.length > 0 && <>Locked in: {s.lockedIn.map((p) => p.name).join(', ')}. </>}
            {s.choosing.length > 0 && <>Choosing: {s.choosing.map((p) => p.name).join(', ')}.</>}
          </p>
          {forceIn > 0 && <p className="text-xs text-warning mb-2">{forceIn} s to lock in — this group is being completed.</p>}
          <p className="text-xs text-muted mb-2">Spread {BUDGET} points across the ideas — more points, stronger support. <span className="font-mono text-foreground">{left} left</span></p>
          <ul className="space-y-2">
            {options.map((o) => {
              const n = points[o.id] || 0
              const wild = !!s.slot && o.id === s.slot.id
              return (
                <li key={o.id} className="rounded-lg border border-border/60 px-2.5 py-2">
                  <p className="text-sm text-foreground leading-snug">{wild && <span className="text-[10px] font-mono text-purple mr-1">W</span>}{o.text}</p>
                  <div className="mt-1.5 flex items-center gap-2">
                    <button aria-label="fewer points" disabled={n === 0} onClick={() => setPts(setPoints(points, o.id, n - 1))}
                      className="w-7 h-7 rounded border border-border text-foreground disabled:opacity-30">−</button>
                    <div className="flex-1 h-1.5 rounded-full bg-border/50 overflow-hidden"><div className="h-full bg-warning" style={{ width: `${(n / BUDGET) * 100}%` }} /></div>
                    <span className="w-5 text-right font-mono text-sm text-foreground">{n}</span>
                    <button aria-label="more points" disabled={capFor(points, o.id) <= n} onClick={() => setPts(setPoints(points, o.id, n + 1))}
                      className="w-7 h-7 rounded border border-border text-foreground disabled:opacity-30">+</button>
                  </div>
                </li>
              )
            })}
          </ul>
          {(!s.voted || changed) && (
            <button disabled={!canLock} onClick={() => act({ action: 'vote', batchId: s.batch, points })}
              className="mt-3 w-full bg-warning hover:opacity-90 text-white px-4 py-2.5 rounded-lg text-sm font-semibold disabled:opacity-40 transition-opacity">
              {s.voted ? 'Move my points' : left ? `Spend ${left} more to lock in` : 'Lock in'}
            </button>
          )}
          {s.voted && !changed && <p className="mt-2 text-xs text-success">Locked in — your points can still move until this group decides.</p>}
        </div>
      )}

      {/* A TABLE IS OPEN */}
      {v.closed && !v.champion && v.open.length > 0 && (!s || s.voted) && (
        <button disabled={busy || !signedIn} onClick={() => act({ action: 'seat' })}
          className="w-full bg-accent hover:bg-accent-hover text-white px-4 py-3 rounded-lg text-sm font-semibold disabled:opacity-40 transition-colors">
          {s ? 'Take your next table' : `Sit at a table · tier ${v.open[0].tier}`}
        </button>
      )}

      {/* WAITING */}
      {v.waiting && !v.champion && !s && v.open.length === 0 && (
        <p className="text-xs text-muted text-center py-2">
          {v.waiting.on === 'ideas' ? (v.waiting.ideasToGo ? `Waiting for ${v.waiting.ideasToGo} more idea${v.waiting.ideasToGo === 1 ? '' : 's'}.` : 'Gathering — the facilitator opens the tables.')
            : v.waiting.on === 'help' ? `Tier ${v.waiting.tier} needs more people at its tables — or the facilitator to move it along.`
            : `Tier ${v.waiting.tier}: ${v.waiting.batches.decided} of ${v.waiting.batches.planned} groups decided — a table opens for you as soon as there is one you haven't judged.`}
        </p>
      )}

      {/* FACILITATOR */}
      {!v.champion && (v.canFacilitate || v.canAdvance) && (
        <div className="p-3 rounded-lg border border-border/60">
          <p className="text-[11px] uppercase tracking-wide text-muted font-semibold mb-2">{v.canFacilitate ? 'Facilitator' : 'The facilitator has gone quiet — anyone here can move it along'}</p>
          <div className="flex gap-2">
            {!v.closed && !v.closingAt && (
              <button disabled={busy || v.ideaCount < 2} onClick={() => act({ action: 'close' })}
                className="flex-1 border border-accent text-accent px-3 py-2 rounded-lg text-xs font-medium disabled:opacity-40">Start voting ({v.ideaCount} idea{v.ideaCount === 1 ? '' : 's'})</button>
            )}
            {v.closed && (
              <button disabled={busy} onClick={() => act({ action: 'advance' })}
                className="flex-1 border border-warning text-warning px-3 py-2 rounded-lg text-xs font-medium disabled:opacity-40">Advance tier {v.stage.tier} ({v.grace} s grace)</button>
            )}
          </div>
          {v.canFacilitate && v.facWindow > 0 && v.facOpensAt && (
            <p className="mt-2 text-[11px] text-muted-light">If you go quiet for {mins(v.facWindow)}, anyone here can move it along{v.facOpensAt > clock ? ` (from ${new Date(v.facOpensAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })})` : ''}.</p>
          )}
        </div>
      )}
    </div>
  )
}

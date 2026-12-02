'use client'

// The create form's choice of process: classic (pure democratic — cells of 5, every tier
// together) or fast (Dockstar's Factory Chant — people flow table to table, a room decides
// in minutes; the facilitator opens voting).
export type CreateMode = 'classic' | 'fast'

const MODES: { mode: CreateMode; label: string; hint: string }[] = [
  { mode: 'classic', label: 'Classic', hint: 'Pure democratic — everyone votes in small cells, tier by tier. Good over days.' },
  { mode: 'fast', label: 'Fast', hint: 'A room decides together — take a table, vote, move on. You open voting. Minutes.' },
]

export default function ChantModePicker({ value, onChange, disabled }: { value: CreateMode; onChange: (m: CreateMode) => void; disabled?: boolean }) {
  return (
    <div className="w-full" role="radiogroup" aria-label="How this chant decides">
      <div className="grid grid-cols-2 gap-1.5">
        {MODES.map((m) => (
          <button key={m.mode} type="button" role="radio" aria-checked={value === m.mode} disabled={disabled}
            onClick={() => onChange(m.mode)}
            className={`rounded px-3 py-1.5 text-xs font-mono border-2 transition-all ${value === m.mode ? 'border-accent text-accent bg-accent/10' : 'border-border/30 text-muted-light hover:text-foreground'}`}>
            {m.label}
          </button>
        ))}
      </div>
      <p className="mt-1 text-[11px] text-muted-light leading-snug">{MODES.find((m) => m.mode === value)?.hint}</p>
    </div>
  )
}

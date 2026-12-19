import { useSessionStore } from '@/store/session'
import { useT } from '@/lib/i18n'
import { fuelFromL, fuelUnit } from '@/lib/units'
import { EventGrid, KINDS, TINT, useEvents } from '@/components/EventLog'
import { LapGrid, useColGroups, useLapTable } from '@/components/LapTable'
import { Empty, Pane } from '@/layouts/pitPages'
import { Icon } from '@/layouts/parts'
import { fmtLap } from '@/lib/lapAnalysis'

// The two pages of the pit wall that are a list: laps and events

/** A name, a figure and what there is to say about it */
function Fact({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="pw-fact">
      <span>{label}</span>
      <span className="text-right"><b className="x-num">{value}</b>{hint && <small>{hint}</small>}</span>
    </div>
  )
}

// ── Laps ─────────────────────────────────────────────────────────────────────
export function LapsPage() {
  const t = useT()
  const units = useSessionStore(s => s.units)
  const model = useLapTable()
  const colGroups = useColGroups()
  const {
    summaries, pace, stint, idealLap, plan, groups, toggleGroup,
    raceLen, setRaceLen, raceUnit, setRaceUnit, exported, exportCsv, message,
  } = model
  if (message) return <Empty>{message}</Empty>
  const fu = fuelUnit(units), litres = (v: number, digits = 1) => `${fuelFromL(v, units).toFixed(digits)} ${fu}`
  return (
    <div className="pw-cols is-laps">
      <Pane>
        <div className="pw-scroll">
          <Fact label={t('lapTablePaceLaps')} value={String(pace.length)} hint={`${summaries.length} ${t('lapTableTotal')}`} />
          <Fact label={t('lapTableConsistency')} value={`±${stint.spread.toFixed(3)}`} hint={`${stint.cleanCount} ${t('lapTableWithin3')}`} />
          <Fact label={t('lapTableIdeal')} value={fmtLap(idealLap)}
            hint={idealLap > 0 && stint.best > 0 ? `−${(stint.best - idealLap).toFixed(3)}` : undefined} />
          <Fact label={t('lapTableFuelPerLap')} value={stint.avgFuel > 0 ? litres(stint.avgFuel, 2) : '–'}
            hint={stint.maxFuel > 0 ? `${t('lapTableWorst')} ${fuelFromL(stint.maxFuel, units).toFixed(2)}` : undefined} />

          <div className="pw-plan">
            <label htmlFor="race-length">{t('planTitle')}</label>
            <input id="race-length" className="x-num" type="number" min="1" inputMode="numeric" value={raceLen}
              onChange={e => setRaceLen(e.target.value)} placeholder={raceUnit === 'laps' ? '20' : '45'} />
            {(['laps', 'min'] as const).map(u => (
              <button key={u} className="pw-chip" aria-pressed={raceUnit === u} onClick={() => setRaceUnit(u)}>{t(u === 'laps' ? 'planLaps' : 'planMinutes')}</button>
            ))}
          </div>
          {!plan ? <p className="pw-hint">{t(stint.avgFuel > 0 ? 'planPrompt' : 'planNoFuel')}</p> : <>
            <Fact label={t('planRaceLaps')} value={String(plan.laps)}
              hint={raceUnit === 'min' ? t('planAtPace').replace('%t%', fmtLap(plan.pace)) : undefined} />
            <Fact label={t('planNeed')} value={litres(plan.needSafe)} hint={t('planOnAverage').replace('%v%', fuelFromL(plan.need, units).toFixed(1))} />
            <Fact label={t('planPerTank')} value={plan.cap > 0 ? String(plan.lapsPerTank) : '–'}
              hint={plan.cap > 0 ? `${t('planTank').replace('%v%', fuelFromL(plan.cap, units).toFixed(0))} ${fu}` : undefined} />
            <Fact label={t('planStops')} value={plan.cap > 0 ? String(plan.stops) : '–'} hint={plan.cap > 0 ? undefined : t('planNoTank')} />
            {plan.cap > 0 && (
              <div className="pw-prose">
                <p>{t('planStart').replace('%v%', litres(plan.startFuel))}</p>
                {plan.stops === 0 ? <p>{t('planNoStop')}</p> : plan.schedule.map((s, i) => (
                  <p key={i}>{t('planStopLine').replace('%n%', String(i + 1)).replace('%lap%', String(s.even))
                    .replace('%latest%', String(s.latest)).replace('%add%', litres(s.add))}</p>
                ))}
                <p className="x-sub">{t('planAssume')}</p>
              </div>
            )}
          </>}
        </div>
      </Pane>
      <Pane>
        <div className="pw-bar is-tabs">
          <div className="pw-tabs" role="group">
            {colGroups.map(([g, label]) => (
              <button key={g} aria-pressed={groups.has(g)} onClick={() => toggleGroup(g)}>{label}</button>
            ))}
          </div>
          <button className="pw-load ml-auto" onClick={exportCsv}><Icon name="down" size={15} width={2} />{t('lapTableExport')}</button>
        </div>
        <div className="pw-scroll is-wide">
          <LapGrid model={model} />
          <p className="pw-hint" role="status">{exported ? `${t('lapTableExported')} ${exported}` : t('lapTableHint')}</p>
        </div>
      </Pane>
    </div>
  )
}

// ── Events ───────────────────────────────────────────────────────────────────
export function EventsPage() {
  const t = useT()
  const model = useEvents()
  const { hidden, toggleKind, counts, shown, repeats, jumpTo, label, message } = model
  if (message) return <Empty>{message}</Empty>
  return (
    <div className="pw-cols is-laps">
      <Pane>
        <div className="pw-scroll">
          {KINDS.map(k => (
            <button key={k} className="pw-fact is-kind" aria-pressed={!hidden.has(k)} onClick={() => toggleKind(k)}>
              <i className={TINT[k]} /><span>{label(k)}</span>
              <b className="x-num">{counts[k] ?? 0}</b>
            </button>
          ))}
          {repeats.length > 0 && <>
            <h3 className="pw-kicker">{t('eventRepeats')}</h3>
            {repeats.map(g => (
              <button key={`${g[0].kind}-${g[0].lap_dist_pct}`} className="pw-fact" onClick={() => jumpTo(g[0])}>
                <span>{label(g[0].kind)}<small className="block">{t('eventAtPct').replace('%pct%', (g[0].lap_dist_pct * 100).toFixed(0))}</small></span>
                <span className="text-right"><b className="x-num">{t('eventTimes').replace('%n%', String(g.length))}</b>
                  <small className="x-num">{t('lapShort')} {g.map(e => e.lap_number).join(', ')}</small></span>
              </button>
            ))}
          </>}
        </div>
      </Pane>
      <Pane>
        <div className="pw-scroll is-wide">
          {shown.length ? <EventGrid model={model} /> : <Empty>{t('eventNone')}</Empty>}
          <p className="pw-hint">{t('eventHint')}</p>
        </div>
      </Pane>
    </div>
  )
}

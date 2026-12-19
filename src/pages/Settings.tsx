import { useState, useEffect, useRef, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useAiStore, ProviderConfig, ProviderType } from '@/store/ai'
import { useSessionStore } from '@/store/session'
import { useLayoutStore } from '@/store/layout'
import { useT } from '@/lib/i18n'
import AccentPicker from '@/components/AccentPicker'
import { applyAccent, loadAccent, saveAccent } from '@/lib/accent'

const PROVIDERS: ProviderType[] = ['Ollama', 'OpenAI', 'Gemini']

const CARD = 'bg-card rounded-xl border border-border shadow-sm'
/** The classes of each part: the classic cards, and the look of the stage and
 *  pit wall, which lives in layouts.css */
const CLASSIC = {
  input: 'w-full bg-input text-foreground text-sm rounded-lg px-3 py-2.5 border border-border focus:outline-none focus:ring-1 focus:ring-ring placeholder:text-muted-foreground transition-colors',
  label: 'text-xs font-medium text-muted-foreground block mb-1.5',
  note: 'ml-2 text-[10px] text-muted-foreground font-normal',
  bad: 'ml-2 text-[10px] text-destructive font-normal',
  main: 'text-xs font-semibold px-4 py-2 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground transition-colors disabled:opacity-50',
  plain: 'border border-border bg-secondary hover:bg-secondary/70 text-foreground text-xs font-semibold px-4 py-2 rounded-lg transition-colors',
  icon: 'shrink-0 text-xs px-3 py-2 rounded-lg border border-border bg-secondary hover:bg-secondary/70 text-foreground transition-colors disabled:opacity-40',
  ok: 'text-xs font-medium text-green-600',
  failed: 'text-xs font-medium text-destructive',
}
const LAYOUT: typeof CLASSIC = {
  input: 'x-in', label: 'x-label', note: 'x-note', bad: 'x-note is-bad',
  main: 'x-btn', plain: 'x-btn', icon: 'x-btn is-icon', ok: 'x-state', failed: 'x-state is-bad',
}

/** What it is on the left, what to set on the right */
function Row({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <section className="x-set">
      <div><h3>{title}</h3><p>{hint}</p></div>
      <div className="min-w-0">{children}</div>
    </section>
  )
}

/** One of a few, side by side */
function Choice<T extends string>({ options, value, pick, label }: { options: [T, string][]; value: T; pick: (v: T) => void; label: string }) {
  return (
    <div className="x-choice" role="group" aria-label={label}>
      {options.map(([v, name]) => <button key={v} aria-pressed={v === value} onClick={() => pick(v)}>{name}</button>)}
    </div>
  )
}

function Guide({ steps, classic }: { steps: [string, string][]; classic: boolean }) {
  const t = useT()
  if (!classic) return (
    <ol className="x-guide" aria-label={t('setupGuide')}>
      {steps.map(([label, desc], i) => <li key={i}><i className="x-num">{i + 1}</i><b className="x-num">{label}</b><span>{desc}</span></li>)}
    </ol>
  )
  return (
    <div className="rounded-lg border border-border bg-secondary/30 px-4 py-3 space-y-1.5">
      <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-widest">{t('setupGuide')}</p>
      {steps.map(([label, desc], i) => (
        <div key={i} className="flex items-start gap-2.5">
          <span className="shrink-0 w-4 h-4 rounded-full bg-primary/20 text-primary text-[9px] font-bold flex items-center justify-center mt-px">{i + 1}</span>
          <span className="text-xs text-muted-foreground">
            <span className="font-mono text-foreground/70 text-[10px] bg-secondary px-1 rounded mr-1">{label}</span>
            {desc}
          </span>
        </div>
      ))}
    </div>
  )
}

export default function Settings() {
  const t = useT()
  const classic = useLayoutStore(st => st.layout === 'classic')
  const c = classic ? CLASSIC : LAYOUT
  const { provider, setProvider } = useAiStore()
  const { units, setUnits } = useSessionStore()
  const [activeTab, setActiveTab] = useState<ProviderType>(provider.type)
  const [accent, setAccent] = useState(loadAccent)

  // Load persisted drafts so API keys survive app restarts and provider switches
  const [drafts, setDrafts] = useState<Record<ProviderType, ProviderConfig>>(() => {
    const defaults: Record<ProviderType, ProviderConfig> = {
      Ollama: { type: 'Ollama', base_url: 'http://localhost:11434', model: 'llama3' },
      OpenAI: { type: 'OpenAI', api_key: '', model: 'gpt-4o-mini' },
      Gemini: { type: 'Gemini', api_key: '', model: 'gemini-2.5-flash' },
    }
    try {
      const raw = localStorage.getItem('ai_provider_drafts')
      if (raw) return { ...defaults, ...JSON.parse(raw) }
    } catch {}
    return { ...defaults, [provider.type]: provider }
  })

  const draft = drafts[activeTab]
  const setDraft = (cfg: ProviderConfig | ((prev: ProviderConfig) => ProviderConfig)) =>
    setDrafts(d => {
      const next = { ...d, [activeTab]: typeof cfg === 'function' ? cfg(d[activeTab]) : cfg }
      localStorage.setItem('ai_provider_drafts', JSON.stringify(next))
      return next
    })
  const [saved, setSaved] = useState(false)
  const [ollamaModels, setOllamaModels] = useState<string[]>([])
  const [geminiModels, setGeminiModels] = useState<string[]>([])
  const [modelsStatus, setModelsStatus] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle')
  const [geminiModelsStatus, setGeminiModelsStatus] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle')
  const [loadStatus, setLoadStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const fetchRef = useRef(0)

  const ollamaUrl = draft.type === 'Ollama' ? (draft.base_url ?? 'http://localhost:11434') : 'http://localhost:11434'

  const fetchOllamaModels = async (baseUrl: string) => {
    const id = ++fetchRef.current
    setModelsStatus('loading')
    try {
      const names = await invoke<string[]>('list_ollama_models', { baseUrl })
      if (id !== fetchRef.current) return
      setOllamaModels(names)
      setModelsStatus(names.length ? 'ok' : 'error')
      if (names.length && !names.includes((draft as { model: string }).model)) {
        setDraft(d => ({ ...d, type: 'Ollama' as const, model: names[0] }))
      }
    } catch {
      if (id !== fetchRef.current) return
      setOllamaModels([])
      setModelsStatus('error')
    }
  }

  const fetchGeminiModels = async (apiKey: string) => {
    if (!apiKey.trim()) return
    setGeminiModelsStatus('loading')
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}&pageSize=50`
      )
      if (!res.ok) throw new Error()
      const data = await res.json()
      // Filter to models that support generateContent
      const names: string[] = (data.models ?? [])
        .filter((m: { supportedGenerationMethods?: string[] }) =>
          m.supportedGenerationMethods?.includes('generateContent')
        )
        .map((m: { name: string }) => m.name.replace('models/', ''))
        .sort()
      setGeminiModels(names)
      setGeminiModelsStatus(names.length ? 'ok' : 'error')
      if (names.length) {
        const cur = draft.type === 'Gemini' ? draft.model : ''
        if (!cur || !names.includes(cur)) {
          // Prefer flash models
          const preferred = names.find(n => n.includes('flash') && !n.includes('preview') && !n.includes('tts') && !n.includes('audio'))
          setDraft(d => ({ ...d, type: 'Gemini' as const, model: preferred ?? names[0] }))
        }
      }
    } catch {
      setGeminiModels([])
      setGeminiModelsStatus('error')
    }
  }

  useEffect(() => {
    if (activeTab !== 'Ollama') return
    setModelsStatus('idle')
  }, [activeTab])

  const handleSave = () => {
    setProvider(drafts[activeTab])
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
  }

  const handleLoadModel = async () => {
    setProvider(draft)
    if (draft.type !== 'Ollama') {
      setLoadStatus('ready')
      setTimeout(() => setLoadStatus('idle'), 3000)
      return
    }
    setLoadStatus('loading')
    try {
      await invoke('preload_ollama_model', { baseUrl: ollamaUrl, model: draft.model })
      setLoadStatus('ready')
      setTimeout(() => setLoadStatus('idle'), 4000)
    } catch {
      setLoadStatus('error')
      setTimeout(() => setLoadStatus('idle'), 4000)
    }
  }


  const pickTab = (tab: ProviderType) => {
    setActiveTab(tab)
    setModelsStatus('idle')
    setGeminiModelsStatus('idle')
  }
  const changeAccent = (hex: string) => { setAccent(hex); saveAccent(hex); applyAccent(hex) }

  const form = (
    <>
      {activeTab === 'Ollama' && (
        <>
          <Guide classic={classic} steps={[
              ['ollama.com', 'Download & install Ollama'],
              ['Terminal', 'ollama serve'],
              ['Terminal', 'ollama pull llama3'],
              ['↻', 'Click the refresh button to detect models'],
          ]} />

          <div>
            <label className={c.label}>{t('baseUrl')}</label>
            <div className="flex gap-2">
              <input type="text" className={c.input} placeholder="http://localhost:11434"
                value={draft.type === 'Ollama' ? (draft.base_url ?? '') : 'http://localhost:11434'}
                onChange={e => setDraft({ type: 'Ollama' as const, base_url: e.target.value, model: draft.model })} />
              <button
                onClick={() => fetchOllamaModels(ollamaUrl)}
                className={c.icon}
              >
                {modelsStatus === 'loading' ? '…' : '↻'}
              </button>
            </div>
          </div>
          <div>
            <label className={c.label}>
              {t('model')}
              {modelsStatus === 'ok' && <span className={c.note}>{ollamaModels.length} {t('available')}</span>}
              {modelsStatus === 'error' && <span className={c.note}>{t('ollamaNotReachable')}</span>}
            </label>
            {ollamaModels.length > 0 ? (
              <select
                className={c.input}
                value={draft.model}
                onChange={e => setDraft({ ...draft, type: 'Ollama' as const, model: e.target.value })}
              >
                {ollamaModels.map(m => <option key={m} value={m}>{m}</option>)}
              </select>
            ) : (
              <input type="text" className={c.input}
                placeholder={modelsStatus === 'loading' ? t('loadingModel') : 'llama3'}
                value={draft.model}
                onChange={e => setDraft({ ...draft, type: 'Ollama' as const, model: e.target.value })} />
            )}
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={handleLoadModel}
              disabled={loadStatus === 'loading'}
              className={c.main}
            >
              {loadStatus === 'loading' ? t('loadingModel') : t('loadModel')}
            </button>
            {loadStatus === 'ready' && <span className={c.ok}>{t('modelReady')}</span>}
            {loadStatus === 'error' && <span className={c.failed}>{t('failedToLoad')}</span>}
          </div>
        </>
      )}

      {activeTab === 'OpenAI' && (
        <>
          <Guide classic={classic} steps={[
              ['platform.openai.com/api-keys', 'Open in browser'],
              ['+ Create', 'Create a new API key'],
              ['API Key', 'Paste key in the field below'],
              [t('save'), 'Save & start chatting'],
          ]} />

          <div>
            <label className={c.label}>{t('apiKey')}</label>
            <input type="password" className={c.input} placeholder="sk-..."
              value={draft.type === 'OpenAI' ? (draft.api_key ?? '') : ''}
              onChange={e => setDraft({ type: 'OpenAI', api_key: e.target.value, model: draft.type === 'OpenAI' ? draft.model : 'gpt-4o-mini' })} />
          </div>
          <div>
            <label className={c.label}>{t('model')}</label>
            <input type="text" className={c.input} placeholder="gpt-4o-mini"
              value={draft.type === 'OpenAI' ? draft.model : ''}
              onChange={e => setDraft({ ...draft, type: 'OpenAI' as const, model: e.target.value })} />
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={handleLoadModel}
              disabled={loadStatus === 'loading'}
              className={c.main}
            >
              {t('loadModel')}
            </button>
            {loadStatus === 'ready' && activeTab === 'OpenAI' && <span className={c.ok}>{t('modelReady')}</span>}
          </div>
        </>
      )}

      {activeTab === 'Gemini' && (
        <>
          <Guide classic={classic} steps={[
              ['aistudio.google.com', 'Open in browser'],
              ['Get API key', 'Create a free API key'],
              ['API Key', 'Paste key below & click ↻'],
              [t('save'), 'Choose a model & save'],
          ]} />

          <div>
            <label className={c.label}>{t('apiKey')}</label>
            <div className="flex gap-2">
              <input type="password" className={c.input} placeholder="AIza..."
                value={draft.type === 'Gemini' ? (draft.api_key ?? '') : ''}
                onChange={e => setDraft({ type: 'Gemini', api_key: e.target.value, model: draft.type === 'Gemini' ? draft.model : 'gemini-2.5-flash' })} />
              <button
                onClick={() => fetchGeminiModels(draft.type === 'Gemini' ? (draft.api_key ?? '') : '')}
                disabled={geminiModelsStatus === 'loading' || !(draft.type === 'Gemini' && draft.api_key)}
                className={c.icon}
                title={t('loadModels')}
              >
                {geminiModelsStatus === 'loading' ? '…' : '↻'}
              </button>
            </div>
          </div>
          <div>
            <label className={c.label}>
              {t('model')}
              {geminiModelsStatus === 'ok' && <span className={c.note}>{geminiModels.length} {t('available')}</span>}
              {geminiModelsStatus === 'error' && <span className={c.bad}>{t('failedToLoad')}</span>}
            </label>
            {geminiModels.length > 0 ? (
              <select
                className={c.input}
                value={draft.type === 'Gemini' ? draft.model : ''}
                onChange={e => setDraft({ ...draft, type: 'Gemini' as const, model: e.target.value })}
              >
                {geminiModels.map(m => <option key={m} value={m}>{m}</option>)}
              </select>
            ) : (
              <input type="text" className={c.input} placeholder="gemini-2.5-flash"
                value={draft.type === 'Gemini' ? draft.model : ''}
                onChange={e => setDraft({ ...draft, type: 'Gemini' as const, model: e.target.value })} />
            )}
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={handleLoadModel}
              disabled={loadStatus === 'loading'}
              className={c.main}
            >
              {t('loadModel')}
            </button>
            {loadStatus === 'ready' && activeTab === 'Gemini' && <span className={c.ok}>{t('modelReady')}</span>}
          </div>
        </>
      )}
    </>
  )

  if (!classic) return (
    <>
      <Row title={t('units')} hint={units === 'imperial' ? t('unitsImperialHint') : t('unitsMetricHint')}>
        <Choice label={t('units')} value={units} pick={setUnits} options={[['metric', t('unitsMetric')], ['imperial', t('unitsImperial')]]} />
      </Row>
      <Row title={t('accentColor')} hint={t('accentColorHint')}>
        <AccentPicker value={accent} onChange={changeAccent} />
      </Row>
      <Row title={t('aiCoach')} hint={t('configureProvider')}>
        <div className="x-form">
          <Choice label={t('aiCoach')} value={activeTab} pick={pickTab} options={PROVIDERS.map(p => [p, p])} />
          {form}
        </div>
      </Row>
      <footer className="x-set-foot">
        <span className="truncate">{t('activeModel')}: <b>{provider.type} · {provider.model}</b></span>
        <button className="x-btn is-main" onClick={handleSave}>{saved ? t('saved') : t('save')}</button>
      </footer>
    </>
  )

  return (
    <div className="p-6 space-y-4">

      {/* Units — applies to every value on screen; telemetry stays SI underneath */}
      <div className={`${CARD} px-4 py-3 flex items-center justify-between gap-4`}>
        <div className="min-w-0">
          <p className="text-xs font-semibold text-foreground">{t('units')}</p>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            {units === 'imperial' ? t('unitsImperialHint') : t('unitsMetricHint')}
          </p>
        </div>
        <div className="flex shrink-0 rounded-lg border border-border overflow-hidden">
          {(['metric', 'imperial'] as const).map(sys => (
            <button
              key={sys}
              onClick={() => setUnits(sys)}
              className={`px-3 py-1.5 text-xs font-semibold transition-colors ${
                units === sys
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground hover:bg-secondary'
              }`}
            >
              {sys === 'metric' ? t('unitsMetric') : t('unitsImperial')}
            </button>
          ))}
        </div>
      </div>

      {/* Accent colour — writes straight through to the CSS variables, so the
          whole app changes under the dialog while it is being picked */}
      <div className={`${CARD} px-4 py-3`}>
        <p className="text-xs font-semibold text-foreground">{t('accentColor')}</p>
        <p className="text-[11px] text-muted-foreground mt-0.5 mb-3">{t('accentColorHint')}</p>
        <AccentPicker value={accent} onChange={changeAccent} />
      </div>

      <p className="text-xs text-muted-foreground">{t('configureProvider')}</p>

      <div className={`${CARD} overflow-hidden`}>
        {/* Provider tabs */}
        <div className="flex items-end gap-0.5 px-4 pt-3 border-b border-border">
          {PROVIDERS.map(tab => (
            <button
              key={tab}
              onClick={() => pickTab(tab)}
              className={`px-4 py-2 text-xs font-semibold border-b-2 -mb-px transition-colors ${
                activeTab === tab
                  ? 'border-primary text-primary'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>

        <div className="p-5 space-y-4">{form}</div>

        <div className="px-5 py-4 border-t border-border bg-secondary/20 flex items-center gap-3">
          <button
            onClick={handleSave}
            className={c.plain}
          >
            {t('save')}
          </button>
          {saved && <span className="text-xs text-emerald-600 font-medium">{t('saved')}</span>}
          <span className="ml-auto text-xs text-muted-foreground">
            {t('activeModel')}: {provider.type} · {provider.model}
          </span>
        </div>
      </div>
    </div>
  )
}

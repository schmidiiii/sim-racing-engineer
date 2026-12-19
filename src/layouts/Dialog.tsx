import type { ReactNode } from 'react'
import { useLayoutStore } from '@/store/layout'
import { Icon } from '@/layouts/parts'

/** A dialog over the app: the classic card, or a panel in the look of the
 *  layout it opens over — see .x-dialog. */
export default function Dialog({ title, wide, close, children }: { title: string; wide?: boolean; close: () => void; children: ReactNode }) {
  const classic = useLayoutStore(s => s.layout === 'classic')
  if (!classic) return (
    <div className="x-dialog" onClick={e => { if (e.target === e.currentTarget) close() }}>
      <div role="dialog" aria-modal="true" aria-label={title} data-wide={wide || undefined}>
        <header>
          <h2>{title}</h2>
          <button onClick={close} aria-label="Close"><Icon name="close" size={16} width={2} /></button>
        </header>
        <div className="x-dialog-body">{children}</div>
      </div>
    </div>
  )
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      onClick={e => { if (e.target === e.currentTarget) close() }}
    >
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" />
      <div className={`relative z-10 bg-card border border-border rounded-2xl shadow-2xl w-full mx-4 ${wide ? 'max-w-lg max-h-[90vh] overflow-y-auto' : 'max-w-md'}`}>
        <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b border-border">
          <h2 className="text-sm font-semibold text-foreground">{title}</h2>
          <button
            onClick={close}
            className="text-muted-foreground hover:text-foreground text-lg leading-none transition-colors"
            aria-label="Close"
          >
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}

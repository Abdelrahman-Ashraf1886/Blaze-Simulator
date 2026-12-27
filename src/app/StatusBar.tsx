import type { ReactNode } from 'react'
import { Maximize, MessageCircle, Minimize, Minus, X } from 'lucide-react'
import { EngineState } from '@/components/engine-state'
import { useFullScreen } from '@/lib/use-full-screen'
import { getApi } from '@/services/api'
import { useSystem } from '@/stores/system'

/** Window-wide status line: engine health on the left, build facts on the right. */
export function StatusBar({ assistant, onAssistant }: { assistant: boolean; onAssistant: () => void }) {
  const engine = useSystem((s) => s.engine)
  const status = useSystem((s) => s.status)
  const { fullScreen, toggle } = useFullScreen()

  return (
    <footer
      data-testid="status-bar"
      className="flex h-6 shrink-0 items-center gap-4 overflow-hidden whitespace-nowrap border-t border-line bg-chrome px-3 text-caption text-fg-muted"
    >
      {engine ? <EngineState state={engine.state} prefix="Engine" /> : <span>Engine…</span>}
      {engine?.state === 'connected' && engine.latencyMs !== null && (
        <span className="num text-caption" title="Round trip of the last health ping">
          {engine.latencyMs.toFixed(2)} ms
        </span>
      )}
      {engine && engine.state !== 'connected' && engine.lastError && (
        <span className="min-w-0 truncate text-fg-subtle" title={engine.lastError}>
          {engine.lastError}
        </span>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-4">
        <button type="button" data-testid="assistant-toggle" aria-pressed={assistant} onClick={onAssistant} className="flex h-6 items-center gap-1.5 px-1 text-fg hover:text-accent">
          <MessageCircle className="size-3.5" aria-hidden />Assistant
        </button>
        {status && <span className="num text-caption">Schema v{status.database.schemaVersion}</span>}
        {status && <span className="num text-caption">v{status.app.version}</span>}
        {/* Full screen has no title bar, so its buttons are here. */}
        <span role="group" aria-label="Window" className="-mr-2 flex items-center">
          {fullScreen && <WindowButton label="Minimize" onClick={() => void getApi().window.command('minimize')}><Minus /></WindowButton>}
          <WindowButton label={fullScreen ? 'Exit full screen (F11)' : 'Full screen (F11)'} onClick={toggle}>{fullScreen ? <Minimize /> : <Maximize />}</WindowButton>
          {fullScreen && <WindowButton label="Close Blaze UAV" onClick={() => void getApi().window.command('close')}><X /></WindowButton>}
        </span>
      </span>
    </footer>
  )
}

function WindowButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return <button type="button" aria-label={label} title={label} onClick={onClick}
    className="grid h-6 w-8 place-items-center text-fg-muted hover:bg-hover hover:text-fg [&>svg]:size-3.5">{children}</button>
}

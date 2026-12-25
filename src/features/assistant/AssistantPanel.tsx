import { Send, Square, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import type { Card } from '@/assistant/answer'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { useWorkshopView } from '@/features/workshop/view-store'
import { readWorkshopTarget, workshopTargetPath } from '@/features/flight/field-links'
import { cn } from '@/lib/utils'
import { useProjects } from '@/stores/projects'
import { BUILT_IN, useChat } from './store'

const START = ['What is wrong with my drone?', 'How can I improve it?', 'How long will it fly?', 'Is it ready to fly?']
const TONE: Record<Card['tone'], string> = { error: 'border-l-fault', warning: 'border-l-warn', 'cannot-check': 'border-l-line-strong', info: 'border-l-line-strong' }
const TONE_LABEL: Partial<Record<Card['tone'], [string, string]>> = { error: ['Error', 'text-fault'], warning: ['Warning', 'text-warn'], 'cannot-check': ['Missing data', 'text-fg-muted'] }

function CardView({ card, projectId, onFollow }: { card: Card; projectId?: string; onFollow: (path: string) => void }) {
  const { link } = card
  const path = !link ? null
    : link.page === 'components' ? `/components${link.componentId ? `?id=${encodeURIComponent(link.componentId)}` : ''}`
      : !projectId ? null
        : link.page === 'workshop' && link.partId ? workshopTargetPath(projectId, { kind: 'part', id: link.partId })
          : `/${link.page}/${projectId}`
  const label = TONE_LABEL[card.tone]
  return (
    <div className={cn('border-l-2 pl-2.5', TONE[card.tone])} data-testid="assistant-card">
      <p className="break-words font-medium text-fg">{label && <span className={cn('mr-1.5', label[1])}>{label[0]}</span>}{card.title}</p>
      <dl className="mt-1 space-y-0.5 text-label">
        {card.lines.map((l, i) => (
          <div key={i} className="break-words">
            {l.label && <dt className="mr-1 inline text-fg-subtle">{l.label}:</dt>}
            <dd className="inline text-fg-muted">{l.text}</dd>
          </div>
        ))}
      </dl>
      {link && path && <button type="button" className="mt-1 text-label underline hover:text-fg" onClick={() => onFollow(path)}>{link.label}</button>}
    </div>
  )
}

/** Chat about the open project, docked beside the page so the drone stays in view. */
export default function AssistantPanel({ onClose }: { onClose: () => void }) {
  const { messages, busy, model, localModels, setModel, findModels, ask, stop, clear } = useChat()
  const project = useProjects((s) => s.projects.find((p) => p.id === s.currentId))
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const follow = (path: string) => {
    const [page, search] = path.split('?')
    const target = page === pathname ? readWorkshopTarget(search ?? '') : null
    // The workshop reads its link only when it opens.
    if (target?.kind === 'part') useWorkshopView.getState().selectPart(target.id)
    else void navigate(path)
  }
  const [text, setText] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => {
    input.current?.focus()
    void findModels()
  }, [findModels])
  useEffect(() => {
    // The start of the newest answer, not its end: long answers are read from the top.
    end.current?.previousElementSibling?.scrollIntoView({ block: messages.at(-1)?.from === 'assistant' ? 'start' : 'end' })
  }, [messages, busy])

  const send = (question = text) => {
    if (busy || !question.trim()) return
    if (question === text) setText('')
    void ask(question)
  }
  const last = messages.at(-1)
  const chips = messages.length ? (last?.from === 'assistant' ? last.chips : undefined) : START

  return (
    <aside aria-label="Assistant" data-testid="assistant" className="flex w-88 shrink-0 flex-col border-l border-line bg-chrome text-body max-[1100px]:absolute max-[1100px]:inset-y-0 max-[1100px]:right-0 max-[1100px]:z-30 max-[1100px]:shadow-lg"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
      <header className="flex items-center gap-1 border-b border-line px-3 py-2">
        <div className="min-w-0 flex-1">
          <h2 className="font-medium">Assistant</h2>
          <p className="truncate text-label text-fg-subtle">{project ? project.name : 'No project open'}</p>
        </div>
        <Button size="icon" variant="ghost" aria-label="Clear chat" title="Clear chat" disabled={!messages.length} onClick={clear}><Trash2 /></Button>
        <Button size="icon" variant="ghost" aria-label="Close assistant" title="Close" onClick={onClose}><X /></Button>
      </header>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-3" role="log" aria-live="polite" aria-busy={busy} data-testid="assistant-log">
        {!messages.length && <p className="text-fg-muted">Ask what is wrong with your drone, why, and how to make it better. Answers use the app's own checks. Nothing in your project is changed.</p>}
        {messages.map((m) => m.from === 'user'
          ? <p key={m.id} className="ml-8 whitespace-pre-wrap break-words rounded-[var(--radius-sm)] bg-hover px-2.5 py-1.5" data-testid="assistant-question">{m.text}</p>
          : (
            <div key={m.id} className="space-y-3" data-testid="assistant-answer">
              <p className={cn('whitespace-pre-wrap break-words leading-relaxed', m.error && 'text-warn')}>{m.text}</p>
              {m.cards?.map((c, i) => <CardView key={i} card={c} projectId={m.projectId} onFollow={follow} />)}
              {m.model && <p className="text-caption text-fg-subtle">Written by {m.model} on this PC. It can make mistakes, so check important numbers with the built-in assistant.</p>}
            </div>
          ))}
        {busy && <p className="text-fg-subtle">{model === BUILT_IN ? 'Checking your build…' : `${model} is thinking…`}</p>}
        <div ref={end} />
      </div>
      <footer className="space-y-2 border-t border-line px-3 py-2">
        {!busy && chips && chips.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {chips.map((c) => <button key={c} type="button" className="rounded-full border border-line-strong px-2.5 py-1 text-left text-label text-fg-muted hover:bg-hover hover:text-fg" onClick={() => send(c)}>{c}</button>)}
          </div>
        )}
        <form className="flex items-end gap-1.5" onSubmit={(e) => { e.preventDefault(); send() }}>
          <textarea ref={input} value={text} rows={2} maxLength={1000} aria-label="Ask about your drone" placeholder="Ask about your drone" data-testid="assistant-input"
            className="min-w-0 flex-1 resize-none rounded-[var(--radius-sm)] border border-field-line bg-chrome px-2.5 py-1.5 text-body text-fg placeholder:text-fg-subtle hover:border-fg-subtle focus:border-accent focus:outline-none"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() } }} />
          {busy ? <Button type="button" size="icon" aria-label="Stop" title="Stop" onClick={stop}><Square /></Button>
            : <Button type="submit" size="icon" variant="primary" aria-label="Send" title="Send" disabled={!text.trim()}><Send /></Button>}
        </form>
        <label className="flex items-center gap-2 text-label text-fg-subtle">
          Answers from
          <Select className="flex-1" value={model} disabled={busy} data-testid="assistant-model" onFocus={() => void findModels()} onChange={(e) => setModel(e.target.value)}>
            <option value={BUILT_IN}>Built-in assistant (offline)</option>
            {localModels.map((m) => <option key={m} value={m}>{m} (Ollama, this PC)</option>)}
          </Select>
        </label>
      </footer>
    </aside>
  )
}

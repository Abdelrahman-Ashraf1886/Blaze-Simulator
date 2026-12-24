import { useEffect, useState } from 'react'
import type { AssistantMcp } from '../../../electron/ipc/contract'
import { Section } from '@/components/section'
import { Button } from '@/components/ui/button'
import { getApi } from '@/services/api'

/** How to use the assistant's tools from another AI app. */
export function AssistantSection() {
  const [mcp, setMcp] = useState<AssistantMcp | null>(null)
  const [note, setNote] = useState('')
  useEffect(() => {
    let live = true
    void getApi().assistant.mcp().then((r) => { if (live && r.ok) setMcp(r.data) })
    return () => { live = false }
  }, [])
  const config = mcp && JSON.stringify({ mcpServers: { 'blaze-uav': mcp } }, null, 2)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(config!)
      setNote('Copied.')
    } catch {
      setNote('Could not copy. Select the text instead.')
    }
  }
  return (
    <Section title="Assistant" className="max-w-prose space-y-2 text-body">
      <p>Open the assistant from the bottom bar. It is free and works offline. To chat with an AI model on this PC, install Ollama and download a model. It then appears in the assistant's list.</p>
      <p>Other AI apps, such as Claude Desktop, can read your projects through the MCP server. It cannot change them. It needs Node.js 22.13 or newer. Add this to the AI app's MCP settings:</p>
      {config && <pre className="overflow-x-auto rounded-[var(--radius-sm)] border border-line bg-chrome p-2 text-label" data-testid="mcp-config" tabIndex={0}>{config}</pre>}
      <div className="flex items-center gap-3">
        <Button size="sm" disabled={!config} onClick={() => void copy()}>Copy</Button>
        <span role="status" className="text-fg-muted">{note}</span>
      </div>
      <p className="text-fg-muted">That AI app may send what it reads to its own online service.</p>
    </Section>
  )
}

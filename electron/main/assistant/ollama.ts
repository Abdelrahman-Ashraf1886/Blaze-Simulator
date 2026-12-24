/**
 * Optional local AI model for the assistant, run by Ollama on this computer. Only its loopback address is
 * ever contacted, and models that Ollama itself would run in the cloud are left out, so nothing leaves the PC.
 */
import type { AssistantChatInput, AssistantChatReply, AssistantModels } from '../../ipc/contract'
import { assistantChatReplySchema, ollamaTagsSchema } from '../../ipc/schemas'

const BASE = 'http://127.0.0.1:11434'
const MAX_REPLY = 2_000_000
/** The first answer can wait for the model to load. */
const CHAT_MS = 300_000

export class OllamaError extends Error {}

export class Ollama {
  private running: AbortController | null = null

  constructor(private readonly fetchUrl: typeof fetch = fetch) {}

  private async json(path: string, init: RequestInit): Promise<{ ok: boolean; body: unknown }> {
    const res = await this.fetchUrl(`${BASE}${path}`, { ...init, redirect: 'error' })
    const text = await res.text()
    if (text.length > MAX_REPLY) throw new OllamaError('The model\'s answer is too long.')
    try {
      return { ok: res.ok, body: JSON.parse(text) }
    } catch {
      throw new OllamaError('Port 11434 answered, but not as Ollama.')
    }
  }

  /** `running: false` when Ollama is not installed or not started. That is not an error. */
  async models(): Promise<AssistantModels> {
    try {
      const { body } = await this.json('/api/tags', { signal: AbortSignal.timeout(3000) })
      const list = ollamaTagsSchema.parse(body).models
      return { running: true, models: list.filter((m) => !m.remote_host && !m.remote_model && !/[-:]cloud$/.test(m.name)).map((m) => m.name).slice(0, 50) }
    } catch {
      return { running: false, models: [] }
    }
  }

  /** One turn. A new question stops the previous one. */
  async chat(input: AssistantChatInput): Promise<AssistantChatReply> {
    if (!(await this.models()).models.includes(input.model)) throw new OllamaError(`"${input.model}" is not a local model in Ollama. Start Ollama, or choose another model.`)
    this.running?.abort()
    const mine = (this.running = new AbortController())
    const send = (tools: boolean) => this.json('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.any([mine.signal, AbortSignal.timeout(CHAT_MS)]),
      body: JSON.stringify({
        model: input.model, stream: false, options: { temperature: 0.2, num_ctx: 8192 },
        messages: input.messages.map(({ toolCalls, toolName, ...m }) => ({ ...m, ...(toolName && { tool_name: toolName }), ...(toolCalls && { tool_calls: toolCalls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })) }) })),
        ...(tools && input.tools.length > 0 && { tools: input.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } })) }),
      }),
    })
    try {
      let reply = await send(true)
      const error = (r: typeof reply) => (r.ok ? null : String((r.body as { error?: unknown } | null)?.error ?? 'unknown error').slice(0, 300))
      // Small models often cannot call tools. The build report is in the prompt, so they can still answer.
      if (error(reply)?.includes('does not support tools')) reply = await send(false)
      const failed = error(reply)
      if (failed) throw new OllamaError(`Ollama could not answer: ${failed}`)
      const parsed = assistantChatReplySchema.safeParse(reply.body)
      if (!parsed.success) throw new OllamaError('Ollama sent an answer this app cannot read. Update Ollama.')
      const { content, tool_calls: calls } = parsed.data.message
      return {
        // Some models write their private reasoning into the answer.
        content: content.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, '').trim(),
        toolCalls: (calls ?? []).slice(0, 4).map((c) => ({ name: c.function.name, arguments: c.function.arguments })),
      }
    } catch (e) {
      if (mine.signal.aborted) throw new OllamaError('Stopped.')
      if (e instanceof OllamaError) throw e
      throw new OllamaError((e as Error).name === 'TimeoutError' ? 'The model took more than 5 minutes. Try a smaller one.' : 'Ollama stopped answering. Check that it is still running.')
    } finally {
      if (this.running === mine) this.running = null
    }
  }

  cancel(): void {
    this.running?.abort()
  }
}

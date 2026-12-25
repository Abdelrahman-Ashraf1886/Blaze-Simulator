import { describe, expect, it, vi } from 'vitest'
import { Ollama } from '../../electron/main/assistant/ollama'
import { askLocalModel, systemPrompt } from '../../src/assistant/local-model'
import type { AssistantChatInput, AssistantChatReply } from '../../electron/ipc/contract'
import type { BuildContext } from '../../src/assistant/build-report'

const tags = { models: [{ name: 'qwen3:4b' }, { name: 'big:cloud' }, { name: 'far', remote_host: 'https://ollama.com' }] }
const input: AssistantChatInput = { model: 'qwen3:4b', messages: [{ role: 'user', content: 'hi' }], tools: [{ name: 'check_build', description: 'd', inputSchema: { type: 'object' } }] }
function fake(chat: (body: { tools?: unknown }) => { status?: number; body: unknown }) {
  const calls: { url: string; body: { tools?: unknown } }[] = []
  const fetchUrl = vi.fn(async (url: unknown, init?: RequestInit) => {
    if (String(url).endsWith('/api/tags')) return new Response(JSON.stringify(tags))
    const body = JSON.parse(String(init!.body)) as { tools?: unknown }
    calls.push({ url: String(url), body })
    if (init!.signal!.aborted) throw new Error('aborted')
    const r = chat(body)
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 })
  })
  return { ollama: new Ollama(fetchUrl as unknown as typeof fetch), calls, fetchUrl }
}

describe('Ollama client', () => {
  it('lists only models that run on this computer', async () => {
    expect(await fake(() => ({ body: {} })).ollama.models()).toEqual({ running: true, models: ['qwen3:4b'] })
  })

  it('says it is not running instead of failing', async () => {
    expect(await new Ollama(() => Promise.reject(new Error('ECONNREFUSED'))).models()).toEqual({ running: false, models: [] })
  })

  it('only contacts the loopback address and refuses cloud models', async () => {
    const f = fake(() => ({ body: { message: { content: 'ok' } } }))
    await f.ollama.chat(input)
    for (const [url] of f.fetchUrl.mock.calls) expect(String(url)).toMatch(/^http:\/\/127\.0\.0\.1:11434\//)
    await expect(f.ollama.chat({ ...input, model: 'big:cloud' })).rejects.toThrow(/not a local model/)
  })

  it('reads tool calls and hides private reasoning', async () => {
    const f = fake(() => ({ body: { message: { content: '<think>secret</think>Hello', tool_calls: [{ function: { name: 'check_build', arguments: {} } }] } } }))
    expect(await f.ollama.chat(input)).toEqual({ content: 'Hello', toolCalls: [{ name: 'check_build', arguments: {} }] })
  })

  it('asks again without tools when the model has none', async () => {
    const f = fake((b) => (b.tools ? { status: 400, body: { error: 'x does not support tools' } } : { body: { message: { content: 'plain' } } }))
    expect((await f.ollama.chat(input)).content).toBe('plain')
    expect(f.calls).toHaveLength(2)
  })

  it('reports other failures in words', async () => {
    await expect(fake(() => ({ status: 500, body: { error: 'out of memory' } })).ollama.chat(input)).rejects.toThrow('Ollama could not answer: out of memory')
    await expect(fake(() => ({ body: { nope: 1 } })).ollama.chat(input)).rejects.toThrow(/cannot read/)
  })
})

describe('local model turn', () => {
  it('stops calling tools after a few rounds and shows a tool error to the model', async () => {
    const seen: AssistantChatInput[] = []
    const ctx = { projectId: 'p', projectName: 'P', frameType: 'quad-x', components: {}, assets: {}, doc: { frame: { motorDiagonal: 0.45, armWidth: 0.02, armThickness: 0.004, plateSize: 0.12, plateThickness: 0.002 }, motors: {}, parts: [] } } as unknown as BuildContext
    const r = await askLocalModel(ctx, 'm', [{ role: 'user', content: 'q' }], async (i): Promise<AssistantChatReply> => {
      seen.push(structuredClone(i))
      return i.tools.length ? { content: '', toolCalls: [{ name: 'delete_everything', arguments: {} }] } : { content: 'done', toolCalls: [] }
    })
    expect(r).toEqual({ text: 'done', used: [] })
    expect(seen).toHaveLength(5)
    expect(seen[1]!.messages.at(-1)).toMatchObject({ role: 'tool', content: expect.stringContaining('Unknown tool') })
  })

  it('tells the model its limits', () => {
    expect(systemPrompt(null)).toMatch(/Only answer about drones/)
    expect(systemPrompt('{"a":1}')).toMatch(/\{"a":1\}/)
  })
})

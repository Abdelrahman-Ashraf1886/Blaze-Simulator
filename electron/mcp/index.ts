/**
 * Blaze UAV MCP server. An AI app (Claude Desktop, Claude Code, Cursor, …) starts it and talks to it over
 * standard input and output, one JSON message per line. It opens no network port and never writes a file.
 */
import { createInterface } from 'node:readline'
import { dataFolder, openProjects } from './data'
import { createServer } from './protocol'

const handle = createServer(() => openProjects(dataFolder(process.argv.slice(2))))
const send = (answer: unknown) => process.stdout.write(`${JSON.stringify(answer)}\n`)

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return
  let message: unknown
  try {
    message = JSON.parse(line)
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Not valid JSON' } })
    return
  }
  void handle(message).then((answer) => answer && send(answer))
})
process.stdout.on('error', () => process.exit(0))

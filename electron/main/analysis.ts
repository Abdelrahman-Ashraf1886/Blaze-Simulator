/**
 * The Analysis pages' main-process side: saving the Engineering Analysis CSV and the ML model's
 * design file, running the aerodynamics analyser (scripts/aero-analyser/blaze_aero.py) on the design
 * file, writing the analyser's own inputs (design.json, airframe.stl, spec.json), and printing an
 * Analysis report as a PDF.
 *
 * The analyser is Python (numpy, scipy, trimesh, manifold3d). It is found, in order, at
 * BLAZE_AERO_PYTHON, the analyser folder's own .venv (`npm run aero:setup`), then python3 / py -3.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import { z } from 'zod'
import type { AeroRunResult, IpcResult } from '../ipc/contract'
import { safeFileName, writeConfirmedFile } from './screenshot'

const MAX_CSV_BYTES = 20 * 1024 * 1024
const RUN_TIMEOUT_MS = 180_000

export const exportCsvSchema = z.strictObject({ csv: z.string().min(1).max(MAX_CSV_BYTES), name: z.string().min(1).max(200) })
export const exportDesignSchema = z.strictObject({ json: z.string().min(2).max(MAX_CSV_BYTES), name: z.string().min(1).max(200) })
export const runAeroSchema = z.strictObject({
  design: z.string().min(2).max(MAX_CSV_BYTES),
  speedMs: z.number().min(1).max(60).optional(),
  formulas: z.boolean().optional(),
  airDensity: z.number().min(0.5).max(1.6).optional(),
})
/** `summary`: the Export report summary (a dialog over any page), so the open page need not be a report. */
export const printPdfSchema = z.strictObject({ name: z.string().min(1).max(200), title: z.string().max(200), summary: z.boolean().optional() })
export const exportInputsSchema = z.strictObject({ design: z.string().min(2).max(MAX_CSV_BYTES) })

const invalid = (error: z.ZodError): IpcResult<never> => ({ ok: false, error: { code: 'VALIDATION', message: error.issues[0]?.message ?? 'Invalid input.' } })
const failed = (message: string): IpcResult<never> => ({ ok: false, error: { code: 'INTERNAL', message } })

export function analyserFolder(isPackaged: boolean, resourcesPath: string, appPath: string) {
  return isPackaged ? join(resourcesPath, 'aero-analyser') : join(appPath, 'scripts', 'aero-analyser')
}

function pythonCandidates(folder: string): [string, ...string[]][] {
  const own = process.platform === 'win32' ? join(folder, '.venv', 'Scripts', 'python.exe') : join(folder, '.venv', 'bin', 'python')
  const list: [string, ...string[]][] = []
  if (process.env.BLAZE_AERO_PYTHON) list.push([process.env.BLAZE_AERO_PYTHON])
  if (existsSync(own)) list.push([own])
  if (process.platform === 'win32') list.push(['py', '-3'], ['python'])
  else list.push(['python3'], ['python'])
  return list
}

interface Spawned { code: number | null; stdout: string; stderr: string; missing?: boolean; timedOut?: boolean }

function run(command: string, args: string[], cwd: string, timeoutMs: number): Promise<Spawned> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, windowsHide: true, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill() }, timeoutMs)
    child.stdout.on('data', (b: Buffer) => { stdout += b.toString('utf8') })
    child.stderr.on('data', (b: Buffer) => { stderr += b.toString('utf8') })
    child.on('error', (e: NodeJS.ErrnoException) => { clearTimeout(timer); resolve({ code: null, stdout, stderr: e.message, missing: e.code === 'ENOENT' }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }) })
  })
}

/** Runs blaze_aero.py on a design file in a private temporary folder. */
async function analyse(folder: string, design: string, extra: string[], timeoutMs = RUN_TIMEOUT_MS): Promise<IpcResult<AeroRunResult>> {
  const script = join(folder, 'blaze_aero.py')
  if (!existsSync(script)) return failed(`The aerodynamics analyser is not installed (${script} is missing).`)
  const dir = await mkdtemp(join(tmpdir(), 'blaze-aero-'))
  try {
    const input = join(dir, 'design.json')
    await writeFile(input, design, 'utf8')
    let lastError = 'Python 3 was not found. Install Python 3.10 or newer, then run `npm run aero:setup`.'
    for (const [command, ...pre] of pythonCandidates(folder)) {
      const out = await run(command, [...pre, '-B', script, input, ...extra], folder, timeoutMs)
      if (out.missing) continue
      // A run that hung or crashed is this Python's answer: another Python would only hide it.
      if (out.timedOut) return failed(`The analyser took longer than ${Math.round(timeoutMs / 1000)} s and was stopped (${command}).`)
      const text = out.stdout.trim()
      if (text.startsWith('{')) {
        let parsed: { ok: boolean; error?: string } & Partial<AeroRunResult>
        try {
          parsed = JSON.parse(text) as typeof parsed
        } catch {
          return failed(`The analyser's answer was cut off or is not valid JSON (${command}, exit ${out.code}).`)
        }
        if (!parsed.ok) {
          // blaze_aero.py reports its own failed imports as JSON: say how to install them.
          const lib = /No module named '([^']+)'/.exec(parsed.error ?? '')?.[1]
          const message = lib ? `The analyser's Python libraries are missing (${lib}). Run \`npm run aero:setup\` in the project folder.` : parsed.error ?? 'The analyser failed.'
          return { ok: false, error: { code: 'VALIDATION', message } }
        }
        return { ok: true, data: { report: parsed.report!, accuracy: parsed.accuracy!, ...(parsed.parts ? { parts: parsed.parts } : {}), markdown: parsed.markdown ?? '', model: parsed.model ?? { trained: false }, spec: parsed.spec ?? {} } }
      }
      const module = /No module named '([^']+)'/.exec(out.stderr)?.[1]
      const answer = `The analyser did not answer (${command}, exit ${out.code}): ${out.stderr.trim().split('\n').slice(-1)[0] ?? ''}`
      // Only a Python without the libraries is worth passing over for the next one.
      if (!module) return failed(answer)
      lastError = `The analyser's Python libraries are missing (${module}). Run \`npm run aero:setup\` in the project folder.`
    }
    return failed(lastError)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export interface AnalysisDeps {
  folder: string
  pickFile(title: string, defaultName: string, filter: { name: string; extensions: string[] }): Promise<string | undefined>
  pickFolder(title: string): Promise<string | undefined>
  /** How long one analyser run may take; default 180 s. */
  timeoutMs?: number
}

export function createAnalysisHandlers(deps: AnalysisDeps) {
  return {
    async exportCsv(payload: unknown): Promise<IpcResult<{ path: string } | null>> {
      const p = exportCsvSchema.safeParse(payload)
      if (!p.success) return invalid(p.error)
      const target = await deps.pickFile('Export engineering analysis', `${safeFileName(p.data.name) || 'analysis'}.csv`, { name: 'CSV', extensions: ['csv'] })
      if (!target) return { ok: true, data: null }
      try {
        // A byte-order mark lets spreadsheet apps read the UTF-8 (°, ², ·) correctly.
        return { ok: true, data: { path: await writeConfirmedFile(target, '.csv', (path) => writeFile(path, '﻿' + p.data.csv, 'utf8')) } }
      } catch (e) {
        return failed(`Could not write the CSV: ${(e as Error).message}`)
      }
    },
    async exportDesign(payload: unknown): Promise<IpcResult<{ path: string } | null>> {
      const p = exportDesignSchema.safeParse(payload)
      if (!p.success) return invalid(p.error)
      try {
        const design = JSON.parse(p.data.json) as { format?: unknown }
        if (design.format !== 'drone-aero-design') return { ok: false, error: { code: 'VALIDATION', message: 'This is not a drone-aero-design file.' } }
      } catch {
        return { ok: false, error: { code: 'VALIDATION', message: 'The design file is not valid JSON.' } }
      }
      const target = await deps.pickFile('Export for ML model', `${safeFileName(p.data.name) || 'design'}.json`, { name: 'Design file (JSON)', extensions: ['json'] })
      if (!target) return { ok: true, data: null }
      try {
        return { ok: true, data: { path: await writeConfirmedFile(target, '.json', (path) => writeFile(path, p.data.json, 'utf8')) } }
      } catch (e) {
        return failed(`Could not write the design file: ${(e as Error).message}`)
      }
    },
    async runAero(payload: unknown): Promise<IpcResult<AeroRunResult>> {
      const p = runAeroSchema.safeParse(payload)
      if (!p.success) return invalid(p.error)
      const extra = [...(p.data.speedMs ? ['--speed', String(p.data.speedMs)] : []), ...(p.data.airDensity ? ['--rho', String(p.data.airDensity)] : []), ...(p.data.formulas ? ['--formulas'] : [])]
      try {
        return await analyse(deps.folder, p.data.design, extra, deps.timeoutMs)
      } catch (e) {
        return failed(`The analyser failed: ${(e as Error).message}`)
      }
    },
    async exportInputs(payload: unknown): Promise<IpcResult<{ path: string } | null>> {
      const p = exportInputsSchema.safeParse(payload)
      if (!p.success) return invalid(p.error)
      const folder = await deps.pickFolder('Choose a folder for design.json, airframe.stl and spec.json')
      if (!folder) return { ok: true, data: null }
      const result = await analyse(deps.folder, p.data.design, ['--formulas', '--export-dir', folder], deps.timeoutMs)
      return result.ok ? { ok: true, data: { path: folder } } : result
    },
  }
}

const escapes: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
const footer = (title: string) =>
  '<div style="width: 100%; margin: 0 12mm; font: 8px sans-serif; color: #333; display: flex; justify-content: space-between">' +
  '<span>' + title.replace(/[&<>"]/g, (c) => escapes[c]!) + '</span>' +
  '<span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>'

/** True for the Analysis view of Engineering Analysis (#/analysis/<id>?view=reports...), or the old #/reports/ route. */
export function isReportUrl(url: string): boolean {
  const hash = new URL(url).hash
  if (/^#\/reports\//.test(hash + '/')) return true
  const m = /^#\/analysis\/[^/?]+\?(.*)$/.exec(hash)
  return m !== null && new URLSearchParams(m[1]).get('view') === 'reports'
}

/** Prints the open Analysis report (Engineering Analysis › Analysis) to a PDF the user picks. */
export async function printAnalysisPdf(
  contents: Pick<WebContents, 'getURL' | 'printToPDF'>,
  payload: unknown,
  pick: (name: string) => Promise<string | undefined>,
): Promise<IpcResult<{ path: string } | null>> {
  const p = printPdfSchema.safeParse(payload)
  if (!p.success) return invalid(p.error)
  const url = contents.getURL()
  if (!p.data.summary && !isReportUrl(url)) return { ok: false, error: { code: 'VALIDATION', message: 'Open an Analysis report to save a PDF.' } }
  const target = await pick(`${safeFileName(p.data.name) || 'analysis report'}.pdf`)
  if (!target) return { ok: true, data: null }
  if (contents.getURL() !== url) return { ok: false, error: { code: 'CONFLICT', message: 'The report changed before printing.' } }
  try {
    const bytes = await contents.printToPDF({
      pageSize: 'A4', preferCSSPageSize: true,
      displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: footer(p.data.title || 'Blaze UAV analysis'),
    })
    return { ok: true, data: { path: await writeConfirmedFile(target, '.pdf', (path) => writeFile(path, bytes)) } }
  } catch (e) {
    return failed(`Could not save the PDF: ${(e as Error).message}`)
  }
}

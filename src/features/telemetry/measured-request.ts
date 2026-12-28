import { useEffect, useEffectEvent, useState } from 'react'
import type { IpcResult } from '../../../electron/ipc/contract'

export async function data<T>(promise: Promise<IpcResult<T>>): Promise<T> {
  const result = await promise
  if (!result.ok) throw new Error(result.error.message)
  return result.data
}

export const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))
  .replace(/SHA-256 mismatch[^.]*/gi, 'integrity check failed')
  .replace(/canonical aircraft configuration/gi, 'aircraft version')

type Result<T> = { key: string; data: T; error?: never } | { key: string; data?: never; error: string }

export function useMeasuredRequest<T>(key: string, load: () => Promise<T>) {
  const [result, setResult] = useState<Result<T>>()
  const request = useEffectEvent(load)
  useEffect(() => {
    let active = true
    void request().then(
      (value) => { if (active) setResult({ key, data: value }) },
      (error) => { if (active) setResult({ key, error: errorMessage(error) }) },
    )
    return () => { active = false }
  }, [key])
  return result?.key === key ? result : undefined
}

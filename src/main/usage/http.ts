import { readJsonBody } from '../httpJson'

/** Bound every provider response, including error bodies; never expose raw response text. */
export async function requestJson(url: string, options: RequestInit): Promise<any> {
  const response = await fetch(url, { ...options, redirect: 'error' })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(response.status === 401 || response.status === 403 ? 'auth' : response.status === 429 ? 'rate' : 'network')
  }
  return readJsonBody(response)
}

let token = ''
try {
  token = sessionStorage.getItem('fczhk-session') || ''
} catch {
  // Some embedded browsers disable storage; keep the session in memory instead.
}
let generation = 0
export const sessionVersion = () => generation
export const privateDraftPrefix = 'fczhk-private-'
export function clearPrivateDrafts() {
  try {
    for (const key of Object.keys(sessionStorage))
      if (key.startsWith(privateDraftPrefix)) sessionStorage.removeItem(key)
  } catch {
    // Storage may be disabled in embedded browsers.
  }
}
export function setToken(value: string) {
  if (token !== value) {
    generation++
    clearPrivateDrafts()
  }
  token = value
  try {
    sessionStorage.setItem('fczhk-session', value)
  } catch {
    // Authentication still works for the lifetime of this page.
  }
}
export function hasToken() {
  return Boolean(token)
}

export const SESSION_EXPIRED = 'fczhk-session-expired'
export const DATA_CHANGED = 'fczhk-data-changed'
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message)
  }
}
export class ConnectionError extends ApiError {
  constructor(
    public uncertain: boolean,
    timeout: boolean,
  ) {
    super(
      uncertain
        ? 'Не удалось получить подтверждение сохранения. Изменения могли сохраниться. Проверьте актуальные данные перед повтором.'
        : timeout
          ? 'Сервер не ответил вовремя. Повторите попытку.'
          : 'Нет связи с сервером. Проверьте подключение и повторите попытку.',
      0,
    )
  }
}

// Bound the entire request, including the response body. Only reads are retried;
// an interrupted write may already have committed on the server.
async function request<T>(
  path: string,
  method: string,
  decode: (response: Response) => Promise<T>,
  body?: BodyInit,
  contentType = 'application/json',
  timeoutMs = method === 'GET' ? 10000 : 15000,
  signal?: AbortSignal,
): Promise<T> {
  const sentToken = token
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const controller = new AbortController()
    const abort = () => controller.abort()
    signal?.addEventListener('abort', abort, { once: true })
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        (async () => {
          const response = await fetch(`/api${path}`, {
            method,
            signal: controller.signal,
            headers: {
              'Content-Type': contentType,
              ...(sentToken ? { Authorization: `Bearer ${sentToken}` } : {}),
            },
            body,
          })
          if (!response.ok) {
            const data = await response.json().catch(() => ({}))
            const message =
              typeof data.detail === 'string'
                ? data.detail
                : Array.isArray(data.detail)
                  ? data.detail.map((e: { msg: string }) => e.msg).join('; ')
                  : 'Сервис временно недоступен. Повторите позже.'
            if (
              response.status === 401 &&
              sentToken &&
              sentToken === token &&
              !path.startsWith('/auth/')
            ) {
              setToken('')
              window.dispatchEvent(new Event(SESSION_EXPIRED))
            }
            throw new ApiError(message, response.status)
          }
          return decode(response)
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true
            controller.abort()
            reject(new ConnectionError(method !== 'GET', true))
          }, timeoutMs)
        }),
      ])
    } catch (cause) {
      if (signal?.aborted) throw cause
      const error =
        cause instanceof ApiError ? cause : new ConnectionError(method !== 'GET', timedOut)
      const retryable = error instanceof ConnectionError || [502, 503, 504].includes(error.status)
      if (method !== 'GET' || attempt > 0 || !retryable || sentToken !== token || !navigator.onLine)
        throw error
    } finally {
      signal?.removeEventListener('abort', abort)
      clearTimeout(timer)
    }
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
}

function changed(path: string, data: unknown) {
  window.dispatchEvent(new CustomEvent(DATA_CHANGED, { detail: { path, data } }))
}
async function json(response: Response): Promise<unknown> {
  if (response.status === 204) return null
  try {
    return await response.json()
  } catch {
    throw new ApiError(
      'Получен неполный ответ сервера. Обновите данные перед повтором действия.',
      502,
    )
  }
}
export async function fetchJson<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  return request(
    path,
    method,
    json,
    body === undefined ? undefined : JSON.stringify(body),
    undefined,
    undefined,
    signal,
  ) as Promise<T>
}
export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const data = await fetchJson<T>(path, method, body)
  if (method !== 'GET' && !path.startsWith('/auth/') && !path.endsWith('/lineup/preview'))
    changed(path, data)
  return data as T
}
export async function uploadMedia(path: string, file: File) {
  return request(path, 'POST', json, file, file.type, 600000) as Promise<{
    id: string
    mime: string
  }>
}
// Native import() cannot send our Bearer header. Keep credentials out of URLs and cookies.
export async function loadSection(id: string): Promise<typeof import('./quiz')> {
  if (import.meta.env.DEV) return import('./quiz')
  if (!/^[a-z]+$/.test(id)) throw new Error('Недоступный раздел')
  const version = sessionVersion()
  const source = await request('/' + id + '/ui.js', 'GET', async (response) => {
    if (response.redirected || !response.headers.get('Content-Type')?.startsWith('text/javascript'))
      throw new ApiError('Недоступный раздел', 404)
    return response.text()
  })
  if (version !== sessionVersion()) throw new ApiError('Сессия изменена', 401)
  // Blob URLs have no relative base for Vite's imports of shared chunks.
  const script = source.replaceAll('../assets/', new URL('/assets/', location.origin).href)
  const url = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }))
  try {
    return await import(/* @vite-ignore */ url)
  } finally {
    URL.revokeObjectURL(url)
  }
}
export async function uploadImage(path: string, file: File): Promise<void> {
  changed(path, await request(path, 'PUT', json, file, file.type || 'application/octet-stream'))
}
export async function imageBlob(path: string, signal?: AbortSignal): Promise<Blob> {
  return request(
    path,
    'GET',
    (response) => response.blob(),
    undefined,
    undefined,
    undefined,
    signal,
  )
}

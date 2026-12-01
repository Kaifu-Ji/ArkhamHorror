import { obj, str, type Wire } from './wire'

const key = 'arkham-token'
export function loadToken() {
  const cookie = document.cookie.split('; ').find((entry) => entry.startsWith(`${key}=`))
  return (cookie ? decodeURIComponent(cookie.slice(key.length + 1)) : localStorage.getItem(key)) || ''
}
export function saveToken(token: string) {
  document.cookie = `${key}=${encodeURIComponent(token)}; Path=/; Max-Age=${token ? 31536000 : 0}; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`
  if (token) localStorage.setItem(key, token)
  else localStorage.removeItem(key)
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}
export async function api<T>(path: string, token = '', method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`/api/v1/${path}`, {
    method, cache: 'no-store', signal: AbortSignal.timeout(25000),
    headers: {
      ...(token ? { Authorization: `Token ${token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const raw = await response.text()
  let data: unknown = raw
  if (raw && response.headers.get('Content-Type')?.includes('json')) data = JSON.parse(raw)
  if (!response.ok) {
    const detail = str(obj(data).message) || str(obj(data).error)
    const hint = response.status === 401 ? '登录信息无效或已过期。' : response.status === 403 ? '没有权限执行此操作。' : '服务器未能完成这项操作。'
    throw new ApiError(response.status, `${hint} (${response.status})${detail ? ` ${detail}` : ''}`)
  }
  return data as T
}

export const messageFor = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请重试。'

export function openLive(id: string, token: string, onMessage: (value: Wire) => void, onState: (status: 'live' | 'retry') => void, resync: () => void) {
  let socket: WebSocket
  let timer: ReturnType<typeof setTimeout>
  let closed = false
  let attempts = 0
  function connect() {
    const url = new URL(`/api/v1/arkham/games/${encodeURIComponent(id)}`, location.href)
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    url.searchParams.set('token', token)
    socket = new WebSocket(url)
    socket.onopen = () => {
      attempts = 0
      onState('live')
      resync()
    }
    socket.onmessage = ({ data }) => {
      try { onMessage(obj(JSON.parse(data))) }
      catch (error) {
        console.error('Game sync payload could not be decoded', error)
        resync()
      }
    }
    socket.onclose = () => {
      if (closed) return
      onState('retry')
      timer = setTimeout(connect, Math.min(30000, 1200 * 2 ** Math.min(attempts++, 5)))
    }
  }
  connect()
  return () => { closed = true; clearTimeout(timer); socket.close() }
}

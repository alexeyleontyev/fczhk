import { useEffect, useRef, useState } from 'react'
import {
  api,
  ApiError,
  clearPrivateDrafts,
  DATA_CHANGED,
  hasToken,
  SESSION_EXPIRED,
  setToken,
} from './api'
import type { Match, Player } from './types'
import { requestedGame } from './game-link'

export function useClubData() {
  const [me, setMe] = useState<Player | null>(null)
  const [players, setPlayers] = useState<Player[]>([])
  const [seasons, setSeasons] = useState<string[]>([])
  const [match, setMatch] = useState<Match | null>(null)
  const [selectedId, select] = useState<number | null>(null)
  const [dataRevision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [demo, setDemo] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [lastUpdated, setLastUpdated] = useState<number | null>(null)
  const [syncError, setSyncError] = useState('')
  const matchRef = useRef<Match | null>(null)
  matchRef.current = match
  const selected = useRef<number | null>(null)
  const dirty = useRef(new Set<string>())
  const generation = useRef(0)
  const loadedSelection = useRef<number | null | undefined>(undefined)
  const identityGeneration = useRef(0)
  const initial = useRef<Promise<void> | null>(null)

  function setSelectedId(id: number | null) {
    if (selected.current !== id) {
      setMatch(null)
      setLastUpdated(null)
      setSyncError('')
      ++generation.current
    }
    selected.current = id
    select(id)
  }

  async function loadMatch(id: number | null, background = false) {
    const request = ++generation.current
    const next = await api<Match | null>(id ? `/matches/${id}` : '/matches/current')
    if (request === generation.current) {
      loadedSelection.current = id
      const previous = matchRef.current
      if (
        !previous ||
        !next ||
        previous.id !== next.id ||
        next.version > previous.version ||
        (!background && next.version === previous.version)
      ) {
        matchRef.current = next
        setMatch(next)
        if (previous && (!next || previous.id !== next.id || previous.version !== next.version))
          setRevision((value) => value + 1)
      }
      setLastUpdated(Date.now())
      setSyncError('')
    }
  }

  async function refresh(force = false) {
    if (!hasToken()) return
    const identity = identityGeneration.current
    const paths = [...dirty.current]
    dirty.current.clear()
    const peopleChanged =
      force ||
      paths.some(
        (p) =>
          p.startsWith('/players') ||
          p.startsWith('/administrators') ||
          p === '/me' ||
          p === '/me/avatar' ||
          p.includes('profile-claim'),
      )
    const matchChanged =
      force ||
      peopleChanged ||
      paths.some((p) => p.startsWith('/matches') || p.startsWith('/publications'))
    try {
      await Promise.all([
        ...(peopleChanged
          ? [
              api<Player>('/me').then((value) => {
                if (identity === identityGeneration.current && hasToken()) setMe(value)
              }),
              api<Player[]>('/players').then((value) => {
                if (identity === identityGeneration.current && hasToken()) setPlayers(value)
              }),
            ]
          : []),
        ...(matchChanged
          ? [
              loadMatch(selected.current),
              api<string[]>('/seasons').then((value) => {
                if (identity === identityGeneration.current && hasToken()) setSeasons(value)
              }),
            ]
          : []),
      ])
      if (force || paths.length) setRevision((value) => value + 1)
    } catch (error) {
      paths.forEach((path) => dirty.current.add(path))
      throw error
    }
  }

  async function logout() {
    await api('/auth/logout', 'POST')
    setToken('')
    window.dispatchEvent(new Event(SESSION_EXPIRED))
  }

  useEffect(() => {
    const expired = () => {
      ++generation.current
      ++identityGeneration.current
      loadedSelection.current = undefined
      dirty.current.clear()
      setLastUpdated(null)
      setSyncError('')
      matchRef.current = null
      setMe(null)
      setMatch(null)
      setPlayers([])
      setSeasons([])
    }
    const changed = (event: Event) => {
      const { path } = (event as CustomEvent<{ path: string }>).detail
      dirty.current.add(path)
    }
    window.addEventListener(SESSION_EXPIRED, expired)
    window.addEventListener(DATA_CHANGED, changed)
    return () => {
      window.removeEventListener(SESSION_EXPIRED, expired)
      window.removeEventListener(DATA_CHANGED, changed)
    }
  }, [])

  useEffect(() => {
    initial.current ??= (async () => {
      try {
        const tg = window.Telegram?.WebApp
        const health = await api<{ demo: boolean }>('/health')
        setDemo(health.demo)
        const { id } = requestedGame()
        if (id) setSelectedId(id)
        if (hasToken()) {
          try {
            await api('/me')
          } catch (error) {
            if (!(error instanceof ApiError && error.status === 401)) throw error
          }
        }
        if (!hasToken() && tg?.initData) {
          const result = await api<{ token: string }>('/auth/telegram', 'POST', {
            init_data: tg.initData,
          })
          setToken(result.token)
        }
        await refresh(true)
      } catch (error) {
        window.clubLaunch.fail((error as Error).message)
        return
      }
      setLoading(false)
    })()
  }, [])

  useEffect(() => {
    if (!me || loading || loadedSelection.current === selectedId) return
    void loadMatch(selectedId).catch((error) => setLoadError(error.message))
  }, [selectedId, me?.id, loading])

  useEffect(() => {
    if (me && !me.section) clearPrivateDrafts()
  }, [me?.id, me?.section?.id])

  // Recheck the viewer's own permissions without advertising hidden modules.
  useEffect(() => {
    if (!me || loading) return
    const generation = identityGeneration.current
    let current = true
    let pending = false
    const update = async () => {
      if (pending || !navigator.onLine || document.hidden || !hasToken()) return
      pending = true
      try {
        const profile = await api<Player>('/me')
        if (current && identityGeneration.current === generation && hasToken()) {
          setMe((previous) => (previous?.id === profile.id ? profile : previous))
        }
      } catch {
        // Session expiry is handled by api.ts. Keep the current view on network errors.
      } finally {
        pending = false
      }
    }
    const timer = setInterval(() => void update(), 30000)
    document.addEventListener('visibilitychange', update)
    return () => {
      current = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [me?.id, loading])

  useEffect(() => {
    if (!me || loading || (selectedId && ['completed', 'cancelled'].includes(match?.status ?? '')))
      return
    let pending = false,
      active = true
    const update = async () => {
      if (!active || pending || document.visibilityState === 'hidden' || !hasToken()) return
      if (!navigator.onLine) {
        setSyncError('Нет подключения. Показаны последние полученные данные.')
        return
      }
      pending = true
      try {
        await loadMatch(selected.current, true)
      } catch (e) {
        if (active && hasToken()) setSyncError((e as Error).message)
      } finally {
        pending = false
      }
    }
    const offline = () => setSyncError('Нет подключения. Показаны последние полученные данные.')
    const timer = setInterval(() => void update(), 15000)
    const visible = () => {
      if (document.visibilityState === 'visible') void update()
    }
    const online = () => void update()
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('online', online)
    window.addEventListener('offline', offline)
    return () => {
      active = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', visible)
      window.removeEventListener('online', online)
      window.removeEventListener('offline', offline)
    }
  }, [me?.id, loading, selectedId, match?.status])

  return {
    lastUpdated,
    syncError,
    me,
    players,
    seasons,
    match,
    selectedId,
    setSelectedId,
    dataRevision,
    demo,
    loading,
    loadError,
    refresh,
    logout,
  }
}

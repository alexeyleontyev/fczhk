import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { imageBlob, sessionVersion } from '../api'
import { Button } from '../ui'
import { Maximize2 } from 'lucide-react'
import { PictureViewer } from './picture-viewer'
import type { Media, Screen } from './types'

// Only compressed blobs live here. Each mounted image owns and releases its URL.
class Pictures {
  private blobs = new Map<string, Blob>()
  private bytes = 0

  get(key: string) {
    const blob = this.blobs.get(key)
    if (blob) {
      this.blobs.delete(key)
      this.blobs.set(key, blob)
    }
    return blob
  }

  remove(key: string) {
    this.bytes -= this.blobs.get(key)?.size ?? 0
    this.blobs.delete(key)
  }

  put(key: string, blob: Blob) {
    this.remove(key)
    this.blobs.set(key, blob)
    this.bytes += blob.size
    for (const oldest of this.blobs.keys()) {
      if (this.bytes <= 20 * 1024 * 1024 && this.blobs.size <= 160) break
      this.remove(oldest)
    }
  }
}

const Cache = createContext<Pictures | null>(null)

export function GamePictures({
  game,
  display,
  children,
}: {
  game: number
  display: Screen
  children: ReactNode
}) {
  const identity = sessionVersion()
  const cache = useMemo(() => new Pictures(), [game, display, identity])
  return <Cache.Provider value={cache}>{children}</Cache.Provider>
}

export function Attachment({
  media,
  game,
  board = false,
  zoomable = false,
  alt = 'Иллюстрация к вопросу',
}: {
  media: Media
  game?: number
  board?: boolean
  zoomable?: boolean
  alt?: string
}) {
  const picture = media.mime.startsWith('image/')
  const cache = useContext(Cache)
  const params = new URLSearchParams()
  if (game) params.set('game_id', String(game))
  if (picture) params.set('size', board || window.innerWidth >= 850 ? 'screen' : 'phone')
  const path = '/quiz/media/' + media.id + (params.toString() ? '?' + params : '')
  const [attempt, retry] = useState(0)
  const [url, setUrl] = useState('')
  const [error, fail] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let tmp = ''
    setUrl('')
    fail('')
    async function load() {
      try {
        const blob = (picture && cache?.get(path)) || (await imageBlob(path, signal))
        if (signal.aborted) return
        if (picture) {
          if (!blob.type.startsWith('image/') || !blob.size)
            throw Error('Не удалось прочитать изображение.')
          cache?.put(path, blob)
        }
        tmp = URL.createObjectURL(blob)
        setUrl(tmp)
      } catch (e) {
        if (!signal.aborted) fail((e as Error).message)
      }
    }
    void load()
    return () => {
      controller.abort()
      if (tmp) URL.revokeObjectURL(tmp)
    }
  }, [path, picture, cache, attempt])
  if (error)
    return (
      <div className="q-picture-status" role="alert">
        <small>{error}</small>
        <Button className="secondary compact" onClick={() => retry((n) => n + 1)}>
          Повторить загрузку
        </Button>
      </div>
    )
  if (!url)
    return (
      <div className="q-picture-status" role="status">
        <progress aria-label="Загрузка" />
        <small>{picture ? 'Загружаем изображение…' : 'Загружаем файл…'}</small>
      </div>
    )
  if (picture) {
    const preview = (
      <img
        src={url}
        alt={alt}
        onError={() => {
          cache?.remove(path)
          fail('Не удалось показать изображение.')
        }}
      />
    )
    return zoomable ? (
      <Expandable key={url} path={path} url={url}>
        {preview}
      </Expandable>
    ) : (
      preview
    )
  }
  return <audio controls src={url} />
}

function Expandable({ path, url, children }: { path: string; url: string; children: ReactNode }) {
  const [open, show] = useState(false)
  const [large, setLarge] = useState('')
  const cache = useContext(Cache)
  useEffect(() => {
    if (!open || !path.includes('size=phone')) return
    const controller = new AbortController()
    const { signal } = controller
    const full = path.replace('size=phone', 'size=screen')
    let tmp = ''
    async function upgrade() {
      const blob = cache?.get(full) ?? (await imageBlob(full, signal))
      if (signal.aborted || !blob.type.startsWith('image/')) return
      const image = new Image()
      tmp = URL.createObjectURL(blob)
      image.src = tmp
      await image.decode()
      if (signal.aborted) return
      cache?.put(full, blob)
      setLarge(tmp)
    }
    // The local preview remains usable even on a failed or slow high-res request.
    void upgrade().catch(() => cache?.remove(full))
    return () => {
      controller.abort()
      if (tmp) URL.revokeObjectURL(tmp)
    }
  }, [open, cache, path])
  return (
    <>
      <button
        type="button"
        className="q-enlarge"
        aria-label="Открыть изображение на весь экран"
        onClick={() => show(true)}
      >
        {children}
        <Maximize2 size={18} aria-hidden="true" />
      </button>
      {open && (
        <PictureViewer
          url={large || url}
          close={() => {
            show(false)
            setLarge('')
          }}
        />
      )}
    </>
  )
}

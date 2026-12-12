import { useEffect, useRef, useState } from 'react'
import { api, uploadImage } from './api'
import { PlayerAvatar } from './player-avatar'
import type { Player, Run } from './types'
import { Button } from './ui'

const size = 256
const center = { x: 0, y: 0, zoom: 100 }

export default function AvatarEditor({
  me,
  run,
  busy,
  close,
}: {
  me: Player
  run: Run
  busy: boolean
  close: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ id: number; x: number; y: number } | null>(null)
  const [image, setImage] = useState<HTMLImageElement>()
  const [crop, setCrop] = useState(center)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const scale = image
    ? ((size / Math.min(image.naturalWidth, image.naturalHeight)) * crop.zoom) / 100
    : 1

  useEffect(() => {
    const context = canvas.current?.getContext('2d')
    if (!context || !image) return
    context.fillStyle = '#fff'
    context.fillRect(0, 0, size, size)
    context.imageSmoothingQuality = 'high'
    const w = image.naturalWidth * scale,
      h = image.naturalHeight * scale
    context.drawImage(image, (size - w) / 2 + crop.x, (size - h) / 2 + crop.y, w, h)
  }, [image, crop, scale])

  async function pick(file: File) {
    setError('')
    if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 5_000_000) {
      setError('Выберите JPG или PNG размером до 5 МБ.')
      return
    }
    setLoading(true)
    const source = URL.createObjectURL(file)
    try {
      const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer())
      const jpg = signature[0] === 255 && signature[1] === 216 && signature[2] === 255
      const png = signature.join(',') === '137,80,78,71,13,10,26,10'
      if (!jpg && !png) throw new Error('Unsupported image')
      const photo = new Image()
      photo.src = source
      await photo.decode()
      setCrop(center)
      setImage(photo)
    } catch {
      setError('Не удалось прочитать фото. Выберите другой файл.')
    } finally {
      URL.revokeObjectURL(source)
      setLoading(false)
    }
  }

  function adjust(dx: number, dy: number, zoom?: number) {
    if (!image) return
    setCrop((prev) => {
      const next = zoom ?? prev.zoom
      const ratio = next / prev.zoom
      const factor = ((size / Math.min(image.naturalWidth, image.naturalHeight)) * next) / 100
      const clamp = (offset: number, length: number) => {
        const limit = Math.max(0, (length * factor - size) / 2)
        return Math.max(-limit, Math.min(limit, offset))
      }
      return {
        zoom: next,
        x: clamp(prev.x * ratio + dx, image.naturalWidth),
        y: clamp(prev.y * ratio + dy, image.naturalHeight),
      }
    })
  }

  async function save() {
    const surface = canvas.current
    if (!surface) return
    const blob = await new Promise<Blob | null>((resolve) => surface.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('Не удалось подготовить фото.')
    await uploadImage('/me/avatar', new File([blob], 'avatar.png', { type: blob.type }))
    close()
  }

  return (
    <div className="avatar-editor">
      {image ? (
        <>
          <canvas
            width={size}
            height={size}
            ref={canvas}
            tabIndex={0}
            aria-label="Положение фото. Перетащите фото или используйте стрелки"
            onPointerDown={(e) => {
              if (busy || !e.isPrimary) return
              e.currentTarget.setPointerCapture(e.pointerId)
              drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
            }}
            onPointerMove={(e) => {
              const point = drag.current
              if (!point || e.pointerId !== point.id) return
              const scale = size / e.currentTarget.getBoundingClientRect().width
              adjust((e.clientX - point.x) * scale, (e.clientY - point.y) * scale)
              point.x = e.clientX
              point.y = e.clientY
            }}
            onLostPointerCapture={() => {
              drag.current = null
            }}
            onKeyDown={(e) => {
              if (busy || !e.key.startsWith('Arrow')) return
              e.preventDefault()
              adjust(
                e.key === 'ArrowLeft' ? -4 : e.key === 'ArrowRight' ? 4 : 0,
                e.key === 'ArrowUp' ? -4 : e.key === 'ArrowDown' ? 4 : 0,
              )
            }}
          />
          <label>
            Масштаб · {crop.zoom}%
            <input
              type="range"
              min="100"
              max="300"
              step="1"
              value={crop.zoom}
              disabled={busy}
              onChange={(e) => adjust(0, 0, Number(e.target.value))}
            />
          </label>
          <small>Перетащите фото, чтобы выбрать область.</small>
        </>
      ) : (
        <PlayerAvatar player={me} />
      )}
      <input
        hidden
        ref={input}
        type="file"
        accept="image/jpeg,image/png"
        disabled={busy || loading}
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void pick(file)
        }}
      />
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
      <Button
        className={image ? 'secondary' : ''}
        disabled={busy || loading}
        onClick={() => input.current?.click()}
      >
        {loading ? 'Открываем фото…' : image ? 'Выбрать другой файл' : 'Выбрать фото'}
      </Button>
      <small>JPG или PNG, до 5 МБ</small>
      {image ? (
        <Button disabled={busy || loading} onClick={() => void run(save, 'Фото обновлено')}>
          Сохранить фото
        </Button>
      ) : (
        me.avatar_hash && (
          <Button
            className="secondary"
            disabled={busy || loading}
            onClick={() =>
              void run(async () => {
                await api('/me/avatar', 'DELETE')
                close()
              }, 'Фото обновлено')
            }
          >
            {me.telegram_photo_url ? 'Вернуть фото Telegram' : 'Убрать своё фото'}
          </Button>
        )
      )}
    </div>
  )
}

import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { Minus, Plus, X } from 'lucide-react'

type Point = { x: number; y: number }
const center = { x: 0, y: 0 }
const initial = { ...center, scale: 1 }
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

function gesture(points: Map<number, Point>) {
  const [a, b = a] = points.values()
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: distance(a, b) }
}

export function PictureViewer({ url, close }: { url: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const touches = useRef(new Map<number, Point>()).current
  const tap = useRef<Point | null>(null)
  const last = useRef<{ point: Point; time: number } | null>(null)
  const [view, set] = useState(initial)
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    const reset = () => {
      touches.clear()
      set(initial)
    }
    window.addEventListener('resize', reset)
    return () => {
      window.removeEventListener('resize', reset)
      element.close()
    }
  }, [touches])

  // Keep the point between the fingers fixed while the scale changes.
  function move(factor: number, from = center, to = from) {
    const box = frame.current!
    const img = image.current!
    const w = box.clientWidth,
      h = box.clientHeight
    const fit = Math.min(w / img.naturalWidth, h / img.naturalHeight)
    if (!Number.isFinite(fit)) return
    const width = img.naturalWidth * fit,
      height = img.naturalHeight * fit
    set((prev) => {
      const scale = Math.max(1, Math.min(5, prev.scale * factor))
      if (scale === 1) return initial
      const clamp = (x: number, limit: number) =>
        limit > 0 ? Math.min(limit, Math.max(-limit, x)) : 0
      return {
        scale,
        x: clamp(to.x + ((prev.x - from.x) * scale) / prev.scale, (width * scale - w) / 2),
        y: clamp(to.y + ((prev.y - from.y) * scale) / prev.scale, (height * scale - h) / 2),
      }
    })
  }
  function point(e: PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    return { x: e.clientX - rect.x - rect.width / 2, y: e.clientY - rect.y - rect.height / 2 }
  }
  return (
    <dialog
      ref={dialog}
      className="q-viewer"
      aria-label="Иллюстрация на весь экран"
      onCancel={close}
    >
      <div
        ref={frame}
        className="q-viewer-frame"
        onPointerDown={(e) => {
          if (e.button !== 0 || touches.size >= 2) return
          e.currentTarget.setPointerCapture(e.pointerId)
          const p = point(e)
          tap.current = touches.size === 0 ? p : null
          touches.set(e.pointerId, p)
        }}
        onPointerMove={(e) => {
          if (!touches.has(e.pointerId)) return
          const p = point(e)
          if (tap.current && distance(tap.current, p) > 8) tap.current = null
          const before = gesture(touches)
          touches.set(e.pointerId, p)
          const after = gesture(touches)
          move(before.span && after.span ? after.span / before.span : 1, before, after)
        }}
        onLostPointerCapture={(e) => touches.delete(e.pointerId)}
        onPointerUp={(e) => {
          if (!touches.delete(e.pointerId) || !tap.current) return
          const p = tap.current
          if (
            last.current &&
            e.timeStamp - last.current.time < 320 &&
            distance(last.current.point, p) < 30
          ) {
            if (view.scale > 1) set(initial)
            else move(2.5, p)
            last.current = null
          } else last.current = { time: e.timeStamp, point: p }
          tap.current = null
        }}
      >
        <img
          ref={image}
          src={url}
          alt="Иллюстрация к вопросу"
          draggable={false}
          style={{
            transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.scale + ')',
          }}
        />
      </div>
      <button
        type="button"
        className="q-viewer-close"
        aria-label="Закрыть изображение"
        onClick={close}
      >
        <X />
      </button>
      <div className="q-zoom">
        <button
          type="button"
          aria-label="Уменьшить"
          disabled={view.scale <= 1}
          onClick={() => move(1 / 1.5)}
        >
          <Minus />
        </button>
        <button type="button" aria-label="Сбросить масштаб" onClick={() => set(initial)}>
          {Math.round(view.scale * 100)}%
        </button>
        <button
          type="button"
          aria-label="Увеличить"
          disabled={view.scale >= 5}
          onClick={() => move(1.5)}
        >
          <Plus />
        </button>
      </div>
    </dialog>
  )
}

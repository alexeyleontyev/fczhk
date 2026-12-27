import { useLayoutEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, QrCode } from 'lucide-react'
import { uploadMedia } from '../api'
import { Button } from '../ui'
import { Attachment, GamePictures } from './attachment'
import { checkedFile } from './bundle'
import type { Execute, Opening, Slide } from './types'

function SlideStrip({
  slides,
  index,
  select,
}: {
  slides: Slide[]
  index: number
  select: (i: number) => void
}) {
  return (
    <>
      <div className="q-actions q-sheet" aria-label="Слайды вступления">
        {slides.map((slide, i) => (
          <button
            type="button"
            className="q-pick"
            key={slide.image.id + i}
            aria-pressed={i === index}
            onClick={() => select(i)}
          >
            {i + 1}
          </button>
        ))}
      </div>
      <Attachment
        key={slides[index].image.id}
        media={slides[index].image}
        alt={'Слайд ' + (index + 1)}
        zoomable
      />
    </>
  )
}

export function SlidePreview({ slides }: { slides: Slide[] }) {
  const [index, select] = useState(0)
  return (
    <details>
      <summary>Вступление до регистрации · {slides.length}</summary>
      <SlideStrip slides={slides} index={index} select={select} />
      {slides[index].note && <p>{slides[index].note}</p>}
    </details>
  )
}

export function SlideEditor({
  slides,
  update,
  setBusy,
}: {
  slides: Slide[]
  update: (value: Slide[]) => void
  setBusy: (busy: boolean) => void
}) {
  const [index, select] = useState(0)
  const [status, progress] = useState('')
  const [error, fail] = useState('')
  const current = slides[index]
  function move(delta: number) {
    const next = slides.slice()
    next.splice(index, 1)
    next.splice(index + delta, 0, current)
    update(next)
    select(index + delta)
  }
  async function add(files: File[], replace: boolean) {
    if (!files.length) return
    setBusy(true)
    fail('')
    try {
      if (!replace && slides.length + files.length > 60)
        throw Error('Во вступлении может быть до 60 слайдов.')
      const images = files
        .map(checkedFile)
        .sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }))
      for (const file of images) {
        if (!file.type.startsWith('image/')) throw Error('Выберите PNG, JPEG или WebP.')
        const image = new Image()
        image.src = URL.createObjectURL(file)
        try {
          await image.decode()
        } catch {
          throw Error('Не удалось прочитать «' + file.name + '».')
        } finally {
          URL.revokeObjectURL(image.src)
        }
      }
      const added: Slide[] = []
      for (const file of images) {
        progress('Загружаем слайд ' + (added.length + 1) + ' из ' + files.length)
        added.push({
          image: await uploadMedia('/quiz/media', file),
          note: replace ? current.note : '',
        })
      }
      if (replace) update(slides.map((s, i) => (i === index ? added[0] : s)))
      else {
        update([...slides, ...added])
        select(slides.length)
      }
    } catch (e) {
      fail((e as Error).message)
    } finally {
      progress('')
      setBusy(false)
    }
  }
  function picker(replace: boolean) {
    const label = replace ? 'Заменить изображение' : 'Добавить слайды'
    return (
      <label className="button secondary">
        {label}
        <input
          hidden
          type="file"
          accept=".jpg,.jpeg,.png,.webp"
          multiple={!replace}
          aria-label={label}
          onChange={(e) => {
            const files = Array.from(e.currentTarget.files ?? [])
            e.currentTarget.value = ''
            void add(files, replace)
          }}
        />
      </label>
    )
  }
  return (
    <details className="q-round-settings q-slide-editor">
      <summary>
        Вступление до регистрации{' '}
        <small>{slides.length ? 'Слайдов ' + slides.length : 'Добавить слайды'}</small>
      </summary>
      <p>
        Выберите изображения PNG, JPEG или WebP. Лучше всего подойдут слайды 16:9. Файлы добавятся
        по порядку имён.
      </p>
      <div className="q-actions">
        {picker(false)}
        {current && picker(true)}
      </div>
      {status && <small role="status">{status}</small>}
      {error && (
        <p className="q-error" role="alert">
          {error}
        </p>
      )}
      {current && (
        <>
          <SlideStrip slides={slides} index={index} select={select} />
          <label>
            Заметки ведущего к слайду {index + 1}
            <textarea
              maxLength={3000}
              rows={3}
              value={current.note}
              placeholder="Видны только на пульте"
              onChange={(e) =>
                update(slides.map((s, i) => (i === index ? { ...s, note: e.target.value } : s)))
              }
            />
          </label>
          <div className="q-actions">
            <Button className="secondary compact" disabled={!index} onClick={() => move(-1)}>
              Переместить влево
            </Button>
            <Button
              className="secondary compact"
              disabled={index === slides.length - 1}
              onClick={() => move(1)}
            >
              Переместить вправо
            </Button>
            <Button
              className="ghost compact"
              onClick={() => {
                if (!confirm('Удалить слайд ' + (index + 1) + ' вместе с заметками?')) return
                update(slides.filter((_, i) => i !== index))
                select(Math.max(0, Math.min(index, slides.length - 2)))
              }}
            >
              Удалить слайд
            </Button>
          </div>
        </>
      )}
    </details>
  )
}

export function OpeningBoard({ show }: { show: Opening }) {
  return (
    <GamePictures game={show.id} display="board">
      <div className="q-opening-stage">
        {[show.image, show.preload].map(
          (image, offset) =>
            image && (
              <div key={show.index + offset} hidden={offset !== 0}>
                <Attachment board media={image} alt={'Слайд ' + (show.index + offset + 1)} />
              </div>
            ),
        )}
      </div>
    </GamePictures>
  )
}

export function OpeningRemote({
  show,
  busy,
  execute,
}: {
  show: Opening
  busy: boolean
  execute: Execute
}) {
  const number = show.index + 1
  const last = number === show.count
  useLayoutEffect(() => {
    window.scrollTo(0, 0)
  }, [number])
  function command(action: string) {
    void execute('control', { action, version: show.version })
  }
  return (
    <GamePictures game={show.id} display="host">
      <section className="q-opening-remote" aria-label="Пульт вступления">
        <div className="q-row">
          <strong aria-live="polite">
            Слайд {number} из {show.count}
          </strong>
          <span className="q-meta">Регистрация закрыта</span>
        </div>
        <div className="q-opening-preview">
          <Attachment key={show.image.id} media={show.image} alt={'Слайд ' + number} />
        </div>
        <div className="q-opening-buttons">
          <Button
            className="secondary"
            disabled={busy || !show.index}
            onClick={() => command('previous_slide')}
          >
            <ArrowLeft size={18} /> Назад
          </Button>
          {last ? (
            <Button
              disabled={busy}
              onClick={() => {
                if (
                  confirm(
                    'Завершить показ и открыть раздел «Квизы» всему клубу? На общем экране появится QR-код для регистрации.',
                  )
                )
                  command('register')
              }}
            >
              <QrCode size={18} /> Открыть регистрацию
            </Button>
          ) : (
            <Button disabled={busy} onClick={() => command('next_slide')}>
              Дальше <ArrowRight size={18} />
            </Button>
          )}
        </div>
        {show.note && (
          <div className="q-opening-notes" key={number}>
            <div className="q-meta">Заметки ведущего</div>
            <p>{show.note}</p>
          </div>
        )}
        <Button
          className="ghost compact"
          disabled={busy}
          onClick={() => {
            if (confirm('Остановить показ? Регистрация останется закрытой.')) command('cancel')
          }}
        >
          Отменить вступление
        </Button>
      </section>
    </GamePictures>
  )
}

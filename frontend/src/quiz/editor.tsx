import { Attachment } from './attachment'
import { Prompt } from './prompt'
import { AnswerChat, HostNote, pairPhotos, PairPhotos } from './sheet'
import { useEffect, useRef, useState } from 'react'
import { fetchJson as api, uploadMedia } from '../api'
import { Button } from '../ui'
import { VideoPlayer } from './video'
import { checkedFile, FolderImport } from './bundle'
import { SlideEditor, SlidePreview } from './opening'
import {
  commaRule,
  kinds,
  modes,
  scoreUnit,
  signed,
  stakeRule,
  type CommaRate,
  type Definition,
  type Editable,
  type Media,
  type Round,
} from './types'

const blank = (kind: Editable['kind'] = 'text'): Editable => ({
  kind,
  prompt: '',
  solution: [],
  part_aliases: undefined,
  shuffle_options: undefined,
  fixed_stakes: undefined,
  items: [],
  options: [],
  explanation: '',
  points: 1,
  penalty: kind === 'commas' ? 1 : 0,
  missed_penalty: kind === 'commas' ? 1 : undefined,
  comma_slots: undefined,
  seconds: 0,
  media: [],
  all_or_nothing: false,
  per_position: undefined,
})
const newRound = (): Round => ({
  title: '',
  rules: '',
  mode: 'question',
  seconds: 30,
  total: 300,
  extra: 60,
  intro_seconds: 0,
  reveal_seconds: 0,
  break_seconds: 0,
  auto: false,
  questions: [blank()],
})
type Template = {
  id: number
  title: string
  version: number
  rounds: number
  questions: number
  slides: number
}
type Draft = { id?: number; version?: number; definition: Definition }

function Count({
  label,
  value,
  min = 0,
  max = 14400,
  onChange,
}: {
  label: string
  value: number
  min?: number
  max?: number
  onChange: (n: number) => void
}) {
  return (
    <label>
      {label}
      <input
        type="number"
        required
        min={min}
        max={max}
        value={value || (min ? '' : 0)}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  )
}

export function CommaFields({
  rate,
  update,
}: {
  rate: CommaRate
  update: (patch: Partial<CommaRate>) => void
}) {
  return (
    <>
      <Count
        label="За верную запятую"
        value={rate.points}
        min={1}
        max={100}
        onChange={(points) => update({ points })}
      />
      <Count
        label="Штраф за лишнюю запятую"
        value={rate.penalty}
        max={100}
        onChange={(penalty) => update({ penalty })}
      />
      <Count
        label="Штраф за пропущенную запятую"
        value={rate.missed_penalty ?? 0}
        max={100}
        onChange={(missed_penalty) => update({ missed_penalty })}
      />
    </>
  )
}

export function CommaPreview({
  rate,
  count,
  correct,
}: {
  rate: CommaRate
  count: number
  correct: number
}) {
  const falseSlots = count - correct
  const maximum = correct * rate.points
  const allScore = maximum - falseSlots * rate.penalty
  return (
    <small aria-live="polite">
      Всего мест {count} · Верных {correct} · Ложных {falseSlots} · За выбор всех{' '}
      <strong>{signed(allScore).replace('-', '−')}</strong> · Максимум <strong>{maximum}</strong>
      {allScore > 0 && (
        <span className="q-error">
          {' '}
          Можно набрать баллы, отметив всё подряд. Увеличьте штраф за лишнюю запятую или уменьшите
          баллы за верную.
        </span>
      )}
    </small>
  )
}

function commaPositions(text: string) {
  const words = text.match(/[^\s,]+(?:\s*,)?/g) ?? []
  const correct = words.flatMap((word, i) => (word.endsWith(',') ? [i + 1] : []))
  return { words, correct }
}

function CommaEditor({ q, update }: { q: Editable; update: (patch: Partial<Editable>) => void }) {
  const text = q.solution[0] ?? ''
  const { words, correct } = commaPositions(text)
  const slots = q.comma_slots
  const count = slots?.length ?? Math.max(0, words.length - 1)
  function change(source: string) {
    const next = commaPositions(source)
    const extra = slots?.filter((n) => !correct.includes(n) && n < next.words.length)
    update({
      solution: [source],
      comma_slots: extra
        ? [...new Set([...next.correct, ...extra])].sort((a, b) => a - b)
        : undefined,
    })
  }
  return (
    <>
      <label>
        Исходный текст с запятыми
        <textarea
          rows={5}
          value={text}
          required
          maxLength={4000}
          onChange={(e) => change(e.target.value)}
        />
      </label>
      <label className="q-check">
        <input
          type="checkbox"
          checked={!!slots}
          onChange={(e) => update({ comma_slots: e.target.checked ? correct : undefined })}
        />
        Только отмеченные места для запятых
      </label>
      {slots ? (
        <>
          <small>
            Нажмите на слово, чтобы добавить или убрать дополнительный пропуск. После правки текста
            проверьте разметку.
          </small>
          <div className="q-preview q-slot-editor">
            {words.map((word, i) => {
              const n = i + 1
              const selected = slots.includes(n)
              return i === words.length - 1 || correct.includes(n) ? (
                <span key={i}>{word} </span>
              ) : (
                <button
                  type="button"
                  key={i}
                  aria-pressed={selected}
                  onClick={() =>
                    update({
                      comma_slots: selected
                        ? slots.filter((x) => x !== n)
                        : [...slots, n].sort((a, b) => a - b),
                    })
                  }
                >
                  {word}
                  {selected && <span className="q-slot" />}
                </button>
              )
            })}
          </div>
        </>
      ) : (
        <>
          <small>Игроки смогут ставить запятые между любыми словами.</small>
          <span className="q-preview">{text.replace(/,\s*/g, ' ')}</span>
        </>
      )}
      {correct.length > 0 && !words.at(-1)?.endsWith(',') && (
        <CommaPreview rate={q} count={count} correct={correct.length} />
      )}
    </>
  )
}

function EditQuestion({
  q,
  update,
  timed,
  setLoading,
  loading,
}: {
  q: Editable
  update: (patch: Partial<Editable>) => void
  timed: boolean
  loading: boolean
  setLoading: (value: boolean) => void
}) {
  const [error, fail] = useState('')
  async function attach(file: File) {
    setLoading(true)
    fail('')
    try {
      const item = await uploadMedia('/quiz/media', checkedFile(file))
      update({ media: [...q.media, item] })
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setLoading(false)
    }
  }
  const lines = (label: string, field: 'solution' | 'items' | 'options') => (
    <label>
      {label}
      <textarea
        rows={3}
        value={q[field].join('\n')}
        onChange={(e) => {
          const rows = e.target.value ? e.target.value.split('\n') : []
          if (field === 'items' && q.part_aliases)
            update({ items: rows, part_aliases: rows.map((_, i) => q.part_aliases?.[i] ?? []) })
          else update({ [field]: rows })
        }}
      />
    </label>
  )
  const paired = q.kind === 'pairs' || q.kind === 'parts'
  const unit = scoreUnit(q)
  function mediaOption(
    index: number,
    key: 'send_to_players' | 'autoplay' | 'on_answer',
    label: string,
  ) {
    return (
      <label className="q-check">
        <input
          type="checkbox"
          checked={!!q.media[index][key]}
          onChange={(e) => {
            const checked = e.currentTarget.checked
            update({ media: q.media.map((m, i) => (i === index ? { ...m, [key]: checked } : m)) })
          }}
        />
        {label}
      </label>
    )
  }
  return (
    <fieldset disabled={loading}>
      <label>
        Формат
        <select
          value={q.kind}
          onChange={(e) =>
            update({
              ...blank(e.target.value as Editable['kind']),
              prompt: q.prompt,
              media: q.media,
              explanation: q.explanation,
              host_note: q.host_note,
              answer_chat: q.answer_chat,
            })
          }
        >
          {Object.entries(kinds).map(([v, name]) => (
            <option key={v} value={v}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Текст вопроса
        <textarea
          rows={2}
          required
          maxLength={1000}
          value={q.prompt}
          onChange={(e) => update({ prompt: e.target.value })}
        />
      </label>
      {paired &&
        lines(
          q.kind === 'pairs'
            ? 'Левая колонка, по строке на пару'
            : 'Названия частей, по одной в строке',
          'items',
        )}
      {['single', 'multiple', 'pairs'].includes(q.kind) &&
        lines(
          q.kind === 'pairs'
            ? 'Лишние варианты справа, если нужны'
            : 'Варианты, по одному в строке',
          'options',
        )}
      {(q.kind === 'single' || q.kind === 'multiple') && (
        <label className="q-check">
          <input
            type="checkbox"
            checked={q.shuffle_options !== false}
            onChange={(e) => update({ shuffle_options: e.currentTarget.checked })}
          />
          Перемешивать варианты при запуске игры
        </label>
      )}
      {q.kind === 'single' && (
        <label className="q-check">
          <input
            type="checkbox"
            checked={!!q.fixed_stakes}
            onChange={(e) =>
              update(
                e.target.checked
                  ? { fixed_stakes: true, points: 2, penalty: 0 }
                  : { fixed_stakes: false },
              )
            }
          />
          Ставка 2 или 4 на ответ
        </label>
      )}
      {q.kind === 'commas' ? (
        <CommaEditor q={q} update={update} />
      ) : (
        lines(
          paired
            ? 'Ответы в порядке строк'
            : q.kind === 'order'
              ? 'Правильный порядок, по строке на элемент'
              : q.kind === 'text' || q.kind === 'wager'
                ? 'Ответ и допустимые формулировки, по одной в строке'
                : q.kind === 'multiple'
                  ? 'Правильные варианты, по одному в строке'
                  : 'Правильный ответ',
          'solution',
        )
      )}
      {q.kind === 'parts' && q.items.length > 0 && (
        <details>
          <summary>Допустимые варианты ответов</summary>
          <small>Разделяйте варианты знаком |. На разборе покажем основной ответ.</small>
          {q.items.map((item, i) => (
            <label key={i}>
              {item || 'Часть ' + (i + 1)}
              <input
                value={q.part_aliases?.[i]?.join('|') ?? ''}
                onChange={(e) =>
                  update({
                    part_aliases: q.items.map((_, n) =>
                      n === i ? e.target.value.split('|') : (q.part_aliases?.[n] ?? []),
                    ),
                  })
                }
                onBlur={() => {
                  if (q.part_aliases)
                    update({
                      part_aliases: q.part_aliases.map((row) =>
                        row.map((v) => v.trim()).filter(Boolean),
                      ),
                    })
                }}
              />
            </label>
          ))}
        </details>
      )}
      <label>
        Пояснение для разбора
        <textarea
          rows={2}
          maxLength={1500}
          value={q.explanation || ''}
          onChange={(e) => update({ explanation: e.target.value })}
        />
      </label>
      <label>
        Подсказка только ведущему
        <textarea
          rows={3}
          maxLength={1500}
          value={q.host_note || ''}
          onChange={(e) => update({ host_note: e.target.value })}
        />
      </label>
      <label>
        Переписка для показа с ответом (по одной реплике на строку)
        <textarea
          rows={2}
          placeholder="12:30 · Автор — Текст сообщения"
          maxLength={1500}
          value={q.answer_chat || ''}
          onChange={(e) => update({ answer_chat: e.target.value })}
        />
      </label>
      {q.kind === 'order' && (
        <label className="q-check">
          <input
            type="checkbox"
            checked={!!q.per_position}
            onChange={(e) => update({ per_position: e.target.checked, all_or_nothing: false })}
          />
          Начислять баллы за каждую верную позицию
        </label>
      )}
      {paired && (
        <label className="q-check">
          <input
            type="checkbox"
            checked={q.all_or_nothing}
            onChange={(e) => update({ all_or_nothing: e.target.checked })}
          />
          Только за полностью верный ответ
        </label>
      )}
      <div className="q-grid">
        {q.kind === 'commas' ? (
          <CommaFields rate={q} update={update} />
        ) : q.fixed_stakes ? (
          <Count
            label="База за верный ответ"
            value={q.points}
            min={1}
            max={100}
            onChange={(points) => update({ points })}
          />
        ) : (
          q.kind !== 'wager' && (
            <>
              <Count
                label={unit ? 'За каждую ' + unit : 'За верный ответ'}
                value={q.points}
                min={1}
                max={100}
                onChange={(points) => update({ points })}
              />
              <Count
                label={unit ? 'Штраф за неверную ' + unit : 'Штраф за ошибку'}
                value={q.penalty}
                max={100}
                onChange={(penalty) => update({ penalty })}
              />
            </>
          )
        )}
        {timed && (
          <Count
            label="Время, сек (0 — как в раунде)"
            value={q.seconds}
            max={7200}
            onChange={(seconds) => update({ seconds })}
          />
        )}
      </div>
      {q.fixed_stakes && (
        <small>{stakeRule(q)}. Пропуск даёт 0. Ставка доступна при любом счёте.</small>
      )}
      {q.kind === 'commas' && (
        <small>{commaRule(q)}. Укажите 0, чтобы отключить соответствующий штраф.</small>
      )}
      {q.media.map((m, index) => (
        <div key={m.id} className="q-media-entry">
          {mediaOption(index, 'on_answer', 'Показать только при разборе')}
          {m.mime.startsWith('video/') ? (
            <>
              <VideoPlayer media={m} />
              {mediaOption(index, 'autoplay', 'Запускать автоматически на телевизоре')}
              {mediaOption(index, 'send_to_players', 'Отправлять видео на устройства игроков')}
              <small>
                {m.send_to_players
                  ? 'Игроки смогут запустить видео сами. При первом запуске звук выключен.'
                  : 'Видео увидят только ведущий и зрители у телевизора.'}
              </small>
            </>
          ) : (
            <Attachment media={m} />
          )}
          {m.mime.startsWith('audio/') && (
            <>
              {mediaOption(index, 'autoplay', 'Запускать автоматически на телевизоре')}
              {mediaOption(index, 'send_to_players', 'Отправлять аудио на устройства игроков')}
            </>
          )}
          <Button
            className="ghost"
            onClick={() => update({ media: q.media.filter((x) => x.id !== m.id) })}
          >
            Убрать файл
          </Button>
        </div>
      ))}
      {q.media.length < 6 && (
        <div className="q-actions">
          <label className="button secondary">
            Добавить файл
            <input
              hidden
              type="file"
              accept="image/jpeg,image/png,image/webp,audio/mpeg,audio/ogg,audio/mp4,audio/x-m4a,.m4a,video/mp4,video/webm"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void attach(f)
                e.target.value = ''
              }}
            />
          </label>
          <small>Видео MP4 или WebM до 128 МиБ · Изображение или звук до 25 МиБ</small>
        </div>
      )}
      {loading && <p role="status">Загружаем файл…</p>}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  )
}

function RoundVideo({
  label,
  clip,
  update,
  wait,
}: {
  label: string
  clip?: Media
  update: (clip?: Media) => void
  wait: (busy: boolean) => void
}) {
  const [error, fail] = useState('')
  const [loading, setLoading] = useState(false)
  async function attach(file: File) {
    wait(true)
    setLoading(true)
    fail('')
    try {
      const video = checkedFile(file)
      if (!video.type.startsWith('video/')) throw Error('Выберите видео MP4 или WebM')
      const uploaded = await uploadMedia('/quiz/media', video)
      update({ ...uploaded, autoplay: true })
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
      setLoading(false)
    }
  }
  return (
    <section className="q-round-clip" aria-label={label}>
      <strong>{label}</strong>
      {clip ? (
        <>
          <VideoPlayer key={clip.id} media={clip} />
          <label className="q-check">
            <input
              type="checkbox"
              checked={!!clip.autoplay}
              onChange={(e) => update({ ...clip, autoplay: e.target.checked })}
            />
            Запускать автоматически на телевизоре
          </label>
          <label className="q-check">
            <input
              type="checkbox"
              checked={!!clip.send_to_players}
              onChange={(e) => update({ ...clip, send_to_players: e.target.checked })}
            />
            Отправлять на устройства игроков
          </label>
          <Button className="ghost compact" onClick={() => update()}>
            Убрать видео
          </Button>
        </>
      ) : (
        <label className="button secondary compact">
          {loading ? 'Загружаем видео…' : 'Выбрать видео'}
          <input
            type="file"
            hidden
            accept=".mp4,.webm"
            aria-label={label}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void attach(file)
            }}
          />
        </label>
      )}
      {error && <small role="alert">{error}</small>}
    </section>
  )
}

function Editor({
  draft,
  save,
  close,
  busy,
}: {
  draft: Draft
  save: (d: Draft) => void
  close: () => void
  busy: boolean
}) {
  const [def, set] = useState(draft.definition)
  const [uploading, fileBusy] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    window.scrollTo(0, 0)
    function saveShortcut(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        form.current?.requestSubmit()
      }
    }
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('keydown', saveShortcut)
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('keydown', saveShortcut)
      window.removeEventListener('beforeunload', warn)
    }
  }, [])
  const [ri, round] = useState(0),
    [qi, question] = useState(0)
  const r = def.rounds[ri],
    q = r.questions[qi]
  const update = (patch: Partial<Round>) =>
    set({ ...def, rounds: def.rounds.map((o, i) => (i === ri ? { ...o, ...patch } : o)) })
  const timed = ['question', 'combined'].includes(r.mode)
  function download() {
    const a = document.createElement('a')
    a.download = def.title + '.json'
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(def, null, 2)], { type: 'application/json' }),
    )
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  return (
    <form
      ref={form}
      className="q-editor"
      onSubmit={(e) => {
        e.preventDefault()
        if (!busy && !uploading) save({ ...draft, definition: def })
      }}
    >
      <header className="q-editor-top">
        <div>
          <div className="q-meta">ФКЖК · Конструктор</div>
          <h2>{def.title || 'Новый квиз'}</h2>
        </div>
        <div className="q-actions">
          <Button
            className="ghost"
            disabled={uploading || busy}
            onClick={() => {
              if (confirm('Закрыть конструктор без сохранения?')) close()
            }}
          >
            Закрыть
          </Button>
          <Button
            className="secondary"
            disabled={uploading}
            onClick={download}
            title="JSON содержит ключи. Файлы остаются на этом сервере."
          >
            Скачать JSON
          </Button>
          {draft.id && (
            <Button
              className="secondary"
              disabled={busy || uploading}
              onClick={() => save({ definition: def })}
            >
              Сохранить копию
            </Button>
          )}
          <Button type="submit" disabled={busy || uploading} title="Ctrl + S или ⌘ + S">
            Сохранить шаблон
          </Button>
        </div>
      </header>
      <fieldset disabled={busy || uploading} className="q-work">
        <aside className="q-outline">
          <label>
            Название квиза
            <input
              required
              maxLength={120}
              value={def.title}
              onChange={(e) => set({ ...def, title: e.target.value })}
            />
          </label>
          <label className="q-check">
            <input
              type="checkbox"
              checked={def.individual}
              onChange={(e) => set({ ...def, individual: e.target.checked })}
            />
            Индивидуальная игра
          </label>
          <div className="q-meta">
            Раундов {def.rounds.length} · Вопросов{' '}
            {def.rounds.reduce((n, x) => n + x.questions.length, 0)}
          </div>
          {def.rounds.map((o, i) => (
            <div key={i}>
              <button
                type="button"
                className="q-chapter"
                aria-pressed={i === ri}
                onClick={() => {
                  round(i)
                  question(0)
                  window.scrollTo(0, 0)
                }}
              >
                <span>
                  {i + 1}. {o.title || 'Новый раунд'}
                </span>
                <small>{o.questions.length}</small>
              </button>
              {i === ri && (
                <div className="q-outline-questions">
                  {o.questions.map((questionData, n) => (
                    <button
                      type="button"
                      key={n}
                      aria-pressed={n === qi}
                      title={questionData.prompt}
                      onClick={() => {
                        question(n)
                        window.scrollTo(0, 0)
                      }}
                    >
                      <b>{String(n + 1).padStart(2, '0')}</b>
                      <span>{questionData.prompt || 'Новый вопрос'}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
          <Button
            className="secondary"
            onClick={() => {
              set({ ...def, rounds: [...def.rounds, newRound()] })
              round(def.rounds.length)
              question(0)
              window.scrollTo(0, 0)
            }}
          >
            + Раунд
          </Button>
          <FolderImport
            busy={busy || uploading}
            setBusy={fileBusy}
            append
            onLoad={(d) => {
              set({
                ...def,
                rounds: [...def.rounds, ...d.rounds],
                slides: [...(def.slides ?? []), ...(d.slides ?? [])],
              })
              round(def.rounds.length)
              question(0)
              window.scrollTo(0, 0)
            }}
          />
          <small>В JSON входят ответы. Медиафайлы остаются на сервере.</small>
        </aside>
        <section className="q-edit-body">
          <SlideEditor
            slides={def.slides ?? []}
            update={(slides) => set({ ...def, slides })}
            setBusy={fileBusy}
          />
          <details className="q-round-settings" key={ri} open={!draft.definition.rounds[ri]?.title}>
            <summary>
              {r.title || 'Параметры раунда'} <small>{modes[r.mode]} · Настроить раунд</small>
            </summary>
            <div className="q-grid">
              <label>
                Название раунда
                <input
                  required
                  value={r.title}
                  maxLength={120}
                  onChange={(e) => update({ title: e.target.value })}
                />
              </label>
              <label>
                Таймер
                <select
                  value={r.mode}
                  onChange={(e) => update({ mode: e.target.value as Round['mode'] })}
                >
                  {Object.entries(modes).map(([v, name]) => (
                    <option value={v} key={v}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              Правила раунда
              <textarea
                rows={2}
                value={r.rules}
                onChange={(e) => update({ rules: e.target.value })}
              />
            </label>
            <details className="q-round-media">
              <summary>
                Вступление и завершение{' '}
                <small>Видео {Number(!!r.intro_video) + Number(!!r.outro_video)} из 2</small>
              </summary>
              <p>
                Вступление показывается до первого вопроса, завершение — после закрытия бланков.
                Ведущий открывает вопросы и разбор вручную. MP4 или WebM до 128 МиБ.
              </p>
              <div className="q-round-clips">
                <RoundVideo
                  label="Вступление"
                  clip={r.intro_video}
                  wait={fileBusy}
                  update={(intro_video) => update({ intro_video })}
                />
                <RoundVideo
                  label="Завершение"
                  clip={r.outro_video}
                  wait={fileBusy}
                  update={(outro_video) => update({ outro_video })}
                />
              </div>
            </details>
            <div className="q-grid">
              {timed && (
                <Count
                  label="Вопрос, сек"
                  min={1}
                  max={7200}
                  value={r.seconds}
                  onChange={(seconds) => update({ seconds })}
                />
              )}
              {['round', 'combined'].includes(r.mode) && (
                <Count
                  label="Раунд, сек"
                  min={1}
                  value={r.total}
                  onChange={(total) => update({ total })}
                />
              )}
              <Count
                label="На проверку, сек"
                max={3600}
                value={r.extra}
                onChange={(extra) => update({ extra })}
              />
            </div>
            <label>
              Разбор ответов
              <select
                value={r.review_mode ?? 'optional'}
                onChange={(e) => update({ review_mode: e.target.value as Round['review_mode'] })}
              >
                <option value="optional">Повтор по выбору ведущего</option>
                <option value="repeat">Сначала вопрос, затем ответ по кнопке</option>
                <option value="direct">Сразу ответ</option>
                <option value="compare">Два фото рядом при ответе</option>
                <option value="gradual">Открывать запятые по очереди</option>
              </select>
            </label>
            <details>
              <summary>Таймеры ведущего</summary>
              <p>Переходы между этапами ручные. Ноль отключает отсчёт.</p>
              <div className="q-grid">
                {!r.intro_video && (
                  <Count
                    label="Правила, сек"
                    max={3600}
                    value={r.intro_seconds}
                    onChange={(intro_seconds) => update({ intro_seconds })}
                  />
                )}
                <Count
                  label="Разбор ответа, сек"
                  max={3600}
                  value={r.reveal_seconds}
                  onChange={(reveal_seconds) => update({ reveal_seconds })}
                />
                <Count
                  label="Перерыв, сек"
                  max={3600}
                  value={r.break_seconds}
                  onChange={(break_seconds) => update({ break_seconds })}
                />
              </div>
            </details>
            <label className="q-check">
              <input
                type="checkbox"
                disabled={ri === def.rounds.length - 1}
                checked={ri === def.rounds.length - 1 || (r.show_totals ?? [4, 8].includes(ri + 1))}
                onChange={(e) => update({ show_totals: e.target.checked })}
              />
              {ri === def.rounds.length - 1
                ? 'В финале всегда показываем общие очки'
                : 'Показать игрокам общие очки после раунда'}
            </label>
            <label className="q-check">
              <input
                type="checkbox"
                checked={r.show_round_scores ?? false}
                onChange={(e) => update({ show_round_scores: e.target.checked })}
              />
              Показать игрокам очки за этот раунд
            </label>
            {timed && (
              <label className="q-check">
                <input
                  type="checkbox"
                  checked={r.auto}
                  onChange={(e) => update({ auto: e.target.checked })}
                />
                Автоматически открывать следующий вопрос
              </label>
            )}
            {def.rounds.length > 1 && (
              <Button
                className="ghost"
                onClick={() => {
                  if (confirm('Убрать весь раунд?')) {
                    set({ ...def, rounds: def.rounds.filter((_, i) => i !== ri) })
                    round(0)
                    question(0)
                  }
                }}
              >
                Убрать раунд
              </Button>
            )}
          </details>
          <div className="q-row">
            <h2>
              Вопрос {qi + 1} из {r.questions.length}
            </h2>
            <Button
              className="secondary"
              onClick={() => {
                update({ questions: [...r.questions, blank()] })
                question(r.questions.length)
              }}
            >
              + Вопрос
            </Button>
          </div>
          <EditQuestion
            key={ri + '-' + qi}
            q={q}
            timed={timed}
            loading={uploading}
            setLoading={fileBusy}
            update={(patch) =>
              update({ questions: r.questions.map((x, i) => (i === qi ? { ...q, ...patch } : x)) })
            }
          />
          {r.questions.length > 1 && (
            <Button
              className="ghost"
              onClick={() => {
                if (confirm('Убрать вопрос?')) {
                  update({ questions: r.questions.filter((_, i) => i !== qi) })
                  question(0)
                }
              }}
            >
              Убрать вопрос
            </Button>
          )}
        </section>
      </fieldset>
    </form>
  )
}

function TemplatePreview({ definition, close }: { definition: Definition; close: () => void }) {
  const [ri, setRound] = useState(0)
  const [qi, setQuestion] = useState(0)
  const [reveal, setReveal] = useState(false)
  const round = definition.rounds[ri]
  const q = round.questions[qi]
  const last = round.questions.length - 1
  const clip = qi < 0 ? round.intro_video : qi > last ? round.outro_video : null
  function show(index: number) {
    setQuestion(index)
    setReveal(false)
  }
  const answerFiles = reveal && q?.media.some((m) => m.on_answer)
  const photos = reveal && q && pairPhotos(q)
  const compare =
    reveal &&
    round.review_mode === 'compare' &&
    q?.media.length === 2 &&
    q.media.every((m) => m.mime.startsWith('image/')) &&
    q.media.filter((m) => m.on_answer).length === 1
  const options =
    q && (q.kind === 'order' || q.kind === 'pairs')
      ? [...q.solution, ...q.options].sort((a, b) => a.localeCompare(b, 'ru'))
      : q?.options
  return (
    <article className="q-template-preview">
      <div className="q-row">
        <h2>{definition.title}</h2>
        <Button className="secondary" onClick={close}>
          К шаблонам
        </Button>
      </div>
      <small>Просмотр ведущего · Игра не запущена</small>
      {!!definition.slides?.length && <SlidePreview slides={definition.slides} />}
      <label>
        Раунд
        <select
          value={ri}
          onChange={(e) => {
            setRound(Number(e.target.value))
            show(0)
          }}
        >
          {definition.rounds.map((r, i) => (
            <option value={i} key={i}>
              {i + 1}. {r.title}
            </option>
          ))}
        </select>
      </label>
      {round.rules && <p>{round.rules}</p>}
      <div className="q-actions q-sheet">
        {round.intro_video && (
          <button className="q-pick" aria-pressed={qi < 0} onClick={() => show(-1)}>
            Вступление
          </button>
        )}
        {round.questions.map((_, i) => (
          <button className="q-pick" aria-pressed={qi === i} key={i} onClick={() => show(i)}>
            {i + 1}
          </button>
        ))}
        {round.outro_video && (
          <button className="q-pick" aria-pressed={qi > last} onClick={() => show(last + 1)}>
            Завершение
          </button>
        )}
      </div>
      {clip ? (
        <VideoPlayer key={clip.id} media={clip} />
      ) : (
        <section className="q-task" key={ri + '-' + qi}>
          <div className="q-row">
            <div className="q-meta">
              Вопрос {qi + 1} из {last + 1} · {kinds[q.kind]}
              {scoreUnit(q) && ' · +' + q.points + ' за ' + scoreUnit(q)}
            </div>
            <Button className="secondary" onClick={() => setReveal(!reveal)}>
              {reveal ? 'Скрыть ответ' : 'Показать ответ'}
            </Button>
          </div>
          <Prompt q={q} />
          {photos ? (
            <PairPhotos photos={photos} />
          ) : (
            q.media
              .filter((m) => compare || !!m.on_answer === answerFiles)
              .map((m, i) =>
                m.mime.startsWith('image/') ? (
                  <Attachment key={m.id + '-' + i} media={m} />
                ) : (
                  <VideoPlayer key={m.id + '-' + i} media={m} />
                ),
              )
          )}
          {!reveal && q.kind === 'commas' && (
            <p className="q-preview">
              {commaPositions(q.solution[0])
                .words.map(
                  (word, i) =>
                    word.replace(/,$/, '') + (q.comma_slots?.includes(i + 1) ? ' ▢' : ''),
                )
                .join(' ')}
            </p>
          )}
          {!reveal && !!q.items.length && <p>{q.items.join(' · ')}</p>}
          {!reveal && !!options.length && <p>{options.join(' · ')}</p>}
          {reveal && (
            <div className="q-solution">
              <strong>Правильный ответ</strong>
              <p>
                {q.items.length
                  ? q.items.map((item, i) => item + ' — ' + q.solution[i]).join('\n')
                  : ['text', 'wager'].includes(q.kind)
                    ? q.solution[0]
                    : q.solution.join(q.kind === 'order' ? ' → ' : ' · ')}
              </p>
              {q.explanation && <p>{q.explanation}</p>}
              <AnswerChat q={q} />
              <HostNote q={q} />
            </div>
          )}
        </section>
      )}
    </article>
  )
}

export function Library({
  canOpen,
  mode,
  tester,
  manager,
  publishVersion,
  refresh,
  opened,
}: {
  canOpen: boolean
  mode: string
  tester: boolean
  manager: boolean
  publishVersion?: number
  refresh: () => Promise<void>
  opened: () => void
}) {
  const [list, set] = useState<Template[]>([])
  const [preview, show] = useState<Definition | null>(null)
  const [draft, edit] = useState<Draft | null>(null)
  const [busy, wait] = useState(false),
    [error, fail] = useState('')
  const canPresent = manager && mode !== 'public'
  const [test, testing] = useState(mode !== 'public' || tester)
  async function run(fn: () => Promise<void>) {
    wait(true)
    fail('')
    try {
      await fn()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  const reload = async () => set(await api<Template[]>('/quiz/templates'))
  useEffect(() => {
    void run(reload)
  }, [])
  function save(d: Draft) {
    void run(async () => {
      if (d.id)
        await api('/quiz/templates/' + d.id, 'PUT', {
          version: d.version,
          definition: d.definition,
        })
      else await api('/quiz/templates', 'POST', d.definition)
      edit(null)
      window.scrollTo(0, 0)
      await reload()
    })
  }
  return (
    <section className="q-library">
      {preview ? (
        <TemplatePreview
          definition={preview}
          close={() => {
            show(null)
            window.scrollTo(0, 0)
          }}
        />
      ) : draft ? (
        <Editor
          draft={draft}
          busy={busy}
          save={save}
          close={() => {
            edit(null)
            fail('')
          }}
        />
      ) : (
        <>
          <h2>Шаблоны квизов</h2>
          <div className="q-actions">
            <Button
              disabled={busy}
              onClick={() =>
                edit({ definition: { title: '', individual: false, rounds: [newRound()] } })
              }
            >
              Создать квиз
            </Button>
            <Button
              disabled={busy}
              className="secondary"
              onClick={() =>
                void run(async () => edit({ definition: await api<Definition>('/quiz/example') }))
              }
            >
              Пример на 10 вопросов
            </Button>
            <label className="button secondary">
              Импорт JSON
              <input
                hidden
                type="file"
                accept=".json"
                disabled={busy}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (file)
                    void run(async () => {
                      if (file.size > 5 * 1024 * 1024) throw Error('Размер JSON превышает 5 МБ')
                      edit({
                        definition: await api<Definition>(
                          '/quiz/validate',
                          'POST',
                          JSON.parse(await file.text()),
                        ),
                      })
                    })
                }}
              />
            </label>
            <FolderImport
              busy={busy}
              setBusy={wait}
              onLoad={(definition) => edit({ definition })}
            />
          </div>
          {canOpen && mode === 'testing' && publishVersion !== undefined && (
            <div className="q-row">
              <div>
                <strong>Доступ к квизам</strong>
                <small>Тестовые игры останутся закрытыми. Регистрация запускается отдельно.</small>
              </div>
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    if (
                      !confirm(
                        'Открыть раздел «Квизы» всем участникам клуба? Тестовые игры останутся закрытыми. Регистрацию нужно будет открыть отдельно.',
                      )
                    )
                      return
                    await api('/quiz/access/open', 'POST', { version: publishVersion })
                    await refresh()
                    testing(false)
                  })
                }
              >
                Открыть доступ всему клубу
              </Button>
            </div>
          )}
          {canOpen && mode === 'public' && tester && (
            <label className="q-check">
              <input type="checkbox" checked={test} onChange={(e) => testing(e.target.checked)} />
              Тестовая игра только для белого списка
            </label>
          )}
          {canOpen && mode !== 'public' && (
            <p>
              {canPresent && list.some((t) => t.slides)
                ? 'До конца вступления доступ останется ограниченным. На последнем слайде можно открыть регистрацию для всего клуба. Для репетиции отмените показ или запустите тестовую игру.'
                : 'В этом режиме все игры тестовые. Они останутся закрытыми и после открытия раздела.'}
            </p>
          )}
          {list.map((t) => (
            <div className="q-row" key={t.id}>
              <div>
                <strong>{t.title}</strong>
                <small>
                  Раундов {t.rounds} · Вопросов {t.questions}
                  {t.slides > 0 && ' · Слайдов ' + t.slides}
                </small>
                {canOpen && t.slides > 0 && !canPresent && (
                  <small>
                    Вступление доступно управляющим квизами в режиме «Скрыто» или «Закрытый тест».
                  </small>
                )}
              </div>
              <div className="q-actions">
                <Button
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const saved = await api<Draft>('/quiz/templates/' + t.id)
                      show(saved.definition)
                      window.scrollTo(0, 0)
                    })
                  }
                >
                  Просмотр
                </Button>
                <Button
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => edit(await api<Draft>('/quiz/templates/' + t.id)))
                  }
                >
                  Изменить
                </Button>
                {canOpen && (
                  <Button
                    className={t.slides && canPresent ? 'secondary' : ''}
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        if (
                          mode === 'public' &&
                          !test &&
                          !confirm('Открыть регистрацию для всех участников клуба?')
                        )
                          return
                        await api('/quiz/games', 'POST', {
                          template_id: t.id,
                          version: t.version,
                          testing: mode !== 'public' || test,
                        })
                        opened()
                      })
                    }
                  >
                    {t.slides && canPresent ? 'Тест без вступления' : 'Открыть регистрацию'}
                  </Button>
                )}
                {canOpen && canPresent && t.slides > 0 && (
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await api('/quiz/openings', 'POST', {
                          template_id: t.id,
                          version: t.version,
                        })
                        opened()
                      })
                    }
                  >
                    Показать вступление
                  </Button>
                )}
              </div>
            </div>
          ))}
        </>
      )}
      {error && (
        <p role="alert" className="alert error">
          {error}
        </p>
      )}
    </section>
  )
}

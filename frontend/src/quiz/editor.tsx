import { useEffect, useRef, useState } from 'react'
import { fetchJson as api, imageBlob, uploadMedia } from '../api'
import { Button } from '../ui'
import { VideoPlayer } from './video'
import { kinds, modes, type Definition, type Editable, type Media, type Round } from './types'

const blank = (): Editable => ({
  kind: 'text',
  prompt: '',
  solution: [],
  items: [],
  options: [],
  explanation: '',
  points: 1,
  penalty: 0,
  seconds: 0,
  media: [],
  all_or_nothing: false,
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
type Template = { id: number; title: string; version: number; rounds: number; questions: number }
type Draft = { id?: number; version?: number; definition: Definition }

export function Attachment({ media, game }: { media: Media; game?: number }) {
  const [url, set] = useState('')
  const [error, fail] = useState('')
  useEffect(() => {
    let active = true,
      tmp = ''
    imageBlob('/quiz/media/' + media.id + (game ? '?game_id=' + game : ''))
      .then((b) => {
        if (active) {
          tmp = URL.createObjectURL(b)
          set(tmp)
        }
      })
      .catch((e) => {
        if (active) fail(e.message)
      })
    return () => {
      active = false
      if (tmp) URL.revokeObjectURL(tmp)
    }
  }, [media.id, game])
  if (!url) return <small>{error || 'Загружаем файл…'}</small>
  if (media.mime.startsWith('image/')) return <img src={url} alt="Иллюстрация к вопросу" />
  return <audio controls src={url} />
}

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
      const max = file.type.startsWith('video/') ? 128 : 25
      if (file.size > max * 1024 * 1024) throw Error('Размер файла превышает ' + max + ' МиБ')
      const item = await uploadMedia('/quiz/media', file)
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
        onChange={(e) => update({ [field]: e.target.value ? e.target.value.split('\n') : [] })}
      />
    </label>
  )
  const paired = q.kind === 'pairs' || q.kind === 'parts'
  return (
    <fieldset disabled={loading}>
      <label>
        Формат
        <select
          value={q.kind}
          onChange={(e) =>
            update({
              ...blank(),
              prompt: q.prompt,
              media: q.media,
              explanation: q.explanation,
              kind: e.target.value as Editable['kind'],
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
      {q.kind === 'commas' ? (
        <label>
          Исходный текст с запятыми
          <textarea
            rows={5}
            value={q.solution[0] || ''}
            required
            onChange={(e) => update({ solution: [e.target.value] })}
          />
          <small>Игроки увидят текст без запятых. Верная даёт +1, лишняя −1, пропущенная 0.</small>
          <span className="q-preview">{q.solution[0]?.replace(/,\s*/g, ' ')}</span>
        </label>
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
      <label>
        Пояснение для разбора
        <textarea
          rows={2}
          maxLength={1500}
          value={q.explanation || ''}
          onChange={(e) => update({ explanation: e.target.value })}
        />
      </label>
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
        {!['commas', 'wager'].includes(q.kind) && (
          <>
            <Count
              label={paired && !q.all_or_nothing ? 'За каждую строку' : 'За верный ответ'}
              value={q.points}
              min={1}
              max={100}
              onChange={(points) => update({ points })}
            />
            <Count
              label="Штраф за ошибку"
              value={q.penalty}
              max={100}
              onChange={(penalty) => update({ penalty })}
            />
          </>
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
      {q.media.map((m, index) => (
        <div key={m.id}>
          {m.mime.startsWith('video/') ? (
            <>
              <VideoPlayer media={m} />
              <label className="q-check">
                <input
                  type="checkbox"
                  checked={m.send_to_players === true}
                  onChange={(e) => {
                    const checked = e.currentTarget.checked
                    update({
                      media: q.media.map((item, i) =>
                        i === index ? { ...item, send_to_players: checked } : item,
                      ),
                    })
                  }}
                />
                Отправлять видео на устройства игроков
              </label>
              <small>
                {m.send_to_players
                  ? 'Игроки смогут запустить видео сами. При первом запуске звук выключен.'
                  : 'Видео увидят только ведущий и зрители у телевизора.'}
              </small>
            </>
          ) : (
            <Attachment media={m} />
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
              accept="image/jpeg,image/png,image/webp,audio/mpeg,audio/ogg,audio/mp4,video/mp4,video/webm"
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
          <small>В JSON входят ответы. Медиафайлы остаются на сервере.</small>
        </aside>
        <section className="q-edit-body">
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
            <details>
              <summary>Таймеры ведущего</summary>
              <p>Переходы между этапами ручные. Ноль отключает отсчёт.</p>
              <div className="q-grid">
                <Count
                  label="Правила, сек"
                  max={3600}
                  value={r.intro_seconds}
                  onChange={(intro_seconds) => update({ intro_seconds })}
                />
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

export function Library({
  canOpen,
  mode,
  tester,
  opened,
}: {
  canOpen: boolean
  mode: string
  tester: boolean
  opened: () => void
}) {
  const [list, set] = useState<Template[]>([])
  const [draft, edit] = useState<Draft | null>(null)
  const [busy, wait] = useState(false),
    [error, fail] = useState('')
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
      {draft ? (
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
          </div>
          {canOpen && mode === 'public' && tester && (
            <label className="q-check">
              <input type="checkbox" checked={test} onChange={(e) => testing(e.target.checked)} />
              Тестовая игра только для белого списка
            </label>
          )}
          {canOpen && mode !== 'public' && (
            <p>
              В этом режиме все игры тестовые. Они останутся закрытыми и после открытия раздела.
            </p>
          )}
          {list.map((t) => (
            <div className="q-row" key={t.id}>
              <div>
                <strong>{t.title}</strong>
                <small>
                  Раундов {t.rounds} · Вопросов {t.questions}
                </small>
              </div>
              <div className="q-actions">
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
                    Открыть регистрацию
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

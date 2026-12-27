import { Prompt } from './prompt'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { fetchJson as api, ApiError, privateDraftPrefix, sessionVersion } from '../api'
import { Button } from '../ui'
import { Attachment } from './attachment'
import { PlayerVideo } from './video'
import {
  commaRule,
  fixedStakes,
  kinds,
  scoreUnit,
  signed,
  stakeRule,
  type Answer,
  type Execute,
  type Game,
  type Question,
  type Team,
} from './types'

const blank: Answer = { value: [], stake: 0, revision: 0 }
type Answers = Record<number, Answer>

function stored(key: string): Answers {
  try {
    return JSON.parse(sessionStorage.getItem(key) || '{}') ?? {}
  } catch {
    return {}
  }
}

// A single outgoing write per captain. Edits made while a write is in flight
// inherit the acknowledged revision, even when the captain changes questions.
function useSheet(game: Game, team: Team | undefined, me: number) {
  const key = privateDraftPrefix + [game.id, game.round, team?.id, me].join('-')
  const session = useRef(sessionVersion())
  const captain = team?.captain === me
  const writable =
    captain &&
    !game.submitted.includes(team!.id) &&
    (game.phase === 'play' || game.phase === 'extra') &&
    game.paused_at === null
  const [pending, setPending] = useState<Answers>(() => (captain ? stored(key) : {}))
  const latest = useRef(pending)
  const [accepted, setAccepted] = useState<Answers>({})
  const [error, fail] = useState('')
  const [sending, send] = useState(false)
  const [retry, attempt] = useState(0)
  const sheet = { ...team?.sheet }
  for (const [i, a] of Object.entries(accepted))
    if (writable && a.revision >= (sheet[+i]?.revision ?? 0)) sheet[+i] = a
  if (captain && ['play', 'extra'].includes(game.phase)) Object.assign(sheet, pending)
  function save(draft: Answers) {
    if (session.current !== sessionVersion()) return
    latest.current = draft
    setPending(draft)
    try {
      if (Object.keys(draft).length) sessionStorage.setItem(key, JSON.stringify(draft))
      else sessionStorage.removeItem(key)
    } catch {
      /* In-memory drafts still work in restricted webviews. */
    }
  }
  useEffect(() => {
    if (!writable || sending || error) return
    const index = Number(Object.keys(pending)[0])
    if (!Number.isInteger(index)) return
    const entry = pending[index]
    const timer = setTimeout(
      async () => {
        send(true)
        try {
          const result = await api<Answer>('/quiz/games/' + game.id + '/answer', 'PUT', {
            round: game.round,
            question: index,
            ...entry,
          })
          const next = { ...latest.current }
          if (next[index] === entry) delete next[index]
          else if (next[index]) next[index] = { ...next[index], revision: result.revision }
          setAccepted((a) => ({ ...a, [index]: { ...result, value: entry.value } }))
          save(next)
        } catch (e) {
          if (e instanceof ApiError && e.status === 409) {
            const next = { ...latest.current }
            delete next[index]
            save(next)
          }
          fail((e as Error).message)
        } finally {
          send(false)
        }
      },
      retry ? 0 : 180,
    )
    return () => clearTimeout(timer)
  }, [writable, sending, error, pending, retry, game.id, game.round])
  useEffect(() => {
    if (!['play', 'extra'].includes(game.phase)) save({})
  }, [game.phase])
  function edit(index: number, value: string[], stake = sheet[index]?.stake || 0) {
    if (!writable) return
    fail('')
    attempt(0)
    save({ ...latest.current, [index]: { value, stake, revision: sheet[index]?.revision || 0 } })
  }
  const dirty = Object.keys(pending).length > 0
  useEffect(() => {
    const retryOnline = () => {
      fail('')
      attempt((n) => n + 1)
    }
    window.addEventListener('online', retryOnline)
    return () => window.removeEventListener('online', retryOnline)
  }, [])
  return {
    sheet,
    writable,
    unsaved: dirty || sending,
    edit,
    status: captain && (
      <div className="q-save" role="status">
        {error ? (
          <span className="q-error">{error}</span>
        ) : dirty || sending ? (
          'Сохраняем…'
        ) : Object.keys(sheet).length ? (
          'Бланк сохранён'
        ) : (
          'Ответы сохраняются автоматически'
        )}
        {dirty && (
          <Button
            className="secondary compact"
            disabled={!writable || sending}
            onClick={() => {
              fail('')
              attempt((n) => n + 1)
            }}
          >
            Сохранить сейчас
          </Button>
        )}
        {error && dirty && (
          <Button
            className="ghost"
            onClick={() => {
              save({})
              fail('')
            }}
          >
            Вернуть сохранённое
          </Button>
        )}
      </div>
    ),
  }
}

function toggle(values: string[], v: string) {
  return values.includes(v) ? values.filter((x) => x !== v) : [...values, v]
}

export function formatted(q: Question, values: string[]) {
  if (!values.some(Boolean)) return 'Нет ответа'
  if (q.kind === 'commas')
    return q.words!.map((w, i) => w + (values.includes(String(i + 1)) ? ',' : '')).join(' ')
  if (q.items.length) return q.items.map((item, i) => item + ' — ' + (values[i] || '…')).join(' · ')
  return values.join(q.kind === 'order' ? ' → ' : ' · ')
}

export function CommaText({
  q,
  value = [],
  edit,
  disabled,
}: {
  q: Question
  value?: string[]
  edit?: (v: string[]) => void
  disabled?: boolean
}) {
  if (!q.comma_slots) return q.words?.join(' ')
  const slots = new Map(q.comma_slots.map((word, i) => [word, i + 1]))
  return q.words?.map((word, i) => {
    const slot = slots.get(i + 1)
    if (!slot) return word + ' '
    const gap = String(i + 1)
    const on = value.includes(gap)
    return (
      <span key={i}>
        <span className="q-slot-word">
          {word}
          {edit ? (
            <button
              type="button"
              className="q-slot"
              disabled={disabled}
              aria-label={'Место для запятой ' + slot}
              aria-pressed={on}
              onClick={() => edit(toggle(value, gap))}
            >
              {on && <strong>,</strong>}
            </button>
          ) : (
            <span className="q-slot" />
          )}
        </span>{' '}
      </span>
    )
  })
}

function Inputs({
  q,
  entry,
  disabled,
  edit,
  max,
}: {
  q: Question
  entry: Answer
  disabled: boolean
  edit: (v: string[], stake?: number) => void
  max: number
}) {
  const v = entry.value,
    kind = q.kind
  const stake = q.fixed_stakes ? entry.stake || fixedStakes[0] : undefined
  const [left, select] = useState<number | null>(null)
  function row(index: number, text: string) {
    const next = q.items.map((_, i) =>
      i === index ? text : kind === 'pairs' && v[i] === text ? '' : v[i] || '',
    )
    edit(next.some(Boolean) ? next : [])
  }
  if (kind === 'commas' && q.comma_slots)
    return (
      <>
        <p>Нажмите на пропуск, чтобы поставить запятую, и повторно — чтобы убрать её.</p>
        <div className="q-words">
          <CommaText q={q} value={v} edit={edit} disabled={disabled} />
        </div>
        <small aria-live="polite">Поставлено запятых {v.length}</small>
      </>
    )
  if (kind === 'commas')
    return (
      <>
        <p>Нажмите на слово, чтобы поставить или убрать запятую после него.</p>
        <div className="q-words">
          {q.words!.map((w, i) => {
            const gap = String(i + 1),
              on = v.includes(gap)
            return i === q.words!.length - 1 ? (
              <span key={i}>{w}</span>
            ) : (
              <button
                key={i}
                disabled={disabled}
                aria-pressed={on}
                onClick={() => edit(toggle(v, gap))}
              >
                {w}
                <b>{on ? ',' : '·'}</b>
              </button>
            )
          })}
        </div>
        <small>Запятых {v.length}</small>
      </>
    )
  if (kind === 'pairs')
    return (
      <>
        <p>
          Выберите строку слева, затем пару справа. Повторное нажатие на связанную строку убирает
          пару.
        </p>
        <div className="q-pairs">
          <div>
            {q.items.map((item, i) => (
              <button
                key={i}
                className="q-pick"
                disabled={disabled}
                aria-pressed={left === i}
                onClick={() => {
                  if (v[i]) row(i, '')
                  select(left === i ? null : i)
                }}
              >
                <b>{i + 1}</b> {item}
                {v[i] && <small>↔ {v[i]}</small>}
              </button>
            ))}
          </div>
          <div>
            {q.options.map((item) => (
              <button
                key={item}
                className="q-pick"
                disabled={disabled || left === null}
                aria-pressed={v.includes(item)}
                onClick={() => {
                  if (left !== null) {
                    row(left, item)
                    select(null)
                  }
                }}
              >
                {v.includes(item) && <b>{v.indexOf(item) + 1} </b>}
                {item}
              </button>
            ))}
          </div>
        </div>
        <small>
          Пар {v.filter(Boolean).length} из {q.items.length}
        </small>
      </>
    )
  if (kind === 'parts')
    return (
      <>
        {q.items.map((item, i) => (
          <label key={i}>
            {item}
            <input
              disabled={disabled}
              maxLength={500}
              value={v[i] || ''}
              onChange={(e) => row(i, e.target.value)}
            />
          </label>
        ))}
      </>
    )
  if (kind === 'single' || kind === 'multiple' || kind === 'order')
    return (
      <>
        {kind === 'order' && (
          <p>Нажимайте в нужной последовательности. Повторное нажатие убирает элемент.</p>
        )}
        <div className="q-options">
          {q.options.map((o, i) => (
            <button
              type="button"
              className="q-pick"
              key={o}
              aria-pressed={v.includes(o)}
              disabled={disabled}
              onClick={() => edit(kind === 'single' ? [o] : toggle(v, o), stake)}
            >
              <b>
                {kind === 'order'
                  ? v.includes(o)
                    ? v.indexOf(o) + 1
                    : '·'
                  : String.fromCharCode(1040 + i)}
              </b>{' '}
              {o}
            </button>
          ))}
        </div>
        {q.fixed_stakes && (
          <div className="q-stakes" role="group" aria-label="Ставка на этот ответ">
            {fixedStakes.map((s) => (
              <button
                type="button"
                className="q-pick"
                key={s}
                disabled={disabled}
                aria-pressed={stake === s}
                onClick={() => edit(v, s)}
              >
                <b>Ставка +{s}</b>
                <span>
                  Верно +{q.points + s} · Ошибка −{s}
                </span>
              </button>
            ))}
          </div>
        )}
      </>
    )
  return (
    <>
      {kind === 'wager' && (
        <label>
          Ставка · доступно {max}
          <input
            type="number"
            disabled={disabled}
            min={0}
            max={max}
            value={entry.stake}
            onChange={(e) => edit(v, Number(e.target.value))}
          />
        </label>
      )}
      <label>
        Ответ команды
        <input
          value={v[0] || ''}
          placeholder={disabled ? 'Пока нет ответа' : 'Введите ответ'}
          disabled={disabled || (kind === 'wager' && !entry.stake)}
          maxLength={500}
          autoComplete="off"
          inputMode={['number', 'nearest'].includes(kind) ? 'decimal' : 'text'}
          onChange={(e) => edit(e.target.value ? [e.target.value] : [])}
        />
      </label>
    </>
  )
}

export function HostNote({ q }: { q: Question }) {
  return q.host_note ? (
    <aside className="q-host-note">
      <strong>Только ведущему</strong>
      {q.host_note}
    </aside>
  ) : null
}

export function AnswerChat({ q }: { q: Question }) {
  if (!q.answer_chat) return null
  return (
    <section className="q-answer-chat" aria-label="Из чата">
      <strong>Из чата</strong>
      {q.answer_chat
        .split('\n')
        .filter((line) => line.trim())
        .map((line, i) => {
          const message = line.match(/^(\d{2}:\d{2}) · (.+?) — (.+)$/)
          return (
            <blockquote key={i}>
              {message ? (
                <>
                  <header>
                    {message[2]} <time>{message[1]}</time>
                  </header>
                  {message[3]}
                </>
              ) : (
                line
              )}
            </blockquote>
          )
        })}
    </section>
  )
}

// Lettered answer pictures are attached in label order. The player options are shuffled.
export function pairPhotos(q: Question) {
  const keys = q.solution
  if (q.kind !== 'pairs' || !keys) return null
  const photos = q.media.filter((m) => m.on_answer)
  if (photos.length !== keys.length || photos.some((m) => !m.mime.startsWith('image/'))) return null
  const labels = photos.map((_, i) => String.fromCharCode(1040 + i))
  if (!labels.every((letter) => keys.includes(letter))) return null
  return photos.map((media, i) => ({
    media,
    letter: labels[i],
    name: q.items[keys.indexOf(labels[i])],
  }))
}

export function PairPhotos({
  photos,
  game,
  board = false,
}: {
  photos: NonNullable<ReturnType<typeof pairPhotos>>
  game?: number
  board?: boolean
}) {
  return (
    <div className="q-pair-photos">
      {photos.map(({ media, letter, name }) => (
        <figure key={letter}>
          <Attachment media={media} game={game} board={board} zoomable={!board} alt={name} />
          <figcaption>
            <b>{letter}</b> {name}
          </figcaption>
        </figure>
      ))}
    </div>
  )
}

export function Comparison({
  q,
  game,
  board = false,
}: {
  q: Question
  game: number
  board?: boolean
}) {
  return (
    <div className="q-comparison">
      {q.media.map((m) => (
        <figure key={String(!!m.on_answer)}>
          <Attachment media={m} game={game} board={board} zoomable={!board} />
          <figcaption>{m.on_answer ? 'Фото к ответу' : 'Фото из вопроса'}</figcaption>
        </figure>
      ))}
    </div>
  )
}

export function Solution({
  q,
  entry,
  progress,
}: {
  q: Question
  entry?: Answer
  progress?: Game['comma_progress']
}) {
  if (!q.solution) return null
  const illustrated =
    q.kind === 'parts' && q.media.some((m) => m.on_answer && m.mime.startsWith('image/'))
  return (
    <section className={illustrated ? 'q-solution q-illustrated' : 'q-solution'}>
      <strong>
        {progress
          ? 'Разбор запятых · ' + progress.shown + ' из ' + progress.total
          : 'Правильный ответ'}
      </strong>
      {q.kind === 'commas' ? (
        <p>
          {q.words?.map((word, i) => {
            const a = entry?.value.includes(String(i + 1)),
              b = q.solution!.includes(String(i + 1))
            if (
              progress &&
              (q.comma_slots ? q.comma_slots.includes(i + 1) : i + 1 < q.words!.length)
            ) {
              const pending = i + 1 > progress.through
              const status = pending
                ? 'pending'
                : b
                  ? entry && !a
                    ? 'missed'
                    : 'right'
                  : a
                    ? 'wrong'
                    : 'q-gap-clear'
              return (
                <span key={i}>
                  <span className="q-slot-word">
                    {word}
                    <b className={'q-gap ' + status}>{pending ? '' : a || b ? ',' : '–'}</b>
                  </span>{' '}
                </span>
              )
            }
            return (
              <span key={i}>
                {word}
                {(a || b) && (
                  <b className={!b ? 'wrong' : entry && !a ? 'missed' : 'right'}>,</b>
                )}{' '}
              </span>
            )
          })}
        </p>
      ) : (
        <p>{illustrated ? q.solution.join(' — ') : formatted(q, q.solution)}</p>
      )}
      {entry && (
        <div>
          {q.kind === 'commas' ? (
            <small>Зелёные — верные, красные — лишние, оранжевые — пропущенные</small>
          ) : (
            <>
              Ваш ответ —{' '}
              {illustrated && entry.value.some(Boolean)
                ? entry.value.map((v) => v || '…').join(' · ')
                : formatted(q, entry.value)}
              {q.fixed_stakes && entry.value.length > 0 && <> · Ставка {entry.stake}</>}
            </>
          )}
          {!progress?.next_at && <strong>Баллы за вопрос {signed(entry.score ?? 0)}</strong>}
        </div>
      )}
      {q.explanation && <p>{q.explanation}</p>}
      <AnswerChat q={q} />
    </section>
  )
}

export function Task({ q, game }: { q: Question; game: number }) {
  const unit = scoreUnit(q)
  const photos = pairPhotos(q)
  return (
    <>
      <div className="q-meta">
        {q.fixed_stakes ? stakeRule(q) : kinds[q.kind]}{' '}
        {q.kind === 'commas' && <>· {commaRule(q)}</>}
        {!q.fixed_stakes && q.kind !== 'wager' && q.kind !== 'commas' && (
          <>
            {' '}
            · +{q.points}
            {q.penalty > 0 ? ' / −' + q.penalty : ''}
            {unit ? ' за ' + unit : ''}
          </>
        )}
      </div>
      {!q.answer_chat && <Prompt q={q} />}
      {photos ? (
        <PairPhotos photos={photos} game={game} />
      ) : q.solution && q.compare_images ? (
        <Comparison q={q} game={game} />
      ) : (
        q.media
          .filter((m) => m.mime.startsWith('image/'))
          .map((m) => <Attachment key={m.id} media={m} game={game} zoomable />)
      )}
    </>
  )
}

export function Sheet({
  game: g,
  team,
  me,
  execute,
  busy,
}: {
  game: Game
  team?: Team
  me: number
  execute: Execute
  busy: boolean
}) {
  const submitted = !!team && g.submitted.includes(team.id)
  const { sheet, writable, edit, status, unsaved } = useSheet(g, team, me)
  const [chosen, pick] = useState<number | null>(null)
  const reveal = g.phase === 'reveal'
  const active = g.presented
  const recap = g.phase === 'recap'
  const i = reveal || recap ? g.index : Math.min(chosen ?? active, g.questions.length - 1)
  const task = useRef<HTMLElement>(null)
  const picker = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // The timer and manual question picker remain reachable. A late picture
    // must not move the instruction back above the top of the viewport.
    const element = task.current
    if (!element) return
    const top = element.getBoundingClientRect().top
    const start = picker.current?.getBoundingClientRect().top ?? top
    const offset = Math.max(start - 12, top - window.innerHeight * 0.3)
    window.scrollTo({ top: Math.max(0, window.scrollY + offset), behavior: 'instant' })
  }, [g.round, i, reveal, recap])
  const q = g.questions[i],
    entry = sheet[i] || blank
  const max = Math.max(
    0,
    (team?.wager_budget ?? 0) -
      Object.entries(sheet).reduce(
        (s, [id, a]) => s + (+id !== i && g.questions[+id]?.kind === 'wager' ? a.stake : 0),
        0,
      ),
  )
  const playing = ['play', 'extra'].includes(g.phase)
  return (
    <>
      {!reveal && !recap && (
        <div ref={picker} className="q-actions q-sheet" data-count={g.count}>
          {Array.from({ length: g.count }, (_, n) => (
            <button
              key={n}
              className="q-pick"
              disabled={n >= g.questions.length}
              aria-pressed={n === i}
              onClick={() => pick(n)}
            >
              {n + 1}
              {sheet[n]?.value.some(Boolean) ? ' ✓' : ''}
            </button>
          ))}
          {chosen !== null && (
            <Button className="ghost compact" onClick={() => pick(null)}>
              К текущему
            </Button>
          )}
        </div>
      )}
      {playing && team && (
        <small>
          {team.captain === me ? 'Вы капитан' : 'Заполняет капитан'} · {team.name} · Заполнено{' '}
          {Object.values(sheet).filter((x) => x.value.some(Boolean)).length} из {g.count}
        </small>
      )}
      {g.phase === 'review' && <p>Бланки закрыты. Ведущий проверяет ответы.</p>}
      {playing && (submitted ? <p role="status">Бланк сдан</p> : status)}
      {q && (
        <section className="q-task q-player-task" ref={task} key={[i, recap, reveal].join('-')}>
          {recap && (
            <strong>
              Повтор вопроса {i + 1} из {g.count} · Бланки закрыты
            </strong>
          )}
          <Task q={q} game={g.id} />
          {q.media
            .filter((m) => !m.mime.startsWith('image/') && m.send_to_players === true)
            .map((m, index, list) => (
              <PlayerVideo
                key={m.id}
                media={m}
                gameId={g.id}
                number={list.length === 1 ? undefined : index + 1}
              />
            ))}
          {reveal ? (
            <Solution q={q} progress={g.comma_progress} entry={team ? entry : undefined} />
          ) : (
            <>
              <Inputs
                q={q}
                entry={entry}
                max={max}
                edit={(v, stake) => edit(i, v, stake)}
                disabled={!writable}
              />
              {writable && Boolean(entry.value.length || entry.stake) && (
                <Button className="ghost" onClick={() => edit(i, [], 0)}>
                  Очистить ответ
                </Button>
              )}
            </>
          )}
        </section>
      )}
      {playing && team?.captain === me && (g.index + 1 === g.count || g.phase === 'extra') && (
        <div className="q-actions">
          <Button
            className="secondary"
            disabled={busy || unsaved || !!g.paused_at}
            onClick={() =>
              void execute('submission', { round: g.round, submitted: !submitted }, 'PUT')
            }
          >
            {submitted ? 'Изменить бланк' : 'Сдать бланк'}
          </Button>
          <small>
            {submitted
              ? 'Можно изменить до закрытия раунда.'
              : 'По таймеру зачтём последний сохранённый бланк.'}
          </small>
        </div>
      )}
      {!team && <small>Вы наблюдаете за игрой</small>}
    </>
  )
}

import { Prompt } from './prompt'
import { useEffect, useState } from 'react'
import { CircleCheck, Monitor } from 'lucide-react'
import { fetchJson as api } from '../api'
import { Button } from '../ui'
import type { Player } from '../types'
import { CommaFields, CommaPreview } from './editor'
import { formatted, Solution, HostNote } from './sheet'
import { commaRule, type Execute, type Game, signed, stakeRule, type Team } from './types'

const visibility = { hidden: 'Скрыто', testing: 'Закрытое тестирование', public: 'Доступно всем' }
type Permissions = {
  mode: keyof typeof visibility
  version: number
  hosts: number[]
  testers: number[]
}

export function PermissionsPanel({
  people,
  refresh,
}: {
  people: Player[]
  refresh: () => Promise<void>
}) {
  const [data, set] = useState<Permissions>()
  const [ownerId, setOwnerId] = useState<number>()
  const [message, tell] = useState(''),
    [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [search, find] = useState('')
  useEffect(() => {
    api<Permissions & { owner_player_id?: number }>('/quiz/access')
      .then(({ owner_player_id, ...settings }) => {
        setOwnerId(owner_player_id)
        set(settings)
      })
      .catch((e) => fail(e.message))
  }, [])
  if (!data) return <p>{error || 'Загрузка…'}</p>
  const update = (patch: Partial<Permissions>) => {
    set({ ...data, ...patch })
    tell('')
    fail('')
  }
  async function save() {
    if (
      data?.mode === 'public' &&
      !confirm('Открыть раздел квизов всем участникам клуба? Тестовые игры останутся закрытыми.')
    )
      return
    wait(true)
    try {
      set(await api<Permissions>('/quiz/access', 'PUT', data))
      await refresh()
      tell('Доступ сохранён')
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  return (
    <section aria-label="Доступ к квизам">
      <h2>Кто видит квизы</h2>
      <div className="q-actions">
        {(Object.keys(visibility) as (keyof typeof visibility)[]).map((mode) => (
          <button
            key={mode}
            className="q-pick"
            aria-pressed={data.mode === mode}
            onClick={() => update({ mode })}
          >
            {visibility[mode]}
          </button>
        ))}
      </div>
      <p>
        {data.mode === 'hidden'
          ? 'Раздел виден только владельцу и назначенному управляющему квизами.'
          : data.mode === 'testing'
            ? 'Раздел виден владельцу и отмеченным тестировщикам. Для ведущего тоже нужна отметка «Тест».'
            : 'Раздел виден всем. Закрытые игры видят только владелец и тестировщики.'}
      </p>
      <h2>Ведущие квизов</h2>
      <p>
        Ведущие создают и проводят игры, видят ключи ко всем шаблонам. Роли в футболе не меняются.
      </p>
      <div className="q-actions">
        <Button disabled={busy} onClick={() => void save()}>
          Сохранить доступ
        </Button>
        <span role="status">{message}</span>
      </div>
      {error && (
        <p role="alert" className="alert error">
          {error}
        </p>
      )}
      <label>
        Поиск по имени
        <input type="search" value={search} onChange={(e) => find(e.target.value)} />
      </label>
      <div className="q-person">
        <strong>Участник</strong>
        <strong>Тест · {data.testers.length}</strong>
        <strong>Ведущий · {data.hosts.length}</strong>
      </div>
      {people
        .filter(
          (p) => p.id !== ownerId && p.alias.toLowerCase().includes(search.trim().toLowerCase()),
        )
        .map((p) => (
          <div className="q-person" key={p.id}>
            <span>{p.alias}</span>
            {(['testers', 'hosts'] as const).map((field) => {
              const has = data[field].includes(p.id)
              return (
                <label key={field}>
                  <input
                    aria-label={(field === 'testers' ? 'Тест · ' : 'Ведущий · ') + p.alias}
                    type="checkbox"
                    checked={has}
                    onChange={() =>
                      update({
                        [field]: has
                          ? data[field].filter((id) => id !== p.id)
                          : [...data[field], p.id],
                      })
                    }
                  />
                </label>
              )
            })}
          </div>
        ))}
    </section>
  )
}

export function TeamList({
  g,
  me,
  host,
  people,
  execute,
  busy,
  board,
}: {
  g: Game
  me: number
  host: boolean
  people: Player[]
  execute: Execute
  busy: boolean
  board: boolean
}) {
  const [name, set] = useState(''),
    [pid, player] = useState(me)
  const target = host ? pid : me
  const joined = g.teams.find((t) => t.members.some((p) => p.id === target))
  const lobby = g.phase === 'lobby'
  const edit = (action: string, team_id?: number, player_id = target) =>
    void execute('teams', { action, team_id, player_id, name })
  return (
    <section>
      {!board && lobby && (
        <div className="q-block">
          {host && (
            <label>
              Участник для распределения
              <select value={target} onChange={(e) => player(+e.target.value)}>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.alias}
                  </option>
                ))}
              </select>
            </label>
          )}
          {joined ? (
            <div className="q-row">
              <strong>{joined.name}</strong>
              <Button disabled={busy} className="secondary" onClick={() => edit('leave')}>
                {host ? 'Убрать из состава' : 'Выйти'}
              </Button>
            </div>
          ) : (
            <div className="q-actions">
              {!g.individual && (
                <label>
                  Название команды
                  <input maxLength={60} value={name} onChange={(e) => set(e.target.value)} />
                </label>
              )}
              <Button
                disabled={busy || (!g.individual && !name.trim())}
                onClick={() => edit('create')}
              >
                {g.individual ? 'Участвовать' : 'Создать команду'}
              </Button>
            </div>
          )}
        </div>
      )}
      <div className="q-row">
        <h2>
          {g.individual ? 'Участники' : 'Команды'} · {g.teams.length}
        </h2>
        {!g.individual && <span>Игроков {g.teams.reduce((s, t) => s + t.members.length, 0)}</span>}
      </div>
      {g.teams.length === 0 && <p>Ждём первых участников</p>}
      <div className="q-roster">
        {g.teams.map((t) => (
          <article key={t.id}>
            <div className="q-row">
              <strong>{t.name}</strong>
              {!board && lobby && !g.individual && target && joined !== t && (
                <Button
                  className="secondary compact"
                  disabled={busy}
                  onClick={() => edit('join', t.id)}
                >
                  {host ? 'В команду' : 'Вступить'}
                </Button>
              )}
            </div>
            {!g.individual &&
              t.members.map((p) => (
                <div key={p.id} className="q-member">
                  <span>
                    {t.captain === p.id ? '★ ' : ''}
                    {p.alias}
                  </span>
                  {host && p.id !== t.captain && (
                    <Button
                      className="ghost compact"
                      disabled={busy}
                      onClick={() => edit('captain', t.id, p.id)}
                    >
                      Назначить капитаном
                    </Button>
                  )}
                </div>
              ))}
            {!lobby && (
              <small>
                Заполнено {t.filled} из {g.count}
                {g.submitted.includes(t.id) ? ' · Сдано' : ''}
              </small>
            )}
          </article>
        ))}
      </div>
    </section>
  )
}

export function SheetProgress({ g }: { g: Game }) {
  const submitted = new Set(g.submitted)
  const title = g.individual ? 'Бланки игроков' : 'Бланки команд'
  return (
    <aside className="q-sheet-progress" aria-label={title}>
      <h2>{title}</h2>
      <dl>
        <div>
          <dt>Открыто вопросов</dt>
          <dd>
            {g.questions.length} из {g.count}
          </dd>
        </div>
        <div>
          <dt>Сдано бланков</dt>
          <dd>
            {submitted.size} из {g.teams.length}
          </dd>
        </div>
      </dl>
      <ul>
        {g.teams.map((team) => {
          const sent = submitted.has(team.id)
          const count = team.filled + ' из ' + g.count
          return (
            <li key={team.id} className={sent ? 'submitted' : undefined}>
              <div>
                <strong>{team.name}</strong>
                <small>
                  {sent ? (
                    <>
                      <CircleCheck size={16} aria-hidden="true" /> Сдан
                    </>
                  ) : team.filled === g.count ? (
                    'Ждёт сдачи'
                  ) : team.filled ? (
                    'В работе'
                  ) : (
                    'Нет ответов'
                  )}
                </small>
              </div>
              <div>
                <progress
                  aria-label={'Заполнено · ' + team.name}
                  aria-valuetext={count}
                  value={team.filled}
                  max={g.count}
                />
                <span>{count}</span>
              </div>
            </li>
          )
        })}
      </ul>
    </aside>
  )
}

function nextLabel(g: Game) {
  switch (g.phase) {
    case 'lobby':
      return 'Начать игру'
    case 'intro':
      return 'Открыть раунд'
    case 'play':
      return g.index + 1 < g.count
        ? 'Следующий вопрос'
        : g.extra
          ? 'Дать время на проверку'
          : 'Закрыть бланки'
    case 'extra':
      return 'Закрыть бланки'
    case 'review':
      return 'Начать разбор'
    case 'recap':
      return 'Показать ответ'
    case 'reveal':
      if (g.comma_progress?.next_at) return 'Открыть все запятые'
      if (g.index + 1 < g.count)
        return g.review_mode === 'repeat' || !g.review_mode || g.review_mode === 'optional'
          ? 'Следующий вопрос'
          : 'Следующий ответ'
      return g.show_totals || g.show_round_scores ? 'Показать таблицу' : 'Завершить раунд'
    case 'table':
      return g.round + 1 < g.rounds ? 'Следующий раунд' : 'Завершить игру'
    default:
      return ''
  }
}

export function Controls({ g, execute, busy }: { g: Game; execute: Execute; busy: boolean }) {
  const [rates, setRates] = useState(g.comma_scoring)
  const changed = rates.some((r, i) => {
    const saved = g.comma_scoring[i]
    return (
      r.points !== saved.points ||
      r.penalty !== saved.penalty ||
      r.missed_penalty !== saved.missed_penalty
    )
  })
  const cmd = (action: string, seconds = 0, timer = 'deadline') =>
    void execute('control', { version: g.version, action, seconds, timer })
  const [timer, choose] = useState<'deadline' | 'limit'>('deadline')
  const target = g[timer] !== null ? timer : g.deadline !== null ? 'deadline' : 'limit'
  const [seconds, set] = useState(60)
  const playing = g.phase === 'play' || g.phase === 'extra'
  const close = () => {
    if (confirm('Закрыть все бланки и перейти к проверке ответов?')) cmd('close')
  }
  const label = nextLabel(g)
  const repeat =
    (!g.review_mode || g.review_mode === 'optional') &&
    (g.phase === 'review' || (g.phase === 'reveal' && g.index + 1 < g.count))
  return (
    <section className="q-controls" aria-label="Пульт ведущего">
      {g.phase === 'intro' && rates.length > 0 && (
        <form
          className="q-comma-scoring"
          onSubmit={(e) => {
            e.preventDefault()
            if (!busy && changed)
              void execute(
                'comma-scoring',
                {
                  version: g.version,
                  rates: rates.map(({ question, points, penalty, missed_penalty }) => ({
                    question,
                    points,
                    penalty,
                    missed_penalty,
                  })),
                },
                'PUT',
              )
          }}
        >
          <h2>Баллы за запятые</h2>
          <small>Только для этой игры. Штрафы вводите без минуса. Ноль отключает штраф.</small>
          {rates.map((rate, i) => (
            <fieldset key={rate.question} disabled={busy}>
              {g.count > 1 && <legend>Вопрос {rate.question + 1}</legend>}
              <div className="q-grid">
                <CommaFields
                  rate={rate}
                  update={(patch) =>
                    setRates((old) =>
                      old.map((item, n) => (n === i ? { ...item, ...patch } : item)),
                    )
                  }
                />
              </div>
              {rate.slots !== undefined && rate.correct !== undefined && (
                <CommaPreview rate={rate} count={rate.slots} correct={rate.correct} />
              )}
            </fieldset>
          ))}
          <div className="q-actions">
            <Button type="submit" className="secondary compact" disabled={busy || !changed}>
              Применить баллы
            </Button>
            {changed ? (
              <Button
                type="button"
                className="ghost compact"
                disabled={busy}
                onClick={() => setRates(g.comma_scoring)}
              >
                Отменить правки
              </Button>
            ) : (
              <small>После старта условия фиксируются.</small>
            )}
          </div>
          {changed && (
            <small role="status">Перед стартом примените баллы или отмените правки.</small>
          )}
        </form>
      )}
      <div className="q-actions">
        <Button
          disabled={
            busy || changed || g.paused_at !== null || (g.phase === 'lobby' && !g.teams.length)
          }
          onClick={() =>
            label === 'Закрыть бланки'
              ? close()
              : cmd(g.comma_progress?.next_at ? 'finish_commas' : repeat ? 'recap' : 'next')
          }
        >
          {label}
        </Button>
        {repeat && (
          <Button
            className="secondary"
            disabled={busy || g.paused_at !== null}
            onClick={() => cmd('next')}
          >
            Сразу к ответу
          </Button>
        )}
        {(playing || g.deadline !== null) && (
          <Button
            disabled={busy}
            className="secondary"
            onClick={() => cmd(g.paused_at ? 'resume' : 'pause')}
          >
            {g.paused_at ? 'Продолжить' : 'Пауза'}
          </Button>
        )}
        {playing && label !== 'Закрыть бланки' && (
          <Button disabled={busy} className="ghost" onClick={close}>
            Закрыть раунд
          </Button>
        )}
      </div>
      {g.phase !== 'lobby' && (
        <label className="q-check">
          <input
            type="checkbox"
            checked={g.show_round_scores}
            disabled={busy}
            onChange={(e) => cmd(e.target.checked ? 'show_round_scores' : 'hide_round_scores')}
          />
          Показать игрокам очки за этот раунд после разбора
        </label>
      )}
      {!(g.phase === 'table' && g.show_totals) && (
        <div className="q-actions q-show-scores">
          <Button
            className={g.board_scores ? 'compact' : 'secondary compact'}
            disabled={busy}
            onClick={() => cmd(g.board_scores ? 'hide_scores' : 'show_scores')}
          >
            <Monitor size={16} />
            {g.board_scores ? 'Скрыть общие очки на ТВ' : 'Общие очки на ТВ'}
          </Button>
          {g.board_scores && (
            <small role="status">
              Только на ТВ · За завершённые раунды
              {playing && g.paused_at === null && (g.deadline || g.limit) ? ' · Таймер идёт' : ''}
            </small>
          )}
        </div>
      )}
      {g[target] !== null && (
        <div className="q-actions">
          {g.deadline && g.limit && (
            <select
              aria-label="Изменить таймер"
              value={target}
              onChange={(e) => choose(e.target.value as typeof target)}
            >
              <option value="deadline">Вопрос</option>
              <option value="limit">Раунд</option>
            </select>
          )}
          {[-10, 10, 30, 60].map((n) => (
            <Button
              key={n}
              disabled={busy}
              className="secondary compact"
              onClick={() => cmd('add', n, target)}
            >
              {signed(n)} с
            </Button>
          ))}
          <input
            type="number"
            aria-label="Остаток в секундах"
            min="1"
            max="14400"
            value={seconds || ''}
            onChange={(e) => set(+e.target.value)}
          />
          <Button
            disabled={busy || seconds <= 0}
            className="secondary compact"
            onClick={() => cmd('set', seconds, target)}
          >
            Задать, сек
          </Button>
        </div>
      )}
    </section>
  )
}

export function Review({ g, execute, busy }: { g: Game; execute: Execute; busy: boolean }) {
  const [index, pick] = useState(0)
  const i = g.phase === 'review' ? index : g.index
  const q = g.questions[i]
  const groups = new Map<string, Team[]>()
  for (const t of g.teams) {
    const a = t.sheet![i]
    const key = JSON.stringify([a.value, a.stake, a.score])
    groups.set(key, [...(groups.get(key) || []), t])
  }
  return (
    <section className="q-review">
      {g.phase === 'review' && (
        <>
          <h2>Проверка бланков</h2>
          <p>Пока идёт проверка, команды не видят ключи и баллы за раунд.</p>
          <div className="q-actions">
            {g.questions.map((_, n) => (
              <button
                type="button"
                className="q-pick"
                key={n}
                aria-pressed={n === i}
                onClick={() => pick(n)}
              >
                {n + 1}
              </button>
            ))}
          </div>
          <Prompt q={q} review />
          {q.fixed_stakes && <small>{stakeRule(q)}</small>}
          {q.kind === 'commas' && <small>{commaRule(q)}</small>}
          <Solution q={q} />
          <HostNote q={q} />
        </>
      )}
      {Array.from(groups.entries()).map(([key, teams]) => {
        const a = teams[0].sheet![i]
        return (
          <form
            className="q-row"
            key={i + key}
            onSubmit={(e) => {
              e.preventDefault()
              const form = new FormData(e.currentTarget)
              const id = Number(form.get('team'))
              void execute('score', {
                question: i,
                team_ids: id ? [id] : teams.map((t) => t.id),
                score: Number(form.get('score')),
                version: g.version,
              })
            }}
          >
            <div>
              <strong>{formatted(q, a.value)}</strong>
              <small>
                {teams.map((t) => t.name).join(' · ')}
                {a.stake && (!q.fixed_stakes || a.value.length) ? ' · Ставка ' + a.stake : ''}
              </small>
            </div>
            <div className="q-actions">
              {teams.length > 1 && (
                <select name="team" aria-label="Применить к">
                  <option value="0">Все с этим ответом</option>
                  {teams.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              )}
              <label>
                Баллы
                <input name="score" type="number" required defaultValue={a.score} />
              </label>
              <Button type="submit" className="secondary compact" disabled={busy}>
                Применить
              </Button>
            </div>
          </form>
        )
      })}
    </section>
  )
}

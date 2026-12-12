import { SectionTabs } from './section-tabs'
import { lazy, Suspense, useEffect, useState } from 'react'
import { CalendarDays, X } from 'lucide-react'
import { api } from './api'
import { SeasonSelect, seasonQuery, type SeasonFilter } from './seasons'
import { percentTone } from './percent'
import { ProfileHeader } from './profile-header'
import { PlayerName } from './player-name'
import { RatingAverages } from './ratings'
import { PlayerReviews } from './player-reviews'
import { Button, moduleUnavailable } from './ui'
import { gameSummary } from './confirmation-summary'
import type { Match, Player, Position, Run, Team, TelegramProfile } from './types'

export type Participant = { player_id: number; alias: string; team: Team; position: Position }
export type Goal = {
  id: string
  team: Team
  kind: 'goal' | 'own_goal'
  author_id: number | null
  assist_id: number | null
}
export type Result = {
  exists: boolean
  completed: boolean
  version: number
  score: Record<Team, number>
  participants: Participant[]
  goals: Goal[]
  assist_team_switches?: { goal_id: string; player_id: number; team: Team }[]
}
const teams: Team[] = ['white', 'black']
const label = (team: Team) => (team === 'white' ? '⚪ Белые' : '⚫ Чёрные')
const maxGoals = 200

function emptyGoal(team: Team): Goal {
  return { id: crypto.randomUUID(), team, kind: 'goal', author_id: null, assist_id: null }
}

function hasGoalDetails(goal: Goal) {
  return goal.kind === 'own_goal' || goal.author_id !== null || goal.assist_id !== null
}

function goalsWithScore(goals: Goal[], score: Result['score']) {
  // Keep the order across teams, including existing score-only entries on an unchanged save.
  const remaining = { ...score }
  for (const goal of goals) {
    if (hasGoalDetails(goal)) remaining[goal.team]--
  }
  const events = goals.filter((goal) => {
    if (hasGoalDetails(goal)) return true
    if (remaining[goal.team] <= 0) return false
    remaining[goal.team]--
    return true
  })
  for (const team of teams) {
    for (let i = 0; i < remaining[team]; i++) events.push(emptyGoal(team))
  }
  return events
}

function TeamGoalEditor({
  team,
  data,
  goals,
  score,
  canAdd,
  onChange,
}: {
  team: Team
  data: Result
  goals: Goal[]
  score: number
  canAdd: boolean
  onChange: (goal: Goal, next: Goal | null) => void
}) {
  const [draft, setDraft] = useState(() => emptyGoal(team))
  const unknown = data.goals.find((goal) => goal.team === team && !hasGoalDetails(goal))
  const next = unknown ?? draft
  const uncredited = score - goals.length

  return (
    <section className="team-goal-editor" aria-label={label(team)}>
      <div className="team-goal-heading">
        <h4>{label(team)}</h4>
        {uncredited > 0 && <span className="caption muted">Без автора и паса · {uncredited}</span>}
      </div>
      {[...goals, ...(canAdd ? [next] : [])].map((goal, index) => {
        const isDraft = goal.id === next.id
        const ownGoal = goal.kind === 'own_goal'
        const update = (change: Partial<Goal>) => {
          const updated = { ...goal, ...change }
          onChange(goal, updated)
          if (goal.id === draft.id && hasGoalDetails(updated)) setDraft(emptyGoal(team))
        }
        return (
          <div
            className="goal-editor"
            key={goal.id}
            role="group"
            aria-label={isDraft ? 'Новый гол' : `Гол ${index + 1}`}
          >
            <select
              aria-label="Автор гола"
              value={goal.author_id ?? ''}
              onChange={(event) => {
                const author = Number(event.target.value) || null
                update({
                  author_id: author,
                  assist_id: goal.assist_id === author ? null : goal.assist_id,
                })
              }}
            >
              <option value="">{isDraft ? 'Автор' : 'Без автора'}</option>
              {data.participants
                .filter((person) => (ownGoal ? person.team !== team : person.team === team))
                .map((person) => (
                  <option key={person.player_id} value={person.player_id}>
                    {person.alias}
                  </option>
                ))}
            </select>
            {ownGoal ? (
              <span className="muted caption">Автогол</span>
            ) : (
              <select
                aria-label="Голевая передача"
                value={goal.assist_id ?? ''}
                onChange={(event) => update({ assist_id: Number(event.target.value) || null })}
              >
                <option value="">{isDraft ? 'Пас' : 'Без паса'}</option>
                {data.participants
                  .filter(
                    (person) =>
                      person.player_id !== goal.author_id &&
                      (person.team === team ||
                        data.assist_team_switches?.some(
                          (entry) =>
                            entry.goal_id === goal.id &&
                            entry.player_id === person.player_id &&
                            entry.team === team,
                        )),
                  )
                  .map((person) => (
                    <option key={person.player_id} value={person.player_id}>
                      {person.alias}
                    </option>
                  ))}
              </select>
            )}
            <label className="goal-own-toggle" title="Автогол">
              <input
                type="checkbox"
                aria-label="Автогол"
                checked={ownGoal}
                onChange={(event) =>
                  update({
                    kind: event.target.checked ? 'own_goal' : 'goal',
                    author_id: null,
                    assist_id: null,
                  })
                }
              />
              <span aria-hidden="true">А</span>
            </label>
            {!isDraft && (
              <button
                type="button"
                className="icon-button goal-remove"
                aria-label={`Удалить гол ${index + 1}`}
                title="Удалить гол"
                onClick={() => onChange(goal, null)}
              >
                <X size={16} aria-hidden="true" />
              </button>
            )}
          </div>
        )
      })}
    </section>
  )
}

export function MatchResult({
  match: m,
  players,
  admin,
  busy,
  run,
  initialEditing = false,
  onDone,
}: {
  match: Match
  players: Player[]
  admin: boolean
  busy: boolean
  run: Run
  initialEditing?: boolean
  onDone?: () => void
}) {
  const [data, setData] = useState<Result | null>(null)
  const [editing, setEditing] = useState(initialEditing)
  const [error, setError] = useState('')
  const [scoreInputs, setScoreInputs] = useState<Partial<Record<Team, string>>>({})
  useEffect(() => {
    if (editing && data) return // Background updates must not replace a result being edited.
    let current = true
    api<Result>(`/matches/${m.id}/result`)
      .then((value) => {
        if (current) {
          setData(value)
          setError('')
        }
      })
      .catch((e) => {
        if (current) setError(e.message)
      })
    return () => {
      current = false
    }
  }, [m.id, m.version, editing])
  const [clock, setClock] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const updatePerson = (id: number, change: Partial<Participant>) =>
    setData(
      (d) =>
        d && {
          ...d,
          participants: d.participants.map((p) => (p.player_id === id ? { ...p, ...change } : p)),
        },
    )
  const recordedGoals = {
    white: data?.goals.filter((goal) => goal.team === 'white' && hasGoalDetails(goal)) ?? [],
    black: data?.goals.filter((goal) => goal.team === 'black' && hasGoalDetails(goal)) ?? [],
  }
  const score = {
    white: Number(scoreInputs.white ?? data?.score.white ?? 0),
    black: Number(scoreInputs.black ?? data?.score.black ?? 0),
  }
  const invalidTeam = teams.find(
    (team) =>
      !Number.isSafeInteger(score[team]) ||
      score[team] < 0 ||
      !/^\d*$/.test(scoreInputs[team] ?? ''),
  )
  const undercountedTeam = teams.find((team) => score[team] < recordedGoals[team].length)
  const scoreError = invalidTeam
    ? 'Введите счёт целыми числами от нуля.'
    : undercountedTeam
      ? `${label(undercountedTeam)} · Записано голов: ${recordedGoals[undercountedTeam].length}. Сначала удалите лишние записи.`
      : score.white + score.black > maxGoals
        ? `Всего допускается не более ${maxGoals} голов.`
        : ''
  const validScore = scoreError && data ? data.score : score
  const name = (id: number | null) => (
    <PlayerName
      playerId={id}
      alias={data?.participants.find((p) => p.player_id === id)?.alias || 'Автор неизвестен'}
    />
  )
  function updateGoal(goal: Goal, next: Goal | null) {
    if (!data) return
    const team = goal.team
    const recorded = hasGoalDetails(goal)
    const filled = next && hasGoalDetails(next)
    if (!filled && !recorded) return
    const total = filled
      ? Math.max(validScore[team], recordedGoals[team].length + Number(!recorded))
      : validScore[team] - 1
    const nextScore = { ...validScore, [team]: total }
    if (nextScore.white + nextScore.black > maxGoals) return
    const goals =
      filled && recorded
        ? data.goals.map((event) => (event.id === goal.id ? next : event))
        : data.goals.filter((event) => event.id !== goal.id)
    if (filled && !recorded) {
      // New details follow the last entered goal, before any remaining score-only entries.
      let index = goals.length
      while (index > 0 && !hasGoalDetails(goals[index - 1])) index--
      goals.splice(index, 0, next)
    }
    setData({ ...data, score: nextScore, goals })
    if (!scoreError) setScoreInputs({})
  }
  const save = async (completed: boolean) => {
    if (!data || scoreError) return
    if (
      completed &&
      !window.confirm(
        `${data.completed ? 'Сохранить исправления результата?' : 'Завершить матч?'}\n${gameSummary(m)}\n\n⚪ Белые ${score.white} : ${score.black} Чёрные ⚫\nФактических участников: ${data.participants.length}.\n\nСтатистика игроков и очки прогнозистов обновятся. Пост с результатом будет поставлен в очередь публикации. Вернуть матч в черновик через интерфейс нельзя.`,
      )
    )
      return
    let success = false
    await run(
      async () => {
        if (!data) return
        const saved = await api<Result>(`/matches/${m.id}/result`, 'PUT', {
          version: data.version,
          completed,
          participants: data.participants.map(({ player_id, team, position }) => ({
            player_id,
            team,
            position,
          })),
          goals: goalsWithScore(data.goals, score),
        })
        setData(saved)
        setScoreInputs({})
        setEditing(false)
        success = true
      },
      completed ? 'Результат сохранён. Статистика обновлена.' : 'Черновик результата сохранён',
    )
    if (success) onDone?.()
  }
  return (
    <section className="panel result-panel">
      <div className="section-title">
        <h2>Результат матча</h2>
        {data?.exists && <span className="tag">{data.completed ? 'Завершён' : 'Черновик'}</span>}
      </div>
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
      {!data ? (
        <p>Загрузка результата…</p>
      ) : (
        <>
          {!editing &&
            (data.exists ? (
              <div className="scoreboard" aria-label="Счёт матча">
                <span>{label('white')}</span>
                <strong>
                  {data.score.white} : {data.score.black}
                </strong>
                <span>{label('black')}</span>
              </div>
            ) : (
              <p className="muted">Результат ещё не внесён.</p>
            ))}
          {!editing && data.exists && (
            <>
              <details className="compact-explanation">
                <summary>Фактические составы</summary>
                <div className="actual-teams">
                  {teams.map((team) => (
                    <div key={team}>
                      <h3>{label(team)}</h3>
                      {data.participants
                        .filter((p) => p.team === team)
                        .map((p) => (
                          <p key={p.player_id}>
                            {p.position === 'keeper' ? '🧤 ' : ''}
                            <PlayerName playerId={p.player_id} alias={p.alias} />
                          </p>
                        ))}
                    </div>
                  ))}
                </div>
              </details>
              <h3>Голы и передачи</h3>
              {!data.goals.length && <p className="muted">Без голов</p>}
              {data.goals.filter(hasGoalDetails).map((g) => (
                <p key={g.id}>
                  {label(g.team)} · {name(g.author_id)}
                  {g.kind === 'own_goal' ? ' — автогол' : ''}
                  {g.assist_id && <> · передача: {name(g.assist_id)}</>}
                  {data.assist_team_switches?.some(
                    (s) => s.goal_id === g.id && s.player_id === g.assist_id,
                  )
                    ? ' (играл за обе команды)'
                    : ''}
                </p>
              ))}
              {teams.map((team) => {
                const uncredited = data.score[team] - recordedGoals[team].length
                return (
                  uncredited > 0 && (
                    <p className="muted" key={team}>
                      {label(team)} · Без автора и паса · {uncredited}
                    </p>
                  )
                )
              })}
            </>
          )}
          {admin && !editing && clock >= new Date(m.starts_at).getTime() && (
            <button className="button secondary" disabled={busy} onClick={() => setEditing(true)}>
              {data.exists ? 'Исправить результат' : 'Внести результат'}
            </button>
          )}
          {admin && !data.exists && clock < new Date(m.starts_at).getTime() && (
            <p className="muted caption">Ввод результата откроется после начала игры.</p>
          )}
          {editing && (
            <fieldset disabled={busy} className="result-editor">
              <details className="compact-explanation">
                <summary>Участники и замены · {data.participants.length}</summary>
                <h3>Кто фактически играл</h3>
                <p className="muted caption">
                  Уберите неявившихся, добавьте замены и проверьте команды. Участника с голами или
                  передачами можно убрать после исправления этих событий.
                </p>
                {data.participants.map((p) => (
                  <div className="actual-row" key={p.player_id}>
                    <strong>
                      <PlayerName playerId={p.player_id} alias={p.alias} />
                    </strong>
                    <label>
                      Команда
                      <select
                        aria-label={`Фактическая команда: ${p.alias}`}
                        value={p.team}
                        onChange={(e) =>
                          updatePerson(p.player_id, { team: e.target.value as Team })
                        }
                      >
                        {teams.map((t) => (
                          <option key={t} value={t}>
                            {label(t)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Амплуа
                      <select
                        aria-label={`Фактическое амплуа: ${p.alias}`}
                        value={p.position}
                        onChange={(e) =>
                          updatePerson(p.player_id, { position: e.target.value as Position })
                        }
                      >
                        <option value="field">Полевой</option>
                        <option value="keeper">Вратарь</option>
                      </select>
                    </label>
                    <button
                      className="text-button danger"
                      disabled={data.goals.some(
                        (g) => g.author_id === p.player_id || g.assist_id === p.player_id,
                      )}
                      onClick={() =>
                        setData({
                          ...data,
                          participants: data.participants.filter(
                            (x) => x.player_id !== p.player_id,
                          ),
                        })
                      }
                    >
                      Убрать {p.alias}
                    </button>
                  </div>
                ))}
                <label>
                  Добавить фактического участника
                  <select
                    value=""
                    onChange={(e) => {
                      const p = players.find((x) => x.id === Number(e.target.value))
                      if (p)
                        setData({
                          ...data,
                          participants: [
                            ...data.participants,
                            {
                              player_id: p.id,
                              alias: p.alias,
                              team: 'white',
                              position: p.shared_keeper ? 'keeper' : 'field',
                            },
                          ],
                        })
                    }}
                  >
                    <option value="">Выберите игрока</option>
                    {players
                      .filter((p) => !data.participants.some((x) => x.player_id === p.id))
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.alias}
                          {p.guest ? ' · гость' : ''}
                        </option>
                      ))}
                  </select>
                </label>
              </details>
              <div className="result-score" role="group" aria-label="Счёт матча">
                {teams.map((team) => (
                  <label key={team}>
                    {label(team)}
                    <input
                      aria-label={team === 'white' ? 'Счёт белых' : 'Счёт чёрных'}
                      aria-invalid={Boolean(scoreError) && scoreInputs[team] !== undefined}
                      inputMode="numeric"
                      placeholder="0"
                      value={scoreInputs[team] ?? data.score[team]}
                      onChange={(event) =>
                        setScoreInputs({ ...scoreInputs, [team]: event.target.value })
                      }
                      onBlur={() => {
                        if (scoreError || scoreInputs[team] === undefined) return
                        setData({ ...data, score })
                        setScoreInputs({})
                      }}
                    />
                  </label>
                ))}
              </div>
              {scoreError && (
                <p className="alert error" role="alert">
                  {scoreError}
                </p>
              )}
              <h3>Голы и передачи</h3>
              <div className="team-goal-editors">
                {teams.map((team) => {
                  const total = validScore[team]
                  return (
                    <TeamGoalEditor
                      key={team}
                      team={team}
                      data={data}
                      goals={recordedGoals[team]}
                      score={total}
                      canAdd={
                        total > recordedGoals[team].length ||
                        validScore.white + validScore.black < maxGoals
                      }
                      onChange={updateGoal}
                    />
                  )
                })}
              </div>
              <div className="divider" />
              <div className="inline wrap">
                {!data.completed && (
                  <button
                    className="button secondary"
                    disabled={Boolean(scoreError)}
                    onClick={() => void save(false)}
                  >
                    Сохранить черновик
                  </button>
                )}
                <button
                  className="button"
                  disabled={Boolean(scoreError)}
                  onClick={() => void save(true)}
                >
                  {data.completed ? 'Сохранить исправления' : 'Завершить матч'}
                </button>
                <button
                  className="button ghost"
                  onClick={() =>
                    void run(async () => {
                      setData(await api<Result>(`/matches/${m.id}/result`))
                      setScoreInputs({})
                      setEditing(false)
                      onDone?.()
                    })
                  }
                >
                  Отменить изменения
                </button>
              </div>
            </fieldset>
          )}
        </>
      )}
    </section>
  )
}

const RatingHistory = lazy(() => import('./rating-history').catch(moduleUnavailable))

type Stats = TelegramProfile & {
  player_id: number
  alias: string
  games: number
  wins: number
  losses: number
  draws: number
  win_rate: number | null
  goals: number
  assists: number
  matches: {
    match_id: number
    starts_at: string
    team: Team
    score: Record<Team, number>
    goals: number
    assists: number
  }[]
  partners: {
    player_id: number
    alias: string
    games: number
    wins: number
    draws: number
    losses: number
    win_rate: number
  }[]
}
export function PlayerStats({
  playerId,
  player,
  viewerId,
  onRate,
  viewerAdmin = false,
  showIdentity = true,
  onMatch,
  onPlayer,
  ...seasonFilter
}: SeasonFilter & {
  playerId: number
  player?: Player
  viewerId: number
  onRate?: (id: number) => void
  viewerAdmin?: boolean
  showIdentity?: boolean
  onMatch: (id: number) => void
  onPlayer: (id: number) => void
}) {
  const [data, setData] = useState<Stats | null>(null)
  const [error, setError] = useState('')
  const [section, setSection] = useState('overview')
  const [historyLoaded, setHistoryLoaded] = useState(false)
  useEffect(() => {
    let current = true
    setData(null)
    setError('')
    api<Stats>(`/players/${playerId}/stats${seasonQuery(seasonFilter.season)}`)
      .then((x) => {
        if (current) setData(x)
      })
      .catch((e) => {
        if (current) setError(e.message)
      })
    return () => {
      current = false
    }
  }, [playerId, seasonFilter.season])
  const partnerRow = (p: Stats['partners'][number]) => (
    <button key={p.player_id} className="stat-link" onClick={() => onPlayer(p.player_id)}>
      <span>{p.alias}</span>
      <span className="partner-details">
        Игр: {p.games} · Винрейт:{' '}
        <span className={percentTone(p.win_rate)}>
          {p.win_rate.toLocaleString('ru-RU', { maximumFractionDigits: 1 })}%
        </span>{' '}
        <span className="partner-outcomes">
          ({p.wins}–{p.draws}–{p.losses})
        </span>
      </span>
    </button>
  )
  const matchRow = (m: Stats['matches'][number]) => (
    <button key={m.match_id} className="stat-link" onClick={() => onMatch(m.match_id)}>
      <span>
        {new Date(m.starts_at).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' })} ·{' '}
        {label(m.team)}
        {(m.goals > 0 || m.assists > 0) && (
          <span className="match-contributions">
            {m.goals > 0 && (
              <span title={`Голов: ${m.goals}`} aria-label={`Голов: ${m.goals}`}>
                <span aria-hidden="true">⚽</span> {m.goals}
              </span>
            )}
            {m.assists > 0 && (
              <span title={`Передач: ${m.assists}`} aria-label={`Передач: ${m.assists}`}>
                <span aria-hidden="true">👟</span> {m.assists}
              </span>
            )}
          </span>
        )}
      </span>
      <strong>
        {m.score.white} : {m.score.black} →
      </strong>
    </button>
  )
  return (
    <section className="statistics">
      <h2 className="sr-only">{data ? `Статистика: ${data.alias}` : 'Статистика'}</h2>
      {data && showIdentity && (
        <>
          <ProfileHeader player={{ ...player, ...data, id: data.player_id }} />
          {onRate && data.player_id !== viewerId && !player?.shared_keeper && (
            <Button className="profile-rate" onClick={() => onRate(data.player_id)}>
              Оценить игрока
            </Button>
          )}
        </>
      )}
      {!data && <SeasonSelect {...seasonFilter} compact />}
      {error && (
        <p role="alert" className="alert error">
          {error}
        </p>
      )}
      {data && (
        <>
          <SectionTabs
            label="Статистика игрока"
            trailing={
              <div className="profile-period">
                <CalendarDays size={16} aria-hidden />
                <SeasonSelect {...seasonFilter} compact />
              </div>
            }
            value={section}
            onChange={setSection}
            options={[
              { value: 'overview', label: 'Обзор' },
              { value: 'matches', label: 'Матчи' },
              { value: 'partners', label: 'Партнёры' },
            ]}
          >
            <div hidden={section !== 'overview'}>
              <div className="stats-grid">
                {(
                  [
                    ['games', 'Игры'],
                    ['goals', 'Голы'],
                    ['assists', 'Передачи'],
                  ] as const
                ).map(([key, title]) => (
                  <div key={key}>
                    <strong>{data[key]}</strong>
                    <span>{title}</span>
                  </div>
                ))}
                <div className="overall-win-rate-stat">
                  <strong
                    className={data.win_rate === null ? undefined : percentTone(data.win_rate)}
                  >
                    {data.win_rate === null
                      ? '—'
                      : `${data.win_rate.toLocaleString('ru-RU', { maximumFractionDigits: 1 })}%`}
                  </strong>
                  <span>Винрейт</span>
                </div>
              </div>
              <div className="profile-outcomes">
                <span>Победы <b>{data.wins}</b></span>
                <span>Ничьи <b>{data.draws}</b></span>
                <span>Поражения <b>{data.losses}</b></span>
              </div>
              {data.matches.length > 0 && (
                <div className="recent-form" aria-label="Результаты последних игр">
                  <span className="muted caption">Последние игры</span>
                  <div className="form-dots">
                    {data.matches
                      .slice(0, 5)
                      .reverse()
                      .map((match) => {
                        const other = match.team === 'white' ? 'black' : 'white'
                        const outcome =
                          match.score[match.team] > match.score[other]
                            ? 'win'
                            : match.score[match.team] === match.score[other]
                              ? 'draw'
                              : 'loss'
                        const title = `${new Date(match.starts_at).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' })}: ${outcome === 'win' ? 'Победа' : outcome === 'draw' ? 'Ничья' : 'Поражение'} · ${match.score.white} : ${match.score.black}`
                        return (
                          <button
                            type="button"
                            key={match.match_id}
                            className={`form-dot ${outcome}`}
                            aria-label={title}
                            title={title}
                            onClick={() => onMatch(match.match_id)}
                          >
                            {outcome === 'win' ? 'В' : outcome === 'draw' ? 'Н' : 'П'}
                          </button>
                        )
                      })}
                  </div>
                </div>
              )}
              {player && !player.shared_keeper && (
                <div className="profile-ratings">
                  <h3>Оценки игрока</h3>
                  <div className="profile-group" key={playerId}>
                    <details>
                      <summary className="profile-row"><strong>Общие оценки</strong><span>Полевой · Вратарь</span></summary>
                      <RatingAverages player={player} />
                      {viewerAdmin && onRate && (
                        <Button className="ghost compact" onClick={() => onRate(data.player_id)}>
                          История оценок
                        </Button>
                      )}
                    </details>
                    <details onToggle={(e) => { if (e.currentTarget.open) setHistoryLoaded(true) }}>
                      <summary className="profile-row">Динамика по дням</summary>
                      {historyLoaded && (
                        <Suspense fallback={<p role="status">Загружаем график…</p>}>
                          <RatingHistory key={playerId} playerId={playerId} />
                        </Suspense>
                      )}
                    </details>
                    <PlayerReviews playerId={playerId} />
                  </div>
                </div>
              )}
            </div>
            <div hidden={section !== 'matches'}>
              <h3>История игр</h3>
              {!data.matches.length && <p className="muted">Завершённых игр пока нет.</p>}
              {data.matches.slice(0, 5).map(matchRow)}
              {data.matches.length > 5 && (
                <details className="history-more" key={`${playerId}:${seasonFilter.season}`}>
                  <summary>Остальные игры ({data.matches.length - 5})</summary>
                  {data.matches.slice(5).map(matchRow)}
                </details>
              )}
            </div>
            <div hidden={section !== 'partners'}>
              <h3>Частые партнёры</h3>
              <p className="muted caption">В скобках: победы — ничьи — поражения.</p>
              {!data.partners.length && <p className="muted">Появятся после завершения матчей.</p>}
              {data.partners.slice(0, 3).map(partnerRow)}
              {data.partners.length > 3 && (
                <details className="partner-more" key={`${playerId}:${seasonFilter.season}`}>
                  <summary>Остальные партнёры ({data.partners.length - 3})</summary>
                  {data.partners.slice(3).map(partnerRow)}
                </details>
              )}
            </div>
          </SectionTabs>
        </>
      )}
    </section>
  )
}

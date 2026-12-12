import { RatingMark, RatingPair } from './rating-mark'
import { RatingDelete } from './rating-delete'
import { useEffect, useState } from 'react'
import { api } from './api'
import { PlayerAvatar } from './player-avatar'
import { PlayerName } from './player-name'
import { DEFAULT_MIN_GAMES, filterPlayers } from './player-list-filters'
import { CommunityRatingExplanation } from './community-rating-explanation'
import { ReviewRatings } from './review-ratings'
import {
  changeRatingDraft,
  ratingEntry,
  ratingInput,
  saveRatingDraft,
  useRatingDrafts,
} from './rating-drafts'
import { RatingDraftBar, RatingDraftFeedback } from './rating-draft-controls'
import type {
  Average,
  BalanceRun,
  BalanceSummary,
  Entry,
  Match,
  Player,
  Position,
  Run,
} from './types'

export const score = (n: number | null | undefined) =>
  n == null ? '—' : n.toLocaleString('ru-RU', { maximumFractionDigits: 2 })

type GameRatingBoard = {
  model: string
  margin: number
  matches: number
  provisional: boolean
  players: {
    player_id: number
    alias: string
    mu: number
    sigma: number
    ordinal: number
    rating: number
    games: number
  }[]
}

export function GameRatingLeaderboard({
  onPlayer,
  revision,
  name,
}: {
  name: string
  onPlayer: (id: number) => void
  revision: number
}) {
  const [board, setBoard] = useState<GameRatingBoard | null>(null)
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [minimumGames, setMinimumGames] = useState(DEFAULT_MIN_GAMES)
  useEffect(() => {
    let active = true
    setBoard(null)
    setError('')
    void api<GameRatingBoard>('/game-ratings')
      .then((data) => {
        if (active) setBoard(data)
      })
      .catch((e) => {
        if (active) setError((e as Error).message)
      })
    return () => {
      active = false
    }
  }, [revision])
  const qualifiedPlayers = filterPlayers(board?.players ?? [], '', minimumGames)
  const players = filterPlayers(qualifiedPlayers, name, '0')
  return (
    <section className="panel game-rating-board">
      <div className="section-title">
        <div>
          <div className="eyebrow">ПО ИСТОРИИ МАТЧЕЙ</div>
          <h2>Общий рейтинг OpenSkill</h2>
        </div>
        <span className="tag">Эксперимент</span>
      </div>
      <details className="compact-explanation">
        <summary>Как считается OpenSkill</summary>
        <p className="muted caption">
          {board ? `${board.matches} игр за всю историю` : 'Загрузка…'} · Рейтинг накапливается по
          датам матчей без сброса между сезонами. Только полевые игроки · Победа, поражение и ничья.
          Разница мячей пока не влияет на рейтинг. Порядок учитывает неопределённость оценки; для
          надёжного подбора пока мало игр, поэтому этот способ помечен как эксперимент.
        </p>
        <p className="muted caption">
          Шкала начинается с 1500: рейтинг = 1500 + 10 × (μ − 3σ). μ — оценка силы, σ —
          неопределённость.
        </p>
      </details>
      <label className="compact-minimum">
        Игр больше
        <input
          type="number"
          min="0"
          value={minimumGames}
          onChange={(e) => setMinimumGames(e.target.value)}
        />
      </label>
      {error && <p className="alert error">{error}</p>}
      {board?.players.length === 0 && <p>Истории завершённых матчей пока нет.</p>}
      {board && board.players.length > 0 && !players.length && (
        <p>По выбранным фильтрам игроки не найдены.</p>
      )}
      {players.length > 0 && (
        <>
          <div className="game-rating-list">
            {(expanded ? players : players.slice(0, 10)).map((player) => (
              <div className="game-rating-row" key={player.player_id}>
                <span className="muted">
                  {qualifiedPlayers.findIndex(
                    (candidate) => candidate.player_id === player.player_id,
                  ) + 1}
                </span>
                <button className="button ghost compact" onClick={() => onPlayer(player.player_id)}>
                  {player.alias}
                </button>
                <span>{player.games} игр</span>
                <details className="rating-details">
                  <summary>{player.rating.toLocaleString('ru-RU')}</summary>
                  <small>
                    μ {score(player.mu)} · σ {score(player.sigma)}
                  </small>
                </details>
              </div>
            ))}
          </div>
          {players.length > 10 && (
            <button className="button ghost compact" onClick={() => setExpanded(!expanded)}>
              {expanded ? 'Свернуть' : `Показать всех (${players.length})`}
            </button>
          )}
        </>
      )}
    </section>
  )
}

export function RatingAverages({ player }: { player: Player }) {
  return (
    <div className="rating-averages" aria-label={`Средние оценки: ${player.alias}`}>
      <span>
        Полевой:{' '}
        <b>
          <RatingMark kind="attack" /> {score(player.ratings?.field.attack)}
        </b>{' '}
        ·{' '}
        <b>
          <RatingMark kind="defense" /> {score(player.ratings?.field.defense)}
        </b>
      </span>
      <span>
        Вратарь:{' '}
        <b>
          <RatingMark kind="defense" /> {score(player.ratings?.keeper.defense)}
        </b>
      </span>
      {player.ratings?.field.count !== undefined && (
        <small>
          Оценивших: полевой {player.ratings.field.count}, вратарь {player.ratings.keeper.count}
        </small>
      )}
      <CommunityRatingExplanation />
    </div>
  )
}

function ScoreInputs({
  position,
  attack,
  defense,
  setAttack,
  setDefense,
  disabled = false,
}: {
  position: Position
  attack: string
  defense: string
  setAttack: (v: string) => void
  setDefense: (v: string) => void
  disabled?: boolean
}) {
  return (
    <div className="rating-inputs">
      {position === 'field' && (
        <label>
          Атака · 0–5
          <input
            aria-label="Оценка атаки"
            inputMode="decimal"
            type="text"
            required
            pattern="[0-5]([.,][0-9])?"
            value={attack}
            onChange={(e) => setAttack(e.target.value)}
            disabled={disabled}
            placeholder="Например, 4,5"
          />
        </label>
      )}
      <label>
        Защита · 0–5
        <input
          aria-label="Оценка защиты"
          inputMode="decimal"
          type="text"
          required
          pattern="[0-5]([.,][0-9])?"
          value={defense}
          onChange={(e) => setDefense(e.target.value)}
          disabled={disabled}
          placeholder="Например, 3,2"
        />
      </label>
    </div>
  )
}

type Review = Average & {
  withdrawn?: boolean
  revision: number
  at: string
  source?: 'sheet'
  attack_weight?: number | null
  defense_weight?: number | null
}
type ReviewData = {
  own: Review | null
  imported_own?: Average
  averages: Average
  reviews?: (Review & { author: string; author_id: number; history: Review[] })[]
}

export function RatingFlow({
  me,
  players,
  target,
  run,
  busy,
  refresh,
}: {
  me: Player
  players: Player[]
  target: number | null
  run: Run
  busy: boolean
  refresh: () => Promise<void>
}) {
  const rateable = players.filter((p) => !p.shared_keeper)
  const eligible = rateable.filter((p) => p.id !== me.id)
  const key = `fczhk-rating-progress:${me.id}`
  const [position, setPosition] = useState<Position>(() =>
    localStorage.getItem(`${key}:position`) === 'keeper' ? 'keeper' : 'field',
  )
  const [playerId, setPlayerId] = useState<number | null>(() => {
    const saved = target ?? Number(localStorage.getItem(key))
    return rateable.some((p) => p.id === saved) ? saved : (eligible[0]?.id ?? null)
  })
  const [done, setDone] = useState(false)
  const [loaded, setData] = useState<ReviewData | null>(null)
  const [loadedKey, setLoadedKey] = useState('')
  const data = loadedKey === `${playerId}:${position}` ? loaded : null
  const drafts = useRatingDrafts(me.id)
  const entry = ratingEntry(drafts, playerId ?? 0, position)
  const current =
    (entry.confirmed?.revision ?? -1) > (data?.own?.revision ?? -1) ? entry.confirmed : data?.own
  const values = entry.draft ?? {
    playerId: playerId ?? 0,
    alias: rateable.find((p) => p.id === playerId)?.alias ?? '',
    position,
    attack: ratingInput(current?.attack),
    defense: ratingInput(current?.defense),
    revision: current?.revision ?? 0,
  }
  const { attack, defense } = values
  const setAttack = (value: string) => changeRatingDraft(me.id, { ...values, attack: value })
  const setDefense = (value: string) => changeRatingDraft(me.id, { ...values, defense: value })
  busy = busy || Boolean(entry.saving)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const person = rateable.find((p) => p.id === playerId)
  const index = eligible.findIndex((p) => p.id === playerId)
  useEffect(() => {
    let active = true
    setData(null)
    setError('')
    if (!person) return
    void api<ReviewData>(`/players/${person.id}/ratings/${position}`)
      .then((value) => {
        if (!active) return
        setData(value)
        setLoadedKey(`${playerId}:${position}`)
      })
      .catch((e) => {
        if (active) setError((e as Error).message)
      })
    return () => {
      active = false
    }
  }, [playerId, position, reload])
  const next = () => {
    const nextPerson = eligible[index + 1]
    if (!nextPerson) {
      setDone(true)
      localStorage.removeItem(key)
    } else {
      setPlayerId(nextPerson.id)
      localStorage.setItem(key, String(nextPerson.id))
    }
  }
  if (!eligible.length && !person) return <p>Пока нет других игроков в каталоге.</p>
  if (done)
    return (
      <div className="rating-finished">
        <h3>Список пройден</h3>
        <p>Пропущенные оценки не изменены. К любому игроку можно вернуться позже.</p>
        <button
          className="button"
          onClick={() => {
            setDone(false)
            setPlayerId(eligible[0]?.id ?? null)
          }}
        >
          Начать заново
        </button>
      </div>
    )
  return (
    <div className="rating-flow">
      <RatingDraftBar actor={me.id} refresh={refresh} />
      <p className="muted caption">
        От 0 до 5 с шагом 0,1. Пустое значение — не ноль. Свои оценки можно изменить; оценки других
        игроков с именами авторов доступны в профиле.
      </p>
      <label>
        Оцениваемый игрок
        <select
          value={person?.id ?? ''}
          disabled={busy}
          onChange={(e) => setPlayerId(Number(e.target.value))}
        >
          {!person && <option value="">Выберите игрока</option>}
          {(me.is_admin ? rateable : eligible).map((p) => (
            <option key={p.id} value={p.id}>
              {p.alias}
            </option>
          ))}
        </select>
      </label>
      <div className="segments" aria-label="Амплуа для оценки">
        <button
          className={position === 'field' ? 'active' : ''}
          disabled={busy}
          onClick={() => {
            setPosition('field')
            localStorage.setItem(`${key}:position`, 'field')
          }}
        >
          Полевой
        </button>
        <button
          className={position === 'keeper' ? 'active' : ''}
          disabled={busy}
          onClick={() => {
            setPosition('keeper')
            localStorage.setItem(`${key}:position`, 'keeper')
          }}
        >
          Вратарь
        </button>
      </div>
      {person && (
        <>
          <div className="rating-subject">
            <div>
              <PlayerAvatar player={person} />
              <span className="eyebrow">
                {target ? 'КАРТОЧКА ИГРОКА' : `${Math.max(0, index) + 1} / ${eligible.length}`}
              </span>
              <h3>
                <PlayerName playerId={person.id} alias={person.alias} />
              </h3>
            </div>
            <span className="tag">
              Средние:{' '}
              <RatingPair
                attack={data?.averages.attack ?? null}
                defense={data?.averages.defense ?? null}
                keeper={position === 'keeper'}
              />
            </span>
          </div>
          {error && (
            <div className="alert error" role="alert">
              {error}
              <button onClick={() => setReload((x) => x + 1)}>Обновить оценки</button>
            </div>
          )}
          {!data && !error && <p role="status">Загружаем оценки…</p>}
          {data && person.id !== me.id && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void run(async () => {
                  if (!entry.draft) changeRatingDraft(me.id, values)
                  if (await saveRatingDraft(me.id, person.id, position)) {
                    await refresh()
                    setReload((x) => x + 1)
                    if (!target) next()
                  }
                })
              }}
            >
              <RatingDraftFeedback actor={me.id} player={person.id} position={position} />
              <ScoreInputs
                position={position}
                attack={attack}
                defense={defense}
                setAttack={setAttack}
                setDefense={setDefense}
                disabled={busy}
              />
              {current && !current.withdrawn && (
                <p className="muted caption">
                  Ваша предыдущая оценка будет заменена, а не добавлена второй раз.
                </p>
              )}
              {!data.own && data.imported_own && (
                <p className="muted caption">
                  Ваша оценка из таблицы:{' '}
                  <RatingPair
                    attack={data.imported_own.attack ?? null}
                    defense={data.imported_own.defense ?? null}
                    keeper={position === 'keeper'}
                  />
                  . Новая оценка заменит её в общем зачёте.
                </p>
              )}
              {position === 'keeper' && (
                <p className="muted caption">
                  Защита вратаря — для информации, в подборе команд не участвует.
                </p>
              )}
              <div className="inline wrap">
                <button className="button" type="submit" disabled={busy}>
                  {target ? 'Сохранить оценку' : 'Сохранить и дальше'}
                </button>
                <button className="button secondary" type="button" disabled={busy} onClick={next}>
                  Пропустить
                </button>
                <button
                  className="button ghost compact"
                  type="button"
                  disabled={busy}
                  onClick={() => setReload((x) => x + 1)}
                >
                  Обновить
                </button>
              </div>
              {((current && !current.withdrawn) || (!current && data.imported_own)) && (
                <RatingDelete
                  actor={me.id}
                  player={person.id}
                  alias={person.alias}
                  position={position}
                  revision={current?.revision ?? 0}
                  refresh={async () => {
                    setReload((x) => x + 1)
                    await refresh()
                  }}
                />
              )}
              {current?.withdrawn && (
                <p role="status" className="muted caption">
                  Ваша оценка удалена. Можно оценить заново.
                </p>
              )}
            </form>
          )}
          {person.id === me.id && <p>Вы можете посмотреть оценки, но не оценивать себя.</p>}
          {me.is_admin && data?.reviews && (
            <details className="rating-review-list">
              <summary>Все оценки и история · {data.reviews.length}</summary>
              {data.reviews.length === 0 && <p className="muted">Оценок пока нет.</p>}
              {data.reviews.map((review) => (
                <div className="rating-review" key={review.author_id}>
                  <strong>
                    <PlayerName playerId={review.author_id} alias={review.author} />
                    {review.source === 'sheet' ? ' · из таблицы' : ''}
                  </strong>
                  {review.withdrawn ? (
                    <p className="muted caption">Оценка удалена автором</p>
                  ) : review.defense !== null ? (
                    <ReviewRatings
                      review={{ ...review, defense: review.defense }}
                      keeper={position === 'keeper'}
                    />
                  ) : (
                    <RatingPair
                      attack={review.attack ?? null}
                      defense={review.defense ?? null}
                      keeper={position === 'keeper'}
                    />
                  )}
                  {review.source !== 'sheet' && (
                    <details>
                      <summary>История изменений</summary>
                      {review.history.map((h) => (
                        <p className="muted caption" key={h.revision}>
                          #{h.revision} ·{' '}
                          {new Date(h.at).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })}{' '}
                          МСК ·{' '}
                          {h.withdrawn ? (
                            'Оценка удалена автором'
                          ) : (
                            <RatingPair
                              attack={h.attack ?? null}
                              defense={h.defense ?? null}
                              keeper={position === 'keeper'}
                            />
                          )}
                        </p>
                      ))}
                    </details>
                  )}
                </div>
              ))}
            </details>
          )}
        </>
      )}
    </div>
  )
}

export function TemporaryRatings({
  match: m,
  run,
  busy,
}: {
  match: Match
  run: Run
  busy: boolean
}) {
  const [chosen, setChosen] = useState<number | null>(null)
  const r = m.registrations.find((r) => r.id === chosen)
  const eligible = m.registrations.filter((r) => r.rating.source !== 'community')
  return (
    <details className="temporary-ratings">
      <summary>
        Рейтинги на эту игру{eligible.length ? ` · ${eligible.length} без оценок сообщества` : ''}
      </summary>
      <p className="muted caption">
        Только для гостей и игроков без оценок сообщества. Не переходят на следующую игру.
        Появившиеся оценки сообщества имеют приоритет до утверждения.
      </p>
      {m.status === 'approved' && (
        <p className="muted">Рейтинги утвержденных составов зафиксированы.</p>
      )}
      {eligible.map((entry) => (
        <div className="temporary-rating-row" key={entry.id}>
          <span>
            <PlayerName playerId={entry.player_id} alias={entry.alias} />
            <small>
              <RatingPair
                attack={entry.rating.attack}
                defense={entry.rating.defense}
                keeper={entry.position === 'keeper'}
              />
            </small>
          </span>
          <button
            className="button secondary compact"
            aria-label={`Рейтинг на игру: ${entry.alias}`}
            disabled={busy || m.status === 'approved'}
            onClick={() => setChosen(entry.id)}
          >
            Оценить
          </button>
        </div>
      ))}
      {r && m.status !== 'approved' && (
        <TemporaryForm
          key={`${m.id}:${r.id}:${r.rating.source}`}
          entry={r}
          busy={busy}
          close={() => setChosen(null)}
          save={(attack, defense) =>
            run(async () => {
              await api(`/matches/${m.id}/registrations/${r.id}/rating`, 'PUT', {
                version: m.version,
                position: r.position,
                attack: r.position === 'field' ? attack : null,
                defense,
              })
              setChosen(null)
            }, 'Рейтинг сохранен только для этой игры')
          }
        />
      )}
    </details>
  )
}

function TemporaryForm({
  entry,
  save,
  busy,
  close,
}: {
  entry: Entry
  save: (a: string, d: string) => Promise<void>
  busy: boolean
  close: () => void
}) {
  const [attack, setAttack] = useState(
    entry.rating.attack == null ? '' : String(entry.rating.attack),
  )
  const [defense, setDefense] = useState(
    entry.rating.defense == null ? '' : String(entry.rating.defense),
  )
  return (
    <form
      className="temporary-form"
      aria-label={`Временный рейтинг: ${entry.alias}`}
      onSubmit={(e) => {
        e.preventDefault()
        void save(attack, defense)
      }}
    >
      <h3>
        <PlayerName playerId={entry.player_id} alias={entry.alias} /> · только эта игра
      </h3>
      <ScoreInputs
        position={entry.position}
        attack={attack}
        defense={defense}
        setAttack={setAttack}
        setDefense={setDefense}
        disabled={busy}
      />
      <div className="inline">
        <button className="button" type="submit" disabled={busy}>
          Сохранить на игру
        </button>
        <button className="button ghost" type="button" disabled={busy} onClick={close}>
          Отмена
        </button>
      </div>
    </form>
  )
}

export function TeamMeans({ summary }: { summary: BalanceSummary | null | undefined }) {
  if (!summary)
    return <p className="muted caption">Снимок рейтингов для этого состава отсутствует.</p>
  return (
    <div className="balance-summary">
      <div className="balance-means">
        {(['white', 'black'] as const).map((team) => (
          <div key={team}>
            <strong>
              {team === 'white' ? '⚪ Белые' : '⚫ Черные'} · {summary[team].count} полевых
            </strong>
            <span>
              Атака <b>{score(summary[team].attack)}</b> · Защита{' '}
              <b>{score(summary[team].defense)}</b>
            </span>
          </div>
        ))}
      </div>
      <p className="muted caption">
        Δ атаки {score(summary.attack_gap)} · Δ защиты {score(summary.defense_gap)} · Дисбаланс{' '}
        <b>{score(summary.cost)}</b>
        {summary.unassigned > 0 && ` · Не распределены: ${summary.unassigned}`}
      </p>
      {summary.cost === null && (
        <p className="muted caption">
          Средние появятся, когда обе команды непустые и у всех их полевых есть рейтинги. Пропуски
          не считаются нулями.
        </p>
      )}
    </div>
  )
}

export function AutomaticTeams({ match: m, run, busy }: { match: Match; run: Run; busy: boolean }) {
  const [runs, setRuns] = useState<BalanceRun[]>([])
  const [settings, setSettings] = useState<BalanceRun['settings'] | null>(null)
  const [error, setError] = useState('')
  const [confirmReset, setConfirmReset] = useState(false)
  const [preview, setPreview] = useState<{ runId: number; index: number } | null>(null)
  const [browsingRun, setBrowsingRun] = useState<number | null>(null)
  useEffect(() => {
    let active = true
    setError('')
    void Promise.all([
      api<BalanceRun[]>(`/matches/${m.id}/balance`),
      api<BalanceRun['settings']>('/balance/settings'),
    ])
      .then(([result, defaults]) => {
        if (active) {
          setRuns(result)
          setSettings((current) => current ?? defaults)
        }
      })
      .catch((e) => {
        if (active) setError((e as Error).message)
      })
    return () => {
      active = false
    }
  }, [m])
  const latest = runs[0]
  const chosenVariant =
    latest &&
    m.team_ratings.run_id === latest.id &&
    ['auto', 'auto-game'].includes(m.team_ratings.method)
      ? (m.team_ratings.variant ?? null)
      : null
  const browsing =
    chosenVariant === null || browsingRun === latest?.id || latest?.stale || m.team_ratings.stale
  const variantIndex =
    !browsing && chosenVariant !== null
      ? chosenVariant
      : preview && preview.runId === latest?.id
        ? preview.index
        : 0
  const missing = m.registrations.filter(
    (r) => r.selected && r.position === 'field' && r.rating.source === 'missing',
  )
  return (
    <section className="panel auto-teams">
      <div className="section-title">
        <div>
          <div className="eyebrow">БАЛАНС И РАЗНООБРАЗИЕ</div>
          <h2>Подобрать команды</h2>
        </div>
        <span className="tag">До 3 вариантов</span>
      </div>
      <p className="muted caption">Вратарей назначаете вручную.</p>
      {error && (
        <p role="alert" className="alert error">
          {error}
        </p>
      )}
      {settings?.method !== 'game' && missing.length > 0 && (
        <p className="alert" role="status">
          Сначала задайте рейтинги на игру:{' '}
          {missing.map((r, index) => (
            <span key={r.id}>
              {index > 0 && ', '}
              <PlayerName playerId={r.player_id} alias={r.alias} />
            </span>
          ))}
          .
        </p>
      )}
      {settings && browsing && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void run(async () => {
              const result = await api<BalanceRun>(`/matches/${m.id}/balance`, 'POST', {
                version: m.version,
                settings,
              })
              setRuns((current) => [result, ...current.filter((r) => r.id !== result.id)])
              setPreview({ runId: result.id, index: 0 })
              setBrowsingRun(null)
            }, 'Варианты рассчитаны. Выбор еще не утвержден.')
          }}
        >
          <label>
            Способ подбора
            <select
              value={settings.method ?? 'community'}
              onChange={(e) =>
                setSettings({ ...settings, method: e.target.value as 'community' | 'game' })
              }
            >
              <option value="community">Оценки сообщества</option>
              <option value="game">OpenSkill · эксперимент</option>
            </select>
          </label>
          <details className="balance-settings">
            <summary>Настройки подбора</summary>
            <p className="muted caption">
              Стартовые значения предварительные. Допуск — прибавка к минимальному дисбалансу;
              автоматически расширяется только до указанного предела.
            </p>
            <div className="rating-inputs">
              <label>
                Начальный допуск
                <input
                  type="number"
                  min="0"
                  max="10"
                  step="0.01"
                  required
                  value={settings.epsilon}
                  onChange={(e) => setSettings({ ...settings, epsilon: e.target.value })}
                />
              </label>
              <label>
                Максимальный допуск
                <input
                  type="number"
                  min="0"
                  max="10"
                  step="0.01"
                  required
                  value={settings.max_epsilon}
                  onChange={(e) => setSettings({ ...settings, max_epsilon: e.target.value })}
                />
              </label>
              <label>
                Шаг расширения
                <input
                  type="number"
                  min="0.01"
                  max="10"
                  step="0.01"
                  required
                  value={settings.epsilon_step}
                  onChange={(e) => setSettings({ ...settings, epsilon_step: e.target.value })}
                />
              </label>
              <label>
                Минимум сменивших команду
                <input
                  type="number"
                  min="1"
                  max="8"
                  step="1"
                  placeholder="Авто: 6 для 16 полевых"
                  value={settings.min_distance ?? ''}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      min_distance: e.target.value === '' ? null : Number(e.target.value),
                    })
                  }
                />
              </label>
            </div>
          </details>
          <button
            className="button"
            type="submit"
            disabled={busy || (settings.method !== 'game' && missing.length > 0)}
          >
            {busy ? 'Подождите…' : 'Рассчитать варианты'}
          </button>
        </form>
      )}
      {latest && (
        <div className="balance-results">
          {(latest.stale || m.team_ratings.stale) && (
            <p className="alert error" role="alert">
              Список или рейтинги изменились. Рассчитайте варианты заново.
            </p>
          )}
          {latest.result.warnings.map((w) => (
            <p className="alert" key={w}>
              {w}
            </p>
          ))}
          {browsing ? (
            <div className="variant-switcher" role="group" aria-label="Варианты составов">
              {latest.result.variants.map((_, i) => (
                <button
                  className="button secondary compact"
                  key={i}
                  aria-label={`Показать вариант ${i + 1}`}
                  aria-pressed={variantIndex === i}
                  onClick={() => setPreview({ runId: latest.id, index: i })}
                >
                  {i + 1}
                </button>
              ))}
            </div>
          ) : (
            <div className="section-title">
              <span className="tag">Выбранный вариант</span>
              <button
                className="button ghost compact"
                onClick={() => {
                  setPreview({ runId: latest.id, index: chosenVariant! })
                  setBrowsingRun(latest.id)
                }}
              >
                Другой вариант
              </button>
            </div>
          )}
          {latest.result.variants.slice(variantIndex, variantIndex + 1).map((variant) => (
            <article
              className="balance-variant"
              aria-label={`Вариант ${variantIndex + 1}`}
              key={`${latest.id}:${variantIndex}`}
            >
              <div className="section-title">
                <h3>Вариант {variantIndex + 1}</h3>
                <span className="tag">
                  {variant.game_rating
                    ? `Δ силы ${score(variant.game_rating.mu_gap)}`
                    : `Дисбаланс ${score(variant.summary.cost)}`}
                </span>
              </div>
              <div className="variant-names">
                {(['white', 'black'] as const).map((team) => (
                  <div key={team}>
                    <h4>{team === 'white' ? 'Белые' : 'Черные'}</h4>
                    <small className="muted variant-team-summary">
                      {variant.game_rating ? (
                        `Сумма μ: ${score(team === 'white' ? variant.game_rating.white_total : variant.game_rating.black_total)}`
                      ) : (
                        <>
                          Средние:{' '}
                          <RatingPair
                            attack={variant.summary[team].attack}
                            defense={variant.summary[team].defense}
                          />
                        </>
                      )}
                    </small>
                    {latest.inputs
                      .filter((r) => variant.assignments[r.registration_id] === team)
                      .map((r) => {
                        const community = r.community ?? (r.source === 'community' ? r : null)
                        const temporary = r.temporary ?? (r.source === 'temporary' ? r : null)
                        const rating = temporary ?? community
                        return (
                          <div className="variant-player" key={r.registration_id}>
                            <PlayerName
                              playerId={
                                m.registrations.find((p) => p.id === r.registration_id)?.player_id
                              }
                              alias={r.alias}
                            />
                            {rating && (
                              <small title={temporary ? 'Оценка на эту игру' : 'Оценка сообщества'}>
                                <RatingPair attack={rating.attack} defense={rating.defense} />
                                {temporary ? ' · на игру' : ''}
                              </small>
                            )}
                          </div>
                        )
                      })}
                  </div>
                ))}
              </div>
              {browsing && (
                <button
                  className="button secondary"
                  disabled={busy || latest.stale}
                  onClick={() =>
                    void run(async () => {
                      await api(`/matches/${m.id}/balance/${latest.id}/apply`, 'POST', {
                        version: m.version,
                        variant: variantIndex,
                      })
                      setBrowsingRun(null)
                    }, 'Вариант перенесен в черновик. Назначьте вратарей и утвердите команды.')
                  }
                >
                  Выбрать вариант {variantIndex + 1}
                </button>
              )}
            </article>
          ))}
          <details>
            <summary>Подробности расчёта</summary>
            <p className="muted caption">
              {latest.settings.method === 'game'
                ? 'Экспериментальный OpenSkill сравнивает сумму ожидаемой силы полевых. Разница мячей пока не используется.'
                : 'Меньший рейтинг делим пополам; при равенстве уменьшаем защиту. Сравниваем средние полевых.'}
            </p>
            <p className="muted caption">
              Расчет #{latest.id} · Перебрано {latest.result.partition_count} разбиений · В пределах
              допуска {latest.result.pool_count}.{' '}
              {latest.settings.method === 'game' ? 'Лучшая Δ силы' : 'Лучший дисбаланс'}{' '}
              {score(latest.result.minimum_cost)} · Использован допуск{' '}
              {score(latest.result.epsilon_used)} · Минимальное различие{' '}
              {latest.result.min_distance}
            </p>
            {latest.result.distances[variantIndex]?.map((distance, i) =>
              i === variantIndex ? null : (
                <p className="caption" key={i}>
                  С вариантом {i + 1}: {distance} сменивших команду
                </p>
              ),
            )}
            <p className="muted caption">
              Смена цветов не считается отличием. Поиск разных вариантов эвристический, без гарантии
              глобального максимума разнообразия.
            </p>
            <details>
              <summary>Рейтинги, использованные в расчете</summary>
              {latest.inputs.map((r) => (
                <p className="caption" key={r.registration_id}>
                  <PlayerName
                    playerId={m.registrations.find((p) => p.id === r.registration_id)?.player_id}
                    alias={r.alias}
                  />
                  :{' '}
                  {latest.settings.method === 'game' ? (
                    `μ ${score(r.game_mu)} · σ ${score(r.game_sigma)} · ${r.game_count} игр`
                  ) : (
                    <>
                      <RatingPair attack={r.attack} defense={r.defense} /> ·{' '}
                      {r.source === 'temporary' ? 'на эту игру' : 'среднее сообщества'}
                    </>
                  )}
                </p>
              ))}
            </details>
          </details>
          {runs.length > 1 && (
            <details>
              <summary>Предыдущие расчеты · {runs.length - 1}</summary>
              {runs.slice(1).map((r) => (
                <p className="caption" key={r.id}>
                  #{r.id} ·{' '}
                  {new Date(r.created_at).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })}{' '}
                  МСК · {r.stale ? 'Устарел' : 'Сохранен'} · {r.result.variants.length} вариант(а),
                  допуск {score(r.result.epsilon_used)}
                </p>
              ))}
            </details>
          )}
        </div>
      )}
      <div className="manual-reset">
        <button className="button ghost" disabled={busy} onClick={() => setConfirmReset(true)}>
          Распределить вручную с нуля
        </button>
        {confirmReset && (
          <div className="alert">
            <p>Текущие назначения и утверждение будут сброшены. История сохранится.</p>
            <div className="inline wrap">
              <button
                className="button secondary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await api(`/matches/${m.id}/teams`, 'PUT', {
                      version: m.version,
                      reset: true,
                      assignments: Object.fromEntries(
                        m.registrations.filter((r) => r.selected).map((r) => [r.id, null]),
                      ),
                    })
                    setConfirmReset(false)
                  }, 'Ручной черновик очищен')
                }
              >
                Начать вручную
              </button>
              <button
                className="button ghost"
                disabled={busy}
                onClick={() => setConfirmReset(false)}
              >
                Не сбрасывать
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  )
}

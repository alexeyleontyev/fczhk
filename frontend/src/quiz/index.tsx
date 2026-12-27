import { GamePictures } from './attachment'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { Maximize2, Monitor, Timer, Users } from 'lucide-react'
import { fetchJson as api, ApiError } from '../api'
import { Button } from '../ui'
import type { Player } from '../types'
import { Library } from './editor'
import { OpeningBoard, OpeningRemote } from './opening'
import { Controls, PermissionsPanel, Review, SheetProgress, TeamList } from './host'
import { CommaText, Sheet, Solution, Task, HostNote } from './sheet'
import {
  commaRule,
  modes,
  signed,
  type Execute,
  type Game,
  type Opening,
  type Screen,
} from './types'
import { BoardHeader, BoardQuestion, quantity } from './board'
import { PlayerVideo, VideoPlayer } from './video'
import styles from './quiz.css?inline'
import boardStyles from './board.css?inline'

type Summary = { id: number; title: string; created_at: string; testing: boolean; active: boolean }
type Props = {
  me: Player
  players: Player[]
  screen: string
  navigate: (s: string) => void
  refresh: () => Promise<void>
}

const phases = {
  lobby: 'Сбор команд',
  intro: 'Правила',
  play: 'Идёт раунд',
  extra: 'Проверка бланков командами',
  review: 'Проверка ведущим',
  recap: 'Повтор вопроса',
  reveal: 'Разбор',
  table: 'Итоги раунда',
  finished: 'Итоги игры',
}
function Clock({ g, board = false }: { g: Game; board?: boolean }) {
  const [stamp, set] = useState(Date.now())
  const offset = useRef(0)
  useEffect(() => {
    offset.current = g.server_time - Date.now() / 1000
    set(Date.now())
  }, [g.server_time])
  useEffect(() => {
    const timer = setInterval(() => set(Date.now()), 250)
    return () => clearInterval(timer)
  }, [])
  const now = g.paused_at ?? stamp / 1000 + offset.current
  const urgent = (ts: number) => board && g.paused_at === null && ts - now <= 5 && ts > now
  const time = (ts: number) => {
    const remaining = Math.max(0, Math.ceil(ts - now))
    return (
      String(Math.floor(remaining / 60)).padStart(2, '0') +
      ':' +
      String(remaining % 60).padStart(2, '0')
    )
  }
  return (
    <div className="q-clock">
      {g.paused_at !== null && <strong>Пауза</strong>}
      {g.deadline !== null && (
        <div data-urgent={urgent(g.deadline)}>
          {board && g.phase === 'play' && g.limit === null && <Timer aria-label="На вопрос" />}
          <small>
            {g.phase === 'extra'
              ? 'До сдачи'
              : g.phase === 'table'
                ? 'Перерыв'
                : g.phase === 'play'
                  ? 'Вопрос'
                  : phases[g.phase]}
          </small>
          <b>{time(g.deadline)}</b>
        </div>
      )}
      {g.phase === 'play' &&
        g.deadline !== null &&
        now >= g.deadline &&
        !g.auto &&
        g.index + 1 < g.count && <small>Ждём ведущего</small>}
      {g.limit !== null && (
        <div data-urgent={urgent(g.limit)}>
          <small>Раунд</small>
          <b>{time(g.limit)}</b>
        </div>
      )}
    </div>
  )
}

function CommaIntro({ g }: { g: Game }) {
  const rate = g.comma_scoring[0]
  const rules: [string, number][] = [
    ['Правильная запятая', rate.points],
    ['Лишняя запятая', -rate.penalty],
    ['Пропущенная запятая', -rate.missed_penalty],
  ]
  return (
    <section className="q-task q-comma-intro">
      <div className="q-comma-time">
        <Timer aria-hidden="true" size="1.15em" />
        {g.total % 60 === 0
          ? quantity(g.total / 60, 'минута', 'минуты', 'минут')
          : quantity(g.total, 'секунда', 'секунды', 'секунд')}
      </div>
      <h2>{g.rules || 'Расставьте запятые'}</h2>
      <dl>
        {rules.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>
              {value > 0 ? '+' : value < 0 ? '−' : ''}
              {quantity(Math.abs(value), 'балл', 'балла', 'баллов')}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

function Table({ g, overlay = false }: { g: Game; overlay?: boolean }) {
  const totals = overlay || g.teams.some((t) => t.score !== undefined)
  const round = g.teams.some((t) => t.round_score !== undefined)
  if (!round && !totals) return <h2 className="q-intermission">Раунд «{g.round_title}» завершён</h2>
  const completed = g.round + Number(g.phase === 'table' || g.phase === 'finished')
  const title =
    g.phase === 'finished'
      ? 'Итоги игры'
      : overlay
        ? completed
          ? 'Общие очки после ' + completed + '-го раунда'
          : 'Общие очки до первого итога'
        : (totals ? 'После раунда «' : 'Результаты раунда «') + g.round_title + '»'
  return (
    <section
      className={overlay ? 'q-board-totals' : undefined}
      data-one-score={!round || !totals || undefined}
      style={{ '--team-count': Math.max(1, g.teams.length) } as CSSProperties}
    >
      <h2>{title}</h2>
      {!g.teams.length && <p>Пока нет команд</p>}
      <div className="q-standing">
        <span>№</span>
        <span>{g.individual ? 'Игрок' : 'Команда'}</span>
        {round && <span>Раунд</span>}
        {totals && <span>Всего</span>}
      </div>
      {g.teams.map((t) => (
        <div key={t.id} className={'q-standing ' + (t.place === 1 ? 'winner' : '')}>
          <strong>{t.place}</strong>
          <strong>{t.name}</strong>
          {t.round_score !== undefined && <span>{signed(t.round_score)}</span>}
          {totals && <strong>{t.score}</strong>}
        </div>
      ))}
    </section>
  )
}

function Presentation({ g, execute, busy }: { g: Game; execute?: Execute; busy: boolean }) {
  if (g.phase === 'review') return execute ? null : <h2>Бланки сданы. Ведущий проверяет ответы.</h2>
  if (!execute) return <BoardQuestion g={g} />
  const reveal = g.phase === 'reveal'
  const i = reveal ? g.index : g.presented
  const q = g.questions[i]
  return (
    <section className="q-task">
      {!reveal && g.phase !== 'recap' && g.questions.length > 1 && (
        <div className="q-actions">
          <small>На общем экране</small>
          {g.questions.map((_, n) => (
            <button
              key={n}
              className="q-pick"
              aria-pressed={i === n}
              disabled={busy}
              onClick={() =>
                void execute('control', { version: g.version, action: 'present', question: n })
              }
            >
              {n + 1}
            </button>
          ))}
        </div>
      )}
      <HostNote q={q} />
      <Task q={q} game={g.id} />
      {q.media
        .filter((m) => !m.mime.startsWith('image/'))
        .map((m) => (
          <VideoPlayer key={m.id} media={m} game={g} execute={execute} busy={busy} />
        ))}
      {reveal ? (
        <Solution q={q} progress={g.comma_progress} />
      ) : (
        <>
          {q.words && (
            <p className="q-passage">
              <CommaText q={q} />
            </p>
          )}
          <div className="q-pairs">
            {[q.items, q.options].map(
              (list, i) =>
                list.length > 0 && (
                  <div key={i}>
                    {list.map((x, n) => (
                      <div className="q-pick" key={x}>
                        {q.kind === 'single' || q.kind === 'multiple'
                          ? String.fromCharCode(1040 + n)
                          : n + 1}
                        . {x}
                      </div>
                    ))}
                  </div>
                ),
            )}
          </div>
          {g.phase !== 'recap' && (
            <p className="q-submitted-count">
              Сдали бланк {g.submitted.length} из {g.teams.length}
            </p>
          )}
        </>
      )}
    </section>
  )
}

function Live({
  id,
  display,
  me,
  people,
  reload,
  refreshAccess,
}: {
  id: number
  display: Screen
  me: Player
  people: Player[]
  reload: () => void
  refreshAccess: () => void
}) {
  const [game, set] = useState<Game | Opening>()
  const [error, fail] = useState(''),
    [connection, warn] = useState(''),
    [busy, wait] = useState(false)
  const host = display === 'host',
    board = display === 'board'
  const path = '/quiz/games/' + id
  const finished = game?.phase === 'finished'
  useEffect(() => {
    if (finished || busy) return
    let current = game
    let timer: ReturnType<typeof setTimeout>
    let pending: AbortController | undefined
    async function read(immediate = false) {
      clearTimeout(timer)
      pending?.abort()
      if (document.hidden) return
      pending = new AbortController()
      const { signal } = pending
      const query = new URLSearchParams({ display })
      if (!immediate && current?.cursor) {
        // Keep answer progress fresh without broadcasting every keystroke.
        // Automatic transitions use the server clock even when the host is idle.
        const state = current
        const playing = state.phase === 'play' || state.phase === 'extra'
        let ms = display !== 'board' && playing ? 1150 : 4000
        if (playing && state.paused_at === null) {
          for (const due of [state.deadline, state.limit]) {
            if (due && due > state.server_time)
              ms = Math.min(ms, Math.ceil((due - state.server_time) * 1000))
          }
        }
        const step =
          state.phase === 'reveal' && state.paused_at === null && state.comma_progress?.next_at
        if (step) ms = Math.min(ms, Math.max(20, Math.ceil((step - state.server_time) * 1000)))
        query.set('since', current.cursor)
        query.set('wait_ms', String(ms))
      }
      try {
        const next = await api<Game | Opening>(path + '?' + query, 'GET', undefined, signal)
        if (signal.aborted) return
        current = next
        set((old) => (!old || next.server_time >= old.server_time ? next : old))
        warn('')
        if (next.phase !== 'finished') timer = setTimeout(read, next.cursor ? 0 : 1200)
      } catch (e) {
        if (signal.aborted) return
        if (e instanceof ApiError && [403, 404].includes(e.status)) {
          set(undefined)
          refreshAccess()
          reload()
        } else {
          warn((e as Error).message)
          timer = setTimeout(() => void read(true), 1200)
        }
      }
    }
    const resume = () => void read(true)
    void read()
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      clearTimeout(timer)
      pending?.abort()
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [path, display, busy, finished])
  const execute: Execute = async (action, body, method = 'POST') => {
    if (busy) return
    wait(true)
    fail('')
    try {
      await api(path + '/' + action, method, body)
      if (game?.phase === 'opening' && 'action' in body && body.action === 'cancel') {
        reload()
        return
      }
      const next = await api<Game | Opening>(path + '?display=' + display)
      set((old) => (!old || next.server_time >= old.server_time ? next : old))
      if (game?.phase === 'opening' && next.phase === 'lobby') {
        refreshAccess()
        window.scrollTo(0, 0)
      }
      if (next.phase === 'finished') reload()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  if (!game && board)
    return (
      <div className="q-opening-stage" role="status">
        {connection}
      </div>
    )
  if (!game) return <p role="status">{connection || 'Загружаем…'}</p>
  if (game.phase === 'opening') {
    if (board) return <OpeningBoard show={game} />
    if (!host) return <p>Показ идёт. Откройте вкладку «Ведущий» для управления.</p>
    return (
      <>
        {(error || connection) && (
          <p role="alert" className="alert error">
            {error || connection}
          </p>
        )}
        <OpeningRemote show={game} execute={execute} busy={busy} />
      </>
    )
  }
  const g = game
  const clip = g.round_video
  const phaseLabel =
    board && g.board_scores
      ? 'Общий зачёт'
      : clip
        ? g.phase === 'intro'
          ? 'Вступление'
          : 'Завершение'
        : g.phase === 'table' && !host && !g.show_round_scores && !g.show_totals
          ? 'Перерыв'
          : phases[g.phase]
  const team = g.teams.find((t) => t.members.some((p) => p.id === me.id))
  const invite = g.invite || location.origin + '/?screen=quiz'
  const lobby = g.phase === 'lobby',
    table = ['table', 'finished'].includes(g.phase)
  const content = (
    <GamePictures game={g.id} display={display} key={finished ? 'finished' : 'active'}>
      {board ? (
        <BoardHeader g={g} phase={phaseLabel}>
          <Clock g={g} board />
        </BoardHeader>
      ) : (
        <div className="q-banner">
          <div>
            <div className="q-meta">
              {g.testing ? 'Тест · ' : ''}
              {phaseLabel}
            </div>
            <h1>{lobby || table ? g.title : g.round_title}</h1>
            <div>
              {lobby ? (
                'Раундов ' + g.rounds + ' · ' + (g.individual ? 'Индивидуально' : 'Командная игра')
              ) : (
                <>
                  Раунд {g.round + 1} из {g.rounds}
                  {g.phase === 'reveal' ||
                  g.phase === 'recap' ||
                  (g.phase === 'play' && g.mode !== 'round')
                    ? ' · Вопрос ' + (g.index + 1) + ' из ' + g.count
                    : ''}
                </>
              )}
            </div>
          </div>
          <Clock g={g} />
        </div>
      )}
      {(error || connection) && (
        <p role="alert" className="alert error">
          {error || connection}
        </p>
      )}
      {host && g.phase !== 'finished' && (
        <Controls
          key={JSON.stringify([g.round, g.comma_scoring])}
          g={g}
          busy={busy}
          execute={execute}
        />
      )}
      {lobby && board && (
        <div className="q-invite">
          <QRCodeSVG value={invite} size={180} marginSize={3} />
          <div>
            <h2>{g.individual ? 'Подключайтесь к игре' : 'Соберите команду'}</h2>
            <p>Откройте квиз в приложении ФКЖК</p>
            <small>{invite}</small>
          </div>
        </div>
      )}
      {lobby && (
        <TeamList
          g={g}
          me={me.id}
          people={people.filter((p) => !g.eligible || g.eligible.includes(p.id))}
          host={host}
          board={board}
          execute={execute}
          busy={busy}
        />
      )}
      {clip &&
        (board || host ? (
          <section className="q-round-screen">
            <VideoPlayer
              key={clip.id}
              media={clip}
              game={g}
              execute={host ? execute : undefined}
              busy={busy}
            />
            {host && (
              <small>
                {g.phase === 'intro'
                  ? 'После вступления нажмите «Открыть раунд».'
                  : 'Бланки закрыты. Можно проверять ответы во время ролика. Затем нажмите «Начать разбор».'}
              </small>
            )}
          </section>
        ) : (
          <PlayerVideo key={clip.id} media={clip} gameId={g.id} />
        ))}
      {g.phase === 'intro' &&
        !(board && clip) &&
        (!host &&
        g.count === 1 &&
        g.comma_scoring.length === 1 &&
        g.mode === 'round' &&
        !g.extra ? (
          <CommaIntro g={g} />
        ) : (
          <section className="q-task">
            <h2>Правила раунда</h2>
            <p>{g.rules || 'Обсудите вопросы и заполните бланк до закрытия раунда.'}</p>
            {g.comma_scoring.map((rate) => (
              <p key={rate.question}>
                {g.count > 1 && <>Вопрос {rate.question + 1} · </>}
                <strong>{commaRule(rate)}</strong>
              </p>
            ))}
            <p>
              Вопросов {g.count} · {modes[g.mode]}
              {['question', 'combined'].includes(g.mode) && (
                <>
                  {' '}
                  ·{' '}
                  {g.variable_seconds
                    ? 'Время зависит от вопроса'
                    : 'На вопрос ' + g.seconds + ' с'}
                </>
              )}
              {['round', 'combined'].includes(g.mode) && <> · На раунд {g.total} с</>} · На проверку{' '}
              {g.extra} с
            </p>
          </section>
        ))}
      {board && g.board_scores ? <Table g={g} overlay /> : table && <Table g={g} />}
      {!lobby &&
        !table &&
        g.phase !== 'intro' &&
        !(board && clip) &&
        (host || board ? (
          <Presentation key={g.round} g={g} execute={host ? execute : undefined} busy={busy} />
        ) : (
          <Sheet
            key={[g.round, team?.id, team?.captain].join('-')}
            game={g}
            execute={execute}
            busy={busy}
            team={team}
            me={me.id}
          />
        ))}
      {host && ['review', 'reveal'].includes(g.phase) && (
        <Review g={g} execute={execute} busy={busy} />
      )}
      {host && !lobby && g.phase !== 'finished' && (
        <details>
          <summary>Команды и капитаны</summary>
          <TeamList
            g={g}
            me={me.id}
            people={people}
            host
            board={false}
            execute={execute}
            busy={busy}
          />
        </details>
      )}
      {host && g.phase !== 'finished' && (
        <Button
          disabled={busy}
          className="ghost compact"
          onClick={async () => {
            if (!confirm('Прекратить игру без публикации результатов?')) return
            try {
              await api(path + '/control', 'POST', { action: 'cancel', version: g.version })
              reload()
            } catch (e) {
              fail((e as Error).message)
            }
          }}
        >
          Отменить игру
        </Button>
      )}
    </GamePictures>
  )
  if (!host) return content
  return (
    <div className="q-host-layout">
      <div className={clip && g.phase === 'review' ? 'q-outro-check' : undefined}>{content}</div>
      {(g.phase === 'play' || g.phase === 'extra') && <SheetProgress g={g} />}
    </div>
  )
}

export default function Quiz({ me, players, screen, navigate, refresh }: Props) {
  const [games, set] = useState<Summary[]>([]),
    [loaded, ready] = useState(false)
  const [error, fail] = useState(''),
    [serial, reset] = useState(0)
  const [history, pick] = useState<number>()
  const role = me.quiz!
  const manager = role.manager || !!me.is_owner
  const access = screen === 'quiz-access' && manager
  const display: Screen =
    screen === 'quiz-board' ? 'board' : screen === 'quiz-host' && role.host ? 'host' : 'player'
  const host = display === 'host',
    board = display === 'board'
  const people = players.filter((p) => !p.guest)
  const active = games.find((g) => g.active)
  const standby = board && manager && role.mode !== 'public' && !active && !history
  // A private opening reserves a non-test slot before the section is published.
  const privateOpening = role.mode === 'testing' && active?.testing === false
  const id = standby ? undefined : (active?.id ?? history ?? games[0]?.id)
  function reload() {
    reset((n) => n + 1)
    pick(undefined)
  }
  function refreshAccess() {
    void refresh().catch(() => fail('Проверьте доступ и соединение.'))
  }
  useEffect(() => {
    if (access) return
    let current = true,
      loading = false
    async function read() {
      if (loading) return
      loading = true
      try {
        const games = await api<Summary[]>('/quiz/games')
        if (current) {
          // Keep the result of a game shown live, but never project an old
          // game's results when setting up the screen for a private talk.
          if (board)
            pick(
              (previous) =>
                games.find((g) => g.active)?.id ??
                (games.some((g) => g.id === previous) ? previous : undefined),
            )
          set(games)
          fail('')
          ready(true)
        }
      } catch (e) {
        if (!current) return
        if (e instanceof ApiError && e.status === 404) {
          set([])
          refreshAccess()
        } else fail((e as Error).message)
      } finally {
        loading = false
      }
    }
    void read()
    const timer = setInterval(() => void read(), active ? 10000 : 3000)
    return () => {
      current = false
      clearInterval(timer)
    }
  }, [access, board, serial, active?.id, role.mode])
  return (
    <div className={'quiz ' + (board ? 'q-board' : '')}>
      <style>{styles + boardStyles}</style>
      {board ? (
        <div className="q-actions q-board-tools">
          {document.fullscreenEnabled && (
            <Button
              className="ghost compact"
              onClick={() =>
                void (document.fullscreenElement
                  ? document.exitFullscreen()
                  : document.documentElement.requestFullscreen())
              }
            >
              <Maximize2 size={16} /> На весь экран
            </Button>
          )}
          <Button className="ghost compact" onClick={() => navigate('quiz')}>
            {role.mode === 'hidden' || standby || privateOpening ? 'Назад' : 'К игре'}
          </Button>
        </div>
      ) : (
        <>
          <div className="q-row q-tabs">
            <div className="q-actions">
              <button
                className="q-pick"
                aria-pressed={screen === 'quiz'}
                onClick={() => navigate('quiz')}
              >
                <Users size={16} /> Игра
              </button>
              {role.host && (
                <button
                  className="q-pick"
                  aria-pressed={host}
                  onClick={() => navigate('quiz-host')}
                >
                  Ведущий
                </button>
              )}
              {manager && (
                <button
                  className="q-pick"
                  aria-pressed={!!access}
                  onClick={() => navigate('quiz-access')}
                >
                  Доступ
                </button>
              )}
              <button className="q-pick" onClick={() => navigate('quiz-board')}>
                <Monitor size={16} /> Общий экран
              </button>
            </div>
            <span className="q-meta">
              {{ hidden: 'Скрыто', testing: 'Закрытый тест', public: 'Для всего клуба' }[role.mode]}
            </span>
          </div>
        </>
      )}
      {access ? (
        <PermissionsPanel people={people.filter((p) => p.id !== me.id)} refresh={refresh} />
      ) : (
        <>
          {error && (
            <p role="alert" className="alert error">
              {error}
            </p>
          )}
          {standby && (
            <div className="q-opening-stage">
              <img className="q-opening-crest" src="/assets/club/crest.svg" alt="Жёлтый Колобок" />
            </div>
          )}
          {loaded && !id && board && !standby && (
            <>
              <BoardHeader phase="Ждём старта" />
              <h2>Здесь появятся команды, когда ведущий откроет регистрацию.</h2>
            </>
          )}
          {loaded && !id && !board && (
            <section className="q-banner">
              <div>
                <div className="q-meta">ФКЖК · Квиз</div>
                <h1>{host ? 'Подготовка игры' : 'Ждём старта'}</h1>
                <p>
                  {host
                    ? 'Выберите шаблон или соберите свой квиз.'
                    : role.host
                      ? 'Откройте раздел «Ведущий», чтобы подготовить игру.'
                      : 'Здесь появятся команды, когда ведущий откроет регистрацию.'}
                </p>
              </div>
            </section>
          )}
          {id && (
            <Live
              key={id + display}
              id={id}
              display={display}
              me={me}
              people={people}
              reload={reload}
              refreshAccess={refreshAccess}
            />
          )}
          {host && loaded && (
            <Library
              mode={role.mode}
              tester={role.tester}
              manager={manager}
              publishVersion={role.publish_version}
              refresh={refresh}
              canOpen={!active}
              opened={() => {
                reload()
                window.scrollTo(0, 0)
              }}
            />
          )}
          {!active && !board && games.length > 1 && (
            <details>
              <summary>Завершённые игры</summary>
              {games.map((g) => (
                <div key={g.id} className="q-row">
                  <span>
                    {g.title} · {new Date(g.created_at).toLocaleString('ru-RU')}
                    {g.testing ? ' · Тест' : ''}
                  </span>
                  <Button
                    className="secondary"
                    onClick={() => {
                      pick(g.id)
                      window.scrollTo(0, 0)
                    }}
                  >
                    Итоги
                  </Button>
                </div>
              ))}
            </details>
          )}
        </>
      )}
    </div>
  )
}

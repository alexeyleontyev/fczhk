import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Check, ClipboardCheck } from 'lucide-react'
import { Attachment } from './editor'
import { VideoPlayer } from './video'
import { Solution } from './sheet'
import { kinds, type Game, type Question } from './types'

export function BoardHeader({
  g,
  phase,
  children,
}: {
  g?: Game
  phase: string
  children?: ReactNode
}) {
  const title = !g
    ? 'Квиз'
    : g.phase === 'lobby' || g.phase === 'finished'
      ? g.title
      : g.round_title
  const timed = g && (g.deadline !== null || g.limit !== null || g.paused_at !== null)
  useLayoutEffect(() => {
    window.scrollTo(0, 0)
  }, [g?.id, g?.phase, g?.round, g?.index, g?.presented])
  return (
    <div className="q-masthead" data-phase={g?.phase}>
      <div className="q-nameplate">
        <span>Жёлтый Колобок</span>
        {g?.testing && <small>Тест</small>}
      </div>
      <h1>
        {g && g.phase !== 'lobby' && (
          <span>
            Раунд {g.round + 1} из {g.rounds}
          </span>
        )}
        {title}
      </h1>
      {timed ? children : <strong className="q-phase">{phase}</strong>}
    </div>
  )
}

const plurals = new Intl.PluralRules('ru')
function quantity(n: number, one: string, few: string, many: string) {
  const form = plurals.select(n)
  return n + ' ' + (form === 'one' ? one : form === 'few' ? few : many)
}

function rubric(q: Question) {
  if (q.kind === 'commas') return 'Верная +1 · Лишняя −1'
  if (q.kind === 'wager') return kinds.wager
  const partial = (q.kind === 'pairs' || q.kind === 'parts') && !q.all_or_nothing
  const points = quantity(q.points, 'балл', 'балла', 'баллов')
  const cost = q.penalty ? ' / −' + q.penalty : ''
  return (
    (q.kind === 'single' ? 'Один ответ' : kinds[q.kind]) +
    ' · +' +
    points +
    cost +
    (partial ? ' за строку' : '')
  )
}

function BoardList({
  items,
  letters = false,
  solution,
}: {
  items: string[]
  letters?: boolean
  solution?: string[]
}) {
  return (
    <div className="q-board-list">
      {items.map((item, n) => {
        const right = solution?.includes(item)
        return (
          <div className={'q-board-item' + (right ? ' correct' : '')} key={n}>
            <b>{letters && n < 32 ? String.fromCharCode(1040 + n) : n + 1}</b>
            <span>{item}</span>
            {right && <Check aria-label="Правильный ответ" strokeWidth={3} />}
          </div>
        )
      })}
    </div>
  )
}

function BoardContent({ q, reveal }: { q: Question; reveal: boolean }) {
  if (q.kind === 'single' || q.kind === 'multiple')
    return <BoardList items={q.options} letters solution={reveal ? q.solution : undefined} />
  if (reveal) return <Solution q={q} />
  if (q.kind === 'commas') return <p className="q-passage">{q.words?.join(' ')}</p>
  if (q.kind === 'pairs')
    return (
      <div className="q-board-pairs">
        <BoardList items={q.items} />
        <BoardList items={q.options} letters />
      </div>
    )
  if (q.kind === 'parts' || q.kind === 'order')
    return <BoardList items={q.kind === 'parts' ? q.items : q.options} />
  return null
}

function BoardFoot({ g, q, index }: { g: Game; q: Question; index: number }) {
  const reveal = g.phase === 'reveal'
  const remaining = g.count - g.index - 1
  const canSubmit = !remaining || g.phase === 'extra'
  const choice = q.kind === 'single' || q.kind === 'multiple'
  let status = 'Все вопросы открыты'
  if (reveal) status = 'Разбор ответов'
  else if (g.phase === 'extra') status = 'Проверьте бланки'
  else if (remaining) status = 'Впереди ещё ' + quantity(remaining, 'вопрос', 'вопроса', 'вопросов')
  return (
    <div className="q-board-foot">
      <div className="q-board-progress">
        {g.count <= 12 && (
          <span aria-hidden="true">
            {Array.from({ length: g.count }, (_, n) => (
              <i key={n} className={n <= index ? 'passed' : ''} />
            ))}
          </span>
        )}
        {status}
      </div>
      {reveal ? (
        choice && (
          <span>
            {q.explanation || (q.kind === 'single' ? 'Правильный ответ' : 'Правильные ответы')}
          </span>
        )
      ) : (
        <div className="q-board-submitted">
          <ClipboardCheck aria-hidden="true" />
          {canSubmit
            ? 'Сдали бланк ' + g.submitted.length + ' из ' + g.teams.length
            : g.individual
              ? 'Заполните бланк'
              : 'Бланк заполняет капитан'}
        </div>
      )}
    </div>
  )
}

export function BoardQuestion({ g }: { g: Game }) {
  const reveal = g.phase === 'reveal'
  const index = reveal ? g.index : g.presented
  const q = g.questions[index]
  const question = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const content = question.current!
    const board = content.parentElement!
    // Measure rendered lines, including any attachments. Keep a legible lower
    // bound and allow scrolling for unusually large tasks instead of clipping.
    function fit() {
      for (const size of [100, 92, 84, 76, 68, 60]) {
        content.style.fontSize = 'max(0.875rem, ' + size + '%)'
        if (board.offsetHeight <= window.innerHeight) break
      }
    }
    fit()
    window.addEventListener('resize', fit)
    document.addEventListener('fullscreenchange', fit)
    content.addEventListener('load', fit, true)
    content.addEventListener('loadedmetadata', fit, true)
    return () => {
      window.removeEventListener('resize', fit)
      document.removeEventListener('fullscreenchange', fit)
      content.removeEventListener('load', fit, true)
      content.removeEventListener('loadedmetadata', fit, true)
    }
  }, [g.phase, index, g.paused_at])
  return (
    <>
      <section ref={question} className="q-board-question">
        <div className="q-board-meta">
          <strong>
            Вопрос {index + 1} из {g.count}
          </strong>
          <span>{rubric(q)}</span>
        </div>
        <h2 className="q-prompt">
          {q.prompt
            .split(/(\d+:\d+)/)
            .map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))}
        </h2>
        {q.media.length > 0 && (
          <div className="q-board-media">
            {q.media.map((m) =>
              m.mime.startsWith('video/') ? (
                <VideoPlayer key={m.id} media={m} game={g} />
              ) : (
                <Attachment key={m.id} media={m} game={g.id} />
              ),
            )}
          </div>
        )}
        <BoardContent q={q} reveal={reveal} />
      </section>
      <BoardFoot g={g} q={q} index={index} />
    </>
  )
}

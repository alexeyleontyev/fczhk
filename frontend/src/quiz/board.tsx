import { Prompt } from './prompt'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Check, ClipboardCheck } from 'lucide-react'
import { Attachment } from './attachment'
import { VideoPlayer } from './video'
import { AnswerChat, CommaText, Comparison, pairPhotos, PairPhotos, Solution } from './sheet'
import { commaRule, kinds, scoreUnit, stakeRule, type Game, type Question } from './types'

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
  }, [g?.id, g?.phase, g?.round, g?.index, g?.presented, g?.board_scores])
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
export function quantity(n: number, one: string, few: string, many: string) {
  const form = plurals.select(n)
  return n + ' ' + (form === 'one' ? one : form === 'few' ? few : many)
}

function rubric(q: Question) {
  if (q.fixed_stakes) return stakeRule(q)
  if (q.kind === 'commas') return commaRule(q)
  if (q.kind === 'wager') return kinds.wager
  const unit = scoreUnit(q)
  const points = quantity(q.points, 'балл', 'балла', 'баллов')
  const cost = q.penalty ? ' / −' + q.penalty : ''
  return (
    (q.kind === 'single' ? 'Один ответ' : kinds[q.kind]) +
    ' · +' +
    points +
    cost +
    (unit ? ' за ' + unit : '')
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

function BoardContent({
  q,
  reveal,
  progress,
}: {
  q: Question
  reveal: boolean
  progress?: Game['comma_progress']
}) {
  if (q.kind === 'single' || q.kind === 'multiple')
    return (
      <>
        <BoardList items={q.options} letters solution={reveal ? q.solution : undefined} />
        {reveal && <AnswerChat q={q} />}
      </>
    )
  if (reveal) return <Solution q={q} progress={progress} />
  if (q.kind === 'commas')
    return (
      <p className="q-passage">
        <CommaText q={q} />
      </p>
    )
  if (q.kind === 'pairs' && q.options.every((o) => /^\p{Lu}$/u.test(o)))
    return (
      <div className="q-letter-pairs">
        <BoardList items={q.items} />
        <strong>{[...q.options].sort().join(' · ')}</strong>
      </div>
    )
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
  else if (g.phase === 'recap') status = 'Повтор вопроса'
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
      {g.phase === 'recap' ? (
        <span>Бланки закрыты</span>
      ) : reveal ? (
        choice &&
        !(q.fixed_stakes && q.answer_chat) && (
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
  const oneVideo = q.media.length === 1 && q.media[0].mime.startsWith('video/')
  const videoChoice = oneVideo && q.kind === 'single' && q.options.length === 2
  const pictures = q.media.length > 0 && q.media.every((m) => m.mime.startsWith('image/'))
  const long = q.prompt.length > 300
  // Keep the closing question alongside the answer gallery after a long reading.
  const prompt =
    reveal && pictures && long && ['text', 'parts'].includes(q.kind)
      ? q.prompt.trim().split('\n').at(-1)!
      : q.prompt
  const film =
    q.kind === 'text' && oneVideo && (!reveal || (q.media[0].on_answer && !q.explanation))
  const music =
    q.kind === 'parts' && q.items.length === 2 && q.media.some((m) => m.mime.startsWith('audio/'))
  const cover = music && reveal && q.solution && q.media.find((m) => m.mime.startsWith('image/'))
  const compare = reveal && q.compare_images
  const photos = reveal && pairPhotos(q)
  const match = reveal && q.fixed_stakes && q.answer_chat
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
  }, [g.phase, index, g.paused_at, g.board_scores, !!g.comma_progress?.next_at])
  return (
    <>
      <section
        ref={question}
        className={film ? 'q-board-question q-film' : 'q-board-question'}
        data-video-choice={videoChoice || undefined}
        data-album={cover ? true : undefined}
        data-images={pictures && !compare && !photos ? q.media.length : undefined}
        data-gallery={
          reveal && pictures && long && ['text', 'parts'].includes(q.kind) && !compare
            ? q.media.length
            : undefined
        }
        data-chat={q.answer_chat ? true : undefined}
        data-reading={prompt.length > 300 || undefined}
      >
        <div className="q-board-meta">
          <strong>
            {reveal ? 'Ответ' : 'Вопрос'} {index + 1} из {g.count}
          </strong>
          {film && <h2>{reveal ? q.solution?.[0] : q.prompt}</h2>}
          {compare ? (
            <h2 className="q-compare-title">
              {q.solution?.[0]}
              {q.explanation && <small>{q.explanation}</small>}
            </h2>
          ) : (
            <span>{rubric(q)}</span>
          )}
        </div>
        {photos ? (
          <PairPhotos photos={photos} game={g.id} board />
        ) : compare ? (
          <Comparison q={q} game={g.id} board />
        ) : match ? (
          <>
            <h2 className="q-prompt">{q.explanation || q.solution?.[0]}</h2>
            <div className="q-match-result">
              <strong>Прогноз · {q.solution?.[0]}</strong>
              <AnswerChat q={q} />
            </div>
          </>
        ) : film ? null : cover && q.solution ? (
          <>
            <div className="q-cover">
              <Attachment key={cover.id} media={cover} game={g.id} board />
            </div>
            <div className="q-album">
              <h2 className="q-prompt">{q.solution[1]}</h2>
              <strong>{q.solution[0]}</strong>
              {q.explanation && <p>{q.explanation}</p>}
            </div>
          </>
        ) : (
          !q.answer_chat && <Prompt q={q} text={prompt} board />
        )}
        {!compare && !photos && q.media.length > 0 && (
          <div className="q-board-media">
            {q.media
              .filter((m) => m !== cover)
              .map((m) =>
                !m.mime.startsWith('image/') ? (
                  <VideoPlayer key={m.id} media={m} game={g} />
                ) : (
                  <Attachment key={m.id} media={m} game={g.id} board />
                ),
              )}
          </div>
        )}
        {photos && q.explanation && <div className="q-pair-note">{q.explanation}</div>}
        {!match && !compare && !photos && !cover && !film && (
          <BoardContent q={q} reveal={reveal} progress={g.comma_progress} />
        )}
      </section>
      <BoardFoot g={g} q={q} index={index} />
    </>
  )
}

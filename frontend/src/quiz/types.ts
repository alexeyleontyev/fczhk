export const kinds = {
  text: 'Текст',
  number: 'Число',
  nearest: 'Ближайшее число',
  single: 'Один вариант',
  multiple: 'Несколько вариантов',
  parts: 'Ответ по частям',
  pairs: 'Соединить пары',
  order: 'Порядок',
  commas: 'Расставить запятые',
  wager: 'Ва-банк',
}
export type Kind = keyof typeof kinds
export const modes = {
  question: 'По вопросам',
  round: 'Весь раунд сразу',
  combined: 'Вопросы и общий лимит',
  manual: 'Вручную',
}
export type Media = {
  id: string
  mime: string
  send_to_players?: boolean
  on_answer?: boolean
  autoplay?: boolean
}
export type Question = {
  kind: Kind
  prompt: string
  items: string[]
  options: string[]
  points: number
  fixed_stakes?: boolean
  penalty: number
  missed_penalty?: number
  comma_slots?: number[]
  explanation?: string
  host_note?: string
  answer_chat?: string
  compare_images?: boolean
  solution?: string[]
  seconds: number
  words?: string[]
  media: Media[]
  all_or_nothing: boolean
  per_position?: boolean
}
export type Editable = Question & {
  solution: string[]
  part_aliases?: string[][]
  shuffle_options?: boolean
}
export type CommaRate = Pick<Question, 'points' | 'penalty' | 'missed_penalty'>
export type IntroRate = Required<CommaRate> & {
  question: number
  correct?: number
  slots?: number
}
export type Round = {
  review_mode?: 'optional' | 'repeat' | 'direct' | 'compare' | 'gradual'
  title: string
  intro_video?: Media
  outro_video?: Media
  rules: string
  mode: keyof typeof modes
  seconds: number
  total: number
  extra: number
  auto: boolean
  intro_seconds: number
  reveal_seconds: number
  break_seconds: number
  show_totals?: boolean
  show_round_scores?: boolean
  questions: Editable[]
}
export type Slide = { image: Media; note: string }
export type Definition = { title: string; individual: boolean; slides?: Slide[]; rounds: Round[] }
export type Opening = {
  id: number
  phase: 'opening'
  cursor?: string
  version: number
  server_time: number
  index: number
  image: Media
  preload?: Media
  count?: number
  note?: string
}
export type Answer = { value: string[]; stake: number; revision: number; score?: number }
export type Team = {
  id: number
  name: string
  captain: number
  members: { id: number; alias: string }[]
  filled: number
  sheet?: Record<number, Answer>
  score?: number
  place?: number
  wager_budget?: number
  round_score?: number
}
export type Game = {
  cursor?: string
  id: number
  title: string
  testing: boolean
  individual: boolean
  version: number
  server_time: number
  review_mode?: Round['review_mode']
  comma_progress?: { shown: number; total: number; next_at: number | null; through: number }
  round_video?: Media
  variable_seconds?: boolean
  video?: { media_id: string; playing: boolean; position: number; at: number }
  phase: 'lobby' | 'intro' | 'play' | 'extra' | 'review' | 'recap' | 'reveal' | 'table' | 'finished'
  deadline: number | null
  limit: number | null
  paused_at: number | null
  teams: Team[]
  rounds: number
  show_totals: boolean
  show_round_scores: boolean
  board_scores?: boolean
  round: number
  index: number
  seconds: number
  total: number
  presented: number
  eligible?: number[]
  submitted: number[]
  count: number
  round_title: string
  comma_scoring: IntroRate[]
  rules: string
  extra: number
  mode: Round['mode']
  auto: boolean
  questions: Question[]
  invite?: string
}
export type Screen = 'player' | 'host' | 'board'
export type Execute = (path: string, body: object, method?: string) => Promise<void>
export const signed = (n: number) => (n > 0 ? '+' + n : String(n))
export const fixedStakes = [2, 4] as const
export function scoreUnit(q: Question) {
  if (q.kind === 'order' && q.per_position) return 'позицию'
  if (q.kind === 'pairs' && !q.all_or_nothing) return 'пару'
  if (q.kind === 'parts' && !q.all_or_nothing) return 'строку'
  return ''
}

export function stakeRule(q: Question) {
  return fixedStakes.map((s) => 'Ставка ' + s + ' → +' + (q.points + s) + ' / −' + s).join(' · ')
}

export function commaRule(q: CommaRate) {
  const cost = (n: number) => (n ? '−' + n : '0')
  return `Верная +${q.points} · Лишняя ${cost(q.penalty)} · Пропущенная ${cost(q.missed_penalty ?? 0)}`
}

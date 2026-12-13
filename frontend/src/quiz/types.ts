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
export type Media = { id: string; mime: string; send_to_players?: boolean }
export type Question = {
  kind: Kind
  prompt: string
  items: string[]
  options: string[]
  points: number
  penalty: number
  explanation?: string
  solution?: string[]
  seconds: number
  words?: string[]
  media: Media[]
  all_or_nothing: boolean
}
export type Editable = Question & { solution: string[] }
export type Round = {
  title: string
  rules: string
  mode: keyof typeof modes
  seconds: number
  total: number
  extra: number
  auto: boolean
  intro_seconds: number
  reveal_seconds: number
  break_seconds: number
  questions: Editable[]
}
export type Definition = { title: string; individual: boolean; rounds: Round[] }
export type Answer = { value: string[]; stake: number; revision: number; score?: number }
export type Team = {
  id: number
  name: string
  captain: number
  members: { id: number; alias: string }[]
  filled: number
  sheet?: Record<number, Answer>
  score: number
  place: number
  round_score?: number
}
export type Game = {
  id: number
  title: string
  testing: boolean
  individual: boolean
  version: number
  server_time: number
  video?: { media_id: string; playing: boolean; position: number; at: number }
  phase: 'lobby' | 'intro' | 'play' | 'extra' | 'review' | 'reveal' | 'table' | 'finished'
  deadline: number | null
  limit: number | null
  paused_at: number | null
  teams: Team[]
  rounds: number
  round: number
  index: number
  seconds: number
  total: number
  presented: number
  eligible?: number[]
  submitted: number[]
  count: number
  round_title: string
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

import type { Question } from './types'

export function Prompt({
  q,
  text = q.prompt,
  board = false,
  review = false,
}: {
  q: Pick<Question, 'kind' | 'prompt'>
  text?: string
  board?: boolean
  review?: boolean
}) {
  const Heading = review ? 'h3' : 'h2'
  // Existing game snapshots put the numbered passage after the instruction.
  const boundary = text.indexOf('\n')
  if (
    boundary > 0 &&
    ((q.kind === 'order' && /[❶-❿]/u.test(text.slice(boundary))) ||
      (q.kind === 'text' && text.slice(boundary).startsWith('\n\n«') && text.endsWith('»')))
  ) {
    return (
      <div className="q-quoted">
        <Heading className="q-prompt">{text.slice(0, boundary)}</Heading>
        <blockquote>{text.slice(boundary + 1).trim()}</blockquote>
      </div>
    )
  }
  return (
    <Heading className="q-prompt">
      {board
        ? text.split(/(\d+:\d+)/).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))
        : text}
    </Heading>
  )
}

import { useState } from 'react'
import { fetchJson, uploadMedia } from '../api'
import type { Definition, Media } from './types'

const types: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  webm: 'video/webm',
}

export function checkedFile(file: File) {
  const ext = file.name.split('.').pop()?.toLowerCase() || ''
  const mime = Object.hasOwn(types, ext) ? types[ext] : file.type
  if (!Object.values(types).includes(mime)) throw Error('Неподдерживаемый файл «' + file.name + '»')
  const max = mime.startsWith('video/') ? 128 : 25
  if (!file.size || file.size > max * 1024 * 1024)
    throw Error('Файл «' + file.name + '» пуст или превышает ' + max + ' МиБ')
  return mime === file.type ? file : new File([file], file.name, { type: mime })
}

type Entry = Omit<Media, 'mime' | 'id'> & { file: string }
type FolderRound = {
  intro_video?: Entry
  outro_video?: Entry
  questions: { media?: Entry[] }[]
}

async function readFolder(files: File[], status: (s: string) => void) {
  const root = new Map<string, File>()
  for (const f of files) {
    if (f.webkitRelativePath.split('/').length > 2) continue
    if (root.has(f.name)) throw Error('Повторяется файл «' + f.name + '»')
    root.set(f.name, f)
  }
  const json = root.get('quiz.json')
  if (!json || json.size > 5 * 1024 * 1024)
    throw Error('Выберите папку с quiz.json размером до 5 МБ и файлами раунда')
  const source: { rounds: FolderRound[]; slides?: { image: Entry; note?: string }[] } = JSON.parse(
    await json.text(),
  )
  if (!Array.isArray(source?.rounds) || !source.rounds.every((r) => Array.isArray(r?.questions)))
    throw Error('В quiz.json нужны раунды с вопросами')
  const pending = new Map<string, File>()
  function collect(ref: Entry, roundVideo = false) {
    const file = root.get(ref?.file)
    if (!file) throw Error('В папке нет файла «' + (ref?.file ?? '') + '». Проверьте quiz.json')
    const checked = checkedFile(file)
    if (roundVideo && (!checked.type.startsWith('video/') || ref.on_answer))
      throw Error('Проверьте видео раунда «' + file.name + '»')
    pending.set(file.name, checked)
    return checked
  }
  // Check all text and file references before uploading anything.
  const slides = source.slides ?? []
  if (!Array.isArray(slides) || slides.length > 60)
    throw Error('Во вступлении может быть до 60 слайдов.')
  for (const slide of slides) {
    const file = collect(slide?.image)
    if (!file.type.startsWith('image/') || slide.image.on_answer)
      throw Error('Проверьте изображение слайда «' + file.name + '»')
    if (slide.note !== undefined && (typeof slide.note !== 'string' || slide.note.length > 3000))
      throw Error('В заметках к слайду допустимо до 3000 символов.')
  }
  const rounds = source.rounds.map(({ intro_video, outro_video, questions, ...settings }) => {
    if (intro_video) collect(intro_video, true)
    if (outro_video) collect(outro_video, true)
    return {
      ...settings,
      questions: questions.map(({ media = [], ...q }) => {
        if (!Array.isArray(media) || media.length > 6)
          throw Error('К вопросу можно добавить до 6 файлов')
        for (const item of media) collect(item)
        return q
      }),
    }
  })
  const definition = await fetchJson<Definition>('/quiz/validate', 'POST', {
    ...source,
    slides: [],
    rounds,
  })
  const uploaded = new Map<string, Media>()
  for (const [name, file] of pending) {
    status('Загрузка файлов · ' + (uploaded.size + 1) + ' из ' + pending.size)
    uploaded.set(name, await uploadMedia('/quiz/media', file))
  }
  const resolve = ({ file, ...flags }: Entry): Media => ({ ...flags, ...uploaded.get(file)! })
  if (slides.length)
    definition.slides = slides.map(({ image, note }) => ({
      image: resolve(image),
      note: note ?? '',
    }))
  definition.rounds.forEach((round, i) => {
    const original = source.rounds[i]
    if (original.intro_video) round.intro_video = resolve(original.intro_video)
    if (original.outro_video) round.outro_video = resolve(original.outro_video)
    round.questions.forEach((q, j) => {
      q.media = (original.questions[j].media ?? []).map(resolve)
    })
  })
  return fetchJson<Definition>('/quiz/validate', 'POST', definition)
}

export function FolderImport({
  busy,
  setBusy,
  onLoad,
  append = false,
}: {
  busy: boolean
  setBusy: (b: boolean) => void
  onLoad: (d: Definition) => void
  append?: boolean
}) {
  const [status, progress] = useState('')
  const [error, fail] = useState('')
  return (
    <>
      <label className="button secondary" title="Выберите папку с quiz.json и файлами раунда">
        {append ? 'Добавить из папки' : 'Импорт папки'}
        <input
          type="file"
          hidden
          multiple
          disabled={busy}
          ref={(el) => {
            el?.setAttribute('webkitdirectory', '')
          }}
          onChange={async (e) => {
            const files = Array.from(e.currentTarget.files ?? [])
            e.currentTarget.value = ''
            if (!files.length) return
            setBusy(true)
            fail('')
            progress('Проверяем файлы…')
            try {
              onLoad(await readFolder(files, progress))
            } catch (err) {
              fail((err as Error).message)
            } finally {
              progress('')
              setBusy(false)
            }
          }}
        />
      </label>
      {status && <small role="status">{status}</small>}
      {error && <small role="alert">{error}</small>}
    </>
  )
}

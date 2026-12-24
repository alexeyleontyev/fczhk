import { useEffect, useRef, useState } from 'react'
import { ChevronUp, Pause, Play, RotateCcw, Volume2 } from 'lucide-react'
import { fetchJson } from '../api'
import { Button } from '../ui'
import type { Execute, Game, Media } from './types'

type Props = { media: Media; game?: Game; execute?: Execute; busy?: boolean; playerGameId?: number }

// Keep the playback grant and all personal requests behind an explicit tap.
export function PlayerVideo({
  media,
  gameId,
  number,
}: {
  media: Media
  gameId: number
  number?: number
}) {
  const [opened, setOpened] = useState(false)
  return (
    <>
      <button
        type="button"
        className="button secondary"
        aria-expanded={opened}
        onClick={() => setOpened(!opened)}
      >
        {opened ? <ChevronUp size={16} /> : <Play size={16} />}
        {media.mime.startsWith('audio/')
          ? opened
            ? 'Свернуть аудио'
            : 'Открыть аудио'
          : opened
            ? 'Свернуть видео'
            : 'Посмотреть видео'}
        {number ? ' ' + number : ''}
      </button>
      {opened && <VideoPlayer media={media} playerGameId={gameId} />}
    </>
  )
}

function stamp(seconds: number) {
  const n = Math.floor(seconds)
  return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0')
}

export function VideoPlayer({ media, game, execute, busy, playerGameId }: Props) {
  const player = useRef<HTMLMediaElement | null>(null)
  const audio = media.mime.startsWith('audio/')
  const Element = audio ? 'audio' : 'video'
  const name = audio ? 'Аудио' : 'Видео'
  const [url, setUrl] = useState('')
  const [error, fail] = useState('')
  const [retry, refresh] = useState(0)
  const [ready, setReady] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [starting, setStarting] = useState(false)
  const [ended, setEnded] = useState(false)
  const [position, setPosition] = useState(0)
  const [duration, setDuration] = useState(0)
  const host = !!execute
  const board = !!game && !host
  const personal = playerGameId !== undefined
  const id = game?.id ?? playerGameId
  const command = game?.video
  const selected = command?.media_id === media.id
  const remoteAudio = host && audio

  useEffect(() => {
    let active = true
    fail('')
    setUrl('')
    setReady(false)
    setBlocked(false)
    setPosition(0)
    setPlaying(false)
    setEnded(false)
    setStarting(false)
    const path = '/quiz/media/' + media.id
    const query = id ? '?game_id=' + id : ''
    fetchJson<{ handle: string }>(path + '/playback' + query, 'POST')
      .then(({ handle }) => {
        if (active) setUrl('/api' + path + query + (id ? '&' : '?') + 'play=' + handle)
      })
      .catch((e) => {
        if (active) fail(e.message)
      })
    return () => {
      active = false
    }
  }, [media.id, id, retry])

  useEffect(() => {
    const element = player.current
    return () => {
      element?.pause()
    }
  }, [url])

  // The remote follows the server clock even when its browser blocks muted audio.
  useEffect(() => {
    if (!remoteAudio || !game || !ready) return
    const received = performance.now()
    const update = () => {
      const current = selected ? command : undefined
      const elapsed = current?.playing
        ? game.server_time + (performance.now() - received) / 1000 - current.at
        : 0
      const cursor = (current?.position ?? 0) + Math.max(0, elapsed)
      const finished = duration > 0 && cursor >= duration
      setPosition(finished ? duration : cursor)
      setEnded(finished)
      setPlaying(!!current?.playing && elapsed >= 0 && !finished)
      setStarting(elapsed < 0)
    }
    update()
    if (selected && command?.playing) {
      const timer = setInterval(update, 150)
      return () => clearInterval(timer)
    }
  }, [remoteAudio, ready, game?.server_time, duration, selected, command])

  // Apply a command once, including after reconnecting mid-clip. Polls must not restart it.
  useEffect(() => {
    const video = player.current
    if (!video || !game || !ready || remoteAudio) return
    setBlocked(false)
    setStarting(false)
    setEnded(false)
    video.pause()
    if (!command || !selected) {
      if (video.currentTime) video.currentTime = 0
      return
    }
    const elapsed = command.playing ? Math.max(0, game.server_time - command.at) : 0
    const target = command.position + elapsed
    video.currentTime = Math.min(target, video.duration)
    if (!command.playing || target >= video.duration) return
    let active = true
    setStarting(true)
    const timer = setTimeout(
      () => {
        void video.play().catch(() => {
          if (active) {
            setStarting(false)
            setBlocked(true)
          }
        })
      },
      Math.max(0, command.at - game.server_time) * 1000,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [
    ready,
    command?.at,
    command?.media_id,
    command?.playing,
    command?.position,
    selected,
    remoteAudio,
  ])

  function send(play: boolean, at: number) {
    if (!execute || !game || busy || !ready) return
    void execute('video', {
      media_id: media.id,
      version: game.version,
      playing: play,
      position: at,
    })
  }

  if (error)
    return (
      <div role="alert" className="q-video-error">
        <span>{error}</span>
        <Button className="secondary compact" onClick={() => refresh((n) => n + 1)}>
          Повторить загрузку
        </Button>
      </div>
    )
  if (!url) return <small role="status">Загружаем {name.toLowerCase()}…</small>
  return (
    <div className={audio ? 'q-video q-audio' : 'q-video'}>
      <Element
        aria-label={
          personal
            ? name + ' к вопросу'
            : board
              ? name + ' на общем экране'
              : host
                ? name + ' ведущего'
                : 'Предпросмотр ' + name.toLowerCase()
        }
        ref={(el) => {
          player.current = el
        }}
        src={url}
        preload={audio && board ? 'auto' : 'metadata'}
        controls={!host && !(board && audio)}
        playsInline
        autoPlay={personal && !audio}
        muted={host || (personal && !audio)}
        onLoadedMetadata={(event) => {
          const el = event.currentTarget
          if (el instanceof HTMLVideoElement && el.videoHeight) {
            el.style.setProperty('--video-ratio', String(el.videoWidth / el.videoHeight))
          }
          setReady(true)
          if (personal) event.currentTarget.scrollIntoView({ block: 'center' })
        }}
        onDurationChange={(e) => setDuration(e.currentTarget.duration)}
        onPlay={() => {
          setPlaying(true)
          setEnded(false)
          setStarting(false)
          setBlocked(false)
        }}
        onEnded={() => setEnded(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
        onError={() => fail(name + ' недоступно. Проверьте файл, формат и права доступа.')}
      />
      {board && audio && (
        <div className="q-air">
          <div className="q-air-meta">
            <strong data-playing={playing}>
              {playing
                ? 'В эфире'
                : starting
                  ? 'Готовьтесь'
                  : ended
                    ? 'Фрагмент завершён'
                    : position > 0
                      ? 'Пауза'
                      : 'Готово к эфиру'}
            </strong>
            <span>
              {stamp(position)} / {stamp(Number.isFinite(duration) ? duration : 0)}
            </span>
          </div>
          {game.phase === 'reveal' ? (
            <progress
              aria-label="Воспроизведение фрагмента"
              max={Number.isFinite(duration) && duration > 0 ? duration : 1}
              value={position}
            />
          ) : (
            <div className="q-air-bars" aria-hidden="true">
              {Array.from({ length: 72 }, (_, n) => (
                <i
                  key={n}
                  style={{
                    height: 14 + Math.abs(Math.sin(n * 0.27) * Math.cos(n * 0.85)) * 86 + '%',
                    opacity: duration > 0 && n / 72 < position / duration ? 1 : 0.35,
                  }}
                />
              ))}
            </div>
          )}
        </div>
      )}
      {blocked && (
        <Button
          className="q-video-unlock"
          onClick={() => {
            const v = player.current
            if (!v) return
            if (selected && command?.playing && game) {
              v.currentTime = command.position + Math.max(0, game.server_time - command.at)
            }
            void v.play().catch(() => fail('Не удалось запустить ' + name.toLowerCase() + '.'))
          }}
        >
          <Volume2 size={18} />{' '}
          {audio ? 'Включить звук' : board ? 'Включить видео со звуком' : 'Включить просмотр'}
        </Button>
      )}
      {host && (
        <div className="q-video-control">
          <div className="q-actions">
            <Button
              disabled={busy || !ready || starting}
              onClick={() => {
                const v = player.current
                send(
                  !playing,
                  remoteAudio ? (ended ? 0 : position) : v && !v.ended ? v.currentTime : 0,
                )
              }}
            >
              {playing ? <Pause size={16} /> : <Play size={16} />}
              {starting
                ? 'Запускаем…'
                : playing
                  ? 'Пауза ' + name.toLowerCase()
                  : position > 0 && !ended
                    ? 'Продолжить ' + name.toLowerCase()
                    : 'Запустить ' + name.toLowerCase()}
            </Button>
            <Button
              className="secondary"
              disabled={busy || !ready || starting}
              onClick={() => send(true, 0)}
            >
              <RotateCcw size={16} /> С начала
            </Button>
            <span>
              {stamp(position)}
              {Number.isFinite(duration) && duration > 0 && ' / ' + stamp(duration)}
            </span>
          </div>
          <small>
            Звук на телевизоре ·{' '}
            {game?.round_video ? 'Таймер вопросов выключен' : 'Таймер раунда работает отдельно'}
          </small>
        </div>
      )}
    </div>
  )
}

import { useEffect, useRef, useState } from 'react'
import { Hand } from 'lucide-react'
import { imageBlob } from './api'
import { initial } from './format'
import type { Player } from './types'

type Portrait = Pick<Player, 'alias' | 'avatar_hash' | 'telegram_photo_url' | 'shared_keeper'> & {
  id?: number
}

export function PlayerAvatar({ player }: { player: Portrait }) {
  const path =
    player.avatar_hash && player.id ? `/players/${player.id}/avatar?v=${player.avatar_hash}` : ''
  return (
    <PortraitImage
      key={path || player.telegram_photo_url || 'initials'}
      player={player}
      path={path}
    />
  )
}

function PortraitImage({ player, path }: { player: Portrait; path: string }) {
  const element = useRef<HTMLSpanElement>(null)
  const [url, setUrl] = useState(path ? undefined : player.telegram_photo_url)
  useEffect(() => {
    if (!path || !element.current) return
    let cancelled = false
    let local: string | undefined
    const load = async () => {
      try {
        const image = await imageBlob(path)
        if (!cancelled) {
          local = URL.createObjectURL(image)
          setUrl(local)
        }
      } catch {
        // Keep initials if the photo has changed or the network is unavailable.
      }
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        observer.disconnect()
        void load()
      },
      { rootMargin: '100px' },
    )
    observer.observe(element.current)
    return () => {
      cancelled = true
      observer.disconnect()
      if (local) URL.revokeObjectURL(local)
    }
  }, [path])
  return (
    <span ref={element} className="player-avatar" aria-hidden="true">
      {player.shared_keeper ? (
        <Hand size={15} />
      ) : url ? (
        <img
          src={url}
          alt=""
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => setUrl(undefined)}
        />
      ) : (
        initial(player.alias).toLocaleUpperCase('ru-RU')
      )}
    </span>
  )
}

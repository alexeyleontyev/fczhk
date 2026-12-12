import { createContext, useContext, type ReactNode } from 'react'
import { PlayerAvatar } from './player-avatar'
import type { Player } from './types'

const PlayerProfiles = createContext<{
  players: Player[]
  onPlayer: (id: number) => void
} | null>(null)

export function PlayerProfilesProvider({
  players,
  onPlayer,
  children,
}: {
  players: Player[]
  onPlayer: (id: number) => void
  children: ReactNode
}) {
  return <PlayerProfiles.Provider value={{ players, onPlayer }}>{children}</PlayerProfiles.Provider>
}

export function PlayerName({
  playerId,
  alias,
  className = '',
  avatar = false,
}: {
  playerId?: number | null
  alias: string
  className?: string
  avatar?: boolean
}) {
  const profiles = useContext(PlayerProfiles)
  // Older history snapshots contain names only. Link them only when unambiguous.
  const candidates = profiles?.players.filter((p) => p.alias === alias) ?? []
  const player =
    profiles?.players.find((p) => p.id === playerId) ??
    (candidates.length === 1 ? candidates[0] : undefined)
  const id = player?.id ?? playerId
  const label = avatar ? (
    <>
      <PlayerAvatar player={player ?? { alias }} />
      <span className="player-label">{alias}</span>
    </>
  ) : (
    alias
  )
  const classes = `${className} ${avatar ? 'with-avatar' : ''}`.trim()
  if (!profiles || id == null || player?.shared_keeper)
    return <span className={classes}>{label}</span>
  return (
    <button
      type="button"
      title={alias}
      className={`player-name ${classes}`.trim()}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        profiles.onPlayer(id)
      }}
    >
      {label}
    </button>
  )
}

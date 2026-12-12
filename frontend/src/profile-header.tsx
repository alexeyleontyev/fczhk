import { Camera } from 'lucide-react'
import { PlayerAvatar } from './player-avatar'
import { TelegramIdentity } from './telegram-identity'
import type { Player } from './types'

export function ProfileHeader({
  player,
  editPhoto,
}: {
  player: Partial<Player> & { alias: string }
  editPhoto?: () => void
}) {
  const Heading = editPhoto ? 'h1' : 'h2'
  const role = player.is_owner
    ? 'Владелец'
    : player.is_admin
      ? 'Администратор'
      : player.guest
        ? 'Гость'
        : 'Игрок клуба'
  return (
    <header className="profile-header">
      {editPhoto ? (
        <button
          type="button"
          className="edit-photo"
          aria-label="Изменить фото профиля"
          onClick={editPhoto}
        >
          <PlayerAvatar player={player} />
          <Camera size={19} />
        </button>
      ) : (
        <PlayerAvatar player={player} />
      )}
      <div>
        <div className="profile-kicker">{editPhoto ? 'Мой профиль' : 'Профиль игрока'}</div>
        <Heading>{player.alias}</Heading>
        <div className="profile-meta">
          <span>{role}</span>
          <TelegramIdentity {...player} />
        </div>
      </div>
      <img className="profile-crest" src="/assets/club/crest.svg" alt="" />
    </header>
  )
}

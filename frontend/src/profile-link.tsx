import { useEffect, useState } from 'react'
import { api } from './api'
import { Button, Modal } from './ui'
import type { Player } from './types'
import { PlayerName } from './player-name'

export type Claim = {
  player_id: number
  guest_id: number
  player: string
  guest: string
  status: 'pending' | 'accepted' | 'rejected'
}

export function ProfileLink({
  players,
  open,
  setModal,
}: {
  players: Player[]
  open: boolean
  setModal: (name: string | null) => void
}) {
  const [claim, setClaim] = useState<Claim | null>(null)
  const [guest, setGuest] = useState('')
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    api<Claim | null>('/me/profile-claim')
      .then((value) => {
        if (active) setClaim(value)
      })
      .catch((e) => {
        if (active) setError(e.message)
      })
    return () => {
      active = false
    }
  }, [])
  async function submit() {
    setBusy(true)
    setError('')
    try {
      setClaim(await api<Claim>('/me/profile-claim', 'POST', { guest_id: Number(guest) }))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button type="button" className="profile-row" onClick={() => setModal('profile-history')}>
        Моя история игр
        <span>
          {claim?.status === 'accepted'
            ? 'Привязана'
            : claim?.status === 'pending'
              ? 'На проверке'
              : claim?.status === 'rejected'
                ? 'Отклонена'
                : 'Привязать'}
        </span>
      </button>
      {open && (
        <Modal title="Моя история игр" close={() => setModal(null)}>
          <section className="profile-link">
            <p>
              Если вы уже играли в клубе, выберите свою прежнюю карточку. Администратор проверит
              связь и объединит статистику. После подтверждения ваше игровое имя будет взято из
              исторической карточки.
            </p>
            {error && (
              <p role="alert" className="alert error">
                {error}
              </p>
            )}
            {claim && (
              <p role="status">
                {claim.status === 'pending'
                  ? 'Ожидает подтверждения'
                  : claim.status === 'accepted'
                    ? 'Карточка привязана'
                    : 'Заявка отклонена'}
                :{' '}
                <PlayerName
                  playerId={claim.status === 'accepted' ? claim.player_id : claim.guest_id}
                  alias={claim.guest}
                />
              </p>
            )}
            {claim?.status !== 'accepted' && (
              <>
                <label>
                  Поиск исторической карточки
                  <input value={search} onChange={(e) => setSearch(e.target.value)} />
                </label>
                <label>
                  Моя прежняя карточка
                  <select value={guest} onChange={(e) => setGuest(e.target.value)}>
                    <option value="">Выберите своё имя</option>
                    {players
                      .filter(
                        (p) =>
                          p.guest &&
                          !p.shared_keeper &&
                          p.alias.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
                      )
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.alias}
                        </option>
                      ))}
                  </select>
                </label>
                <Button
                  disabled={busy || !guest}
                  className="secondary"
                  onClick={() => void submit()}
                >
                  Запросить привязку
                </Button>
              </>
            )}
          </section>
        </Modal>
      )}
    </>
  )
}

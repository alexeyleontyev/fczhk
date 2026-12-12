import { lazy, Suspense, useState } from 'react'
import { SectionTabs } from './section-tabs'
import { api } from './api'
import type { SeasonFilter } from './seasons'
import { PlayerStats } from './results'
import { Button, Modal, moduleUnavailable } from './ui'
import { ProfileLink } from './profile-link'
import { ProfileHeader } from './profile-header'
import type { Player, Run } from './types'

const AvatarEditor = lazy(() => import('./avatar-editor').catch(moduleUnavailable))

export function ProfileScreen({
  me,
  modal,
  setModal,
  busy,
  run,
  openGame,
  openStats,
  logout,
  players,
  ...seasonFilter
}: SeasonFilter & {
  me: Player
  modal: string | null
  setModal: (name: string | null) => void
  busy: boolean
  run: Run
  openGame: (id: number) => void
  openStats: (id: number) => void
  logout: () => Promise<void>
  players: Player[]
}) {
  const [section, setSection] = useState('stats')
  const close = () => setModal(null)
  const photo = () => setModal('profile-photo')
  return (
    <section className="club-profile">
      <ProfileHeader player={me} editPhoto={photo} />
      <SectionTabs
        label="Разделы профиля"
        value={section}
        onChange={setSection}
        options={[
          { value: 'stats', label: 'Статистика' },
          { value: 'settings', label: 'Настройки' },
        ]}
      >
        <div hidden={section !== 'stats'}>
          <PlayerStats
            playerId={me.id}
            player={me}
            viewerId={me.id}
            showIdentity={false}
            onMatch={openGame}
            onPlayer={openStats}
            {...seasonFilter}
          />
        </div>
        <div hidden={section !== 'settings'}>
          <div className="profile-group">
            <button type="button" className="profile-row" onClick={photo}>
              Фото профиля
              <span>
                {me.avatar_hash ? 'Своё фото' : me.telegram_photo_url ? 'Из Telegram' : 'Инициалы'}
              </span>
            </button>
            <button type="button" className="profile-row" onClick={() => setModal('profile-name')}>
              Игровое имя <span>{me.alias}</span>
            </button>
            <ProfileLink players={players} open={modal === 'profile-history'} setModal={setModal} />
          </div>
          <button
            type="button"
            className="profile-logout"
            onClick={() => setModal('profile-exit')}
            disabled={busy}
          >
            Выйти из аккаунта
          </button>
        </div>
      </SectionTabs>
      {modal === 'profile-photo' && (
        <Modal title="Фото профиля" close={close}>
          <Suspense fallback={<p role="status">Открываем редактор…</p>}>
            <AvatarEditor me={me} busy={busy} run={run} close={close} />
          </Suspense>
        </Modal>
      )}
      {modal === 'profile-name' && (
        <Modal title="Игровое имя" close={close}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const alias = new FormData(e.currentTarget).get('alias')
              void run(async () => {
                await api('/me', 'PATCH', { alias })
                close()
              }, 'Имя обновлено')
            }}
          >
            <label>
              Игровое имя
              <input name="alias" defaultValue={me.alias} required minLength={2} maxLength={60} />
            </label>
            <p className="muted caption">Так вас увидят в заявках и составах.</p>
            <Button type="submit" disabled={busy}>
              Сохранить имя
            </Button>
          </form>
        </Modal>
      )}
      {modal === 'profile-exit' && (
        <Modal title="Выход из профиля" close={close}>
          <p>Выйти из аккаунта на этом устройстве?</p>
          <Button className="secondary" disabled={busy} onClick={() => void run(logout)}>
            Выйти
          </Button>
        </Modal>
      )}
    </section>
  )
}

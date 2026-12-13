export const linkedScreens = ['auction', 'lineup', 'field', 'prediction']

export function sectionScreen(tab: string, id?: string) {
  return !!id && [id, id + '-board', id + '-host', id + '-access'].includes(tab)
}

export function requestedGame() {
  const query = new URLSearchParams(location.search)
  const start = window.Telegram?.WebApp?.initDataUnsafe?.start_param?.match(
    /^game_(\d+)(?:_(auction|lineup|field|prediction))?$/,
  )
  const id = Number(start?.[1] ?? query.get('game'))
  const screen = start?.[2] ?? query.get('screen')
  return {
    id: Number.isInteger(id) && id > 0 ? id : null,
    screen: linkedScreens.includes(screen ?? '') ? screen! : 'game',
    pending: screen || window.Telegram?.WebApp?.initDataUnsafe?.start_param || '',
  }
}

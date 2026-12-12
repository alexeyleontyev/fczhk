export type SeasonFilter = {
  season: string
  seasons: string[]
  onSeason: (season: string) => void
}

export function seasonQuery(season: string) {
  return season ? `?season=${encodeURIComponent(season)}` : ''
}

export function defaultSeason(seasons: string[], at = new Date()) {
  const year = new Intl.DateTimeFormat('en', { timeZone: 'Europe/Moscow', year: 'numeric' }).format(
    at,
  )
  return seasons.includes(year) ? year : (seasons[0] ?? '')
}

export function SeasonSelect({
  season,
  seasons,
  onSeason,
  compact,
}: SeasonFilter & { compact?: boolean }) {
  return (
    <label className="season-filter">
      {!compact && <span>Период</span>}
      <select
        aria-label="Период статистики"
        value={season}
        onChange={(e) => onSeason(e.target.value)}
      >
        <option value="">{compact ? 'Все сезоны' : 'Общая · все сезоны'}</option>
        {seasons.map((value) => (
          <option key={value} value={value}>
            {compact ? value : `Сезон ${value}`}
          </option>
        ))}
      </select>
    </label>
  )
}

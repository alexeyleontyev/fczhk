import { expect, test } from './app-test'

test('decimal averages and total stay separated from each other and the rating inputs', async ({
  page,
  request,
}) => {
  const { token } = await (await request.post('/api/auth/demo/player')).json()
  const player = {
    id: 9901,
    alias: 'Полевой игрок 1234567890123',
    guest: true,
    ratings: { field: { attack: 2.11, defense: 4.22 }, keeper: { attack: null, defense: null } },
    my_ratings: { field: { attack: 2.5, defense: 4.5, revision: 1 }, keeper: null },
  }
  await page.route('**/api/players', (route) => route.fulfill({ json: [player] }))
  await page.addInitScript((token) => sessionStorage.setItem('fczhk-session', token), token)
  await page.goto('/')
  await page.getByRole('button', { name: 'Игроки', exact: true }).click()
  const row = page.locator('.catalog-person')
  await expect(row.locator('.catalog-average, .catalog-total')).toHaveText(['2,11', '4,22', '6,33'])

  for (const [width, fontSize] of [
    [320, 16],
    [360, 16],
    [390, 16],
    [360, 20],
  ]) {
    await page.setViewportSize({ width, height: 900 })
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = `${size}px`
    }, fontSize)
    const layout = await row.evaluate((tr) => {
      const scores = [...tr.querySelectorAll('.catalog-average, .catalog-total')].map((cell) => {
        const range = document.createRange()
        range.selectNodeContents(cell)
        return range.getBoundingClientRect()
      })
      const inputs = [...tr.querySelectorAll('input')]
      const firstInput = inputs[0].getBoundingClientRect()
      const container = tr.closest('.table-scroll')!
      return {
        gaps: scores.map((score, i) => (scores[i + 1] ?? firstInput).left - score.right),
        inputsFit: inputs.every((input) => input.scrollWidth <= input.clientWidth),
        tableFits: container.scrollWidth <= container.clientWidth,
      }
    })
    expect(Math.min(...layout.gaps), `width ${width}, font ${fontSize}`).toBeGreaterThanOrEqual(4)
    expect(layout.inputsFit).toBe(true)
    expect(layout.tableFits).toBe(true)
  }
})

test('catalog saves field and keeper votes inline and rejects a stale revision', async ({
  page,
  request,
}) => {
  const auth = await (await request.post('/api/auth/demo/admin')).json()
  const headers = { Authorization: `Bearer ${auth.token}` }
  const alias = `Табличные оценки ${Date.now()}`
  const guest = await (
    await request.post('/api/players/guests', { headers, data: { alias } })
  ).json()
  const otherAlias = `${alias} другой`
  const other = await (
    await request.post('/api/players/guests', { headers, data: { alias: otherAlias } })
  ).json()
  await page.route('**/api/matches/last-completed', (route) =>
    route.fulfill({ json: { id: 99, participant_ids: [guest.id, other.id] } }),
  )
  await page.addInitScript((token) => sessionStorage.setItem('fczhk-session', token), auth.token)
  await page.goto('/')
  await page.getByRole('button', { name: 'Игроки', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Оценить игроков', exact: true })).toHaveCount(0)
  await page.getByLabel('Поиск игроков', { exact: true }).fill(alias)
  const row = page
    .locator('.catalog-person')
    .filter({ has: page.getByRole('button', { name: alias, exact: true }) })
  const attack = row.getByLabel(`Моя атака: ${alias}`, { exact: true })
  const defense = row.getByLabel(`Моя защита: ${alias}`, { exact: true })
  const save = row.getByRole('button', { name: `Сохранить оценки: ${alias}`, exact: true })
  await page.getByLabel('Только участники предыдущей игры', { exact: true }).check()
  await expect(page.locator('.catalog-person')).toHaveCount(2)
  const otherDraft = page.getByLabel(`Моя защита: ${otherAlias}`, { exact: true })
  await otherDraft.fill('2,7')
  await expect(save).toBeDisabled()
  await attack.fill('0')
  await defense.fill('4,2')
  await save.click()
  await expect(
    page.getByRole('status').filter({ hasText: `Оценки сохранены: ${alias}` }),
  ).toBeVisible()
  await expect(save).toBeDisabled()
  await expect(row.locator('.catalog-total')).toHaveText('4,2')
  await expect(otherDraft).toHaveValue('2,7')
  await expect(page.locator('.catalog-person')).toHaveCount(2)
  await defense.fill('4,5')
  expect(
    (
      await request.put(`/api/players/${guest.id}/ratings`, {
        headers,
        data: { position: 'field', attack: 1, defense: 2, revision: 1 },
      })
    ).ok(),
  ).toBe(true)
  await save.click()
  await expect(
    page.getByRole('alert').filter({ hasText: 'Оценку изменили в другом окне' }),
  ).toBeVisible()
  await expect(defense).toHaveValue('4,5')
  await attack.fill('2')
  await expect(save).toBeDisabled()
  await page.getByRole('button', { name: 'Использовать оценку сервера', exact: true }).click()
  await expect(attack).toHaveValue('1')
  await expect(defense).toHaveValue('2')
  await defense.fill('3,3')
  const fieldSave = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/players/${guest.id}/ratings`) &&
      response.request().method() === 'PUT',
  )
  await save.click()
  expect((await fieldSave).ok()).toBe(true)
  await expect(row.locator('.catalog-total')).toHaveText('4,3')
  await expect(save).toBeDisabled()
  expect(
    (await (await request.get(`/api/players/${guest.id}/ratings/field`, { headers })).json()).own
      .defense,
  ).toBe(3.3)
  await page
    .getByRole('tablist', { name: 'Амплуа для оценки' })
    .getByRole('tab', { name: 'Вратари', exact: true })
    .click()
  await expect(attack).toHaveCount(0)
  await defense.fill('0')
  const keeperSave = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/players/${guest.id}/ratings`) &&
      response.request().method() === 'PUT',
  )
  await save.click()
  expect((await keeperSave).ok()).toBe(true)
  await expect(row.locator('.catalog-average')).toHaveText('0')
  await expect(save).toBeDisabled()
  expect(
    (await (await request.get(`/api/players/${guest.id}/ratings/keeper`, { headers })).json()).own
      .defense,
  ).toBe(0)
  await page
    .getByRole('tablist', { name: 'Амплуа для оценки' })
    .getByRole('tab', { name: 'Полевые', exact: true })
    .click()
  await expect(attack).toHaveValue('1')
  await expect(defense).toHaveValue('3,3')
  await page.getByLabel('Только участники предыдущей игры', { exact: true }).uncheck()
  await page.getByLabel('Поиск игроков', { exact: true }).fill(auth.player.alias)
  await expect(page.locator('.catalog-person input')).toHaveCount(0)
})

test('previous-game filter, sorting every column and pinned games at mobile widths', async ({
  page,
  request,
}) => {
  const auth = await (await request.post('/api/auth/demo/player')).json()
  const headers = { Authorization: `Bearer ${auth.token}` }
  const people = await (await request.get('/api/players', { headers })).json()
  const selected = people.filter((p: { shared_keeper?: boolean }) => !p.shared_keeper).slice(0, 3)
  await page.route('**/api/matches/last-completed', (route) =>
    route.fulfill({ json: { id: 99, participant_ids: [selected[0].id, selected[1].id] } }),
  )
  const rows = selected.map((p: { id: number; alias: string }, i: number) => ({
    player_id: p.id,
    alias: p.alias,
    games: 20 - i * 4,
    wins: 8 + i,
    draws: i,
    losses: 12 - i * 6,
    points: 24 + i * 4,
    goals: 13 - i * 5,
    assists: i * 3,
    goal_assist: 13 - i * 2,
    win_rate: 40 + i * 10,
  }))
  await page.route('**/api/leaderboards*', (route) =>
    route.fulfill({
      json: {
        results: { matches: 20, boards: { points: [...rows].reverse() } },
        community: { boards: {} },
      },
    }),
  )
  await page.addInitScript((token) => sessionStorage.setItem('fczhk-session', token), auth.token)
  await page.goto('/')
  await page.getByRole('button', { name: 'Игроки', exact: true }).click()
  await page.getByLabel('Только участники предыдущей игры', { exact: true }).check()
  await expect(page.locator('.catalog-person')).toHaveCount(2)
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const saveBounds = await page.locator('.catalog-save').first().boundingBox()
    expect(saveBounds!.x + saveBounds!.width).toBeLessThanOrEqual(width)
    await page.screenshot({ path: `test-results/table-catalog-${width}.png`, fullPage: true })
  }
  await page
    .getByRole('tablist', { name: 'Разделы игроков', exact: true })
    .getByRole('tab', { name: 'Зачёты', exact: true })
    .click()
  const table = page.locator('.results-table')
  await expect(table.locator('tbody tr')).toHaveCount(3)
  const tabs = page.getByRole('tablist', { name: 'Вид зачёта', exact: true })
  await expect(tabs.getByRole('tab', { name: 'Игры', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(table.locator('tbody .result-name').first()).toHaveText(selected[2].alias)
  for (const [view, labels] of [
    ['Игры', ['№', 'Игрок', 'Игры', 'Очки', 'Победы', 'Ничьи', 'Поражения', 'Винрейт']],
    ['Голы и пасы', ['№', 'Игрок', 'Игры', 'Голы', 'Пасы', 'Гол + пас']],
  ] as const) {
    await tabs.getByRole('tab', { name: view, exact: true }).click()
    await expect(table.getByRole('columnheader')).toHaveCount(labels.length)
    if (view === 'Игры')
      await expect(table.getByRole('button', { name: 'Голы', exact: true })).toHaveCount(0)
    else {
      await expect(table.getByRole('button', { name: 'Очки', exact: true })).toHaveCount(0)
      await expect(table.locator('tbody .result-name').first()).toHaveText(selected[0].alias)
      await expect(table.locator('tbody .result-rank')).toHaveText(['1', '2', '3'])
    }
    for (const label of labels) {
      const header = table
        .getByRole('columnheader')
        .filter({ has: page.getByRole('button', { name: label, exact: true }) })
      await header.getByRole('button').click()
      const first = await table.locator('tbody .result-name').allTextContents()
      await header.getByRole('button').click()
      expect(await table.locator('tbody .result-name').allTextContents()).toEqual(
        [...first].reverse(),
      )
    }
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      const region = page.getByRole('region', {
        name: 'Зачёты с горизонтальной прокруткой',
        exact: true,
      })
      await region.evaluate((el) => {
        el.scrollLeft = 0
      })
      const nameBefore = await table.locator('tbody .result-name').first().boundingBox()
      const gamesBefore = await table.locator('tbody .result-games').first().boundingBox()
      await region.evaluate((el) => {
        el.scrollLeft = el.scrollWidth
      })
      const nameAfter = await table.locator('tbody .result-name').first().boundingBox()
      const gamesAfter = await table.locator('tbody .result-games').first().boundingBox()
      expect(Math.abs(nameBefore!.x - nameAfter!.x)).toBeLessThan(1)
      expect(Math.abs(gamesBefore!.x - gamesAfter!.x)).toBeLessThan(1)
      expect(nameAfter!.x + nameAfter!.width).toBeLessThanOrEqual(gamesAfter!.x + 1)
      expect(gamesAfter!.x + gamesAfter!.width).toBeLessThanOrEqual(width)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      await page.screenshot({
        path: `test-results/table-results-${view === 'Игры' ? 'games' : 'scoring'}-${width}.png`,
        fullPage: true,
      })
    }
  }
  await tabs.getByRole('tab', { name: 'Игры', exact: true }).click()
  await expect(
    table
      .getByRole('columnheader')
      .filter({ has: page.getByRole('button', { name: 'Винрейт', exact: true }) }),
  ).toHaveAttribute('aria-sort', 'ascending')
  await tabs.getByRole('tab', { name: 'Голы и пасы', exact: true }).click()
  await expect(
    table
      .getByRole('columnheader')
      .filter({ has: page.getByRole('button', { name: 'Гол + пас', exact: true }) }),
  ).toHaveAttribute('aria-sort', 'ascending')
  await page.getByLabel('Поиск игроков', { exact: true }).fill(selected[0].alias)
  await expect(table.locator('tbody tr')).toHaveCount(1)
  await tabs.getByRole('tab', { name: 'Голы и пасы', exact: true }).focus()
  await page.keyboard.press('ArrowLeft')
  await expect(tabs.getByRole('tab', { name: 'Игры', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(table.locator('tbody tr')).toHaveCount(1)
  await page.getByLabel('Поиск игроков', { exact: true }).fill('')
  await page.getByLabel('Игр больше', { exact: true }).fill('16')
  await expect(table.locator('tbody tr')).toHaveCount(1)
  await tabs.getByRole('tab', { name: 'Голы и пасы', exact: true }).click()
  await expect(table.locator('tbody tr')).toHaveCount(1)
  await page.getByLabel('Игр больше', { exact: true }).fill('99')
  await expect(table.locator('tbody tr')).toHaveCount(0)
  await expect(tabs).toBeVisible()
  await tabs.getByRole('tab', { name: 'Игры', exact: true }).click()
  await expect(table.locator('tbody tr')).toHaveCount(0)
  await page.getByLabel('Игр больше', { exact: true }).fill('0')
  await expect(table.locator('tbody tr')).toHaveCount(3)
  await expect(
    table
      .getByRole('columnheader')
      .filter({ has: page.getByRole('button', { name: 'Винрейт', exact: true }) }),
  ).toHaveAttribute('aria-sort', 'ascending')
})

for (const role of ['admin', 'player']) {
  test(`no collection: ${role} sees countdown and archive; admin has schedule shortcut`, async ({
    page,
    request,
  }) => {
    const auth = await (await request.post(`/api/auth/demo/${role}`)).json()
    const headers = { Authorization: `Bearer ${auth.token}` }
    const current = await (await request.get('/api/matches/current', { headers })).json()
    await page.route('**/api/matches/current', (route) =>
      route.fulfill({ json: { ...current, status: 'completed' } }),
    )
    await page.route('**/api/matches/last-completed', (route) =>
      route.fulfill({
        json: {
          ...current,
          participant_ids: [],
          result: { completed: true, score: { white: 6, black: 8 } },
        },
      }),
    )
    await page.route('**/api/schedule/next', (route) =>
      route.fulfill({
        json: {
          server_now: '2026-10-25T22:00:00+03:00',
          opening_at: '2026-10-27T12:00:00+03:00',
          starts_at: '2026-10-30T20:00:00+03:00',
          location: 'Манеж',
        },
      }),
    )
    await page.addInitScript((token) => sessionStorage.setItem('fczhk-session', token), auth.token)
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Следующая игра', exact: true })).toBeVisible()
    await expect(page.getByRole('timer')).toContainText('1 д.')
    await expect(page.locator('.collection-countdown')).toContainText('12:00')
    await expect(page.locator('.previous-game-score')).toContainText('6 : 8')
    await expect(page.getByRole('button', { name: 'Игра', exact: true })).toHaveClass('active')
    if (role === 'admin') {
      await page.getByRole('button', { name: 'Новая игра', exact: true }).click()
      await expect(page.getByRole('dialog', { name: 'Новая игра', exact: true })).toBeVisible()
      await page.getByRole('dialog').getByRole('button', { name: 'Закрыть', exact: true }).click()
      await page.getByRole('button', { name: 'Настройки', exact: true }).click()
      await page.getByRole('tab', { name: 'Администраторы', exact: true }).click()
      await page.getByRole('button', { name: 'Игра', exact: true }).click()
      await page.getByRole('button', { name: /Управление → Расписание/ }).click()
      await expect(page.getByRole('tab', { name: 'Расписание', exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
      )
      await expect(page.getByLabel('Время открытия сбора · Москва', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Игра', exact: true }).click()
    } else
      await expect(page.getByRole('button', { name: /Управление → Расписание/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'Итог, голы и составы', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Выходим на поле.' })).toBeVisible()
    await page.getByRole('button', { name: 'Игра', exact: true }).click()
    await page.route('**/api/schedule/next', (route) =>
      route.fulfill({
        json: {
          server_now: '2026-10-25T22:00:00+03:00',
          opening_at: null,
          starts_at: null,
          location: null,
        },
      }),
    )
    await page.reload()
    await expect(
      page.getByRole('heading', { name: 'Следующий сбор ещё не запланирован', exact: true }),
    ).toBeVisible()
    await expect(page.getByRole('timer')).toHaveCount(0)
    await page.screenshot({ path: `test-results/next-game-${role}-390.png`, fullPage: true })
  })
}

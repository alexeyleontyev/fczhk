import { expect, test, type Locator } from './app-test'

test('custom crop appears in both profiles, roster, catalog and rating flow, then resets', async ({
  page,
  request,
}) => {
  const admin = await (await request.post('/api/auth/demo/admin')).json()
  const member = await (await request.post('/api/auth/demo/player')).json()
  const headers = { Authorization: `Bearer ${admin.token}` }
  const alias = admin.player.alias
  const portrait = async (container: Locator, width: number) => {
    const img = container.locator('.player-avatar img')
    await img.scrollIntoViewIfNeeded()
    await expect(img).toHaveJSProperty('naturalWidth', 256)
    await expect(img).toHaveCSS('width', `${width}px`)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto('/')
  const enter = async (token: string) => {
    await page.evaluate((value) => sessionStorage.setItem('fczhk-session', value), token)
    await page.reload()
  }
  const profile = page.getByRole('button', { name: 'Профиль', exact: true })
  const dialog = page.getByRole('dialog')
  try {
    await enter(admin.token)
    await profile.click()
    await page.getByRole('button', { name: 'Изменить фото профиля' }).click()
    const input = dialog.locator('input[type=file]')
    await input.setInputFiles({
      name: 'bad.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from('broken'),
    })
    await expect(dialog.getByRole('alert')).toContainText('Не удалось прочитать')
    await input.setInputFiles({
      name: 'large.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.alloc(5_000_001),
    })
    await expect(dialog.getByRole('alert')).toContainText('5 МБ')
    await input.setInputFiles('public/assets/club/ucl-pro-26-27.jpg')
    await dialog.getByRole('slider').fill('160')
    const canvas = dialog.locator('canvas')
    const before = await canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL())
    await canvas.press('ArrowRight')
    await expect
      .poll(() => canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL()) !== before)
      .toBe(true)
    await page.screenshot({ path: 'test-results/avatar-editor-320.png' })
    await dialog.getByRole('button', { name: 'Сохранить фото' }).click()
    await expect(dialog).toHaveCount(0)
    await portrait(page.locator('.edit-photo'), 53)
    await page.screenshot({ path: 'test-results/avatar-self-320.png' })
    await enter(member.token)
    const roster = page.locator('.roster-name').getByRole('button', { name: alias, exact: true })
    await portrait(roster, 28)
    await expect(page.locator('.roster-reserve .player-avatar').first()).toBeVisible()
    await page.screenshot({ path: 'test-results/avatar-roster-320.png' })
    await page.getByRole('button', { name: 'Игроки', exact: true }).click()
    await page.getByLabel('Поиск игроков', { exact: true }).fill(alias)
    const name = page.locator('.catalog-person').getByRole('button', { name: alias, exact: true })
    await portrait(name, 24)
    await name.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await page.screenshot({ path: 'test-results/avatar-catalog-320.png' })
    await name.click()
    await portrait(dialog.locator('.profile-header'), 48)
    await expect(dialog.getByRole('button', { name: 'Изменить фото профиля' })).toHaveCount(0)
    await page.screenshot({ path: 'test-results/avatar-public-320.png' })
    await dialog.getByRole('button', { name: 'Оценить игрока', exact: true }).click()
    const person = dialog.locator('.rating-subject')
    await portrait(person, 36)
    await page.screenshot({ path: 'test-results/avatar-rating-320.png' })
    await dialog.getByLabel('Оцениваемый игрок').selectOption({ label: 'Даниил' })
    await expect(person.locator('.player-avatar')).toHaveText('Д')
    await expect(person.locator('img')).toHaveCount(0)
    await enter(admin.token)
    await profile.click()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('tab', { name: 'Настройки', exact: true }).click()
    const row = page.getByRole('button', { name: /^Фото профиля/ })
    await expect(row).toContainText('Своё фото')
    await page.screenshot({ path: 'test-results/avatar-settings-390.png' })
    await row.click()
    await dialog.getByRole('button', { name: 'Убрать своё фото' }).click()
    await expect(row).toContainText('Инициалы')
    await expect(page.locator('.edit-photo img')).toHaveCount(0)
  } finally {
    await request.delete('/api/me/avatar', { headers })
  }
})

test('Telegram photo returns after reset and a broken Telegram URL falls back to initials', async ({
  page,
  request,
}) => {
  const { token, player } = await (await request.post('/api/auth/demo/player')).json()
  const headers = { Authorization: `Bearer ${token}` }
  const url = 'https://t.me/i/userpic/320/fixture.jpg'
  const file = 'public/assets/club/ucl-pro-26-27.jpg'
  const data = await (await request.get('/assets/club/ucl-pro-26-27.jpg')).body()
  // Use a signed-in demo account, substituting only Telegram's picture link and CDN.
  await page.route('**/api/me', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ json: { ...(await response.json()), telegram_photo_url: url } })
  })
  await page.route(url, (route) => route.fulfill({ path: file, contentType: 'image/jpeg' }))
  await page.addInitScript((value) => sessionStorage.setItem('fczhk-session', value), token)
  const profile = page.getByRole('button', { name: 'Профиль', exact: true })
  const photo = page.locator('.edit-photo')
  try {
    expect((await request.put('/api/me/avatar', { headers, data })).ok()).toBe(true)
    await page.goto('/')
    await profile.click()
    await expect(photo.locator('img')).toHaveAttribute('src', /^blob:/)
    await photo.click()
    await page.getByRole('button', { name: 'Вернуть фото Telegram' }).click()
    await expect(photo.locator('img')).toHaveAttribute('src', url)
    await expect
      .poll(() => photo.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0)
    await page.route(url, (route) => route.fulfill({ status: 404 }))
    await page.reload()
    await profile.click()
    await expect(photo).toHaveText(player.alias[0])
    await expect(photo.locator('img')).toHaveCount(0)
  } finally {
    await request.delete('/api/me/avatar', { headers })
  }
})

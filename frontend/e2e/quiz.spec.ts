import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { autoEnterClub, expect, test, type Page } from './app-test'

test('public client contains no quiz screens, styles, links or labels', async ({ request }) => {
  const assets = readdirSync('dist/assets', { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.(js|css|html|map|json)$/i.test(name))
    .map((name) => 'dist/assets/' + name)
  expect(assets.length).toBeGreaterThan(0)
  for (const path of ['dist/index.html', ...assets]) {
    const text = readFileSync(path, 'utf8')
    expect(
      /quiz|(?:^|[^а-яё])квиз|q-board|q-sheet|Бланки команд/iu.test(path + '\n' + text),
      path,
    ).toBe(false)
  }
  const script = await request.get('/api/quiz/ui.js')
  expect(script.status()).toBe(404)
  expect(await script.json()).toEqual(await (await request.get('/api/not-a-section')).json())
})

test('Telegram startapp link respects the current account', async ({ page, request }) => {
  const member = await (await request.post('/api/auth/demo/player')).json()
  const owner = await (await request.post('/api/auth/demo/admin')).json()
  await page.route('**/telegram-web-app.js', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: "window.Telegram={WebApp:{initData:'test',initDataUnsafe:{start_param:'quiz'},ready(){},expand(){}}}",
    }),
  )
  let token = member.token
  await page.route('**/api/auth/telegram', (route) => route.fulfill({ json: { token } }))
  const requests: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/api/quiz/')) requests.push(r.url())
  })
  await page.goto('/#tgWebAppData=test')
  await expect(page.getByRole('navigation', { name: 'Главная навигация' })).toBeVisible()
  await expect(page.getByText('Квизы', { exact: true })).toHaveCount(0)
  expect(requests).toEqual([])
  token = owner.token
  await page.evaluate(() => sessionStorage.removeItem('fczhk-session'))
  await page.reload()
  await expect(page.locator('.quiz')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Доступ', exact: true })).toBeVisible()
})

test('hidden links, admin, selected tester, revocation and account switch', async ({
  page,
  request,
}) => {
  const owner = await (await request.post('/api/auth/demo/admin')).json()
  const player = await (await request.post('/api/auth/demo/player?member=18')).json()
  const headers = { Authorization: 'Bearer ' + owner.token }
  const guestHeaders = { Authorization: 'Bearer ' + player.token }
  const id = player.player.id
  const access = async (mode: string, testers: number[], hosts: number[]) => {
    const { version } = await (await request.get('/api/quiz/access', { headers })).json()
    const result = await request.put('/api/quiz/access', {
      headers,
      data: { version, mode, testers, hosts },
    })
    expect(result.ok()).toBe(true)
  }
  const admin = async (is_admin: boolean) => {
    const people = await (await request.get('/api/administrators', { headers })).json()
    const { revision } = people.find((p: { id: number }) => p.id === id)
    const result = await request.put('/api/administrators/' + id, {
      headers,
      data: { revision, is_admin },
    })
    expect(result.ok()).toBe(true)
  }
  const calls: string[] = []
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.includes('/quiz/')) calls.push(r.url())
  })
  const hidden = async () => {
    await expect(page.getByRole('navigation', { name: 'Главная навигация' })).toBeVisible()
    await expect(page.getByText('Квизы', { exact: true })).toHaveCount(0)
    await expect(page.locator('.quiz')).toHaveCount(0)
    await expect(page).not.toHaveURL(/screen=quiz/)
  }
  const recheck = async () => {
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  }
  try {
    await page.goto('/?demoPlayer=18&screen=quiz-board')
    await page.getByRole('button', { name: 'Войти игроком №18' }).click()
    await hidden()
    await admin(true)
    await access('hidden', [id], [id])
    for (const screen of ['quiz', 'quiz-access', 'quiz-host', 'quiz-board']) {
      await page.goto('/?screen=' + screen)
      await hidden()
    }
    await page.getByRole('button', { name: 'Настройки' }).click()
    await expect(page.getByRole('tab', { name: 'Диагностика' })).toBeVisible()
    await hidden()
    await access('testing', [], [id])
    await page.reload()
    await hidden()
    expect(calls).toEqual([])
    await access('testing', [id], [])
    await recheck()
    await page.getByRole('button', { name: 'Квизы', exact: true }).click()
    await expect(page.locator('.quiz')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Ведущий', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Доступ', exact: true })).toHaveCount(0)
    await page.evaluate(() => sessionStorage.setItem('fczhk-private-1', 'draft'))
    await access('hidden', [id], [id])
    expect((await request.get('/api/quiz/ui.js', { headers: guestHeaders })).status()).toBe(404)
    await recheck()
    await hidden()
    expect(await page.evaluate(() => sessionStorage.getItem('fczhk-private-1'))).toBeNull()
    await page.getByRole('button', { name: 'Сменить роль' }).click()
    await page.getByRole('button', { name: 'Войти администратором' }).click()
    await page.getByRole('button', { name: 'Квизы', exact: true }).click()
    await expect(page.locator('.quiz')).toBeVisible()
    await page.getByRole('button', { name: 'Сменить роль' }).click()
    await page.getByRole('button', { name: 'Войти игроком' }).click()
    await hidden()
  } finally {
    await access('hidden', [], [])
    await admin(false)
  }
})

test('private team quiz, captain sheet, independent board, reveal and final', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(110000)
  const owner = await (await request.post('/api/auth/demo/admin')).json()
  const player = await (await request.post('/api/auth/demo/player')).json()
  const teammate = await (await request.post('/api/auth/demo/player?member=3')).json()
  const second = await browser.newPage({ viewport: { width: 390, height: 844 } })
  const headers = { Authorization: 'Bearer ' + owner.token }
  const member = await browser.newPage({ viewport: { width: 320, height: 760 } })
  const board = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  const desktop = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  const panel = desktop.getByRole('complementary', { name: 'Бланки команд' })
  const progress = panel.getByRole('progressbar', { name: 'Заполнено · Легенды' })
  const errors: string[] = []
  async function login(p: Page, token: string, screen = '') {
    p.on('pageerror', (err) => errors.push(err.message))
    await p.addInitScript((t) => sessionStorage.setItem('fczhk-session', t), token)
    if (p !== page) await autoEnterClub(p)
    await p.goto('/' + screen)
  }
  const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
  const host = (name: string) => button(page, name).click()
  const ok = async (p: Page) =>
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  try {
    await login(member, player.token, '?screen=quiz')
    await expect(member.getByRole('navigation', { name: 'Главная навигация' })).toBeVisible()
    await expect(button(member, 'Квизы')).toHaveCount(0)
    await login(page, owner.token)
    await host('Настройки')
    await page.getByRole('tab', { name: 'Квизы', exact: true }).click()
    await host('Закрытое тестирование')
    await page.getByLabel('Тест · ' + player.player.alias, { exact: true }).check()
    await page.getByLabel('Тест · ' + teammate.player.alias, { exact: true }).check()
    await host('Сохранить доступ')
    await expect(page.getByText('Доступ сохранён')).toBeVisible()
    await host('Ведущий')
    await host('Пример на 10 вопросов')
    await page
      .getByLabel('Переписка для показа с ответом')
      .fill('12:30 · Капитан — Вот это гол!\n12:31 · Вратарь — Я старался — честно.')
    await ok(page)
    await page.locator('.q-chapter').nth(1).click()
    await page.getByLabel('Только отмеченные места для запятых').check()
    await page.locator('.q-slot-editor').getByRole('button', { name: 'Когда' }).click()
    await expect(
      page.getByText(/Всего мест 3 · Верных 2 · Ложных 1 · За выбор всех \+1/),
    ).toBeVisible()
    await expect(page.getByText(/Можно набрать баллы, отметив всё подряд/)).toBeVisible()
    await host('Сохранить шаблон')
    await host('Открыть регистрацию')
    await expect(button(page, 'Начать игру')).toBeVisible()
    await login(desktop, owner.token, '?screen=quiz-host')
    await expect(button(desktop, 'Начать игру')).toBeVisible()
    await expect(panel).toBeHidden()
    await login(board, owner.token, '?screen=quiz-board')
    await expect(board.locator('.q-invite svg')).toBeVisible()
    await expect(board.locator('.q-nameplate')).toContainText('Жёлтый Колобок')
    await expect(board.locator('.q-nameplate')).toContainText('Тест')
    await button(board, 'На весь экран').click()
    await expect(board.locator('.q-board-tools')).toBeHidden()
    await expect(button(board, 'Начать игру')).toHaveCount(0)
    await member.reload()
    await button(member, 'Квизы').click()
    await expect(button(member, 'Ведущий')).toHaveCount(0)
    await member.getByLabel('Название команды').fill('Легенды')
    await button(member, 'Создать команду').click()
    await expect(board.getByText('Легенды')).toBeVisible()
    await login(second, teammate.token, '?screen=quiz')
    await button(second, 'Вступить').click()
    await expect(board.getByText(teammate.player.alias, { exact: true })).toBeVisible()
    await expect(page.locator('.q-member').filter({ hasText: teammate.player.alias })).toBeVisible()
    await host('Начать игру')
    await host('Открыть раунд')
    await member.getByLabel('Ответ команды').fill('Желтого')
    const saved = async () => expect(member.getByText('Бланк сохранён')).toBeVisible()
    await saved()
    await member.reload()
    await expect(member.getByLabel('Ответ команды')).toHaveValue('Желтого')
    await expect(second.getByLabel('Ответ команды')).toHaveValue('Желтого')
    await expect(progress).toHaveAttribute('value', '1')
    await expect(progress).toHaveAttribute('max', '5')
    await expect(panel.locator('dd')).toHaveText(['1 из 5', '0 из 1'])
    await expect(panel).not.toContainText('Желтого')
    const banner = await desktop.locator('.q-banner').boundingBox()
    const sidebar = await panel.boundingBox()
    expect(sidebar!.x).toBeGreaterThan(banner!.x + banner!.width)
    await ok(desktop)
    await expect(page.locator('.q-sheet-progress')).toBeHidden()
    await expect(page.getByText('Сдали бланк 0 из 1')).toBeVisible()
    await expect(member.locator('.q-sheet-progress')).toHaveCount(0)
    await expect(board.locator('.q-sheet-progress')).toHaveCount(0)
    await expect(second.getByLabel('Ответ команды')).toBeDisabled()
    await page.getByText('Команды и капитаны', { exact: true }).click()
    await host('Назначить капитаном')
    await expect(second.getByLabel('Ответ команды')).toBeEnabled()
    await expect(member.getByLabel('Ответ команды')).toBeDisabled()
    await host('Назначить капитаном')
    await expect(member.getByLabel('Ответ команды')).toBeEnabled()
    await page.getByText('Команды и капитаны', { exact: true }).click()
    await host('Пауза')
    await expect(board.locator('.q-clock')).toContainText('Пауза')
    await expect(member.getByLabel('Ответ команды')).toBeDisabled()
    await host('+30 с')
    await host('Продолжить')
    await page.getByLabel('Остаток в секундах').fill('5')
    await host('Задать, сек')
    await expect(board.locator('.q-clock [data-urgent="true"]')).toBeVisible()
    await host('Следующий вопрос')
    await member.locator('.q-options button').filter({ hasText: 'Хозяева' }).click()
    await saved()
    await member.locator('.q-sheet button').first().click()
    await member.getByLabel('Ответ команды').fill('Жёлтый')
    await saved()
    await ok(member)
    await member.screenshot({ path: 'test-results/quiz-mobile.png' })
    await expect(board.locator('.q-board-meta')).toContainText('Вопрос 2 из 5')
    const choices = board.locator('.q-board-item')
    await expect(choices).toHaveCount(3)
    await expect(board.locator('.q-board-item.correct, .q-solution')).toHaveCount(0)
    await expect(board.locator('.q-board-progress')).toContainText('Впереди ещё 3 вопроса')
    await ok(board)
    expect(await board.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBe(
      true,
    )
    await board.screenshot({ path: 'test-results/quiz-board.png' })
    await host('Следующий вопрос')
    await host('Следующий вопрос')
    await host('Следующий вопрос')
    await host('Дать время на проверку')
    await expect(desktop.getByText('До сдачи')).toBeVisible()
    await expect(progress).toHaveAttribute('value', '2')
    page.once('dialog', (d) => d.accept())
    await host('Закрыть бланки')
    await expect(member.getByText(/Бланки закрыты/)).toBeVisible()
    await expect(board.getByText(/Бланки сданы/)).toBeVisible()
    await expect(panel).toBeHidden()
    await expect(board.locator('.q-board-item.correct, .q-solution')).toHaveCount(0)
    await expect(member.getByText('Правильный ответ')).toHaveCount(0)
    await page.screenshot({ path: 'test-results/quiz-review.png' })
    await host('Начать разбор')
    await expect(member.getByText(/Повтор вопроса 1 из 5/)).toBeVisible()
    await expect(board.locator('.q-board-progress')).toContainText('Повтор вопроса')
    await expect(member.getByLabel('Ответ команды')).toBeDisabled()
    await expect(member.locator('.q-solution')).toHaveCount(0)
    await expect(board.locator('.q-solution')).toHaveCount(0)
    for (const screen of [member, board]) {
      await expect(screen.getByLabel('Из чата')).toHaveCount(0)
    }
    await host('Показать ответ')
    await expect(member.getByText('Баллы за вопрос +1')).toBeVisible()
    await expect(board.locator('.q-solution')).toContainText('жёлтый')
    for (const screen of [member, board]) {
      const messages = screen.getByLabel('Из чата').locator('blockquote')
      await expect(messages.locator('header')).toHaveText(['Капитан 12:30', 'Вратарь 12:31'])
      await expect(messages.last()).toContainText('Я старался — честно.')
    }
    await host('Следующий вопрос')
    await expect(board.locator('.q-board-item')).toHaveCount(3)
    await expect(board.locator('.q-board-item.correct')).toHaveCount(0)
    await host('Показать ответ')
    await expect(board.locator('.q-board-item.correct')).toContainText('Хозяева')
    for (let i = 0; i < 3; i++) await host('Сразу к ответу')
    await host('Завершить раунд')
    await expect(member.locator('.q-intermission')).toBeVisible()
    await expect(board.locator('.q-intermission')).toBeVisible()
    await expect(member.locator('.q-standing')).toHaveCount(0)
    await expect(member.locator('.q-banner')).not.toContainText('Баллы')
    await host('Общие очки на ТВ')
    await expect(board.locator('.q-board-totals')).toContainText('Всего')
    await expect(member.locator('.q-standing')).toHaveCount(0)
    await host('Скрыть общие очки на ТВ')
    await expect(board.locator('.q-intermission')).toBeVisible()
    const roundScores = page.getByLabel('Показать игрокам очки за этот раунд после разбора')
    await roundScores.click()
    await expect(roundScores).toBeChecked()
    await expect(member.locator('.q-standing.winner')).toContainText('Легенды')
    await expect(member.locator('.q-standing').first()).not.toContainText('Всего')
    await host('Следующий раунд')
    const commaRule = 'Верная +3 · Лишняя −2 · Пропущенная −2'
    const pricing = page.locator('.q-comma-scoring')
    await expect(pricing).toBeVisible()
    await expect(desktop.locator('.q-comma-scoring')).toBeVisible()
    await expect(member.locator('.q-comma-scoring')).toHaveCount(0)
    await expect(board.locator('.q-comma-scoring')).toHaveCount(0)
    await pricing.getByLabel('За верную запятую').fill('4')
    await expect(button(page, 'Открыть раунд')).toBeDisabled()
    await host('Отменить правки')
    await expect(pricing.getByLabel('За верную запятую')).toHaveValue('1')
    await pricing.getByLabel('За верную запятую').fill('3')
    await pricing.getByLabel('Штраф за лишнюю запятую').fill('2')
    await pricing.getByLabel('Штраф за пропущенную запятую').fill('2')
    await ok(page)
    await host('Применить баллы')
    await expect(member.locator('.q-task')).toContainText(commaRule)
    await expect(board.locator('.q-task')).toContainText(commaRule)
    await expect(desktop.locator('.q-comma-scoring').getByLabel('За верную запятую')).toHaveValue(
      '3',
    )
    await host('Открыть раунд')
    await expect(pricing).toHaveCount(0)
    await expect(progress).toHaveAttribute('value', '0')
    await expect(panel.locator('dd')).toHaveText(['4 из 4', '0 из 1'])
    await expect(panel.getByText('Нет ответов')).toBeVisible()
    await expect(member.locator('.q-words button')).toHaveCount(3)
    await expect(board.locator('.q-passage .q-slot')).toHaveCount(3)
    await expect(page.locator('.q-passage .q-slot')).toHaveCount(3)
    await expect(member.locator('.q-slot-word')).toHaveText(['Когда', 'свисток', 'поняли'])
    await button(member, 'Место для запятой 1').click()
    await button(member, 'Место для запятой 3').click()
    await button(member, 'Место для запятой 3').click()
    await button(member, 'Место для запятой 2').click()
    await expect(member.locator('.q-words [aria-pressed="true"]')).toHaveCount(2)
    await expect(second.locator('.q-words [aria-pressed="true"]:disabled')).toHaveCount(2)
    await expect(board.locator('.q-passage')).not.toContainText(',')
    await expect(board.locator('.q-board-meta')).toContainText(commaRule)
    await expect(member.locator('.q-task .q-meta')).toContainText(commaRule)
    await expect(page.locator('.q-task .q-meta')).toContainText(commaRule)
    await ok(member)
    await saved()
    await page.locator('.q-task button').nth(1).click()
    await expect(board.locator('.q-prompt')).toHaveText('Соедините игровые роли с их задачами')
    await expect(board.locator('.q-board-meta')).toContainText('Вопрос 2 из 4')
    await expect(board.locator('.q-board-pairs .q-board-list')).toHaveCount(2)
    await ok(board)
    await member.locator('.q-sheet button').nth(1).click()
    await member.locator('.q-pairs button').filter({ hasText: 'Вратарь' }).click()
    await member.locator('.q-pairs button').filter({ hasText: 'Защищает ворота' }).click()
    await saved()
    await ok(member)
    await member.screenshot({ path: 'test-results/quiz-pairs.png' })
    await button(member, 'Сдать бланк').click()
    await expect(member.getByText('Бланк сдан')).toBeVisible()
    await expect(board.getByText('Сдали бланк 1 из 1')).toBeVisible()
    await expect(panel.getByText('Сдан', { exact: true })).toBeVisible()
    await expect(progress).toHaveAttribute('aria-valuetext', '2 из 4')
    await expect(panel.locator('dd').last()).toHaveText('1 из 1')
    await button(member, 'Изменить бланк').click()
    await expect(panel.getByText('В работе')).toBeVisible()
    await expect(panel.locator('dd').last()).toHaveText('0 из 1')
    await expect(button(member, 'Сдать бланк')).toBeEnabled()
    page.once('dialog', (d) => d.accept())
    await host('Закрыть раунд')
    await expect(page.getByText(commaRule, { exact: true })).toBeVisible()
    await host('Начать разбор')
    await expect(member.getByText(/Повтор вопроса 1 из 4/)).toBeVisible()
    await host('Показать ответ')
    await expect(member.getByText('Баллы за вопрос -1')).toBeVisible()
    await expect(board.locator('.q-solution .right')).toHaveCount(2)
    for (let i = 0; i < 3; i++) await host('Сразу к ответу')
    await host('Завершить раунд')
    await host('Следующий раунд')
    await host('Открыть раунд')
    await member.getByLabel(/Ставка · доступно/).fill('2')
    await member.getByLabel('Ответ команды').fill('хет-трик')
    await saved()
    await expect(panel.getByText('Ждёт сдачи')).toBeVisible()
    await expect(progress).toHaveAttribute('aria-valuetext', '1 из 1')
    page.once('dialog', (d) => d.accept())
    await host('Закрыть раунд')
    await host('Сразу к ответу')
    await host('Показать таблицу')
    await host('Завершить игру')
    await expect(board.locator('.q-standing.winner strong').last()).toHaveText('4')
    await board.evaluate(() => document.exitFullscreen())
    await expect(button(board, 'К игре')).toBeVisible()
    await expect(member.locator('.q-standing.winner strong').last()).toHaveText('4')
    await ok(board)
    expect(errors).toEqual([])
  } finally {
    const access = await (await request.get('/api/quiz/access', { headers })).json()
    await request.put('/api/quiz/access', {
      headers,
      data: { version: access.version, mode: 'hidden', testers: [], hosts: [] },
    })
    await member.close()
    await board.close()
    await desktop.close()
    await second.close()
  }
})

test('desktop host can build, import and edit a quiz with a separate outline', async ({
  page,
  request,
}) => {
  const owner = await (await request.post('/api/auth/demo/admin')).json()
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.addInitScript((token) => sessionStorage.setItem('fczhk-session', token), owner.token)
  await page.goto('/?screen=quiz-host')
  await page.getByRole('button', { name: 'Создать квиз' }).click()
  await page.getByLabel('Название квиза').fill('Новая игра')
  await page.getByLabel('Название раунда').fill('Один раунд')
  await page.getByLabel('Текст вопроса').fill('Кто там?')
  await page.getByLabel('Ответ и допустимые формулировки').fill('Тест')
  await page.getByRole('button', { name: '+ Вопрос', exact: true }).click()
  await page.getByRole('combobox', { name: 'Формат', exact: true }).selectOption('commas')
  await page.getByLabel('Текст вопроса').fill('Где нужны запятые?')
  await page.getByLabel(/Исходный текст с запятыми/).fill('Я знаю, что всё получится.')
  await expect(
    page.getByText(/Всего мест 4 · Верных 1 · Ложных 3 · За выбор всех −2/),
  ).toBeVisible()
  await page.getByLabel('Только отмеченные места для запятых').check()
  await page.locator('.q-slot-editor').getByRole('button', { name: 'всё' }).click()
  await expect(page.getByText(/За выбор всех 0/)).toBeVisible()
  await expect(page.getByText(/Можно набрать баллы, отметив всё подряд/)).toHaveCount(0)
  await expect(page.getByLabel('Штраф за пропущенную запятую')).toHaveValue('1')
  await page.getByLabel('За верную запятую').fill('3')
  await page.getByLabel('Штраф за лишнюю запятую').fill('2')
  await page.getByLabel('Штраф за пропущенную запятую').fill('0')
  await expect(page.getByText(/За выбор всех \+1/)).toBeVisible()
  await expect(page.getByText(/Верная \+3 · Лишняя −2 · Пропущенная 0/)).toBeVisible()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Скачать JSON' }).click()
  const file = await download
  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await page.getByLabel('Импорт JSON').setInputFiles(await file.path())
  await expect(page.getByLabel('Название квиза')).toHaveValue('Новая игра')
  await page.keyboard.press('Control+s')
  await expect(page.getByText('Новая игра', { exact: true })).toBeVisible()
  await page
    .locator('.q-row')
    .filter({ hasText: 'Новая игра' })
    .getByRole('button', { name: 'Просмотр', exact: true })
    .click()
  const preview = page.locator('.q-template-preview')
  await expect(preview.getByText('Кто там?')).toBeVisible()
  await expect(preview.locator('.q-solution')).toHaveCount(0)
  await preview.getByRole('button', { name: 'Показать ответ' }).click()
  await expect(preview.locator('.q-solution')).toContainText('Тест')
  await preview.getByRole('button', { name: '2', exact: true }).click()
  await expect(preview.locator('.q-solution')).toHaveCount(0)
  await expect(preview.locator('.q-preview')).not.toContainText(',')
  await expect(preview.getByText('Открыть регистрацию')).toHaveCount(0)
  await preview.getByRole('button', { name: 'К шаблонам' }).click()
  await page
    .locator('.q-row')
    .filter({ hasText: 'Новая игра' })
    .getByRole('button', { name: 'Изменить' })
    .click()
  await expect(page.getByLabel('Текст вопроса')).toHaveValue('Кто там?')
  await page.locator('.q-outline-questions button').last().click()
  await expect(page.getByLabel('Текст вопроса')).toHaveValue('Где нужны запятые?')
  await expect(page.getByLabel('Только отмеченные места для запятых')).toBeChecked()
  await expect(page.locator('.q-slot-editor [aria-pressed="true"]')).toHaveText('всё')
  await expect(page.getByLabel('За верную запятую')).toHaveValue('3')
  await expect(page.getByLabel('Штраф за лишнюю запятую')).toHaveValue('2')
  await expect(page.getByLabel('Штраф за пропущенную запятую')).toHaveValue('0')
  await page.getByRole('button', { name: 'Сохранить шаблон' }).click()
  await page.getByRole('button', { name: 'Пример на 10 вопросов' }).click()
  await expect(page.locator('.q-outline-questions button')).toHaveCount(5)
  await page.screenshot({ path: 'test-results/quiz-desktop.png' })
  const outline = await page.locator('.q-outline').boundingBox()
  const form = await page.locator('.q-edit-body').boundingBox()
  expect(outline!.x + outline!.width).toBeLessThan(form!.x)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('timed comma round hides the key and carries negative scores through to the board', async ({
  page,
  request,
}) => {
  const owner = await (await request.post('/api/auth/demo/admin')).json()
  const headers = { Authorization: 'Bearer ' + owner.token }
  const question = {
    kind: 'commas',
    prompt: 'Запятые',
    solution: ['Раз, два три, четыре пять.'],
    points: 2,
    penalty: 4,
    missed_penalty: 0,
  }
  const template = await (
    await request.post('/api/quiz/templates', {
      headers,
      data: {
        title: 'Проверка правил',
        rounds: [
          {
            title: 'Суперигра',
            mode: 'round',
            total: 180,
            extra: 0,
            review_mode: 'gradual',
            questions: [question],
          },
        ],
      },
    })
  ).json()
  const { id } = await (
    await request.post('/api/quiz/games', {
      headers,
      data: {
        template_id: template.id,
        version: template.version,
        testing: true,
      },
    })
  ).json()
  const path = '/api/quiz/games/' + id
  const control = async (action: string) => {
    const { version } = await (await request.get(path, { headers })).json()
    expect(
      (await request.post(path + '/control', { headers, data: { version, action } })).ok(),
    ).toBe(true)
  }
  try {
    await request.post(path + '/teams', { headers, data: { action: 'create', name: 'Команда' } })
    await control('next')
    await page.addInitScript((token) => sessionStorage.setItem('fczhk-session', token), owner.token)
    await page.goto('/?screen=quiz-host')
    await expect(page.locator('.q-comma-scoring')).toContainText('За выбор всех −4')
    for (const screen of ['quiz', 'quiz-board']) {
      await page.setViewportSize(
        screen === 'quiz' ? { width: 320, height: 740 } : { width: 1366, height: 768 },
      )
      await page.goto('/?screen=' + screen)
      const intro = page.locator('.q-comma-intro')
      await expect(intro.locator('.q-comma-time')).toHaveText('3 минуты')
      await expect(intro.locator('dt')).toHaveText([
        'Правильная запятая',
        'Лишняя запятая',
        'Пропущенная запятая',
      ])
      await expect(intro.locator('dd')).toHaveText(['+2 балла', '−4 балла', '0 баллов'])
      await expect(intro).not.toContainText(
        /Максимум|Минимум|Всего мест|Верных|Ложных|За выбор всех/,
      )
      await expect(page.locator('.q-words, .q-passage, .q-solution, .q-comma-scoring')).toHaveCount(
        0,
      )
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    }
    await control('next')
    const answer = await request.put(path + '/answer', {
      headers,
      data: { round: 0, question: 0, revision: 0, value: ['1', '2', '3', '4'] },
    })
    expect(answer.ok()).toBe(true)
    await control('close')
    await page.goto('/?screen=quiz-host')
    const score = page.locator('input[name="score"]')
    await expect(score).toHaveValue('-4')
    expect(await score.evaluate((input: HTMLInputElement) => input.checkValidity())).toBe(true)
    await page.getByRole('button', { name: 'Начать разбор' }).click()
    await expect(page.getByRole('button', { name: 'Сразу к ответу' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Открыть все запятые' })).toBeVisible()
    await page.goto('/?screen=quiz')
    await expect(page.locator('.q-gap')).toHaveCount(4)
    await expect(page.getByText('Баллы за вопрос -4')).toBeVisible()
    await expect(page.locator('.q-gap.right')).toHaveCount(2)
    await expect(page.locator('.q-gap.wrong')).toHaveCount(2)
    await control('next')
    await page.goto('/?screen=quiz-board')
    await expect(page.locator('.q-standing.winner > *')).toHaveText(['1', 'Команда', '-4'])
  } finally {
    await control('cancel')
  }
})

test('music folder imports both stages, board plays the active clip and the remote stays silent', async ({
  page,
  browser,
  request,
}, testInfo) => {
  const owner = await (await request.post('/api/auth/demo/admin')).json()
  const headers = { Authorization: 'Bearer ' + owner.token }
  const dir = testInfo.outputPath('music')
  mkdirSync(dir, { recursive: true })
  const title = 'Музыка из папки'
  const q = {
    kind: 'parts',
    prompt: 'Трек',
    items: ['Исполнитель', 'Песня'],
    solution: ['Группа', 'Солнце'],
    part_aliases: [['Band'], ['Sun']],
    media: [
      { file: 'question.mp3', autoplay: true },
      { file: 'answer.mp3', on_answer: true, autoplay: true },
      { file: 'cover.png', on_answer: true },
    ],
  }
  writeFileSync(
    dir + '/quiz.json',
    JSON.stringify({
      title,
      slides: [{ image: { file: 'cover.png' }, note: 'До регистрации' }],
      rounds: [{ title, questions: [q], extra: 0 }],
    }),
  )
  // Silent MPEG-1 Layer III frames with zeroed side information.
  const frame = Buffer.alloc(417)
  frame.set([0xff, 0xfb, 0x90, 0x64])
  for (const name of ['question', 'answer'])
    writeFileSync(dir + '/' + name + '.mp3', Buffer.concat(Array(640).fill(frame)))
  const uploads: string[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/quiz/media')) uploads.push(req.url())
  })
  await page.addInitScript((t) => sessionStorage.setItem('fczhk-session', t), owner.token)
  await page.goto('/?screen=quiz-host')
  await page.getByLabel('Импорт папки').setInputFiles(dir)
  await expect(page.getByRole('alert')).toContainText('cover.png')
  expect(uploads).toHaveLength(0)
  const image = await page.evaluate(
    () => document.createElement('canvas').toDataURL().split(',')[1],
  )
  writeFileSync(dir + '/cover.png', Buffer.from(image, 'base64'))
  await page.getByLabel('Импорт папки').setInputFiles(dir)
  await expect(page.getByLabel('Название квиза')).toHaveValue(title)
  expect(uploads).toHaveLength(3)
  await page.getByText('Допустимые варианты ответов').click()
  await expect(page.getByLabel('Исполнитель', { exact: true })).toHaveValue('Band')
  await page.getByLabel('Песня', { exact: true }).fill('Sun|Солнышко')
  await expect(page.getByLabel('Отправлять аудио на устройства игроков').first()).not.toBeChecked()
  await page.getByRole('button', { name: 'Сохранить шаблон' }).click()
  await expect(page.locator('.q-row').filter({ hasText: title })).toBeVisible()
  const templates = await (await request.get('/api/quiz/templates', { headers })).json()
  const template = templates.find((t: { title: string }) => t.title === title)
  const { definition } = await (
    await request.get('/api/quiz/templates/' + template.id, { headers })
  ).json()
  const track = definition.rounds[0].questions[0]
  expect(definition.slides).toEqual([
    { image: { id: track.media[2].id, mime: 'image/png' }, note: 'До регистрации' },
  ])
  expect(track.part_aliases[1]).toEqual(['Sun', 'Солнышко'])
  const { id } = await (
    await request.post('/api/quiz/games', {
      headers,
      data: { template_id: template.id, version: template.version, testing: true },
    })
  ).json()
  const path = '/api/quiz/games/' + id
  const control = async (action: string) => {
    const { version } = await (await request.get(path, { headers })).json()
    expect(
      (await request.post(path + '/control', { headers, data: { version, action } })).ok(),
    ).toBe(true)
  }
  const board = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  try {
    await request.post(path + '/teams', { headers, data: { action: 'create', name: 'Тест' } })
    await control('next')
    await page.reload()
    await autoEnterClub(board)
    await board.addInitScript((t) => sessionStorage.setItem('fczhk-session', t), owner.token)
    await board.goto('/?screen=quiz-board')
    await board.locator('.q-board h1').click()
    await control('next')
    const sound = board.getByLabel('Аудио на общем экране')
    await expect(sound).toHaveAttribute('src', new RegExp(track.media[0].id))
    await expect(sound).toHaveJSProperty('paused', false)
    await expect(sound).toHaveJSProperty('muted', false)
    await expect(board.locator('.q-board-question img')).toHaveCount(0)
    await expect(page.getByLabel('Аудио ведущего')).toHaveJSProperty('paused', true)
    await page.getByRole('button', { name: 'Пауза аудио' }).click()
    await expect(sound).toHaveJSProperty('paused', true)
    await page.getByRole('button', { name: 'С начала' }).click()
    await expect(sound).toHaveJSProperty('paused', false)
    await control('next')
    await expect(sound).toHaveCount(0)
    await control('next')
    await expect(board.locator('.q-album')).toContainText('Солнце')
    await expect(board.locator('.q-cover img')).toBeVisible()
    await expect(board.getByLabel('Воспроизведение фрагмента')).toBeVisible()
    await expect(board.locator('.q-air-bars')).toHaveCount(0)
    await expect(sound).toHaveAttribute('src', new RegExp(track.media[1].id))
    await expect(sound).toHaveJSProperty('paused', false)
  } finally {
    await board.close()
    await control('cancel')
  }
})

test('uploaded video follows host controls on TV, phones play opted-in clips on demand', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(80000)
  const owner = await (await request.post('/api/auth/demo/admin')).json()
  const player = await (await request.post('/api/auth/demo/player')).json()
  const headers = { Authorization: 'Bearer ' + owner.token }
  const board = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  const phone = await browser.newPage({ viewport: { width: 360, height: 780 } })
  const clipRequests: string[] = []
  phone.on('request', (r) => {
    if (r.url().includes('/quiz/media')) clipRequests.push(r.url())
  })
  const login = async (p: Page, token: string, screen: string) => {
    if (p !== page) await autoEnterClub(p)
    await p.addInitScript((t) => sessionStorage.setItem('fczhk-session', t), token)
    await p.goto('/?screen=' + screen)
  }
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const original = await (await request.get('/api/quiz/access', { headers })).json()
  try {
    await request.put('/api/quiz/access', {
      headers,
      data: { ...original, mode: 'testing', testers: [player.player.id], hosts: [] },
    })
    await login(page, owner.token, 'quiz-host')
    await button('Создать квиз').click()
    await page.getByLabel('Название квиза').fill('Видео на экране')
    await page.getByLabel('Название раунда').fill('На стадионе')
    await page.getByLabel('Текст вопроса').fill('Какого цвета поле?')
    await page.getByLabel('Ответ и допустимые формулировки').fill('Зелёного')
    // Generate a playable WebM entirely offline. No sample video or external tools required.
    const bytes = await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 480
      canvas.height = 270
      const context = canvas.getContext('2d')!
      const stream = canvas.captureStream(10)
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' })
      const parts: Blob[] = []
      recorder.ondataavailable = (event) => parts.push(event.data)
      const done = new Promise<void>((resolve) => (recorder.onstop = () => resolve()))
      recorder.start()
      for (let n = 0; n < 80; n++) {
        context.fillStyle = '#206843'
        context.fillRect(0, 0, canvas.width, canvas.height)
        context.strokeStyle = '#fff'
        context.strokeRect(16, 16, 448, 238)
        context.font = 'bold 36px system-ui'
        context.fillStyle = '#fff'
        context.fillText(String(Math.floor(n / 10) + 1), 230, 150)
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      recorder.stop()
      await done
      stream.getTracks().forEach((t) => t.stop())
      return [...new Uint8Array(await new Blob(parts).arrayBuffer())]
    })
    const upload = () =>
      page.locator('input[accept*="video/mp4"]').setInputFiles({
        name: 'pitch.webm',
        mimeType: 'video/webm',
        buffer: Buffer.from(bytes),
      })
    await upload()
    await expect(page.getByLabel('Предпросмотр видео')).toHaveJSProperty('videoWidth', 480)
    const share = page.getByRole('checkbox', { name: 'Отправлять видео на устройства игроков' })
    await expect(share).not.toBeChecked()
    await button('+ Вопрос').click()
    await page.getByLabel('Текст вопроса').fill('С какой цифры начинается отсчёт?')
    await page.getByLabel('Ответ и допустимые формулировки').fill('1')
    await upload()
    await expect(share).not.toBeChecked()
    await share.check()
    await expect(share).toBeChecked()
    await expect(page.getByLabel('Предпросмотр видео')).toHaveJSProperty('videoWidth', 480)
    await page.screenshot({ path: 'test-results/quiz-video-setting.png' })
    await page.locator('.q-outline-questions button').first().click()
    await expect(share).not.toBeChecked()
    await page.locator('.q-outline-questions button').last().click()
    await expect(share).toBeChecked()
    await page.locator('.q-round-media summary').click()
    for (const stage of ['Вступление', 'Завершение']) {
      const clip = page.getByRole('region', { name: stage, exact: true })
      await clip.locator('input[type=file]').setInputFiles({
        name: 'stage.webm',
        mimeType: 'video/webm',
        buffer: Buffer.from(bytes),
      })
      await expect(clip.locator('video')).toHaveJSProperty('videoWidth', 480)
      await expect(clip.getByLabel('Запускать автоматически на телевизоре')).toBeChecked()
      await expect(clip.getByLabel('Отправлять на устройства игроков')).not.toBeChecked()
    }
    await button('Сохранить шаблон').click()
    await page
      .locator('.q-row')
      .filter({ hasText: 'Видео на экране' })
      .getByRole('button', { name: 'Открыть регистрацию' })
      .click()
    await expect(button('Начать игру')).toBeVisible()
    await login(phone, player.token, 'quiz')
    await phone.getByLabel('Название команды').fill('Зрители')
    await phone.getByRole('button', { name: 'Создать команду' }).click()
    await expect(page.getByText('Зрители', { exact: true }).first()).toBeVisible()
    await login(board, owner.token, 'quiz-board')
    await board.locator('.q-board h1').click()
    await button('Начать игру').click()
    const tv = board.getByLabel('Видео на общем экране')
    const local = page.getByLabel('Видео ведущего')
    await expect(board.locator('.q-phase')).toHaveText('Вступление')
    for (const screen of [page, board]) {
      const video = screen.locator('.q-round-screen video')
      await expect(video).toHaveJSProperty('videoWidth', 480)
      const bounds = await video.boundingBox()
      expect(Math.abs(bounds!.width - (bounds!.height * 16) / 9)).toBeLessThan(2)
    }
    await expect(tv).toHaveJSProperty('paused', false)
    await expect(board.locator('.q-clock')).toHaveCount(0)
    await expect(phone.getByText('Правила раунда')).toBeVisible()
    await button('Открыть раунд').click()
    await expect(board.locator('.q-round-screen')).toHaveCount(0)
    await expect(tv).toHaveJSProperty('videoWidth', 480)
    await expect(local).toHaveJSProperty('muted', true)
    await expect(phone.getByText('Какого цвета поле?')).toBeVisible()
    await expect(phone.locator('video')).toHaveCount(0)
    const watch = phone.getByRole('button', { name: 'Посмотреть видео' })
    await expect(watch).toHaveCount(0)
    await button('Запустить видео').click()
    await expect(tv).toHaveJSProperty('paused', false)
    await expect.poll(() => tv.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(1)
    await button('Пауза видео').click()
    await expect(tv).toHaveJSProperty('paused', true)
    await expect(local).toHaveJSProperty('paused', true)
    await expect(button('Продолжить видео')).toBeVisible()
    await board.screenshot({ path: 'test-results/quiz-video-tv.png' })
    await page.screenshot({ path: 'test-results/quiz-video-remote.png' })
    await button('Продолжить видео').click()
    await expect(tv).toHaveJSProperty('paused', false)
    await expect(local).toHaveJSProperty('paused', false)
    await button('С начала').click()
    await expect(local).toHaveJSProperty('paused', true)
    await expect(tv).toHaveJSProperty('paused', true)
    await expect(tv).toHaveJSProperty('paused', false)
    await expect(local).toHaveJSProperty('paused', false)
    await page.setViewportSize({ width: 1366, height: 768 })
    for (const p of [page, board, phone])
      expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(clipRequests).toEqual([])
    await button('Следующий вопрос').click()
    await expect(watch).toBeVisible()
    await expect(phone.locator('video')).toHaveCount(0)
    await button('Запустить видео').click()
    await expect(tv).toHaveJSProperty('paused', false)
    expect(clipRequests).toEqual([])
    await phone.screenshot({ path: 'test-results/quiz-video-before-tap.png' })
    await watch.click()
    const personal = phone.getByLabel('Видео к вопросу')
    await expect(personal).toHaveJSProperty('videoWidth', 480)
    await expect(personal).toHaveJSProperty('muted', true)
    await expect(personal).toHaveJSProperty('controls', true)
    await expect(personal).toHaveJSProperty('paused', false)
    // Keep the player's controls above the fixed mobile navigation.
    await expect
      .poll(() =>
        personal.evaluate((v) => {
          const { left, bottom, width } = v.getBoundingClientRect()
          return document.elementFromPoint(left + width / 2, bottom - 8) === v
        }),
      )
      .toBe(true)
    expect(clipRequests.some((url) => url.includes('/playback'))).toBe(true)
    await button('Пауза видео').click()
    await expect(tv).toHaveJSProperty('paused', true)
    await expect(personal).toHaveJSProperty('paused', false)
    await personal.evaluate((v: HTMLVideoElement) => {
      v.pause()
      v.currentTime = 0
    })
    await phone.screenshot({ path: 'test-results/quiz-video-player.png' })
    await personal.evaluate((v: HTMLVideoElement) => v.play())
    await expect(personal).toHaveJSProperty('paused', false)
    await expect(tv).toHaveJSProperty('paused', true)
    await expect(local).toHaveJSProperty('paused', true)
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    )
    await phone.getByRole('button', { name: 'Свернуть видео' }).click()
    await expect(personal).toHaveCount(0)
    await expect(watch).toBeVisible()
    await expect(phone.getByLabel('Ответ команды')).toBeVisible()
    await watch.click()
    await expect(personal).toHaveJSProperty('paused', false)
    await phone.locator('.q-sheet button').first().click()
    await expect(phone.locator('video')).toHaveCount(0)
    await expect(watch).toHaveCount(0)
    await phone.locator('.q-sheet button').nth(1).click()
    await expect(watch).toBeVisible()
    await expect(phone.locator('video')).toHaveCount(0)
    await button('Дать время на проверку').click()
    page.once('dialog', (d) => d.accept())
    await button('Закрыть бланки').click()
    await expect(board.locator('.q-phase')).toHaveText('Завершение')
    await expect(tv).toHaveJSProperty('paused', false)
    await expect(board.locator('.q-clock')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Проверка бланков' })).toBeVisible()
    await expect(phone.locator('.q-solution')).toHaveCount(0)
    await button('Начать разбор').click()
    await expect(board.locator('.q-round-screen')).toHaveCount(0)
    await expect(board.locator('.q-phase')).toHaveText('Повтор вопроса')
    await expect(tv).toHaveJSProperty('paused', true)
    await expect(phone.locator('video')).toHaveCount(0)
    await expect(board.locator('.q-solution')).toHaveCount(0)
    await button('Показать ответ').click()
    await expect(board.locator('.q-solution')).toContainText('Зелёного')
  } finally {
    const games = await (await request.get('/api/quiz/games', { headers })).json()
    const active = games.find(
      (g: { active: boolean; title: string }) => g.active && g.title === 'Видео на экране',
    )
    if (active) {
      const path = '/api/quiz/games/' + active.id
      const { version } = await (await request.get(path, { headers })).json()
      await request.post(path + '/control', { headers, data: { version, action: 'cancel' } })
    }
    const { version } = await (await request.get('/api/quiz/access', { headers })).json()
    await request.put('/api/quiz/access', { headers, data: { ...original, version } })
    await board.close()
    await phone.close()
  }
})

test('mobile quiz separates a passage, retries a broken image and reuses it only for this game', async ({
  page,
  request,
}) => {
  const owner = await (await request.post('/api/auth/demo/admin')).json()
  const headers = { Authorization: 'Bearer ' + owner.token }
  const media = await (
    await request.post('/api/quiz/media', {
      headers: { ...headers, 'Content-Type': 'image/webp' },
      data: readFileSync('public/assets/club/crest.webp'),
    })
  ).json()
  const passage = 'Начало ❶\n' + 'Строка длинного сообщения.\n'.repeat(12) + 'Конец ❷'
  const definition = {
    title: 'Проверка картинок',
    rounds: [
      {
        title: 'Раунд',
        mode: 'manual',
        questions: [
          {
            kind: 'order',
            prompt: 'Вставьте знаки\n' + passage,
            solution: ['+', '−'],
            per_position: true,
          },
          {
            kind: 'single',
            prompt: 'Узнайте эмблему',
            solution: ['Команда'],
            options: ['Команда', 'Город', 'Лига', 'Кубок'],
            media: [media],
          },
        ],
      },
    ],
  }
  const template = await (
    await request.post('/api/quiz/templates', { headers, data: definition })
  ).json()
  const { id } = await (
    await request.post('/api/quiz/games', {
      headers,
      data: { template_id: template.id, version: template.version, testing: true },
    })
  ).json()
  const path = '/api/quiz/games/' + id
  const control = async (action: string) => {
    const { version } = await (await request.get(path, { headers })).json()
    expect(
      (await request.post(path + '/control', { headers, data: { version, action } })).ok(),
    ).toBe(true)
  }
  try {
    await request.post(path + '/teams', { headers, data: { action: 'create', name: 'А' } })
    await control('next')
    await control('next')
    let requests = 0
    let enlarged = 0
    await page.route('**/api/quiz/media/' + media.id + '?*', async (route) => {
      const params = new URL(route.request().url()).searchParams
      expect(params.get('game_id')).toBe(String(id))
      if (params.get('size') === 'screen') {
        enlarged++
        return route.continue()
      }
      expect(params.get('size')).toBe('phone')
      if (++requests === 1)
        return route.fulfill({ status: 200, contentType: 'image/webp', body: 'broken' })
      return route.continue()
    })
    await page.addInitScript((token) => sessionStorage.setItem('fczhk-session', token), owner.token)
    await page.setViewportSize({ width: 360, height: 640 })
    await page.goto('/?screen=quiz')
    const task = page.locator('.q-player-task')
    await expect(task.locator('.q-meta')).toContainText('+1 за позицию')
    await expect(task.locator('h2')).toHaveText('Вставьте знаки')
    await expect(task.locator('blockquote')).toHaveText(passage)
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await control('next')
    await task.getByRole('button', { name: 'Повторить загрузку' }).click()
    const img = task.locator('img')
    await expect(img).toBeVisible()
    await img.evaluate((el: HTMLImageElement) => el.decode())
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    const y = (await task.locator('h2').boundingBox())!.y
    expect(y).toBeGreaterThanOrEqual(0)
    expect(y).toBeLessThan(320)
    expect((await page.locator('.q-sheet').boundingBox())!.y).toBeGreaterThanOrEqual(0)
    await page.locator('.q-sheet .q-pick').nth(0).click()
    await expect(task.locator('blockquote')).toBeVisible()
    await page.locator('.q-sheet .q-pick').nth(1).click()
    await expect(img).toBeVisible()
    expect(requests).toBe(2)
    expect(enlarged).toBe(0)
    const expand = page.getByRole('button', { name: 'Открыть изображение на весь экран' })
    await expand.click()
    const viewer = page.getByRole('dialog', { name: 'Иллюстрация на весь экран' })
    await expect(viewer).toBeVisible()
    await viewer.getByLabel('Увеличить').click()
    await expect(viewer.getByLabel('Сбросить масштаб')).toHaveText('150%')
    await viewer.getByLabel('Сбросить масштаб').click()
    await viewer.locator('.q-viewer-frame').dblclick()
    await expect(viewer.getByLabel('Сбросить масштаб')).toHaveText('250%')
    await viewer.getByLabel('Закрыть изображение').click()
    await expect(viewer).toHaveCount(0)
    await expand.click()
    await expect(viewer.getByLabel('Сбросить масштаб')).toHaveText('100%')
    await page.keyboard.press('Escape')
    await expect(viewer).toHaveCount(0)
    expect(enlarged).toBe(1)
    await page.reload()
    await expect(img).toBeVisible()
    expect(requests).toBe(3)
  } finally {
    await control('cancel')
  }
})

test('the board labels lettered pictures from the key only when answers open', async ({
  page,
  request,
}) => {
  const owner = await (await request.post('/api/auth/demo/admin')).json()
  const headers = { Authorization: 'Bearer ' + owner.token }
  const media = []
  for (let i = 0; i < 2; i++) {
    const photo = await request.post('/api/quiz/media', {
      headers: { ...headers, 'Content-Type': 'image/webp' },
      data: readFileSync('public/assets/club/crest.webp'),
    })
    media.push({ ...(await photo.json()), on_answer: true })
  }
  const questions = [
    { prompt: 'Первая подсказка.\n\nВторая подсказка.\n\nНазовите город.', solution: ['Омск'] },
    {
      kind: 'pairs',
      prompt: 'Соедините пары',
      items: ['Юг', 'Север'],
      solution: ['Б', 'А'],
      media,
    },
  ]
  const template = await (
    await request.post('/api/quiz/templates', {
      headers,
      data: {
        title: 'Фото',
        rounds: [{ title: 'Пары', questions, extra: 0, review_mode: 'repeat' }],
      },
    })
  ).json()
  const { id } = await (
    await request.post('/api/quiz/games', {
      headers,
      data: { template_id: template.id, version: template.version, testing: true },
    })
  ).json()
  const path = '/api/quiz/games/' + id
  const control = async (action = 'next') => {
    const { version } = await (await request.get(path, { headers })).json()
    expect(
      (await request.post(path + '/control', { headers, data: { version, action } })).ok(),
    ).toBe(true)
  }
  try {
    await request.post(path + '/teams', { headers, data: { action: 'create', name: 'Команда' } })
    await control()
    await control()
    await page.addInitScript((token) => sessionStorage.setItem('fczhk-session', token), owner.token)
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.goto('/?screen=quiz-board')
    await expect(page.locator('.q-reading p')).toHaveCount(2)
    await expect(page.locator('.q-reading h2')).toHaveText('Назовите город.')
    await control()
    await expect(page.locator('.q-board-meta')).toContainText('за пару')
    const labels = page.locator('.q-pair-photos figcaption')
    await expect(labels).toHaveCount(0)
    await control()
    await control()
    await control()
    await control()
    await expect(page.locator('.q-board-progress')).toContainText('Повтор вопроса')
    await expect(page.locator('.q-board-meta')).toContainText('Вопрос 2')
    await expect(labels).toHaveCount(0)
    await control()
    await expect(labels).toHaveText(['А Север', 'Б Юг'])
    await expect(page.locator('.q-pair-photos img')).toHaveCount(2)
    await page.goto('/?screen=quiz')
    await expect(labels).toHaveText(['А Север', 'Б Юг'])
  } finally {
    await control('cancel')
  }
})

test('private opening on TV follows the phone until the owner confirms registration', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(80000)
  const owner = await (await request.post('/api/auth/demo/admin')).json()
  const player = await (await request.post('/api/auth/demo/player')).json()
  const headers = { Authorization: 'Bearer ' + owner.token }
  const access = async () => (await request.get('/api/quiz/access', { headers })).json()
  const original = await access()
  const board = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  const member = await browser.newPage({ viewport: { width: 360, height: 720 } })
  const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
  const errors: string[] = []
  for (const p of [page, board, member]) {
    p.on('pageerror', (e) => errors.push(e.message))
    if (p !== page) await autoEnterClub(p)
    await p.addInitScript(
      (t) => sessionStorage.setItem('fczhk-session', t),
      p === member ? player.token : owner.token,
    )
  }
  try {
    await request.put('/api/quiz/access', { headers, data: { ...original, mode: 'hidden' } })
    await board.goto('/?screen=quiz-board')
    await expect(board.locator('.q-opening-crest')).toBeVisible()
    await button(board, 'На весь экран').click()
    await expect(board.locator('.q-board-tools')).toBeHidden()
    await page.goto('/?screen=quiz-host')
    await button(page, 'Пример на 10 вопросов').click()
    await page.getByLabel('Название квиза').fill('Сюрприз для команды')
    await page.locator('.q-slide-editor summary').click()
    const file = (name: string, path: string) => ({
      name,
      mimeType: 'image/webp',
      buffer: readFileSync('public/assets/club/' + path),
    })
    await page
      .getByLabel('Добавить слайды', { exact: true })
      .setInputFiles([file('10.webp', 'screen-previews/field.webp'), file('2.webp', 'crest.webp')])
    await page.getByLabel('Заметки ведущего к слайду 1').fill('Напомнить о первой игре сезона')
    await button(page, 'Переместить вправо').click()
    await expect(page.getByLabel('Заметки ведущего к слайду 2')).toHaveValue(
      'Напомнить о первой игре сезона',
    )
    await button(page, 'Переместить влево').click()
    await button(page, 'Сохранить шаблон').click()
    await page
      .locator('.q-row')
      .filter({ hasText: 'Сюрприз для команды' })
      .getByRole('button', { name: 'Показать вступление' })
      .click()
    const remote = page.getByRole('region', { name: 'Пульт вступления' })
    await expect(remote).toContainText('Напомнить о первой игре сезона')
    await expect(remote.locator('img')).toBeVisible()
    await expect(remote.getByRole('button', { name: 'Назад' })).toBeDisabled()
    await expect(button(page, 'Открыть регистрацию')).toHaveCount(0)
    const slide = board.locator('.q-opening-stage > div:not([hidden]) img')
    await expect(slide).toHaveAttribute('alt', 'Слайд 1', { timeout: 10000 })
    await expect(board.locator('.q-invite, .q-masthead')).toHaveCount(0)
    expect(await board.locator('body').innerText()).not.toMatch(
      /квиз|регистрац|Сюрприз|Напомнить|Раунд|К игре/iu,
    )
    expect(
      await slide.evaluate((img: HTMLImageElement) => img.naturalWidth === img.naturalHeight),
    ).toBe(true)
    expect(await slide.boundingBox()).toEqual({ x: 0, y: 0, width: 1366, height: 768 })
    await page.screenshot({ path: 'test-results/quiz-opening-remote.png' })
    await member.goto('/?screen=quiz')
    await expect(member.getByRole('navigation', { name: 'Главная навигация' })).toBeVisible()
    await expect(button(member, 'Квизы')).toHaveCount(0)
    await button(page, 'Дальше').click()
    await expect(slide).toHaveAttribute('alt', 'Слайд 2')
    await page.reload()
    await expect(remote).toContainText('Слайд 2 из 2')
    await remote.getByRole('button', { name: 'Назад' }).click()
    await expect(slide).toHaveAttribute('alt', 'Слайд 1')
    await expect(remote).toContainText('Слайд 1 из 2')
    await button(page, 'Дальше').click()
    page.once('dialog', (d) => d.dismiss())
    await button(page, 'Открыть регистрацию').click()
    expect((await access()).mode).toBe('hidden')
    await expect(slide).toHaveAttribute('alt', 'Слайд 2')
    await page.setViewportSize({ width: 320, height: 680 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await expect(remote.locator('img')).toBeVisible()
    await expect(button(page, 'Открыть регистрацию')).toBeInViewport({ ratio: 1 })
    const preview = await remote.locator('.q-opening-preview').boundingBox()
    expect(preview!.width / preview!.height).toBeCloseTo(16 / 9, 2)
    await page.screenshot({ path: 'test-results/quiz-opening-last.png' })
    page.once('dialog', (d) => d.accept())
    await button(page, 'Открыть регистрацию').click()
    await expect(board.locator('.q-invite svg')).toBeVisible()
    await expect(board.locator('.q-board-tools')).toBeHidden()
    await expect(board.locator('.q-opening-stage')).toHaveCount(0)
    await expect(board.locator('.q-nameplate')).not.toContainText('Тест')
    await member.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await button(member, 'Квизы').click()
    await member.getByLabel('Название команды').fill('Пятница')
    await button(member, 'Создать команду').click()
    await expect(board.getByText('Пятница', { exact: true })).toBeVisible()
    await button(page, 'Начать игру').click()
    await expect(button(page, 'Открыть раунд')).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    await board.close()
    await member.close()
    const games = await (await request.get('/api/quiz/games', { headers })).json()
    for (const g of games) {
      if (!g.active || g.title !== 'Сюрприз для команды') continue
      const path = '/api/quiz/games/' + g.id
      const { version } = await (await request.get(path, { headers })).json()
      await request.post(path + '/control', { headers, data: { version, action: 'cancel' } })
    }
    await request.put('/api/quiz/access', {
      headers,
      data: { ...original, version: (await access()).version },
    })
  }
})

import { readdirSync, readFileSync } from 'node:fs'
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
    await ok(page)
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
    await expect(member.getByText('Баллы за вопрос +1')).toBeVisible()
    await expect(board.locator('.q-solution')).toContainText('жёлтый')
    await host('Следующий ответ')
    await expect(board.locator('.q-board-item.correct')).toContainText('Хозяева')
    for (let i = 0; i < 3; i++) await host('Следующий ответ')
    await host('Показать таблицу')
    await expect(member.locator('.q-standing.winner')).toContainText('Легенды')
    await host('Следующий раунд')
    await host('Открыть раунд')
    await expect(progress).toHaveAttribute('value', '0')
    await expect(panel.locator('dd')).toHaveText(['4 из 4', '0 из 1'])
    await expect(panel.getByText('Нет ответов')).toBeVisible()
    await member.locator('.q-words button').first().click()
    await expect(board.locator('.q-passage')).not.toContainText(',')
    await expect(board.locator('.q-board-meta')).toContainText('Верная +1 · Лишняя −1')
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
    await host('Начать разбор')
    await expect(member.getByText('Баллы за вопрос -1')).toBeVisible()
    await expect(board.locator('.q-solution .right')).toHaveCount(2)
    for (let i = 0; i < 3; i++) await host('Следующий ответ')
    await host('Показать таблицу')
    await host('Следующий раунд')
    await host('Открыть раунд')
    await member.getByLabel(/Ставка · доступно/).fill('2')
    await member.getByLabel('Ответ команды').fill('хет-трик')
    await saved()
    await expect(panel.getByText('Ждёт сдачи')).toBeVisible()
    await expect(progress).toHaveAttribute('aria-valuetext', '1 из 1')
    page.once('dialog', (d) => d.accept())
    await host('Закрыть раунд')
    await host('Начать разбор')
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
    .getByRole('button', { name: 'Изменить' })
    .click()
  await expect(page.getByLabel('Текст вопроса')).toHaveValue('Кто там?')
  await page.locator('.q-outline-questions button').last().click()
  await expect(page.getByLabel('Текст вопроса')).toHaveValue('Где нужны запятые?')
  await page.getByRole('button', { name: 'Сохранить шаблон' }).click()
  await page.getByRole('button', { name: 'Пример на 10 вопросов' }).click()
  await expect(page.locator('.q-outline-questions button')).toHaveCount(5)
  await page.screenshot({ path: 'test-results/quiz-desktop.png' })
  const outline = await page.locator('.q-outline').boundingBox()
  const form = await page.locator('.q-edit-body').boundingBox()
  expect(outline!.x + outline!.width).toBeLessThan(form!.x)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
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
    await button('Начать игру').click()
    await button('Открыть раунд').click()
    await login(board, owner.token, 'quiz-board')
    const tv = board.getByLabel('Видео на общем экране')
    const local = page.getByLabel('Видео ведущего')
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

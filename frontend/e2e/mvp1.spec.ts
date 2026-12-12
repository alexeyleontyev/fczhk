import { answerConfirmation } from './confirmation-helpers'
import { test, expect } from './app-test'

test('mobile admin: create, enroll, payment, finalize, teams and publish', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Войти администратором' }).click()
  await expect(page.getByRole('heading', { name: 'Выходим на поле.' })).toBeVisible()
  await page.screenshot({ path: 'test-results/mobile-game.png', fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  await page.getByRole('button', { name: 'Новая игра' }).click()
  // A separate future date makes the scenario repeatable without touching the seeded match.
  const unique = new Date(
    Date.now() + 3650 * 86400000 + Math.floor(Math.random() * 5000) * 86400000,
  )
  const local = unique.toISOString().slice(0, 10) + 'T20:00'
  await page.getByLabel('Дата и время · Москва').fill(local)
  await page.getByLabel('Место игры').fill('Тестовый манеж MVP')
  await page.getByLabel('Стоимость, ₽', { exact: true }).fill('800')
  await page.getByLabel('Куда переводить').fill('Тест: без перевода')
  await page.getByRole('button', { name: 'Создать черновик' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await answerConfirmation(
    page.getByRole('button', { name: 'Открыть сбор', exact: true }),
    true,
    'Открыть сбор?',
  )
  await expect(page.getByText('Запись открыта', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Записаться полевым' }).click()
  await expect(page.getByText('Вы записаны полевым', { exact: true }).first()).toBeVisible()
  await expect(page.getByRole('tablist', { name: 'Разделы игры', exact: true })).toBeHidden()
  await page.getByRole('button', { name: 'Подтвердить оплату: Алексей', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Снять подтверждение: Алексей', exact: true }),
  ).toBeVisible()

  await page.getByRole('button', { name: 'Добавить игрока', exact: true }).click()
  await page.getByRole('combobox', { name: 'Игрок', exact: true }).selectOption({ label: 'Михаил' })
  await page.getByRole('button', { name: 'Добавить в состав', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('tablist', { name: 'Разделы игры', exact: true })).toBeHidden()
  await page.getByRole('button', { name: 'Зафиксировать участников', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Да', exact: true }).click()
  await expect(page.getByText('Сбор завершен', { exact: true })).toBeVisible()
  await page.getByRole('tab', { name: 'Команды', exact: true }).click()
  await page.getByRole('button', { name: 'Алексей: белые', exact: true }).click()
  await page.getByRole('button', { name: 'Михаил: чёрные', exact: true }).click()
  await page.getByRole('button', { name: 'Утвердить состав', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Состав утверждён' })).toBeVisible()
  await page.getByRole('button', { name: 'Поменять цвета команд' }).click()
  await expect(
    page.getByLabel('Чёрная команда').getByRole('button', { name: 'Алексей', exact: true }),
  ).toBeVisible()
  await expect(
    page.getByLabel('Белая команда').getByRole('button', { name: 'Михаил', exact: true }),
  ).toBeVisible()
  await answerConfirmation(
    page.getByRole('button', { name: 'Утвердить состав', exact: true }),
    true,
    'Заменить утверждённые составы?',
  )
  await page.getByRole('tab', { name: 'Игра', exact: true }).click()
  await expect(page.getByText('Команды готовы', { exact: true })).toBeVisible()
  await answerConfirmation(
    page.getByRole('button', { name: 'Опубликовать составы' }),
    true,
    'Опубликовать составы в канале сборов?',
  )
  await expect(
    page.getByRole('status').filter({ hasText: 'Публикация поставлена в очередь' }),
  ).toBeVisible()
  await page.screenshot({ path: 'test-results/mobile-teams.png', fullPage: true })
})

test('player has no administrative controls; membership profile and archive work', async ({
  page,
}) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Войти игроком', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Выходим на поле.' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Новая игра' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Настройки', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Игроки', exact: true }).click()
  await page.getByLabel('Поиск игроков').fill('Михаил')
  await expect(
    page.locator('.catalog-person').getByRole('button', { name: 'Михаил', exact: true }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Профиль', exact: true }).click()
  await page.getByRole('tab', { name: 'Настройки', exact: true }).click()
  await page.getByRole('button', { name: /^Игровое имя/ }).click()
  await expect(page.getByRole('textbox', { name: 'Игровое имя' })).toHaveValue('Михаил')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Архив', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Все игры' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('desktop layout and template editing', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1050 })
  await page.goto('/')
  await page.getByRole('button', { name: 'Войти администратором' }).click()
  await expect(page.getByRole('heading', { name: 'Выходим на поле.' })).toBeVisible()
  await page.screenshot({ path: 'test-results/desktop-game.png', fullPage: true })
  await page.getByRole('button', { name: 'Настройки', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Расписание и шаблон' })).toBeVisible()
  await page.getByRole('combobox', { name: 'День открытия сбора', exact: true }).selectOption('6')
  await page.getByLabel('Время открытия сбора · Москва', { exact: true }).fill('23:45')
  await page.getByRole('combobox', { name: 'День игры', exact: true }).selectOption('0')
  await page.getByLabel('Время игры · Москва', { exact: true }).fill('20:30')
  await page.getByRole('button', { name: 'Сохранить шаблон' }).click()
  await expect(page.getByRole('status')).toHaveText('Шаблон сохранен')
  await page.reload()
  await page.getByRole('button', { name: 'Настройки', exact: true }).click()
  await expect(
    page.getByRole('combobox', { name: 'День открытия сбора', exact: true }),
  ).toHaveValue('6')
  await expect(page.getByLabel('Время открытия сбора · Москва', { exact: true })).toHaveValue(
    '23:45',
  )
  await expect(page.getByRole('combobox', { name: 'День игры', exact: true })).toHaveValue('0')
  await expect(page.getByLabel('Время игры · Москва', { exact: true })).toHaveValue('20:30')
  await page.screenshot({ path: 'test-results/configurable-schedule-desktop.png', fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page
    .getByRole('heading', { name: 'Расписание и шаблон', exact: true })
    .scrollIntoViewIfNeeded()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: 'test-results/configurable-schedule-mobile.png', fullPage: false })
})

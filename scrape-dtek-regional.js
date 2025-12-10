import { chromium } from 'playwright';
import { writeFileSync } from 'fs';

// Захардкоджена черга для Софіївської Борщагівки
const QUEUE = '5.1';
const ADDRESS = {
  city: 'Софіївська Борщагівка',
  street: 'вул. Соборна',
  house: '25'
};

async function scrapeSchedule() {
  const browser = await chromium.launch({
    headless: false, // Запускаємо з видимим браузером, щоб обійти захист
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-sandbox',
      '--disable-setuid-sandbox'
    ]
  });

  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    locale: 'uk-UA',
    timezoneId: 'Europe/Kiev',
    extraHTTPHeaders: {
      'Accept-Language': 'uk-UA,uk;q=0.9,en-US;q=0.8,en;q=0.7',
    }
  });

  const page = await context.newPage();

  // Приховуємо ознаки автоматизації
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
  });

  try {
    console.log(`Скрейпінг черги ${QUEUE} (${ADDRESS.city}, ${ADDRESS.street}, ${ADDRESS.house})...`);
    await page.goto('https://www.dtek-krem.com.ua/ua/shutdowns', {
      waitUntil: 'domcontentloaded',
      timeout: 90000
    });

    // Чекаємо додатковий час, щоб сторінка повністю завантажилась
    await page.waitForTimeout(3000);

    // Перевіряємо наявність капчі (hCaptcha/Imperva)
    const captchaFrame = await page.$('iframe[src*="hcaptcha"], iframe[src*="imperva"], iframe[title*="checkbox"]');
    if (captchaFrame) {
      console.log('\n⚠️  УВАГА: Виявлено CAPTCHA!');
      console.log('📋 Будь ласка, вирішіть капчу вручну в відкритому браузері');
      console.log('✓  Поставте галочку "I am human" і зачекайте');
      console.log('⏳ Чекаю на завершення капчі (максимум 2 хвилини)...\n');

      // Чекаємо, поки капча зникне або з'явиться поле #street
      await page.waitForFunction(
        () => {
          const streetField = document.querySelector('#street');
          const captcha = document.querySelector('iframe[src*="hcaptcha"], iframe[src*="imperva"]');
          return streetField && !streetField.disabled || !captcha;
        },
        { timeout: 120000 } // 2 хвилини
      );

      console.log('✅ Капча пройдена! Продовжую роботу...\n');
      await page.waitForTimeout(2000);
    }

    await page.waitForSelector('#street', { timeout: 30000 });

    // Закриваємо модальне вікно
    try {
      await page.click('#modal-attention > div > div > div.modal__head > button', {
        timeout: 3000,
        force: true
      });
      await page.waitForTimeout(500);
    } catch {
      // Модальне вікно не знайдено
    }

    // Вибираємо населенний пункт (місто/село)
    try {
      const cityField = await page.$('#city');
      if (cityField) {
        console.log('Заповнюю поле населеного пункту...');
        await cityField.click({ force: true });
        await cityField.fill(ADDRESS.city);
        await page.waitForTimeout(1500);

        const cityAutocomplete = await page.$('.autocomplete-items div');
        if (cityAutocomplete) {
          await cityAutocomplete.click();
          console.log('✓ Населений пункт обрано');
        }
        await page.waitForTimeout(1000);
      } else {
        console.log('ℹ️  Поле населеного пункту не знайдено на сторінці');
      }
    } catch (e) {
      console.log('⚠️  Помилка при заповненні населеного пункту:', e.message);
    }

    // Вибираємо вулицю
    await page.click('#street', { force: true });
    await page.fill('#street', ADDRESS.street);
    await page.waitForTimeout(1500);

    const streetAutocomplete = await page.$('.autocomplete-items div');
    if (streetAutocomplete) {
      await streetAutocomplete.click();
    }

    await page.waitForTimeout(1000);

    // Вибираємо будинок
    await page.click('#house_num', { force: true });
    await page.fill('#house_num', ADDRESS.house);
    await page.waitForTimeout(1000);

    const houseAutocomplete = await page.$('.autocomplete-items div');
    if (houseAutocomplete) {
      await houseAutocomplete.click();
    }

    await page.waitForTimeout(3000);

    // Парсимо графік
    const scheduleData = await page.evaluate((queue) => {
      const result = {
        queue: queue,
        address: '',
        lastUpdate: '',
        today: { date: '', slots: [] },
        tomorrow: { date: '', slots: [] }
      };

      const cityInput = document.querySelector('#city, [name="city"]');
      const streetInput = document.querySelector('#street');
      const houseInput = document.querySelector('#house_num');

      const addressParts = [];
      if (cityInput && cityInput.value) {
        addressParts.push(cityInput.value);
      }
      if (streetInput && streetInput.value) {
        addressParts.push(streetInput.value);
      }
      if (houseInput && houseInput.value) {
        addressParts.push(houseInput.value);
      }

      result.address = addressParts.join(', ');

      const updateSpan = document.querySelector('.discon-fact-info-text .update');
      if (updateSpan) {
        result.lastUpdate = updateSpan.textContent.trim();
      }

      const tables = document.querySelectorAll('.discon-fact-table');

      tables.forEach((table, index) => {
        const dateSpan = document.querySelector(`.dates .date:nth-child(${index + 1}) span[rel="date"]`);
        const date = dateSpan ? dateSpan.textContent.trim() : '';

        const cells = table.querySelectorAll('tbody td');
        const slots = [];

        for (let i = 2; i < cells.length; i++) {
          const cell = cells[i];
          const hour = i - 1;

          if (cell.classList.contains('cell-scheduled')) {
            slots.push({ hour, type: 'full' });
          } else if (cell.classList.contains('cell-first-half')) {
            slots.push({ hour, type: 'first-half' });
          } else if (cell.classList.contains('cell-second-half')) {
            slots.push({ hour, type: 'second-half' });
          }
        }

        if (index === 0) {
          result.today = { date, slots };
        } else {
          result.tomorrow = { date, slots };
        }
      });

      return result;
    }, QUEUE);

    await browser.close();
    return scheduleData;

  } catch (error) {
    console.error('Error:', error.message);
    await page.screenshot({ path: 'dtek-regional-error.png' }).catch(() => {});
    await browser.close();
    throw error;
  }
}

async function run() {
  try {
    const data = await scrapeSchedule();
    data.scrapedAt = new Date().toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv' });
    console.log(`✓ Черга ${data.queue}: ${data.today.slots.length} відключень сьогодні, ${data.tomorrow.slots.length} завтра`);

    writeFileSync('public/schedule.json', JSON.stringify(data, null, 2));
    console.log('Збережено в public/schedule.json');
    console.log('Наступне оновлення через 10 хвилин...\n');
  } catch (err) {
    console.error('Помилка:', err.message);
    console.log('Повторна спроба через 10 хвилин...\n');
  }
}

// Запуск
console.log('DTEK Scraper - Черга 3.1');
console.log('========================\n');

run();
setInterval(run, 10 * 60 * 1000);

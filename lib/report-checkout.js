// Отчёт теста оформления заказа: шаги по времени, медленные запросы, ошибки, отклик кнопок, кадры экрана.
import { htmlPage, esc } from './report.js';
import { shortUrl } from './analyze.js';
import { fmt } from './checkout.js';
import { actionText } from './checkout-config.js';

const PRIO = { high: ['bad', 'Высокий'], medium: ['warn', 'Средний'], low: ['info', 'Низкий'] };
// ERR_ABORTED — запрос отменила сама страница (обычно отправка статистики при переходе на другую страницу): не ошибка сервиса
const API_TYPES = /^(xhr|fetch|document|other)$/;
// Запрос к API своего сервера (данные, страницы), а не файл: тип запроса и расширение в адресе
const FILE_EXT = /\.(m?js|css|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|eot|mp4|webm|json|map)$/i;
const isApi = (r) => { let path = ''; try { path = new URL(r.url).pathname; } catch {} return API_TYPES.test(r.type) && !FILE_EXT.test(path); };
export const isAborted = (r) => /ERR_ABORTED/.test(r.error || '');
// Запрос без ответа к концу шага (PENDING) — не ошибка: шаг закончился раньше (например, картинки ниже экрана ещё грузятся)
const isErr = (r) => (r.status === 'FAILED' && !isAborted(r)) || (typeof r.status === 'number' && r.status >= 400);
// Шаги до карточки товара — вход; дальше — само оформление
// Служебные шаги (вход, проверка и очистка корзины, первый заход на карточку с холодным кэшем) — серым, в итог «от карточки до заказа» не входят
export const LOGIN_STEPS = /^(Главная страница|Форма входа|Отправка кода|Проверка кода|Проверка, что корзина пуста|Очистка корзины перед тестом|Удаление других товаров|Карточка товара.* — первый заход)/;

// Время «контент готов» и «полная загрузка». В отчётах до появления этих двух времён (нет поля full) dur было полной загрузкой —
// «контент готов» для них считается заново по сохранённым запросам и DOMContentLoaded
export const readyOf = (s) => {
  if (s.full != null) return s.dur;
  const load = s.navigated && s.metrics?.load ? s.metrics.load : 0;
  const ints = s.requests.filter((r) => r.internal && !r.pending && !/favicon/i.test(r.url) && !(load && r.start > load)).map((r) => r.start + r.dur);
  return Math.round(Math.max(200, ...ints, s.navigated && s.metrics?.dcl ? s.metrics.dcl : 0));
};
export const fullOf = (s) => s.full ?? s.dur;

// Размер ответа и разбивка времени запроса: ожидание первого байта (сервер + задержка сети) и скачивание
export const kb = (b) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1).replace('.', ',')} МБ` : `${Math.max(1, Math.round(b / 1024))} КБ`);
export const reqLine = (r, n = 90) => `${fmt(r.dur)} — ${shortUrl(r.url, n)}${r.wait != null ? ` (ожидание ответа ${fmt(r.wait)}${r.size != null ? `, ответ ${kb(r.size)}` : ''}${r.busy >= 0.5 ? `, канал занят на ${Math.min(100, Math.round(r.busy * 100))} %` : ''})` : ''}`;

// Скорость канала профиля (приём), байт/с: из data.bandwidth или первое «N Мбит/с» в тексте условий; 0 — без ограничения
export const bandwidthOf = (d) => d.bandwidth || (/([\d,]+) Мбит/.exec(d.conditions || '') ? (parseFloat(/([\d,]+) Мбит/.exec(d.conditions)[1].replace(',', '.')) * 1e6) / 8 : 0);
// Занятость канала, пока запрос ждал ответа: сколько байт других загрузок шло в эти миллисекунды, к тому, сколько канал вмещает.
// При замедленной сети маленький ответ ждёт в общей очереди, пока качаются картинки, — это не время сервера
export function annotateChannel(d) {
  const bw = bandwidthOf(d);
  if (!bw) return d;
  for (const s of d.steps) for (const r of s.requests) {
    if (r.wait == null || r.wait < 300 || r.busy != null) continue;
    let bytes = 0;
    for (const o of s.requests) {
      if (o === r || !(o.size > 0) || o.pending) continue;
      const a = Math.max(r.start, o.start), b = Math.min(r.start + r.wait, o.start + o.dur);
      if (b > a) bytes += (o.size * (b - a)) / Math.max(1, o.dur);
    }
    r.busy = Math.round((bytes / ((bw * r.wait) / 1000)) * 100) / 100;
  }
  return d;
}
// Куда ушло время запроса: 'server' — сервер отвечал при свободном канале; 'channel' — ждали в очереди занятого канала
// (время сервера не определить); 'size' — скачивание большого ответа; null — разбивки нет (старый отчёт)
export const causeOf = (r, bw = 0) => {
  if (r.wait == null) return null;
  // Время запроса = очередь браузера до отправки + ожидание ответа + скачивание; причина — по самой большой части
  const download = r.download ?? 0;
  const queue = Math.max(0, r.dur - r.wait - download);
  if (r.wait >= queue && r.wait >= download) return r.busy >= 0.5 ? 'channel' : 'server';
  if (queue >= download) return 'channel';
  // Скачивание: дольше, чем нужно для такого размера при этой скорости, — очередь в канале, а не большой ответ
  if (bw && r.size > 0 && (r.size / bw) * 1000 < download * 0.5) return 'channel';
  return 'size';
};
// Сколько скачано на шаге и сколько это заняло бы при скорости канала
export const stepBytes = (s) => s.requests.reduce((a, r) => a + (r.size > 0 && !r.pending ? r.size : 0), 0);

// Отчёты до появления пометки invalid: шаг «Добавление в корзину», после которого открылась корзина, — не добавление
export function markLegacy(d) {
  for (const s of d.steps) {
    if (s.invalid || !s.name.startsWith('Добавление в корзину') || !s.navigated) continue;
    let path = '';
    try { path = new URL(s.url).pathname; } catch {}
    if (/\/(cart|basket|korzina)(\/|$)|^\/order\/?$/i.test(path)) s.invalid = 'кнопка открыла корзину вместо добавления товара';
  }
  return d;
}

export function checkoutRecs(steps, order, bw = 0) {
  const recs = [];
  const add = (prio, title, detail, items = [], who = '') => recs.push({ prio, title, detail, items, who });
  // Вход по коду — тоже путь покупателя: долгий ответ сервера (≥ 3 с при свободном канале) на отправке или проверке кода
  for (const s of steps.filter((x) => /^(Отправка кода|Проверка кода)/.test(x.name) && !x.error)) {
    const slow = s.requests.filter((r) => r.internal && !r.pending && isApi(r) && r.wait >= 3000 && causeOf(r, bw) === 'server').sort((a, b) => b.wait - a.wait);
    if (slow.length) add(slow[0].wait >= 8000 ? 'high' : 'medium', `Вход: сервер отвечал ${fmt(slow[0].wait)} на шаге «${s.name}»`,
      'Ожидание ответа своего сервера при входе по коду; канал в это время был свободен — это время работы сервера (плюс задержка сети профиля).', slow.slice(0, 4).map((r) => reqLine(r)), 'Бэкенд');
  }
  // Остальные служебные шаги (главная, форма входа, очистка корзины) и помеченные шаги — не основа для выводов
  steps = steps.filter((s) => !LOGIN_STEPS.test(s.name) && !s.invalid);
  for (const s of steps) {
    if (s.error) continue;
    const intSlow = s.requests.filter((r) => r.internal && !r.pending && r.dur >= 1000).sort((a, b) => b.dur - a.dur);
    // Запросы к API своего сервера (данные, страницы) и свои файлы (скрипты, стили, картинки) — разные исполнители
    const apiSlow = intSlow.filter((r) => isApi(r));
    // «Сервер отвечал долго» — только если само ожидание ответа ≥ 1 с при свободном канале
    const server = apiSlow.filter((r) => causeOf(r, bw) === 'server' && r.wait >= 1000);
    const quickServer = apiSlow.filter((r) => causeOf(r, bw) === 'server' && r.wait < 1000);
    const queued = apiSlow.filter((r) => causeOf(r, bw) === 'channel');
    const bigApi = apiSlow.filter((r) => causeOf(r, bw) === 'size');
    const unknown = apiSlow.filter((r) => causeOf(r, bw) == null);
    const fileList = intSlow.filter((r) => !isApi(r));
    const ready = readyOf(s);
    const bytes = stepBytes(s);
    const parts = [];
    if (server.length) parts.push(`запросы к своему серверу, где сервер отвечал больше 1 с при свободном канале: ${server.length}`);
    if (quickServer.length) parts.push(`запросы к своему серверу, где ожидание ответа меньше 1 с, а остальное — скачивание: ${quickServer.length}`);
    if (queued.length) parts.push(`запросы к своему серверу, которые ждали в очереди занятого канала (время сервера по этому замеру не определить): ${queued.length}`);
    if (bigApi.length) parts.push(`запросы с большим ответом: ${bigApi.length}`);
    if (unknown.length) parts.push(`запросы без разбивки «ожидание / скачивание»: ${unknown.length}`);
    if (fileList.length) parts.push(`свои файлы (скрипты, стили, картинки) дольше 1 с: ${fileList.length}`);
    const volume = bw && bytes ? ` На шаге скачано ${kb(bytes)} — при скорости канала профиля это около ${fmt((bytes / bw) * 1000)} одной только загрузки.` : '';
    const slowWhy = (parts.length ? `Дольше 1 с: ${parts.join('; ')}.` : 'Отдельных запросов к своему серверу дольше 1 с нет: время складывается из многих запросов и построения страницы — разбор в таблице запросов шага ниже.') + volume;
    // Исполнитель — по тому, что задержало шаг: сервер при свободном канале — бэкенд; объём загрузки и файлы — фронтенд
    // Бэкенд — если ответ сервера заметен во времени шага (≥ 2 с или ≥ 40 % «контент готов»), иначе шаг задержали загрузка и страница
    const maxWait = Math.max(0, ...server.map((r) => r.wait), ...unknown.map((r) => r.dur));
    const who = maxWait >= 2000 || maxWait >= ready * 0.4 || bigApi.length ? 'Бэкенд' : 'Фронтенд';
    const items = [...server, ...bigApi, ...unknown, ...quickServer, ...queued, ...fileList].slice(0, 6).map((r) => reqLine(r));
    // Шаг создания заказа разбирается отдельной рекомендацией ниже
    if (ready >= 3000 && !s.name.startsWith('Оформление заказа')) {
      add(ready >= 5000 ? 'high' : 'medium', `Шаг «${s.name}»: контент готов через ${fmt(ready)}`, slowWhy, items, who);
    } else if (intSlow.length) {
      add('medium', apiSlow.length ? `Долгие запросы к своему серверу на шаге «${s.name}»` : `Свои файлы грузятся дольше 1 с на шаге «${s.name}»`, slowWhy, items, who);
    }
    // Полная загрузка намного дольше «контент готов» — её держат внешние сервисы
    const full = fullOf(s);
    if (full - ready >= 3000) {
      // В списке — сервисы, чьи последние ответы пришли во второй половине разрыва (ближе всего к полной загрузке).
      // Закончившие сразу после готовности контента, но задолго до load, не показываем — они не держат полную загрузку
      const tail = ready + (full - ready) / 2;
      let late = s.requests.filter((r) => !r.internal && !isAborted(r) && (r.pending || r.start + r.dur >= tail));
      if (!late.length) late = s.requests.filter((r) => !r.internal && !isAborted(r) && (r.pending || r.start + r.dur > ready + 500));
      const by = new Map();
      for (const r of late) { const g = by.get(r.service) || { n: 0, end: 0, pend: 0, pendDur: 0, err: 0 }; g.n++; if (r.pending) { g.pend++; g.pendDur = Math.max(g.pendDur, r.dur); } else g.end = Math.max(g.end, r.start + r.dur); if (isErr(r)) g.err++; by.set(r.service, g); }
      add(full - ready >= 8000 ? 'medium' : 'low', `Шаг «${s.name}»: полная загрузка ${fmt(full)} — на ${fmt(full - ready)} позже, чем готов контент`,
        'Контент уже готов, но событие load и последние ответы внешних сервисов приходят позже. Ниже — внешние сервисы, чьи последние ответы приходили ближе всего к полной загрузке (время от начала шага).',
        [...by.entries()].sort((a, b) => Math.max(b[1].end, b[1].pendDur) - Math.max(a[1].end, a[1].pendDur)).slice(0, 6)
          .map(([n, g]) => `${n}: ${g.n} запр.${g.end ? `, последний — до ${fmt(g.end)}` : ''}${g.pend ? `, без ответа — ${g.pend}${g.pendDur ? ` (ждали до ${fmt(g.pendDur)})` : ''}` : ''}${g.err ? `, ошибок ${g.err}` : ''}`), 'Маркетинг');
    }
    if (s.click != null && s.click > 200) {
      add(s.click > 500 ? 'high' : 'medium', `Кнопка «${s.action}» откликается с задержкой ${fmt(s.click)}`,
        'От нажатия до первого изменения на экране прошло больше 200 мс (порог «хорошего» отклика INP у Google).', [], 'Фронтенд');
    }
    if (s.longTasks >= 300) {
      add('medium', `Долгие задачи JavaScript на шаге «${s.name}»: ${fmt(s.longTasks)}`, 'Суммарное время задач JS длиннее 50 мс; пока они выполняются, страница не отвечает на нажатия. Замер — при замедлении процессора, заданном в профиле теста.', [], 'Фронтенд');
    }
  }
  const errs = steps.flatMap((s) => s.requests.filter((r) => isErr(r) && !(r.status === 'PENDING' && !r.internal)).map((r) => ({ s, r })));
  const intErr = errs.filter((x) => x.r.internal);
  if (intErr.length) {
    add('high', `Ошибки запросов к своему серверу при оформлении (${intErr.length})`, 'Запросы к своему серверу завершились ошибкой; что при этом было на экране — на кадрах шага.',
      intErr.slice(0, 8).map(({ s, r }) => `«${s.name}»: ${r.status}${r.error ? ' ' + r.error : ''} — ${shortUrl(r.url, 80)}`), 'Бэкенд');
  }
  const ext = new Map();
  for (const s of steps) for (const r of s.requests.filter((x) => !x.internal && !x.pending && !isAborted(x))) {
    const g = ext.get(r.service) || { n: 0, max: 0, err: 0 };
    // Долгий только из-за очереди в занятом канале — не медленный сервис
    g.n++; if (causeOf(r, bw) !== 'channel') g.max = Math.max(g.max, r.dur); if (isErr(r)) g.err++;
    ext.set(r.service, g);
  }
  const heavy = [...ext.entries()].filter(([, g]) => g.max >= 1000 || g.err).sort((a, b) => b[1].max - a[1].max);
  if (heavy.length) {
    add('low', `Внешние сервисы на страницах оформления: ${ext.size}, из них медленных (≥ 1 с) или с ошибками — ${heavy.length}`,
      'Не учитываются: отменённые страницей запросы (ERR_ABORTED), запросы без ответа к концу шага и запросы, которые были долгими только из-за очереди в занятом канале.',
      heavy.slice(0, 8).map(([n, g]) => `${n}: ${g.n} запр., до ${fmt(g.max)}${g.err ? `, ошибок ${g.err}` : ''}`), 'Маркетинг');
  }
  const ord = steps.find((s) => s.name.startsWith('Оформление заказа'));
  if (ord && !ord.error && readyOf(ord) >= 2000) {
    const slow = ord.requests.filter((r) => r.internal && !r.pending).sort((a, b) => b.dur - a.dur).slice(0, 5);
    add(readyOf(ord) >= 4000 ? 'high' : 'medium', `Создание заказа после нажатия «${ord.action}» — ${fmt(readyOf(ord))}`,
      'Время от нажатия до готовой страницы после оформления. Ниже — самые долгие запросы к своему серверу на этом шаге.', slow.map((r) => reqLine(r)), 'Бэкенд');
  }
  const rank = { high: 0, medium: 1, low: 2 };
  return recs.sort((a, b) => rank[a.prio] - rank[b.prio]);
}

const CSS = `<style>
.steps td.sbar{min-width:180px;vertical-align:middle}.steps .sb{height:10px;border-radius:3px;background:var(--int)}.steps .sb.slow{background:var(--slow)}.steps .sb.bad{background:var(--bad)}.steps .sbw{display:flex}.steps .sb.ext{background:var(--ext);opacity:.55;border-radius:0 3px 3px 0}
.steps tr.login td{color:var(--muted)}.steps tr.login td b{color:var(--fg)}
.flm{display:flex;gap:6px;flex-wrap:wrap;padding:8px;border:1px solid var(--line);border-radius:10px;background:var(--card);margin:8px 0}
.flm figure{margin:0;text-align:center;font-size:11px;color:var(--muted)}.flm img{display:block;width:var(--fw);border:1px solid var(--line);border-radius:4px;background:#fff}
.d-up{color:var(--bad)}.d-down{color:var(--good)}
</style>`;

const delta = (cur, prev) => {
  if (prev == null || cur == null) return '';
  const d = cur - prev;
  if (Math.abs(d) < Math.max(150, prev * 0.15)) return '<small>≈ как прошлый раз</small>';
  return `<small class="${d > 0 ? 'd-up' : 'd-down'}" title="Прошлый раз: ${fmt(prev)}">${d > 0 ? '▲ +' : '▼ −'}${fmt(Math.abs(d))}</small>`;
};

export function renderCheckout(d, prev) {
  const steps = d.steps;
  // Сравнение — только по корректным шагам (без помеченных, например «кнопка открыла корзину вместо добавления», и без упавших:
  // время упавшего шага — ожидание кнопки до ошибки, а не работа сайта)
  const prevBy = new Map((prev?.steps || []).filter((s) => !s.invalid && !s.error).map((s) => [s.name, readyOf(s)]));
  const flow = steps.filter((s) => !LOGIN_STEPS.test(s.name) && !s.invalid);
  const total = flow.filter((s) => !s.error).reduce((a, s) => a + readyOf(s), 0);
  const totalFull = flow.filter((s) => !s.error).reduce((a, s) => a + fullOf(s), 0);
  // Итог сравнивается, только если прошлый тест прошёл те же шаги (тест, прерванный раньше, короче — сравнение было бы ложным)
  const counted = (list) => list.filter((s) => !LOGIN_STEPS.test(s.name) && !s.error && !s.invalid);
  const sameFlow = prev && counted(prev.steps).map((s) => s.name).join('|') === counted(steps).map((s) => s.name).join('|');
  const prevTotal = sameFlow ? counted(prev.steps).reduce((a, s) => a + readyOf(s), 0) : null;
  const slowest = [...flow].filter((s) => !s.error).sort((a, b) => readyOf(b) - readyOf(a))[0];
  const max = Math.max(1, ...steps.map((s) => fullOf(s)));
  const recs = d.recs;
  const errCount = steps.reduce((a, s) => a + s.requests.filter((r) => isErr(r) && r.internal).length, 0);
  const o = d.order;
  const status = d.error ? `<span class="chip bad">Прервано на шаге «${esc(d.stoppedAt)}»</span> ${esc(d.error)}`
    : d.stoppedAt === 'остановлено вручную' ? '<span class="chip warn">Остановлено вручную</span>'
      : d.stoppedAt === 'проверка сценария' ? '<span class="chip info">Проверка сценария (--check)</span> без входа в аккаунт и без заказа: все кнопки из настроек нашлись'
      : d.stoppedAt === 'без заказа' ? '<span class="chip info">Без заказа (--no-order)</span> кнопка оформления не нажималась'
        : o?.confirmed ? `<span class="chip good">Заказ оформлен${o.number ? ` № ${esc(o.number)}` : ''}</span>${o.paymentForm ? ` открылась форма оплаты ${esc(o.paymentHost)} — данные карты не вводились, заказ не оплачен` : ''} · <b>не забудьте отменить заказ</b>`
          : '<span class="chip warn">Заказ не подтверждён</span> не найден номер или текст «заказ оформлен» — проверьте в личном кабинете';
  const fw = d.device === 'mobile' ? 92 : 150;

  const rows = steps.map((s) => {
    const ready = readyOf(s), full = fullOf(s);
    const cls = s.error ? 'bad' : ready >= 3000 ? 'slow' : '';
    const ints = s.requests.filter((r) => r.internal);
    const top = [...ints].filter((r) => !r.pending).sort((a, b) => b.dur - a.dur)[0];
    const errs = s.requests.filter((r) => isErr(r) && r.internal).length;
    return `<tr class="${LOGIN_STEPS.test(s.name) ? 'login' : ''}"><td class="r">${s.n}</td><td><a href="#st${s.n}"><b>${esc(s.name)}</b></a>${s.action ? `<br><small>«${esc(s.action)}»</small>` : ''}</td>
<td class="r"><b class="${s.error ? 'txt-bad' : ''}">${!s.error && ready <= 200 ? '≤ 200 мс' : fmt(ready)}</b><br>${s.error ? `<small class="txt-bad">${esc(s.error.length > 40 ? 'ошибка' : s.error)}</small>` : s.invalid ? '<small>не в счёт</small>' : delta(ready, prevBy.get(s.name))}</td>
<td class="r">${full - ready >= 300 ? `<span class="${full - ready >= 3000 ? 'txt-bad' : ''}">${fmt(full)}</span>` : '<small>= готов</small>'}</td>
<td class="sbar"><div class="sbw"><div class="sb ${cls}" style="width:${Math.max(1, (ready / max) * 100).toFixed(1)}%"></div>${full - ready >= 300 ? `<div class="sb ext" style="width:${(((full - ready) / max) * 100).toFixed(1)}%"></div>` : ''}</div></td>
<td class="r">${s.click == null ? '—' : `<span class="${s.click > 200 ? 'txt-bad' : ''}">${fmt(s.click)}</span>`}</td>
<td class="r">${ints.length} / ${s.requests.length - ints.length}</td>
<td class="url">${top ? `<span data-copy="${esc(top.url)}" title="Нажмите, чтобы скопировать полный URL" style="cursor:copy">${fmt(top.dur)} — ${esc(shortUrl(top.url.replace(/^https?:\/\//, ''), 60))}</span>` : '—'}</td>
<td class="r">${errs ? `<span class="chip bad">${errs}</span>` : '—'}</td><td class="r">${s.longTasks ? fmt(s.longTasks) : '—'}</td></tr>`;
  }).join('');

  const details = steps.map((s) => {
    const reqs = [...s.requests].sort((a, b) => Number(isErr(b)) - Number(isErr(a)) || b.dur - a.dur).slice(0, 15);
    return `<details class="page" id="st${s.n}" ${s.error || readyOf(s) >= 3000 ? 'open' : ''}><summary>${s.n}. ${esc(s.name)} — ${s.error ? '<span class="chip bad">ошибка</span>' : `${fmt(readyOf(s))}${fullOf(s) - readyOf(s) >= 300 ? ` <small>(полная загрузка ${fmt(fullOf(s))})</small>` : ''}`}</summary>
${s.error ? `<p class="note">${esc(s.error)}</p>` : ''}${d.errorShot?.n === s.n ? `<p><a href="${esc(d.errorShot.file)}" target="_blank">Снимок всей страницы в момент ошибки</a> — на кадрах выше виден только первый экран</p>` : ''}${s.agentGap ? `<p><small>В шаге несколько действий агента: время между ответом сайта и следующим нажатием (поиск кнопки агентом) — ${fmt(s.agentGap)} — в замер не входит.</small></p>` : ''}${s.offscreen ? `<p><small>Своих картинок ниже первого экрана: ${s.offscreen} — в «контент готов» не входят, в «полную загрузку» входят.</small></p>` : ''}${s.invalid ? `<p class="note">Шаг не в счёт: ${esc(s.invalid)}. Время этого шага не входит в итог, рекомендации и сравнение.</p>` : ''}
${s.hints?.length ? `<p><b>Похожие элементы на этой странице</b> — подходящую строку можно вписать в секцию сайта в <code>checkout.txt</code>:</p>
<div class="tbl"><table><thead><tr><th>Строка для checkout.txt</th><th>Что это на странице</th></tr></thead><tbody>
${s.hints.map((h) => `<tr><td><code>${esc(h.line)}</code></td><td><small>${esc(h.what)}</small></td></tr>`).join('')}
</tbody></table></div>` : ''}
<p class="muted">${s.action ? `Нажато: «${esc(s.action)}». ` : ''}${s.navigated ? 'Открылась новая страница' : 'Страница не перезагружалась'}: <code>${esc(shortUrl(s.url, 100))}</code>.
${s.metrics ? ` TTFB ${fmt(s.metrics.ttfb)}, первый контент ${fmt(s.metrics.fcp)}, load ${fmt(s.metrics.load)}.` : ''}${s.visual != null ? ` Экран последний раз изменился через ${fmt(s.visual)} после нажатия.` : ''}${s.click != null ? ` Отклик на нажатие ${fmt(s.click)}.` : ''}</p>
${s.frames?.length ? `<div class="flm" style="--fw:${fw}px">${s.frames.map((f) => `<figure><img src="data:image/jpeg;base64,${f.data}" alt="Экран через ${fmt(f.t)}"><figcaption>${fmt(f.t)}</figcaption></figure>`).join('')}</div>` : ''}
${reqs.length ? `<div class="tbl"><table><thead><tr><th>Источник</th><th>Тип</th><th>Статус</th><th class="r">Старт</th><th class="r">Время</th><th>URL</th></tr></thead><tbody>
${reqs.map((r) => `<tr><td>${r.internal ? '<b>Свой</b>' : esc(r.service)}</td><td>${esc(r.type)}</td><td>${isErr(r) ? `<span class="chip ${r.internal ? 'bad' : 'warn'}">${esc(String(r.status))}</span> <small>${esc(r.error)}</small>` : isAborted(r) ? '<small>отменён страницей</small>' : esc(String(r.status))}</td>
<td class="r">${fmt(r.start)}</td><td class="r ${r.dur >= 1000 ? 'txt-bad' : ''}">${r.pending ? 'не завершился' : fmt(r.dur)}</td><td class="url"><span data-copy="${esc(r.url)}" title="Нажмите, чтобы скопировать полный URL" style="cursor:copy">${esc(shortUrl(r.url, 110))}</span></td></tr>`).join('')}
</tbody></table></div>${s.requests.length > 15 ? `<p class="muted">Показаны 15 из ${s.requests.length} запросов: сначала ошибки, затем самые долгие.</p>` : ''}` : '<p class="muted">Запросов не было.</p>'}
</details>`;
  }).join('');

  return htmlPage(`Оформление заказа: ${d.site}`, `${CSS}<h1>Оформление заказа: ${esc(d.site)}${d.test ? ' — тестовый контур' : ''}</h1>
<p class="muted">${esc(d.profile)} · ${esc(new Date(d.startedAt).toLocaleString('ru-RU'))} · ${d.login === 'phone' ? 'вход по телефону' : d.login === 'email' ? 'вход по почте' : 'без входа (гость)'}</p>
<p class="muted">${(d.products?.length || 1) > 1 ? `Товары (${d.products.length}): ` : 'Товар: '}${(d.products?.length ? d.products : [{ url: d.product, title: d.productTitle }]).map((x) => esc(x.title || x.url) + (x.variant ? ` (вариант: ${esc(x.variant)})` : '') + (x.purchaseType ? ` (тип покупки: ${esc(x.purchaseType)})` : '')).join('; ')}${d.removed?.length ? ` · удалены из корзины до теста: ${esc(d.removed.join('; '))}` : ''}</p>
<p class="muted">Получение: ${d.delivery ? `«${esc(d.delivery)}»` : 'не указано'}${d.address ? `, курьером по адресу «${esc(d.address)}»` : d.store ? `, магазин «${esc(d.store)}»` : ''} · оплата: ${d.payment ? `«${esc(d.payment)}»` : 'не указана'}</p>
<div class="card">${status}</div>

<div class="grid">
  <div class="stat"><div class="v">${fmt(total)}</div><div class="l">от карточки товара до ${d.order ? 'заказа' : 'выбора оплаты'} — время ожидания до готового контента${totalFull - total >= 1000 ? `; с полной загрузкой — ${fmt(totalFull)}` : ''}${prevTotal ? `<br>${delta(total, prevTotal)}` : ''}</div></div>
  <div class="stat"><div class="v">${slowest ? fmt(readyOf(slowest)) : '—'}</div><div class="l">самый медленный шаг${slowest ? `: ${esc(slowest.name)}` : ''}</div></div>
  <div class="stat"><div class="v" style="color:${errCount ? 'var(--bad)' : 'var(--good)'}">${errCount}</div><div class="l">ошибок запросов к своему серверу</div></div>
  <div class="stat"><div class="v">${recs.length}</div><div class="l">рекомендаций</div></div>
</div>
${d.notes?.length ? d.notes.map((x) => `<p class="note">${esc(x)}</p>`).join('') : ''}
${d.popups?.length ? `<p class="muted">Агент закрыл всплывающие окна, которые мешали действовать (как сделал бы покупатель): ${d.popups.map((p) => `${esc(p.kind)} — «${esc(p.button || 'Escape')}»${p.text ? ` <small>(${esc(p.text)})</small>` : ''}`).join('; ')}. Время на их закрытие в шаги не входит.</p>` : ''}

<h2>Шаги</h2>
<div class="tbl"><table class="steps"><thead><tr><th class="r">№</th><th>Шаг</th><th class="r">Контент готов</th><th class="r">Полная загрузка</th><th></th><th class="r">Отклик кнопки</th><th class="r">Запросов: свои / внеш.</th><th>Самый долгий свой запрос</th><th class="r">Ошибок</th><th class="r">Долгие задачи JS</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="muted">«Контент готов» — от нажатия до момента, когда завершились запросы к своему серверу, а при переходе на новую страницу — не раньше, чем она построена (DOMContentLoaded): покупатель уже видит страницу и может действовать. Свои картинки ниже первого экрана в него не входят: покупатель их ещё не видит. По этому времени считаются итог, сравнение с прошлым тестом и рекомендации. «Полная загрузка» — до события load и последних ответов внешних сервисов (серая часть полоски); если она намного дольше, страницу держит какой-то внешний сервис — см. рекомендации. Время, пока вы вводили код, не учитывается. Серым — служебные шаги (вход, очистка корзины, первый заход на карточку товара с пустым кэшем), в итог «от карточки до заказа» и в рекомендации они не входят: в корзину товар кладётся с обновлённой карточки, как у вернувшегося покупателя. «Отклик кнопки» — через сколько после нажатия браузер отрисовал реакцию (норма до 200 мс). ▲/▼ — изменение с прошлого теста. Нажмите на адрес запроса, чтобы скопировать его полностью.</p>

${(() => {
  // Карточка товара: первый заход (пустой кэш) и после обновления (прогретый кэш)
  const pairs = steps.filter((s) => /— первый заход$/.test(s.name) && !s.error).map((c) => [c, steps.find((w) => w.name === c.name.replace('— первый заход', '— повторно (кэш)') && !w.error)]).filter(([, w]) => w);
  return pairs.length ? `<p>Карточка товара: ${pairs.map(([c, w]) => `${pairs.length > 1 ? esc(c.name.replace(' — первый заход', '').replace('Карточка товара ', '№ ')) + ': ' : ''}первый заход <b>${fmt(readyOf(c))}</b> → с прогретым кэшем <b>${fmt(readyOf(w))}</b>${c.metrics?.fcp != null && w.metrics?.fcp != null ? ` (первый контент ${fmt(c.metrics.fcp)} → ${fmt(w.metrics.fcp)})` : ''}`).join('; ')}.</p>` : '';
})()}

<h2>Рекомендации</h2>
<p class="muted">Задачи для разработчиков (где, что сделать по пунктам, когда готово, кнопки «Копировать» для трекера) — в <a href="tasks.html">tasks.html</a> рядом с этим отчётом.</p>
${recs.length ? `<ol class="recs">${recs.map((r) => `<li class="${r.prio}"><span class="chip ${PRIO[r.prio][0]}">${PRIO[r.prio][1]}</span>${r.who ? ` <small>${esc(r.who)}</small>` : ''} <b>${esc(r.title)}</b><p>${esc(r.detail)}</p>${r.items.length ? `<ul>${r.items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</li>`).join('')}</ol>` : '<p>Серьёзных проблем на шагах оформления не найдено.</p>'}

<h2>Подробно по шагам</h2>
${details}

<h2>Как проводился тест</h2>
<div class="card"><p>Агент открыл сайт в чистом профиле браузера (${esc(d.profile)}${d.conditions ? `; ${esc(d.conditions)}` : ''}), ${d.check ? 'без входа в аккаунт (проверка гостем)' : 'вошёл в личный кабинет по коду, который вы ввели в Терминале,'} и прошёл оформление по шагам из файла checkout.txt: карточка товара → корзина → оформление → способ получения → способ оплаты → «${esc(actionText(d.placeOrder))}»${d.order ? '' : ' (кнопка оформления не нажималась)'}. На каждом шаге записывались все запросы, отклик на нажатие (Event Timing), долгие задачи JavaScript и кадры экрана.</p>
<p>После теста агент вышел из аккаунта, удалил cookies и закрыл браузер — данные входа нигде не сохраняются. Телефон, почта, код и имя не попадают в тексты отчёта: в адресах запросов они заменены на «•••». Кадры экрана не размываются — на них видно всё, что было на странице: введённые телефон или почта, код, имя, адрес. Перед пересылкой отчёта помните об этом.</p>
<p class="muted">Один тест — один заказ, поэтому прогон один, а не медиана нескольких: отдельные шаги могут «прыгать» от запуска к запуску. Сравнивайте несколько тестов в динамике.</p></div>`);
}

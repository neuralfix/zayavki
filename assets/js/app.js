'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const view = $('#view');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rubles = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const rublesWithKopecks = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (n) => {
  const amount = Number(n) || 0;
  return (Number.isInteger(amount) ? rubles : rublesWithKopecks).format(amount) + ' ₽';
};
const parseMoney = s => moneyValue(s) ?? 0;
const digits = (s) => String(s ?? '').replace(/\D/g, '');

// «89659324576», «8-965-932-45-76», «+7 965 9324576», «9659324576» → «+7 (965) 932-45-76».
// Что не похоже на один номер (буквы, два номера, короткий городской) — оставляем как написано.
function fmtPhone(s) {
  const raw = String(s ?? '').trim();
  if (!raw || /[a-zа-яё]/i.test(raw)) return raw;
  let d = digits(raw);
  if (d.length === 11 && /^[78]/.test(d)) d = d.slice(1);
  if (d.length !== 10) return raw;
  return '+7 (' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6, 8) + '-' + d.slice(8);
}
// Номер не начинается с пробела: иначе в «кв 12, 89005551234» бралось « 8900555123» без последней цифры.
// \b вместо «не после цифры» (?<!\d): тот синтаксис старые iPhone (iOS до 16.4) не понимают, и приложение бы не открылось.
const PHONE_RE = /(?:\+7[\s(-]*|\b[78][\s(-]*|\(|\b)\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?!\d)/;
const telHref = (phone) => 'tel:' + String(phone).replace(/[^\d+]/g, '');

// Строка для имени контакта в телефонной книге: «ХК Ленина 12-34 Иван 11.11.26»
const DEV_SHORT = { 'Холодильник': 'ХК', 'Стиральная машина': 'СМА', 'Телевизор': 'ТВ' };
function contactLabel(o) {
  const dev = DEV_SHORT[o.device] || (o.model ? o.model.split(/\s+/)[0] : '');
  const addr = String(o.address || '')
    .replace(/(^|,\s*)(ул\.|улица)\s*/gi, '$1')
    .replace(/(^|,\s*)(пр-т|проспект)\s*/gi, '$1пр. ')
    .replace(/\s*,\s*/g, ' ').trim();
  const d = new Date(o.createdAt || Date.now());
  const date = String(d.getDate()).padStart(2, '0') + '.' + String(d.getMonth() + 1).padStart(2, '0') + '.' + String(d.getFullYear()).slice(2);
  return [dev, addr ? addr + (o.apt ? '-' + o.apt : '') : '', o.name, date].filter(Boolean).join(' ');
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch (e) { /* запасной способ ниже */ }
  const ta = document.createElement('textarea');
  ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch (e) { /* нет */ }
  ta.remove(); return ok;
}

const DEVICES = ['Холодильник', 'Стиральная машина', 'Телевизор', 'Другое'];
const DIRECT_EXPENSE = 'Яндекс Директ';
const OWN_LEAD='Своя · без уточнения';
const OWN_CHANNELS={direct:'Яндекс Директ', referral:'Рекомендация', other:'Другой источник', unknown:OWN_LEAD};
const EXP_MONTHLY = ['Реклама', DIRECT_EXPENSE, 'Колибри']; // выбирается месяц, а не дата
const EXP_CATS = [...EXP_MONTHLY, 'Прочее'];
const STATUS = { open: 'В работе', sd: 'На СД', closed: 'Закрыта', refused: 'Отказ', cancelled: 'Отмена' };
const SD_WHAT = ['Плата', 'Модуль', 'Блок питания', 'Техника целиком'];
const APP_VERSION = '1.58'; // вместе с version.json и CACHE в sw.js

const state = { filter: 'all', search: '', month: monthKey(Date.now()), sourceYear: null };
let photoUrls = [];
let historyUrls = [];

// ---------- Даты ----------
function monthKey(ts) { const d = new Date(ts); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }
function shiftMonth(key, k) { const [y, m] = key.split('-').map(Number); return monthKey(new Date(y, m - 1 + k, 1)); }
function monthName(key, short) {
  const [y, m] = key.split('-').map(Number);
  const s = new Date(y, m - 1, 1).toLocaleDateString('ru-RU', short ? { month: 'short' } : { month: 'long', year: 'numeric' });
  return s.replace(' г.', '').replace('.', '');
}
function fmtDate(ts, time = true) {
  if (!ts) return '';
  const d = new Date(ts);
  const today = new Date(); const yest = new Date(today);
  yest.setDate(yest.getDate() - 1);
  let day = d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
  if (d.toDateString() === today.toDateString()) day = 'сегодня';
  else if (d.toDateString() === yest.toDateString()) day = 'вчера';
  else if (d.getFullYear() !== today.getFullYear()) day = d.toLocaleDateString('ru-RU');
  return time ? day + ', ' + d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : day;
}
const toDateInput = (ts) => { const d = new Date(ts); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const toDTInput = (ts) => ts ? toDateInput(ts) + 'T' + new Date(ts).toTimeString().slice(0, 5) : '';
function visitTimestamp(order) {
  const timestamp = new Date(Number(order.visitAt)).getTime();
  return timestamp > 0 ? timestamp : null;
}
const visitFormValue = (order) => toDTInput(visitTimestamp(order)) || order.visitDate || '';
function visitDate(order) {
  const time = visitTimestamp(order);
  return time ? toDateInput(time) : order.visitDate || '';
}
function visitFields(value) {
  // День без времени хранится как календарная дата, отдельно от выезда на 00:00.
  return value.includes('T') ? { visitAt: new Date(value).getTime(), visitDate: null }
    : { visitAt: null, visitDate: value || null };
}
function compareVisits(a, b) {
  const dayA = visitDate(a);
  const dayB = visitDate(b);
  return Number(!dayA) - Number(!dayB) || dayA.localeCompare(dayB) ||
    (visitTimestamp(a) || Infinity) - (visitTimestamp(b) || Infinity) || b.createdAt - a.createdAt;
}
function visitLabel(order) {
  const time = visitTimestamp(order);
  return time ? fmtDate(time) : fmtDate(new Date(visitDate(order) + 'T12:00').getTime(), false) + ' · без времени';
}
function fromDateInput(v, keepTimeOf) {
  if (!v) return Date.now();
  const [y, m, d] = v.split('-').map(Number);
  const t = new Date(keepTimeOf || Date.now());
  return new Date(y, m - 1, d, t.getHours(), t.getMinutes()).getTime();
}

// ---------- Общие мелочи ----------
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
function setTitle(t, back) {
  $('#title').textContent = t;
  $('#backBtn').hidden = !back;
  $('#topSave').hidden = true; $('.top-r').hidden = false;   // кнопку «Создать» в шапке показывает только форма заявки
  document.title = t + ' — Мои заявки';
}
function setTab(name) {
  const map = { today: 'today', orders: 'orders', new: 'orders', edit: 'orders', order: 'orders', close: 'orders', expense: 'report', report: 'report', settings: 'settings' };
  $$('.tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === map[name]));
}
function go(hash, replace) { if (replace) location.replace(hash); else location.hash = hash; }

function changed() {
  // Данные и версия уже записаны одной транзакцией.
  requestSync().catch(e=>toast('Ошибка отправки: '+e.message));
}

let syncRunning, syncAgain = false;
function requestSync() {
  if (syncRunning) { syncAgain=true; return syncRunning; }
  syncRunning = runSync().finally(()=>{
    syncRunning=null;
    if (syncAgain) { syncAgain=false; requestSync(); }
  });
  return syncRunning;
}
async function runSync() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg && reg.sync) await reg.sync.register('disk-sync');
  } catch (e) { /* фоновая отправка недоступна — отправим со страницы */ }
  if (navigator.onLine) { await syncNow(); }
  updateSyncBadge();
}

// ---------- Значок синхронизации ----------
// Шапка: компактный значок Диска. То, что требует действия, — отдельной строкой под шапкой.
let badgeWork;
function updateSyncBadge() {
  if (!badgeWork) badgeWork=drawSyncBadge().finally(()=>{badgeWork=null;});
  return badgeWork;
}
async function drawSyncBadge() {
  const b = $('#syncBadge'); const bar = $('#diskBar');
  const s = await syncStatus();
  const pending = s.pendingPhotos + (s.dataPending ? 1 : 0) + s.pendingDeletes;
  let icon = '☁ ✓', cls = '', alert = '';
  if (!s.connected) { icon = '☁ !'; cls = 'warn'; alert = 'Автокопии на Яндекс Диск выключены. Заявки сохраняются в телефоне'; }
  else if (!s.hasKey) { icon = '🔒'; cls = 'warn'; alert = 'Задайте пароль — без него на Диск ничего не уходит'; }
  else if (s.paused) {
    icon = '☁ ⏸'; cls = 'warn';
    alert = s.paused === 'both' ? 'Отправка на Диск на паузе — выберите, какую копию оставить'
      : comparingDisk ? 'Сравниваю копии телефона и Диска' : 'Отправка на Диск на паузе — проверьте копию';
  }
  else if (s.error) { icon = '☁ !'; cls = 'err'; alert = 'Ошибка Диска: ' + s.error; }
  else if (pending) { icon = navigator.onLine ? '☁ ↑' + (s.pendingPhotos || '') : '☁ ⏸'; }
  b.className = 'sync' + (cls ? ' ' + cls : '');
  b.textContent = icon;
  b.title = alert || (pending ? 'Ждут отправки: ' + s.pendingPhotos + ' фото' + (s.dataPending ? ' + данные' : '') : s.lastSync ? 'На Диске, последняя отправка ' + fmtDate(s.lastSync) : 'На Диске');
  b.setAttribute('aria-label', 'Диск: ' + b.title);
  // строка-предупреждение не нужна на самой странице «Настройки» — там всё подробно
  bar.hidden = !alert || location.hash.startsWith('#/settings');
  bar.className = cls === 'err' ? 'err' : '';
  bar.innerHTML = alert ? `<a href="#/settings">⚠ ${esc(alert)} <b>›</b></a>` : '';
}

// ---------- Маршруты ----------
async function route() {
  stopOrderPaging();
  historyUrls.forEach(u=>URL.revokeObjectURL(u)); historyUrls=[];
  photoUrls.forEach((u) => URL.revokeObjectURL(u)); photoUrls = [];
  const h = location.hash || '#/today';
  const [, name, id, mode] = h.split('/');
  setTab(name);
  window.scrollTo(0, 0);
  updateSyncBadge();
  try {
    switch (name) {
      case 'today': return await renderToday();
      case 'orders': return await renderOrders();
      case 'new': return await renderOrderForm(null, id, mode); // #/new/<id> — заявка по гарантии к заявке id
      case 'edit': return await renderOrderForm(id);
      case 'order': return await renderOrder(id);
      case 'close': return await renderClose(id);
      case 'expense': return await renderExpenseForm(id === 'new' ? null : id);
      case 'report': return await renderReport();
      case 'settings': return await renderSettings();
      default: return go('#/today', true);
    }
  } catch (e) {
    if ((location.hash || '#/today')!==h) return;
    console.error(e);
    view.innerHTML = '<div class="empty">Что-то пошло не так: ' + esc(e.message) + '</div>';
  }
}

// ================= ЗАЯВКИ =================
const isActive = (s) => s === 'open' || s === 'sd';
const shortAddress = (o) => [o.address, o.apt ? 'кв. ' + o.apt : ''].filter(Boolean).join(', ');
const fullAddress = (o) => [o.address, o.apt ? 'кв. ' + o.apt : '', o.entrance ? 'под. ' + o.entrance : '', o.floor ? 'эт. ' + o.floor : ''].filter(Boolean).join(', ');
const dayShort = (ts) => new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }).replace('.', '');
// СД: деталь ждёт дольше недели — подсвечиваем, чтобы клиент не потерялся
const SD_LATE_DAYS = 7;
const sdDays = (o) => (o.sd?.at ? Math.floor((Date.now() - o.sd.at) / 864e5) : 0);
const sdLate = (o) => o.status === 'sd' && sdDays(o) >= SD_LATE_DAYS;
const sdLine = (o) => o.sd ? ['на СД с ' + dayShort(o.sd.at), o.sd.what, o.sd.advance ? 'аванс ' + money(o.sd.advance) : ''].filter(Boolean).join(' · ') : '';
// Для Яндекс Карт: улица Уфы → «Уфа, …», село района («Миловка, ул. …») → «Уфимский район, …». Без квартиры.
// Есть подъезд — «…, подъезд 2»: Яндекс ведёт прямо к нему (если знает подъезды этого дома, иначе — к дому).
const entranceNum = (o) => (String(o.entrance || '').match(/\d+/) || [''])[0];
const mapsQuery = (o) => mapsAddress(o.address) +
  (entranceNum(o) ? ', подъезд ' + entranceNum(o) : '');
// Android: сразу Яндекс Навигатор; если его нет — Яндекс Карты. На компьютере — Карты.
function routeHref(o) {
  const q = mapsQuery(o);
  const maps = 'https://yandex.ru/maps/?text=' + encodeURIComponent(q);
  if (!/Android/i.test(navigator.userAgent)) return maps;
  return 'intent://map_search?text=' + encodeURIComponent(q) +
    '#Intent;scheme=yandexnavi;package=ru.yandex.yandexnavi;S.browser_fallback_url=' + encodeURIComponent(maps) + ';end';
}
const plural = (n, one, few, many) => n % 10 === 1 && n % 100 !== 11 ? one : (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many);
const daysWord = (n) => plural(n, 'день', 'дня', 'дней');
// Гарантия: до какого дня и идёт ли сейчас (только у закрытых с ремонтом)
const warEndOf = (o) => (o.status === 'closed' && o.warrantyDays && o.closedAt ? o.closedAt + o.warrantyDays * 864e5 : 0);
const onWarranty = (o) => warEndOf(o) >= Date.now();
// Раздел «Гарантия»: только гарантийные заявки, которые сейчас в работе или на СД. После закрытия — в «Закрытые»
const inWarrantyTab = (o) => o.isWarranty && isActive(o.status);
// Тип заявки: новая (клиент из рекламы), повторная (уже были у этого клиента, позвонил сам), по гарантии
const kindOf = (o) => (o.isWarranty ? 'warranty' : o.isRepeat ? 'repeat' : 'new');
const KINDS = [['new', 'Новая'], ['repeat', 'Повторная'], ['warranty', 'Гарантия']];
const kindTag = (o) => (o.isWarranty ? ' <span class="tag-w">гарантия</span>' : o.isRepeat ? ' <span class="tag-r">повтор</span>' : '');
// «12 дней» / «3 месяца»
const warrantyText = (o) => o.warrantyMonths ? o.warrantyMonths + ' ' + plural(o.warrantyMonths, 'месяц', 'месяца', 'месяцев')
  : o.warrantyDays ? o.warrantyDays + ' ' + daysWord(o.warrantyDays) : '';

function matches(o, q, addressQueries, addressTerms) {
  if (!q) return true;
  const byAddress = addressQueries.length > 0;
  if (byAddress) {
    const address = orderSearchAddress(o.address, 'уфа');
    if (address) {
      const addressText = ' ' + address.terms.join(' ');
      const apartment = orderApartmentKey(o.apt) || address.apartment;
      if (addressQueries.some((query) => address.house === query.house &&
        _matches(addressText, query.terms) && (!query.apartment || query.apartment === apartment))) return true;
    }
  }
  const text = [o.num, o.name, o.phone, byAddress ? '' : o.address, o.apt,
    o.device, o.model, o.problem, o.notes, o.workDone, o.sd?.what, o.problemClient].join(' ').toLowerCase();
  if (text.includes(q)) return true;
  if (addressTerms.length) {
    const terms = orderSearchAddress(o.address, 'уфа')?.terms || orderSearchTerms(o.address);
    if (_matches(' ' + terms.join(' '), addressTerms)) return true;
  }
  // Номер дома в адресном запросе не должен срабатывать как часть телефона.
  if (byAddress) return false;
  const dq = digits(q);
  if (dq.length < 3) return false;
  const tel = digits(o.phone);
  const tries = [dq];
  if (/^[78]/.test(dq) && dq.length >= 4) tries.push('7' + dq.slice(1), '8' + dq.slice(1));
  if (dq.length === 11 && /^[78]/.test(dq)) tries.push(dq.slice(1));
  return tries.some((t) => tel.includes(t));
}

const ORDER_PAGE_SIZE = 50;
let orderListObserver = null;

function stopOrderPaging() {
  orderListObserver?.disconnect();
  orderListObserver = null;
}

async function renderOrders() {
  const hash = location.hash;
  const showClosed=['all','closed'].includes(state.filter);
  const [active,total,recent] = await Promise.all([dbActiveOrders(),dbCount('orders'),showClosed ? dbRecentClosed() : []]);
  let all=active.concat(recent), complete=!showClosed || all.length===total, loading;
  const loadRest=async()=>{
    if (complete) return;
    loading ||= dbAll('orders');
    all=await loading;
    complete=true;
  };
  if (state.search) await loadRest();
  if (location.hash!==hash) return;
  setTitle('Заявки');
  const cnt={ open:0, sd:0, closed:total-active.length, war:0 };
  active.forEach(o=>{ if(o.status==='open') cnt.open++; else cnt.sd++; if(inWarrantyTab(o)) cnt.war++; });

  view.innerHTML = `
    <div class="seg ofilter">
      ${[['all', 'Все', total], ['open', 'В работе', cnt.open], ['sd', 'На СД', cnt.sd], ['closed', 'Закрытые', cnt.closed], ['war', 'Гарантия', cnt.war]]
        .map(([f, t, n]) => `<button data-f="${f}" class="${state.filter === f ? 'on' : ''}">${t}<i>${n}</i></button>`).join('')}
    </div>
    <input class="search" type="search" placeholder="Поиск: имя, телефон, адрес, №" value="${esc(state.search)}">
    <div class="list" id="list"></div>
    <div class="fab-space" id="ordersEnd" aria-hidden="true"></div>
    <a class="fab" href="#/new" aria-label="Новая заявка">+</a>`;
  $$('.seg button', view).forEach((b) => b.onclick = () => { state.filter = b.dataset.f; renderOrders(); });
  const search=$('.search',view);
  const reload=async()=>{
    await loadRest();
    if (search.isConnected) drawList(all);
  };
  let timer;
  search.oninput=()=>{
    state.search=search.value;
    clearTimeout(timer);
    if (!complete || total>1500) timer=setTimeout(reload,110);
    else drawList(all);
  };
  drawList(all,complete ? null : reload);

}

function drawList(all, more = null) {
  stopOrderPaging();
  const q = state.search.trim().toLowerCase();
  const addressQueries = orderSearchQueries(q);
  const addressTerms = !addressQueries.length && /[а-яёa-z]/i.test(q) ? orderSearchTerms(q) : [];
  const f = state.filter;
  const list = all.filter((o) => (f === 'all' || (f === 'war' ? inWarrantyTab(o) : f === 'closed' ? !isActive(o.status) : o.status === f)) && matches(o, q, addressQueries, addressTerms));
  // В работе: сначала по дате выезда, затем без даты — новые сверху.
  // На СД: давние сверху. Закрытые, отказы, отмены: свежие сверху. «Все» — в таком же порядке группами.
  const rank = (o) => (o.status === 'open' ? 0 : o.status === 'sd' ? 1 : 2);
  list.sort((a, b) => rank(a) - rank(b) || (rank(a) === 0
    ? compareVisits(a, b)
    : rank(a) === 1 ? (a.sd?.at || 0) - (b.sd?.at || 0)
      : (b.closedAt || b.createdAt) - (a.closedAt || a.createdAt)));
  const el = $('#list');
  const now = new Date();
  const today = toDateInput(now);
  el.dataset.day = today;
  const groupClosed = f === 'all' || f === 'closed';
  if (!list.length && (q || !groupClosed)) {
    el.innerHTML = `<div class="empty">${q ? 'Ничего не найдено' : f === 'open' ? 'Заявок в работе нет.<br>Нажмите «+», чтобы добавить.' : f === 'sd' ? 'Сейчас на СД ничего нет' : 'Гарантийных заявок в работе нет.<br>Закрытые гарантийные — в разделе «Закрытые».'}</div>`;
    return;
  }
  if (!groupClosed) {
    renderOrderPages(el, [{ orders: list }]);
    return;
  }

  const previousDay = new Date(now);
  previousDay.setDate(previousDay.getDate() - 1);
  const yesterday = toDateInput(previousDay);
  const active = [], closedToday = [], closedYesterday = [], otherClosed = [];
  for (const o of list) {
    if (isActive(o.status)) { active.push(o); continue; }
    const day = o.closedAt ? toDateInput(o.closedAt) : '';
    if (day === today) closedToday.push(o);
    else if (day === yesterday) closedYesterday.push(o);
    else otherClosed.push(o);
  }
  const section = (id, title, date, orders) => ({
    orders,
    mount() {
      const day = date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
      const count = orders.length;
      const net = orders.reduce((total, o) => total + (o.status === 'closed' ? orderNet(o) : 0), 0);
      el.insertAdjacentHTML('beforeend', `<section class="closed-day" id="${id}" aria-labelledby="${id}-title">
        <header class="closed-day-head">
          <div><h2 id="${id}-title">${title}</h2>
            <div class="muted">${day} · ${count} ${plural(count, 'заявка', 'заявки', 'заявок')}</div></div>
          <div class="closed-day-sum"><div class="muted">${q ? 'Чистыми по поиску' : 'Чистыми'}</div>
            <b class="${net < 0 ? 'neg' : 'pos'}">${money(net)}</b></div>
        </header>
        ${count ? '<div class="list"></div>' : ''}
      </section>`);
      return el.lastElementChild.querySelector('.list');
    },
  });
  const groups = [{ orders: active }];
  if (!q || closedToday.length) groups.push(section('closed-today', 'Закрыто сегодня', now, closedToday));
  if (!q || closedYesterday.length) groups.push(section('closed-yesterday', 'Закрыто вчера', previousDay, closedYesterday));
  if (otherClosed.length) groups.push({
    orders: otherClosed,
    mount() {
      el.insertAdjacentHTML('beforeend', '<h2 class="sec-h">Остальные закрытые</h2>');
      return el;
    },
  });
  renderOrderPages(el, groups, more);
}

function renderOrderPages(el, groups, more) {
  el.textContent = '';
  let group = 0;
  let offset = 0;
  let container = el;
  const addPage = () => {
    let remaining = ORDER_PAGE_SIZE;
    while (group < groups.length) {
      const { orders, mount } = groups[group];
      if (!remaining && orders.length) break;
      if (!offset) container = mount ? mount() : el;
      const page = orders.slice(offset, offset + remaining);
      if (page.length) container.insertAdjacentHTML('beforeend', page.map(orderListItem).join(''));
      offset += page.length;
      remaining -= page.length;
      if (offset < orders.length) break;
      group++;
      offset = 0;
    }
  };
  addPage();
  if (group === groups.length && !more) return;
  const end = $('#ordersEnd', view);
  const observer = new IntersectionObserver((entries) => {
    if (orderListObserver !== observer || !entries.some((entry) => entry.isIntersecting)) return;
    addPage();
    if (group===groups.length) { stopOrderPaging(); if (more) more(); }
    else {
      // При быстрой прокрутке низ списка может остаться видимым после добавления порции.
      observer.unobserve(end);
      observer.observe(end);
    }
  }, { rootMargin: '0px 0px 350px' });
  orderListObserver = observer;
  observer.observe(end);
}

function orderListItem(o) {
  let when;
  if (o.status === 'open') when = visitDate(o) ? '🕑 ' + visitLabel(o) : 'создана ' + fmtDate(o.createdAt);
  else if (o.status === 'sd') when = '🔧 ' + sdLine(o) + (sdLate(o) ? ' · ⚠ ждёт ' + sdDays(o) + ' ' + daysWord(sdDays(o)) : '');
  else when = STATUS[o.status].toLowerCase() + (o.closedAt ? ' ' + fmtDate(o.closedAt, false) : ' · дата не указана') +
    (o.diagOnly ? ' · диагностика' : '');
  const net = o.status === 'closed' ? orderNet(o) : null;
  const sum = net === null ? '' : `<span class="${net >= 0 ? 'pos' : 'neg'}">${net >= 0 ? '+' : ''}${money(net)}</span>`;
  return `<a class="item${sdLate(o) ? ' late' : ''}" href="#/order/${o.id}">
    <div class="row"><b>№${o.num}</b><span class="grow">${esc([o.device, o.model].filter(Boolean).join(' '))}${kindTag(o)}${o.problemClient ? ' <span class="tag-bad">⚠</span>' : ''}</span><span class="badge ${o.status}">${STATUS[o.status]}</span></div>
    <div class="row small"><span class="grow">${esc([o.name, shortAddress(o)].filter(Boolean).join(' · ') || o.phone || o.notes || '—')}</span></div>
    <div class="row small muted"><span class="grow">${esc(when)}</span>${sum}</div>
  </a>`;
}

// ================= АКТУАЛЬНЫЕ ЗАЯВКИ =================
const hhmm = (ts) => new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

function visitDayText(ts, withYear) {
  const options = { weekday: 'long', month: 'long', day: 'numeric' };
  if (withYear) options.year = 'numeric';
  const text = new Date(ts).toLocaleDateString('ru-RU', options);
  return text[0].toUpperCase() + text.slice(1);
}

const ICON_CALL = '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M6.6 3.5l2.6-.3 1.6 4-2 1.5a12 12 0 0 0 6.5 6.5l1.5-2 4 1.6-.3 2.6c-.2 1.3-1.3 2.2-2.6 2.1C10.6 19 5 13.4 4.5 6.1c-.1-1.3.8-2.4 2.1-2.6z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>';
const ICON_ROUTE = '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M12 2.5l7.5 18-7.5-4-7.5 4z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>';

// Строка выезда: время и улица с домом — главное; звонок и маршрут — в одно касание справа
function todayItem(o, timeText) {
  const tel = digits(o.phone);
  const street = o.address || o.name || 'Адрес не указан';
  const flat = o.address ? [o.apt ? 'кв. ' + o.apt : '', o.entrance ? 'под. ' + o.entrance : '', o.floor ? 'эт. ' + o.floor : ''].filter(Boolean).join(', ') : '';
  const sub = [o.device, o.address ? o.name : '', o.problem].filter(Boolean).join(' · ');
  return `<div class="item today-item">
    <a class="t-main${timeText && timeText.length > 5 ? ' t-stack' : ''}" href="#/order/${o.id}">
      ${timeText ? `<b class="t-time">${esc(timeText)}</b>` : ''}
      <div class="t-body">
        <div class="t-addr">${esc(street)}${flat ? ` <span class="t-flat">${esc(flat)}</span>` : ''}
          ${o.problemClient ? '<span class="tag-bad">⚠</span>' : ''}${kindTag(o)}</div>
        <div class="t-sub">${esc(sub || '№' + o.num)}</div>
      </div>
    </a>
    ${tel || o.address ? `<div class="t-act">
      ${tel ? `<a class="ico" href="${esc(telHref(o.phone))}" aria-label="Позвонить">${ICON_CALL}</a>` : ''}
      ${o.address ? `<a class="ico" href="${esc(routeHref(o))}" aria-label="Маршрут">${ICON_ROUTE}</a>` : ''}
    </div>` : ''}
  </div>`;
}

function groupOpenOrders(all, now) {
  const currentDay = toDateInput(now);
  const today = [], undated = [], late = [], upcoming = new Map();
  for (const order of all.filter((x) => x.status === 'open').sort(compareVisits)) {
    const day = visitDate(order);
    const visit = { order, day, time: visitTimestamp(order) };
    if (!day) undated.push(visit);
    else if (day < currentDay) late.push(visit);
    else if (day === currentDay) today.push(visit);
    else {
      if (!upcoming.has(day)) upcoming.set(day, []);
      upcoming.get(day).push(visit);
    }
  }
  return { today, undated, late, upcoming };
}

async function renderToday() {
  const hash = location.hash;
  setTitle('Актуальные');
  const all=await dbActiveOrders();
  if (location.hash !== hash) return;
  const now = new Date();
  const { today, undated, late, upcoming } = groupOpenOrders(all, now);
  const sd = all.filter((o) => o.status === 'sd').length;
  const sdOld = all.filter(sdLate).length;
  const reminders=all.filter(o=>o.status==='sd' && o.sd?.followUp && o.sd.followUp<=toDateInput(now))
    .sort((a,b)=>a.sd.followUp.localeCompare(b.sd.followUp));
  const timeText = ({ time }) => time ? hhmm(time) : 'Без времени';
  const cards = (visits, label) => `<div class="list">${visits.map((visit) =>
    todayItem(visit.order, visit.day ? label(visit) : '')).join('')}</div>`;
  const sec = (title, list, label = timeText, cls = '') => list.length
    ? `<h3 class="sec-h ${cls}">${title} <span class="muted">${list.length}</span></h3>${cards(list, label)}` : '';
  const hasOpenOrders = today.length + undated.length + late.length + upcoming.size > 0;
  const futureDays = Array.from(upcoming, ([day, visits]) => {
    const date = new Date(day + 'T12:00');
    const title = visitDayText(date, date.getFullYear() !== now.getFullYear());
    return `<h4 class="visit-day">${esc(title)}</h4>${cards(visits, timeText)}`;
  }).join('');
  view.innerHTML = `
    <div class="today-head"><h2 id="todayDate" data-day="${toDateInput(now)}">${esc(visitDayText(now))}</h2></div>
    <a class="fab" href="#/new" aria-label="Новая заявка">+</a>
    ${hasOpenOrders ? (sec('На сегодня', today) || '<h3 class="sec-h">На сегодня</h3><p class="today-empty muted">Выездов на сегодня нет.</p>')
      : '<div class="empty">Открытых заявок нет.</div>'}
    ${reminders.length ? '<h3 class="sec-h">Связаться по СД</h3>' + reminders.map(sdReminderCard).join('') : ''}
    ${sec('Без даты', undated)}
    ${sec('Просрочено', late, ({ day, time }) =>
      dayShort(new Date(day + 'T12:00')) + ', ' + (time ? hhmm(time) : 'без времени'), 'neg')}
    ${futureDays ? `<h3 class="sec-h">Запланировано</h3>${futureDays}` : ''}
    ${sd ? `<a class="item sd-link${sdOld ? ' late' : ''}" href="#/orders" id="toSd">🔧 На СД: ${sd}${sdOld ? ` <span class="neg">· ⚠ ${sdOld} ${sdOld === 1 ? 'ждёт' : 'ждут'} больше недели</span>` : ''}</a>` : ''}
    <div class="fab-space"></div>`;
  const toSd = $('#toSd'); if (toSd) toSd.onclick = () => { state.filter = 'sd'; state.search = ''; };
}

// Заявки в тот же день. О близком времени предупреждаем, только если оба времени указаны.
async function visitConflicts(value, exceptId) {
  if (!value) return [];
  const hours = Number(await getMeta('visitHours')) || 1.5;
  const [day] = value.split('T');
  const time = visitTimestamp(visitFields(value));
  return (await dbActiveOrders())
    .filter((x) => x.id !== exceptId && isActive(x.status) && visitDate(x) === day)
    .sort(compareVisits)
    .map((o) => {
      const otherTime = visitTimestamp(o);
      const near = !!(time && otherTime && Math.abs(otherTime - time) < hours * 3600e3);
      return { o, time: otherTime, near };
    });
}

const ORDER_DRAFT_KEY = 'newOrderDraft';
function readOrderDraft(key=ORDER_DRAFT_KEY, fallback={}) {
  try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; }
}

function visitPicker(order) {
  return `<div class="field visit-picker" id="visitPicker">
    <span class="label" id="visitPickerTitle">Дата выезда</span>
    <div class="seg visit-weeks" role="group" aria-label="Неделя">
      <button type="button" data-visit-week="0">Эта неделя</button>
      <button type="button" data-visit-week="1">Следующая неделя</button>
      <button type="button" data-visit-week="2" aria-label="Неделя после следующей">+</button>
    </div>
    <div class="visit-week-days" role="group" aria-labelledby="visitPickerTitle"></div>
    <input type="hidden" name="visitAt" value="${esc(visitFormValue(order))}">
    <div class="visit-date-selection">
      <p class="visit-date-caption" id="visitWeekday" aria-live="polite"></p>
      <button type="button" class="link small" id="clearVisitDate" hidden>Убрать дату</button>
    </div>
    <div id="visitTimeField" class="visit-time-field" hidden>
      <label class="label" for="visitTimeChoice">Время <span class="muted">(необязательно)</span></label>
      <div class="visit-time-row">
        <input class="input" id="visitTimeChoice" type="time">
        <button type="button" class="link small" id="clearVisitTime" hidden>Убрать время</button>
      </div>
    </div>
    <div id="conflicts"></div>
  </div>`;
}

function bindVisitPicker(picker, onTimeChange) {
  const monday = new Date();
  const today = toDateInput(monday);
  const year = monday.getFullYear();
  monday.setHours(12, 0, 0, 0);
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
  const week = (offset) => Array.from({ length: 7 }, (_, i) =>
    new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + offset * 7 + i, 12));
  const input = $('[name=visitAt]', picker);
  const time = $('#visitTimeChoice', picker);
  const timeField = $('#visitTimeField', picker);
  const summary = $('#visitWeekday', picker);
  const days = $('.visit-week-days', picker);
  const weeks = $$('[data-visit-week]', picker);
  const clearDate = $('#clearVisitDate', picker);
  const clearTime = $('#clearVisitTime', picker);
  const selectedDay = () => input.value.split('T')[0];
  const updateSelection = () => {
    const day = selectedDay();
    const selected = day && new Date(day + 'T12:00');
    summary.textContent = selected ? visitDayText(selected, selected.getFullYear() !== year) : 'Без даты';
    timeField.hidden = clearDate.hidden = !day;
    clearTime.hidden = !time.value;
    $$('[data-visit-date]', days).forEach((button) =>
      button.setAttribute('aria-pressed', String(button.dataset.visitDate === day)));
  };
  const showWeek = (offset) => {
    weeks.forEach((button) => {
      const current = Number(button.dataset.visitWeek) === offset;
      button.classList.toggle('on', current);
      button.setAttribute('aria-pressed', String(current));
    });
    days.innerHTML = week(offset).map((day) => {
      const date = toDateInput(day);
      return `
      <button type="button" data-visit-date="${date}"${date === today ? ' aria-current="date"' : ''} aria-label="${visitDayText(day, day.getFullYear() !== year)}">
        <span>${day.toLocaleDateString('ru-RU', { weekday: 'short' })}</span>
        <span>${day.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })}</span>
      </button>`;
    }).join('');
    updateSelection();
  };
  const setValue = (next) => {
    input.value = next;
    time.value = next.split('T')[1] || '';
    const day = selectedDay();
    const offset = weeks.findIndex((_, i) => week(i).some((date) => toDateInput(date) === day));
    showWeek(Math.max(0, offset));
  };
  const updateValue = (day, clock) => {
    input.value = day && clock ? day + 'T' + clock : day;
    updateSelection();
  };
  const chooseDay = (day, clock) => {
    time.value = clock;
    updateValue(day, clock);
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  weeks.forEach((button) => button.onclick = () => showWeek(Number(button.dataset.visitWeek)));
  days.onclick = (event) => {
    const button = event.target.closest('[data-visit-date]');
    if (button) chooseDay(button.dataset.visitDate, time.value);
  };
  clearDate.onclick = () => chooseDay('', '');
  clearTime.onclick = () => chooseDay(selectedDay(), '');
  const onTime = () => {
    updateValue(selectedDay(), time.value);
    onTimeChange();
  };
  time.addEventListener('input', onTime);
  time.addEventListener('change', onTime);
  input.addEventListener('change', onTimeChange);
  setValue(input.value);
  return setValue;
}

const leadNameKey = (name) => name.trim().replace(/\s+/g, ' ').toLowerCase();

function leadWithAmount(source, amount, date = Date.now()) {
  return { ...source, amount, paidAt: amount ? source.paidAt || date : null };
}

function leadLabel(source,channel) {
  if (!source?.name) return OWN_CHANNELS[channel] || OWN_LEAD;
  const terms = source.mode === 'percent' ? source.rate + '%' : source.amount ? money(source.amount) : '';
  return [source.name, terms].filter(Boolean).join(' · ');
}

async function pickLeadSource(current) {
  const orders = (await dbAll('orders')).sort((a, b) => b.createdAt - a.createdAt);
  const recent = new Map();
  for (const { leadSource: source } of orders) {
    if (!source?.name) continue;
    const key = leadNameKey(source.name);
    if (!recent.has(key)) recent.set(key, source);
  }
  const partners = [...recent.values()];
  const res = await formDialog('Источник заявки', `
    <input type="hidden" name="channel" value="unknown">
    <div class="chips lead-choices">
      ${Object.entries(OWN_CHANNELS).map(([k,v])=>`<button type="button" class="chip" data-channel="${k}">${v}</button>`).join('')}
      ${partners.map((p, i) => `<button type="button" class="chip" data-partner="${i}">${esc(p.name)}</button>`).join('')}
    </div>
    <button type="button" class="link" id="newPartner">+ Добавить партнёра</button>
    <fieldset id="leadTerms" class="lead-terms" hidden disabled>
      <div class="field"><label for="leadName">Название партнёра</label>
        <input class="input" id="leadName" name="leadName" required pattern=".*\\S.*"></div>
      <div class="field"><label for="leadMode">Как оплачивается заявка</label>
        <select class="input" id="leadMode" name="leadMode">
          <option value="manual">Цена каждой заявки вручную</option>
          <option value="percent">Процент после вычета запчастей</option>
        </select></div>
      <div class="field" id="leadRateField"><label for="leadRate">Комиссия, %</label>
        <input class="input" id="leadRate" name="leadRate" type="number" inputmode="decimal" min="0" max="100" step="0.01" required></div>
      <div class="field" id="leadAmountField"><label for="leadAmount">Оплачено за заявку, ₽</label>
        <input class="input" id="leadAmount" name="leadAmount" type="number" inputmode="decimal" min="0" step="0.01" placeholder="Можно указать позже"></div>
    </fieldset>`, (dialog) => {
    const form = $('form', dialog);
    const editor = $('#leadTerms', dialog);
    const { leadName, leadMode, leadRate, leadAmount } = form.elements;
    const submit = $('button[type=submit]', form);
    const setMode = () => {
      const percent = leadMode.value === 'percent';
      $('#leadRateField', dialog).hidden = leadRate.disabled = !percent;
      $('#leadAmountField', dialog).hidden = leadAmount.disabled = percent;
    };
    const show = (entry) => {
      editor.hidden = editor.disabled = submit.disabled = false;
      leadName.value = entry?.name || '';
      leadMode.value = entry?.mode === 'percent' ? 'percent' : 'manual';
      leadRate.value = entry?.rate ?? '';
      const same = entry && current?.name && leadNameKey(entry.name) === leadNameKey(current.name);
      leadAmount.value = same && current.mode === 'manual' ? current.amount || '' : '';
      setMode();
    };
    submit.disabled = true;
    if (current?.name) show(current);
    leadMode.onchange = setMode;
    $$('[data-channel]',dialog).forEach(b=>b.onclick=()=>{
      form.elements.channel.value=b.dataset.channel;
      editor.hidden=editor.disabled=true;
      form.requestSubmit();
    });
    $('#newPartner', dialog).onclick = () => { show(null); leadName.focus(); };
    $$('[data-partner]', dialog).forEach((button) => button.onclick = () => {
      const entry = partners[Number(button.dataset.partner)];
      const same = current?.name && leadNameKey(entry.name) === leadNameKey(current.name);
      if (same) { show(current); form.requestSubmit(); return; }
      show(entry);
      if (entry.mode === 'percent') form.requestSubmit();
      else leadAmount.focus();
    });
  });
  if (!res) return undefined;
  if (!res.leadName) return {channel:res.channel};
  const name = res.leadName.replace(/\s+/g, ' ');
  if (res.leadMode === 'percent') return { name, mode: 'percent', rate: Number(res.leadRate) };
  const same = current?.mode === 'manual' && leadNameKey(current.name) === leadNameKey(name);
  return leadWithAmount({ name, mode: 'manual', paidAt: same ? current.paidAt : null }, Number(res.leadAmount) || 0);
}

async function renderOrderForm(id, warrantyFromId, mode) {
  const hash=location.hash, repeat=mode==='repeat';
  const o = id ? await dbGet('orders', id) : null;
  if (hash!==location.hash) return;
  if (id && !o) return go('#/orders', true);
  const src = !o && warrantyFromId ? await dbGet('orders', warrantyFromId) : null;
  if (hash!==location.hash) return;
  if (warrantyFromId && !src) return go('#/orders',true);
  setTitle(o ? 'Заявка №' + o.num : src ? (repeat ? 'Повторный ремонт' : 'По гарантии') : 'Новая заявка', true);
  const keepsDraft=!o;
  const epoch=warrantyFromId ? await getMeta('draftEpoch') : '';
  if (location.hash!==hash) return;
  const draftKey=warrantyFromId ? ORDER_DRAFT_KEY+'-'+(mode||'war')+'-'+warrantyFromId+(epoch||'') : ORDER_DRAFT_KEY;

  const v = o || readOrderDraft(draftKey,null) || (src ? { phone: src.phone, name: src.name, address: src.address, apt: src.apt, entrance: src.entrance, floor: src.floor,
    device: src.device, model: src.model, isWarranty: !repeat, isRepeat: repeat, warrantyOf:repeat ? null : src.id } : {});
  let leadSource = v.leadSource || null;
  let leadChanged = false;
  let kind = kindOf(v);
  // В черновике null означает автовыбор. Явный выбор, включая «без уточнения», сохраняем.
  let channel = v.channel || (o ? 'unknown' : null);
  const ownChannel = () => channel ?? (kind === 'new' ? 'direct' : 'unknown');
  let warrantyOf = v.warrantyOf || null;
  const addressFields = `
      <div class="addr-row">
        <div class="field"><label for="orderAddress">Улица, дом</label><input class="input" id="orderAddress" name="address" value="${esc(v.address)}" placeholder="Начните вводить улицу"></div>
        <div class="field"><label for="orderApt">Кв.</label><input class="input" id="orderApt" name="apt" value="${esc(v.apt)}" inputmode="numeric" aria-label="Квартира"></div>
      </div>
      <div id="pastVisit" class="past-visit" role="status"></div>`;
  const nameField = `
      <div class="field"><label for="orderName">Имя</label><input class="input" id="orderName" name="name" value="${esc(v.name)}" autocapitalize="words"></div>`;
  const problemField = `
      <div class="field"><label for="orderProblem">${o ? 'Проблема' : 'Что сломалось'}</label><textarea class="input" id="orderProblem" name="problem">${esc(v.problem)}</textarea></div>`;
  const visitField = visitPicker(v);
  const phoneField = `
      <div class="field"><label for="orderPhone">Телефон</label>
        <div class="phone-row"><input class="input" id="orderPhone" name="phone" type="tel" inputmode="tel" value="${esc(v.phone)}">
          <button type="button" class="btn sec" id="pastePh">Вставить номер</button></div>
        <div id="client"></div></div>`;
  const deviceFields = `
      <div class="field"><label>Техника</label>
        <div class="chips" id="dev">${DEVICES.map((d) => `<button type="button" class="chip ${v.device === d ? 'on' : ''}" data-v="${d}">${d}</button>`).join('')}</div>
      </div>
      <div class="field"><label>Марка / модель</label><input class="input" name="model" value="${esc(v.model)}"></div>`;
  const addressDetails = `
      <div id="entHint"></div>
      <button type="button" class="link small" id="moreAddr" ${v.entrance || v.floor ? 'hidden' : ''}>+ подъезд, этаж</button>
      <div class="addr-row two" id="addrMore" ${v.entrance || v.floor ? '' : 'hidden'}>
        <div class="field"><label>Подъезд</label><input class="input" name="entrance" value="${esc(v.entrance)}" inputmode="numeric"></div>
        <div class="field"><label>Этаж</label><input class="input" name="floor" value="${esc(v.floor)}" inputmode="numeric"></div>
      </div>`;
  view.innerHTML = `
    <form id="f" autocomplete="off">
      <div class="client-hint warn" id="wbanner" ${v.isWarranty ? '' : 'hidden'}>${src ? `Заявка по гарантии к №${src.num}${src.warrantyDays ? ' (гарантия ' + warrantyText(src) + ')' : ''}` : (v.isWarranty ? 'Заявка по гарантии' : '')}</div>
      ${!o && !src ? '<div class="field"><button type="button" class="btn sec" id="pasteOrder">📋 Вставить сообщение</button></div>' : ''}
      ${o ? phoneField + addressFields + addressDetails + nameField + deviceFields + problemField + visitField
        : addressFields + addressDetails + nameField + problemField + phoneField + visitField + deviceFields}
      <div class="field"><label>Заметки</label><textarea class="input" name="notes">${esc(v.notes)}</textarea></div>
      <div class="field"><label>Тип заявки <span class="muted" id="kindNote"></span></label>
        <div class="chips" id="kind">${KINDS.map(([k, t]) => `<button type="button" class="chip ${kindOf(v) === k ? 'on' : ''}" data-v="${k}">${t}</button>`).join('')}</div></div>
      <button type="button" class="lead-line" id="orderLead" aria-haspopup="dialog">
        <span>Источник заявки</span><b>${esc(leadLabel(leadSource,ownChannel()))}</b><span aria-hidden="true">›</span>
      </button>
      <button class="btn" type="submit">${o ? 'Сохранить' : 'Создать заявку'}</button>
      ${keepsDraft ? '<button type="button" class="link small" id="discardDraft" hidden>Очистить черновик</button>' : ''}
    </form>`;
  const form = $('#f');
  let saving = false;
  const leadButton = $('#orderLead', form);
  const showLead = () => { $('b', leadButton).textContent = leadLabel(leadSource,ownChannel()); };
  leadButton.onclick = async () => {
    leadButton.disabled = true;
    try {
      const selected = await pickLeadSource(leadSource);
      if (!form.isConnected || saving || selected === undefined) return;
      channel=selected.channel || 'unknown';
      leadSource=selected.channel ? null : selected;
      leadChanged = true;
      showLead();
      saveDraft();
    } finally { leadButton.disabled = false; }
  };
  // «Создать» / «Сохранить» — ещё и в шапке: она всегда видна, листать вниз во время разговора не нужно
  const ts = $('#topSave');
  // дата и время остаются; на время формы прячем значок Диска — иначе кнопка не помещается
  ts.textContent = o ? 'Сохранить' : 'Создать'; ts.hidden = false; ts.disabled = false; $('.top-r').hidden = true;
  ts.onclick = () => form.requestSubmit();
  let device = v.device || '';
  const setDevice = (value) => {
    device = value;
    $$('#dev .chip').forEach((x) => x.classList.toggle('on', x.dataset.v === device));
  };
  $$('#dev .chip').forEach((c) => c.onclick = () => { setDevice(device === c.dataset.v ? '' : c.dataset.v); saveDraft(); });
  $('#moreAddr').onclick = () => { $('#addrMore').hidden = false; $('#moreAddr').hidden = true; $('[name=entrance]').focus(); };

  const { address: addressIn, apt: aptIn, entrance: entranceIn, floor: floorIn } = form.elements;
  const pastVisit = $('#pastVisit', form);
  const entranceHintBox = $('#entHint', form);
  const sameHouse = (a, b) => {
    const key = orderAddressKey(a);
    return a.trim() === b.trim() || (!!key && key === orderAddressKey(b));
  };
  const aptKey = (value) => orderApartmentKey(value) || String(value || '').trim().toLowerCase();
  let hintedFor = keepsDraft ? v.hintedFor || null : null;
  let addrTimer, addrSeq = 0;
  const showAddressHints = () => {
    const seq = ++addrSeq;
    clearTimeout(addrTimer);
    entranceHintBox.innerHTML = '';
    const address = addressIn.value.trim();
    const apt = aptIn.value.trim();
    const apartment = orderApartmentKey(apt);
    const house = apartment && orderAddressKey(address);
    if (!house) return;
    const isCurrent = () => form.isConnected && !saving && seq === addrSeq &&
      addressIn.value.trim() === address && aptIn.value.trim() === apt;
    addrTimer = setTimeout(async () => {
      if (!isCurrent()) return;
      let suggestion;
      try {
        const history = await dbAll('orders');
        if (!isCurrent()) return;
        const houseOrders = history.filter((x) => x.id !== v.id && orderAddressKey(x.address) === house);
        const visited = houseOrders.some((x) => (x.status === 'closed' || x.status === 'refused') && orderApartmentKey(x.apt) === apartment);
        pastVisit.textContent = visited ? 'Вы уже здесь были' : '';
        if (entranceIn.value.trim() && floorIn.value.trim()) return;
        suggestion = await guessEntrance(address, apartment, houseOrders);
      } catch (err) { return; }
      if (!suggestion || !isCurrent()) return;
      const entrance = String(suggestion.entrance || '');
      const floor = String(suggestion.floor || '');
      const valuesToFill = () => {
        const enteredEntrance = entranceIn.value.trim();
        const enteredFloor = floorIn.value.trim();
        if ((entrance && enteredEntrance && enteredEntrance !== entrance) ||
            (floor && enteredFloor && enteredFloor !== floor)) return [];
        return [[entranceIn, entrance], [floorIn, floor]].filter(([input, value]) => value && !input.value.trim());
      };
      const fills = valuesToFill();
      if (!fills.length) return;
      const label = fills.map(([input, value]) => (input === entranceIn ? 'подъезд ' : 'этаж ') + esc(value)).join(', ');
      entranceHintBox.innerHTML = `<div class="ent-hint"><span>${suggestion.estimated ? '≈ ' : ''}${label}
        <small>${esc(suggestion.src)}</small></span><button type="button" class="btn sec mini" data-a="entFill">Подставить</button></div>`;
      $('[data-a=entFill]', entranceHintBox).onclick = () => {
        if (!isCurrent()) return;
        const now = valuesToFill();
        if (!now.length) return;
        hintedFor = { ...(hintedFor || {}), address, apt };
        for (const [input, value] of now) {
          input.value = value;
          hintedFor[input.name] = value;
        }
        setAddrMore();
        entranceHintBox.innerHTML = '';
        saveDraft();
      };
    }, 250);
  };
  const onPlaceInput = () => {
    if (hintedFor && (!sameHouse(addressIn.value, hintedFor.address) || aptKey(aptIn.value) !== aptKey(hintedFor.apt))) {
      for (const input of [entranceIn, floorIn]) {
        if (input.value === hintedFor[input.name]) input.value = '';
      }
      hintedFor = null;
    }
    pastVisit.textContent = '';
    showAddressHints();
  };
  for (const input of [addressIn, aptIn]) input.addEventListener('input', onPlaceInput);
  for (const input of [entranceIn, floorIn]) input.addEventListener('input', () => {
    if (hintedFor) delete hintedFor[input.name];
    showAddressHints();
  });
  showAddressHints();

  // Тип заявки. У новой: клиент уже был — «Повторная» ставится сама (можно переключить)
  let kindAuto = v.kindAuto || '';
  let kindTouched = !!o || !!src || !!v.kindTouched;
  const setKind = (k, auto) => {
    kind = k; kindAuto = auto || ''; if (!auto) kindTouched = true;
    showLead();
    $$('#kind .chip').forEach((x) => x.classList.toggle('on', x.dataset.v === k));
    $('#kindNote').textContent = kindAuto && k === 'repeat' ? '— клиент уже был, отмечено само' : '';
    if (k !== 'warranty') { warrantyOf = null; $('#wbanner').hidden = true; }
    else if (!warrantyOf) { $('#wbanner').textContent = 'Заявка по гарантии'; $('#wbanner').hidden = false; }
    saveDraft();
  };
  $$('#kind .chip').forEach((c) => c.onclick = () => setKind(c.dataset.v));
  if (kindAuto && kind === 'repeat') $('#kindNote').textContent = '— клиент уже был, отмечено само';
  const autoRepeat = (why) => { if (!kindTouched && kind === 'new') setKind('repeat', why); };
  attachAddressSuggest(addressIn);

  // Пересечения по времени
  const visitIn = $('[name=visitAt]');
  const formValues = () => Object.fromEntries([...new FormData(form)].map(([k, val]) => [k, String(val).trim()]));
  const initialFields = formValues();
  const initialDevice = device;
  const initialKind = kind;
  const initialWarrantyOf = warrantyOf;
  const discard = $('#discardDraft');
  const writeDraft = (draft) => {
    try {
      if (draft) localStorage.setItem(draftKey, JSON.stringify(draft));
      else localStorage.removeItem(draftKey);
    } catch (e) { /* форма работает и при заблокированном хранилище */ }
  };
  function saveDraft() {
    if (!keepsDraft || !form.isConnected) return;
    const data = formValues();
    const hasDraft = Object.values(data).some(Boolean) || !!device || kind !== 'new' || !!leadSource || channel !== null;
    discard.hidden = !hasDraft;
    writeDraft(hasDraft ? { ...data, ...visitFields(data.visitAt),
      device, kindAuto, kindTouched, isRepeat: kind === 'repeat', isWarranty: kind === 'warranty', warrantyOf, hintedFor, leadSource, channel } : null);
  }
  if (discard) {
    discard.onclick = () => {
      if (saving || !confirm('Очистить черновик новой заявки?')) return;
      writeDraft(null);
      if (src) history.back(); else renderOrderForm();
    };
    form.addEventListener('input', saveDraft);
    form.addEventListener('change', saveDraft);
    saveDraft();
  }
  const showConflicts = async () => {
    const value = visitIn.value;
    const list = await visitConflicts(value, v.id);
    if (!form.isConnected || value !== visitIn.value) return;
    const day = new Date(value.split('T')[0] + 'T12:00');
    $('#conflicts', form).innerHTML = list.length ? `<div class="client-hint ${list.some((x) => x.near) ? 'bad' : ''}">
      <b>На ${esc(day.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }))} уже есть:</b>
      ${list.map((x) => `<div>${x.near ? '⚠ ' : ''}${x.time ? hhmm(x.time) : 'Без времени'} — ${esc(shortAddress(x.o) || x.o.name || '№' + x.o.num)}${x.o.device ? ' · ' + esc(x.o.device.toLowerCase()) : ''}${x.near ? ' <b>— близко по времени</b>' : ''}</div>`).join('')}
    </div>` : '';
  };
  const setVisitValue = bindVisitPicker($('#visitPicker', form), showConflicts);
  if (visitIn.value) showConflicts();

  // Клиент уже был / проблемный / на гарантии
  const phoneIn = $('[name=phone]'); const hint = $('#client');
  const showClient = async () => {
    const phone = phoneIn.value;
    const c = await findClientByPhone(phone, v.id);
    if (saving || !form.isConnected || phone !== phoneIn.value) return;
    if (c && c.visited) autoRepeat('phone');
    else if (kindAuto === 'phone') setKind('new', 'none');   // номер исправили — уже не тот клиент
    if (!c) { hint.innerHTML = ''; return; }
    const l = c.last;
    const w = c.warranty;
    hint.innerHTML = `
      ${c.problem ? `<div class="client-hint bad"><b>⚠ Проблемный клиент</b>${c.problem.problemClient && c.problem.problemClient !== 'да' ? ': ' + esc(c.problem.problemClient) : ''}
        <span class="muted">(№${c.problem.num})</span></div>` : ''}
      ${w ? `<div class="client-hint warn"><b>На гарантии до ${esc(new Date(w.closedAt + w.warrantyDays * 864e5).toLocaleDateString('ru-RU'))}</b>
        — №${w.num}${w.workDone ? ': ' + esc(w.workDone) : ''}
        ${!warrantyOf ? '<br><button type="button" class="link" data-a="asw">Оформить как заявку по гарантии</button>' : ''}</div>` : ''}
      <div class="client-hint"><b>Этот клиент уже обращался</b>${c.count > 1 ? ' (заявок: ' + c.count + ')' : ''}:
        ${esc(l.name || 'без имени')}${l.address ? ', ' + esc(shortAddress(l)) : ''}
        <span class="muted">· №${l.num}, ${esc(fmtDate(l.createdAt, false))}${l.device ? ', ' + esc(l.device.toLowerCase()) : ''}</span>
        <br><button type="button" class="link" data-a="fill">Подставить имя и адрес</button></div>`;
    $('[data-a=fill]', hint).onclick = () => {
      if (l.name) form.elements.name.value = l.name;
      if (l.address) {
        for (const k of ['address', 'apt', 'entrance', 'floor']) form.elements.namedItem(k).value = l[k] || '';
        hintedFor = null;
        onPlaceInput();
        setAddrMore();
      }
      if (!device && l.device) $$('#dev .chip').find((x) => x.dataset.v === l.device)?.click();
      saveDraft();
    };
    // Гарантия — адрес, имя и техника из того самого ремонта, а не из последней заявки этого номера
    const asw = $('[data-a=asw]', hint); if (asw) asw.onclick = () => {
      warrantyOf = w.id; setKind('warranty');
      $('#wbanner').textContent = 'Заявка по гарантии к №' + w.num; $('#wbanner').hidden = false;
      for (const k of ['name', 'address', 'apt', 'entrance', 'floor', 'model']) $('[name=' + k + ']').value = w[k] || '';
      hintedFor = null;
      onPlaceInput();
      setAddrMore();
      if (w.device && device !== w.device) $$('#dev .chip').find((x) => x.dataset.v === w.device)?.click();
      asw.remove();
      saveDraft();
    };
  };
  phoneIn.addEventListener('input', showClient);
  if (src || (keepsDraft && phoneIn.value)) showClient();

  const setAddrMore = () => { if ($('[name=entrance]').value || $('[name=floor]').value) { $('#addrMore').hidden = false; $('#moreAddr').hidden = true; } };
  // Вставили или дописали — приводим к виду +7 (965) 932-45-76
  const tidyPhone = () => { const f = fmtPhone(phoneIn.value); if (f !== phoneIn.value) { phoneIn.value = f; saveDraft(); showClient(); } };
  phoneIn.addEventListener('paste', () => setTimeout(tidyPhone, 0));
  phoneIn.addEventListener('change', tidyPhone);
  $('#pastePh').onclick = async () => {
    let t = '';
    try { t = await navigator.clipboard.readText(); } catch (e) { toast('Телефон не дал прочитать буфер — вставьте долгим нажатием', 4000); return; }
    if (!form.isConnected) return;
    const m = String(t).match(PHONE_RE);
    if (!m && (!/^[+()\d\s-]+$/.test(t) || digits(t).length < 5 || digits(t).length > 11)) { toast('В буфере нет номера'); return; }
    phoneIn.value = fmtPhone(m ? m[0] : t.trim());
    saveDraft();
    showClient();
  };

  const pasteLabels = { address: 'Улица, дом', apt: 'Квартира', problem: 'Что сломалось', visitAt: 'Дата выезда',
    phone: 'Телефон', name: 'Имя', device: 'Техника', model: 'Марка / модель', entrance: 'Подъезд', floor: 'Этаж' };
  const po = $('#pasteOrder'); if (po) po.onclick = async () => {
    po.disabled = true;
    try {
      let t = '';
      try { t = await navigator.clipboard.readText(); } catch (e) { /* попросим вставить вручную */ }
      if (!form.isConnected || saving) return;
      let parsed = parseOrderText(t);
      if (t.trim().length < 8 || Object.values(parsed).filter(Boolean).length < 2) {
        const res = await formDialog('Заявка из сообщения', `<p class="note" style="margin-top:0">Вставьте текст сообщения: долгое нажатие → «Вставить».</p>
          <textarea class="input" name="t" rows="7" aria-label="Текст сообщения">${esc(t)}</textarea>`, (d) => $('[name=t]', d).focus());
        if (!res?.t || !form.isConnected) return;
        parsed = parseOrderText(res.t);
      }
      if (parsed.visitDate && !parsed.visitAt) parsed.visitAt=parsed.visitDate;
      const entries = Object.keys(pasteLabels).filter((k) => parsed[k]).map((k) =>
        [k, k === 'visitAt' ? (parsed.visitDate || toDTInput(parsed[k])) : k === 'phone' ? fmtPhone(parsed[k]) : parsed[k]]);
      if (!entries.length && !parsed.whenNote) { toast('Не получилось разобрать — заполните вручную', 4000); return; }
      const current = { ...formValues(), device, phone: fmtPhone(phoneIn.value) };
      const changedHouse = parsed.address && current.address && !sameHouse(parsed.address, current.address);
      const changedApt = parsed.apt && current.apt && aptKey(parsed.apt) !== aptKey(current.apt);
      const locationFields = changedHouse ? ['apt', 'entrance', 'floor'] : changedApt ? ['entrance', 'floor'] : [];
      for (const k of locationFields) {
        if (current[k] && !parsed[k]) entries.push([k, '']);
      }
      const conflicts = entries.filter(([k, value]) => current[k] && current[k] !== value);
      if (conflicts.length) {
        const display = (k, value) => esc(k === 'visitAt' && value ? visitLabel(visitFields(value)) : value || 'пусто');
        const ok = await formDialog('Заменить заполненные поля?', `<ul class="paste-conflicts">${conflicts.map(([k, value]) =>
          `<li><b>${pasteLabels[k]}</b><div>Было: ${display(k, current[k])}</div><div>Станет: ${display(k, value)}</div></li>`).join('')}</ul>`, null, 'Заменить');
        if (!ok) return;
      }
      if (!form.isConnected || saving) return;
      for (const [k, value] of entries) {
        if (k === 'device') setDevice(value);
        else if (k === 'visitAt') setVisitValue(value);
        else form.elements.namedItem(k).value = value;
        if (hintedFor && (k === 'entrance' || k === 'floor')) delete hintedFor[k];
      }
      const notes = form.elements.notes;
      if (parsed.whenNote && !notes.value.split('\n').includes(parsed.whenNote)) {
        notes.value = [notes.value.trim(), parsed.whenNote].filter(Boolean).join('\n');
      }
      if (parsed.address || parsed.apt) onPlaceInput();
      else if (parsed.entrance || parsed.floor) showAddressHints();
      setAddrMore();
      saveDraft();
      if (parsed.phone) showClient();
      if (parsed.visitAt) showConflicts();
      toast('Заполнено из сообщения — проверьте поля', 4000);
    } finally {
      po.disabled = false;
    }
  };

  // Пока заявка записывается, обе кнопки («Создать» в шапке и внизу) не работают — второе нажатие не создаст вторую заявку
  const lockSave = (on) => {
    saving = on;
    if (form.isConnected) ts.disabled = on;
    $('[type=submit]', form).disabled = on;
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (saving) return;
    const data = formValues();
    if (!Object.values(data).some(Boolean) && !device) { toast('Заполните хотя бы одно поле'); return; }
    lockSave(true);
    try { await saveForm(data); } catch (err) { toast('Не сохранилось: ' + err.message, 5000); lockSave(false); }
  };
  async function saveForm(data) {
    if (!kindTouched && !src) {
      const known=await findClientByPhone(data.phone);
      if (known?.visited) kind='repeat';
      else if (kindAuto==='phone') kind='new';
    }
    const now = Date.now();
    const fields = o ? Object.fromEntries(Object.entries(data).filter(([k, val]) => val !== initialFields[k])) : data;
    if ('visitAt' in fields) Object.assign(fields, visitFields(fields.visitAt));
    if ('phone' in fields) fields.phone = fmtPhone(fields.phone);
    if (!o || device !== initialDevice) fields.device = device;
    const apply = (rec) => {
      if ('model' in fields && rec.model !== fields.model) delete rec.modelAuto;
      if ('device' in fields && rec.device !== fields.device) delete rec.deviceAuto;
      Object.assign(rec,fields,{updatedAt:now,kindSet:true});
      if (repeat && src) rec.repeatOf=src.id;
      if (!o || leadChanged) { rec.leadSource=leadSource; rec.channel=leadSource ? null : ownChannel(); }
      if (!o || kind !== initialKind || warrantyOf !== initialWarrantyOf) {
        if (kind === 'warranty') rec.isWarranty = true; else delete rec.isWarranty;
        if (kind === 'warranty' && warrantyOf) rec.warrantyOf = warrantyOf; else delete rec.warrantyOf;
        if (kind === 'repeat') rec.isRepeat = true; else delete rec.isRepeat;
      }
      return rec;
    };
    const serializedDraft = keepsDraft ? JSON.stringify(readOrderDraft(draftKey)) : null;
    const rec = o ? await dbUpdateOrder(o.id, apply)
      : await dbCreateOrder(apply({ id: uid(), createdAt: now, status: 'open', costs: [], income: 0 }));
    if (!rec) throw new Error('Заявка больше не существует');
    if (keepsDraft && JSON.stringify(readOrderDraft(draftKey)) === serializedDraft) writeDraft(null);
    toast(o ? 'Сохранено' : 'Заявка №' + rec.num + ' создана');
    changed();
    if (form.isConnected) go('#/order/' + rec.id, true);
  }
}

// Небольшое окно с полями (для «Забрал на СД» и отметки клиента)
function formDialog(title, html, onOpen, submitLabel = 'Готово') {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'pw';
    d.setAttribute('aria-label', title);
    d.innerHTML = `<form><h3>${esc(title)}</h3>${html}
      <div class="btns"><button type="button" class="btn sec" data-a="no">Отмена</button><button type="submit" class="btn">${esc(submitLabel)}</button></div></form>`;
    document.body.appendChild(d);
    const f = $('form', d);
    const done = (val) => { d.close(); d.remove(); resolve(val); };
    $('[data-a=no]', d).onclick = () => done(null);
    d.addEventListener('cancel', (e) => { e.preventDefault(); done(null); });
    f.onsubmit = (e) => { e.preventDefault(); if (!validAmounts($$('input[data-money]',f))) return; done(Object.fromEntries([...new FormData(f).entries()].map(([k, x]) => [k, String(x).trim()]))); };
    d.showModal();
    onOpen && onOpen(d);
  });
}

async function sdDialog(o) {
  const cur = o.sd || {};
  return formDialog('Забрал на СД', `
    <div class="chips" style="margin-bottom:8px">${SD_WHAT.map((w) => `<button type="button" class="chip" data-w="${w}">${w}</button>`).join('')}</div>
    <div class="field"><label>Что забрал</label><input class="input" name="what" value="${esc(cur.what || '')}" placeholder="Например: модуль"></div>
    <div class="field"><label>Аванс, ₽ <span class="muted">— если взяли</span></label><input class="input" name="advance" data-money inputmode="decimal" value="${cur.advance ? esc(cur.advance) : ''}" placeholder="0"></div>
    <div class="field"><label>Ожидаемая деталь</label><input class="input" name="part" placeholder="Например, шлейф" value="${esc(cur.part)}"></div>
    <div class="field"><label>Когда связаться с клиентом</label><input type="date" class="input" name="followUp" value="${esc(cur.followUp)}"></div>`,
  (d) => $$('[data-w]', d).forEach((b) => b.onclick = () => { $('[name=what]', d).value = b.dataset.w; $('[name=advance]', d).focus(); }));
}

async function renderOrder(id) {
  const hash=location.hash;
  const o = await dbGet('orders', id);
  if (location.hash!==hash) return;
  if (!o) return go('#/orders', true);
  setTitle('Заявка №' + o.num, true);
  const tel = digits(o.phone);
  const net = orderNet(o);
  const fee = leadCost(o);
  const parent = o.warrantyOf ? await dbGet('orders', o.warrantyOf) : null;
  const historyList=await clientHistory(o.phone,o.id);
  if (location.hash!==hash) return;
  let report='';
  const sdLineHtml = o.sd ? `<p class="small muted" style="margin:8px 0 0">🔧 был на СД с ${esc(dayShort(o.sd.at))}${o.sd.what ? ' · ' + esc(o.sd.what) : ''}${o.sd.advance ? ' · аванс ' + money(o.sd.advance) : ''}</p>` : '';
  const warEnd = o.warrantyDays ? o.closedAt + o.warrantyDays * 864e5 : 0;
  const warActive = warEnd >= Date.now();
  if (o.status === 'closed') {
    report = `<div class="card">
      <div class="row card-head"><h2 class="grow">Отчёт · ${esc(fmtDate(o.closedAt, false))}</h2><a class="link small" href="#/close/${o.id}">Изменить</a></div>
      <div class="stat">
        <span>Оплата клиента</span><b>${money(o.income)}</b>
        ${(o.costs || []).length ? `<span>Расходы на ремонт</span><span>− ${money(orderCosts(o))}</span>
        <div class="stat-note">${(o.costs || []).map((c) => esc(c.name || 'расход') + ((o.costs || []).length > 1 ? ' — ' + money(c.amount) : '')).join('<br>')}</div>` : ''}
        ${fee ? `<span>Партнёру · ${esc(o.leadSource.name)}</span><span>− ${money(fee)}</span>` : ''}
        <div class="sep"></div>
        <span class="em">Чистыми</span><span class="em ${net >= 0 ? 'pos' : 'neg'}">${money(net)}</span>
      </div>
      ${o.workDone ? `<p class="small" style="margin:10px 0 0"><span class="muted">Что сделано:</span> ${esc(o.workDone)}</p>` : ''}
      ${o.diagOnly && !/диагност/i.test(o.workDone || '') ? '<p class="small" style="margin:6px 0 0"><span class="tag-w">только диагностика</span></p>' : ''}
      ${o.warrantyDays ? `<p class="small" style="margin:6px 0 0"><span class="muted">Гарантия:</span> ${warrantyText(o)} — до ${esc(new Date(warEnd).toLocaleDateString('ru-RU'))}${warActive ? ` · <a class="link" href="#/new/${o.id}">Оформить по гарантии</a>` : ' <span class="muted">(кончилась)</span>'}</p>` : ''}
      ${sdLineHtml}
    </div>`;
  } else if (o.status === 'refused') {
    report = `<div class="card"><h2>Отказ · ${esc(fmtDate(o.closedAt, false))}</h2><p class="small" style="margin:0">Приехал, денег не взял${o.sd?.advance ? ', аванс вернул' : ''}.</p>${sdLineHtml}</div>`;
  } else if (o.status === 'cancelled') {
    report = `<div class="card"><h2>Отмена · ${esc(fmtDate(o.closedAt, false))}</h2><p class="small" style="margin:0">Не приезжал — клиент отменил.</p></div>`;
  }
  const sdCard = o.sd && o.status === 'sd'
    ? `<div class="card sd-card"><b>🔧 На СД</b> с ${esc(dayShort(o.sd.at))}
       ${o.sd.what ? '· ' + esc(o.sd.what) : ''}${o.sd.advance ? ' · аванс ' + money(o.sd.advance) : ''}</div>` : '';
  // Главное (позвонить, маршрут, закрыть) — панелью внизу, под большим пальцем; «Забрал на СД» — под карточкой; редкие — в «Ещё»
  let main = '', more = '', closeText = '';
  if (o.status === 'open') {
    closeText = 'Закрыть заявку';
    main = `<div class="main-act"><button class="btn sec" data-a="sd">🔧 Забрал на СД</button></div>`;
    more = `<button class="btn danger" data-a="refuse">Отказ — приехал, денег не взял</button><button class="btn danger" data-a="cancel">Отмена — клиент отменил</button>`;
  } else if (o.status === 'sd') {
    closeText = 'Отремонтировал — закрыть';
    more = `<button class="btn sec" data-a="sd">Изменить: что забрал, аванс</button><button class="btn danger" data-a="refuse">Отказ — вернул без ремонта</button>`;
  } else if (o.status === 'closed') {
    more = `${warActive ? '' : `<a class="btn sec" href="#/new/${o.id}">Заявка по гарантии</a>`}<button class="btn danger" data-a="reopen">Вернуть в работу</button>`;
  } else {
    more = `<button class="btn sec" data-a="reopen">Вернуть в работу</button>`;
  }
  const big = isActive(o.status);   // в работе и на СД — большие «Позвонить» и «Маршрут»; у остальных — значки
  const icons = !big && (tel || o.address) ? `<div class="ord-icons">
      ${tel ? `<a class="ico" href="${esc(telHref(o.phone))}" aria-label="Позвонить">${ICON_CALL}</a>` : ''}
      ${o.address ? `<a class="ico" href="${esc(routeHref(o))}" aria-label="Маршрут">${ICON_ROUTE}</a>` : ''}</div>` : '';
  // Копировать подпись для контакта («ХОЛ Мубарякова 22/1-3 Иван 18.11.26»): значок 📋 у адреса (нет адреса — у телефона) и касание по адресу
  const copyBtn = ' <button type="button" class="copy-ico" data-a="copyc" aria-label="Копировать для контакта" title="Копировать для контакта">📋</button>';
  const doneWord = { closed: 'Закрыта', refused: 'Отказ', cancelled: 'Отмена' }[o.status];
  const meta = ['Создана ' + fmtDate(o.createdAt), doneWord && o.closedAt ? doneWord + ' ' + fmtDate(o.closedAt) : ''].filter(Boolean).join(' · ');
  const actBar = big ? `<div class="act-bar">
      ${tel ? `<a class="ico" href="${esc(telHref(o.phone))}" aria-label="Позвонить">${ICON_CALL}</a>` : ''}
      ${o.address ? `<a class="ico" href="${esc(routeHref(o))}" aria-label="Маршрут">${ICON_ROUTE}</a>` : ''}
      <a class="btn" href="#/close/${o.id}">${closeText}</a></div>` : '';
  view.innerHTML = `
    ${o.problemClient ? `<div class="client-hint bad" style="margin-bottom:12px"><b>⚠ Проблемный клиент</b>${o.problemClient !== 'да' ? ': ' + esc(o.problemClient) : ''}</div>` : ''}
    <div class="card">
      <div class="ord-head"><div class="ord-title">${o.device ? `<b>${esc(o.device)}</b>${o.deviceAuto ? ' <span class="muted small" title="Вид техники вписан автоматически по фото шильдика">· авто</span>' : ''}` : '<span class="muted">Техника не указана</span> · <button type="button" class="link" data-a="edit2">указать</button>'}${o.isWarranty ? ' <span class="tag-w">по гарантии</span>' : o.isRepeat ? ' <span class="tag-r">повторный клиент</span>' : ''}
          ${o.model ? `<div class="ord-model">${esc(o.model)}${o.modelAuto ? ' <span class="muted small" title="Модель вписана автоматически по фото шильдика">· авто</span>' : ''}</div>` : ''}</div>
        <span class="badge ${o.status}">${STATUS[o.status]}</span>${icons}</div>
      <dl class="kv">
        ${o.name ? `<dt>Имя</dt><dd>${esc(o.name)}${!o.address && !o.phone ? copyBtn : ''}</dd>` : ''}
        ${o.phone ? `<dt>Телефон</dt><dd>${esc(o.phone)}${!o.address ? copyBtn : ''}</dd>` : ''}
        ${o.address ? `<dt>Адрес</dt><dd><span class="copy-tap" data-a="copyc">${esc(fullAddress(o))}</span>${copyBtn}</dd>` : ''}
        ${o.problem ? `<dt>Проблема</dt><dd>${esc(o.problem)}</dd>` : ''}
        ${o.leadSource?.name || (o.channel && o.channel!=='unknown') ? `<dt>Источник</dt><dd>${esc(leadLabel(o.leadSource,o.channel))}</dd>` : ''}
        ${visitDate(o) && isActive(o.status) ? `<dt>Дата выезда</dt><dd>${esc(visitLabel(o))}</dd>` : ''}
        ${parent ? `<dt>Гарантия к</dt><dd><a href="#/order/${parent.id}">№${parent.num}</a> от ${esc(fmtDate(parent.closedAt || parent.createdAt, false))}</dd>` : ''}
        ${o.notes ? `<dt>Заметки</dt><dd>${esc(o.notes)}</dd>` : ''}
      </dl>
      <p class="ord-meta">${esc(meta)}</p>
    </div>
    ${orderTools(o,historyList)}
    ${main}
    ${sdCard}
    ${o.status==='sd' ? sdDetails(o) : ''}
    ${report}
    <div class="card"><h2>Фото</h2><div id="photos"></div></div>
    <details class="card fold more-act"><summary><h2>Ещё</h2></summary>
      ${more}
      <a class="btn sec" href="#/new/${o.id}/repeat">Повторный ремонт</a>
      <button class="btn danger" data-a="bad">${o.problemClient ? 'Снять отметку «проблемный клиент»' : '⚠ Отметить: проблемный клиент'}</button>
      <button class="btn danger" data-a="del">Удалить заявку</button>
    </details>
    ${actBar}`;
  // «Изменить» — в шапке справа, как в контактах и мессенджерах
  const te = $('#topSave'); te.textContent = '✎ Изменить'; te.hidden = false; te.disabled = false; $('.top-r').hidden = true;
  te.onclick = () => go('#/edit/' + o.id);
  const box=$('#photos');
  await photoWidget(o,box);
  if (!box.isConnected || location.hash!==hash) return;
  const save = async (patch) => {
    try {
      const saved=await dbUpdateOrder(id,rec=>{
        if (rec.status!==o.status) throw new Error('Статус изменился. Откройте заявку заново');
        return {...rec,...patch,updatedAt:Date.now()};
      });
      if (!saved) throw new Error('Заявка уже удалена');
      changed();
      if (location.hash===hash) await route();
      return true;
    } catch (err) { toast(err.message,5000); return false; }
  };
  bindOrderTools(o,save);

  const e2 = $('[data-a=edit2]'); if (e2) e2.onclick = () => go('#/edit/' + o.id);
  $$('[data-a=copyc]').forEach((cc) => cc.onclick = async () => {
    const t = contactLabel(o);
    if (await copyText(t)) toast('Скопировано: ' + t + ' · Сохраняйте контакт в «Телефон», не в Google', 5000);
    else toast('Не получилось скопировать: ' + t, 5000);
  });
  const sdB = $('[data-a=sd]'); if (sdB) sdB.onclick = async () => {
    const r = await sdDialog(o); if (!r) return;
    if (!await save({ status: 'sd', sd: { at: o.sd?.at || Date.now(), what: r.what, advance: parseMoney(r.advance), part:r.part, followUp:r.followUp } })) return;
    toast('Отмечено: на СД');
  };
  const rf = $('[data-a=refuse]'); if (rf) rf.onclick = async () => {
    if (!confirm('Отказ: приехали, но денег не взяли' + (o.sd?.advance ? ' (аванс ' + money(o.sd.advance) + ' вернули)' : '') + '?')) return;
    await save({ status: 'refused', income: 0, costs: [], closedAt: Date.now() });
  };
  const cn = $('[data-a=cancel]'); if (cn) cn.onclick = async () => {
    if (!confirm('Отмена: не приезжали, клиент отменил?')) return;
    await save({ status: 'cancelled', closedAt: Date.now() });
  };
  const re = $('[data-a=reopen]'); if (re) re.onclick = async () => {
    await save({ status: o.sd ? 'sd' : 'open', closedAt: null });
  };
  $('[data-a=bad]').onclick = async () => {
    if (o.problemClient) { if (confirm('Снять отметку «проблемный клиент»?')) await save({ problemClient: null }); return; }
    const r = await formDialog('Проблемный клиент', `<p class="note" style="margin-top:0">При вводе этого номера в новой заявке появится предупреждение.</p>
      <div class="field"><label>Что случилось</label><input class="input" name="note" placeholder="Например: не заплатил, скандал"></div>`);
    if (r) await save({ problemClient: r.note || 'да' });
  };
  $('[data-a=del]').onclick = async () => {
    if (!confirm('Переместить заявку №'+o.num+' с фотографиями в корзину на 14 дней?')) return;
    try {
      await trashOrder(o.id);
      toast('Заявка в корзине · вернуть можно в настройках'); changed(); go('#/orders', true);
    } catch(err) { toast(err.message,5000); }

  };
}

// ---------- Фото ----------
async function compressImage(file, max, q, rejectUnreadable = false) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close && bmp.close();
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q));
    return blob || file;
  } catch (e) {
    if (rejectUnreadable) throw e;
    return file;
  }
}

// Повернуть снимок на 90/180/270° по часовой
async function rotateImage(blob, deg) {
  const bmp = await createImageBitmap(blob);
  const side = deg % 180 !== 0;
  const c = document.createElement('canvas');
  c.width = side ? bmp.height : bmp.width; c.height = side ? bmp.width : bmp.height;
  const g = c.getContext('2d');
  g.translate(c.width / 2, c.height / 2); g.rotate(deg * Math.PI / 180);
  g.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
  bmp.close && bmp.close();
  const out = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
  if (!out) throw new Error('телефон не смог сохранить картинку');
  return out;
}

function photoTile(p) {
  if (!p.blob) return `<button type="button" class="ph remote" data-remote="${esc(p.id)}">на Диске<br>открыть</button>`;
  const u = URL.createObjectURL(p.thumb || p.blob); photoUrls.push(u);
  return `<button type="button" class="ph" data-id="${esc(p.id)}"><img loading="lazy" decoding="async" src="${u}" alt="">
    ${p.kind === 'contract' ? '<span class="tag">договор</span>' : ''}${p.uploaded ? '' : '<span class="up">↑</span>'}</button>`;
}

function bindPhotoTile(button, o, box) {
  button.onclick = () => openViewer(button.dataset.id, o, box)
    .catch((e) => toast('Не удалось открыть фото: ' + e.message, 4000));
}

function showSavedPhoto(o, photo) {
  const box = $('#photos');
  if (box?.dataset.orderId !== o.id) return;
  const tiles = $('.photos', box);
  if ($(`.ph[data-id="${photo.id}"]`, tiles)) return;
  tiles.insertAdjacentHTML('beforeend', photoTile(photo));
  bindPhotoTile(tiles.lastElementChild, o, box);
  tiles.hidden = false;
  $('[data-photo-empty]', box).hidden = true;
  $('[data-photo-pending]', box).hidden = false;
}

async function photoWidget(o, box) {
  const photos = (await dbByIndex('photos', 'orderId', o.id)).sort((a, b) => a.createdAt - b.createdAt);
  if (!box.isConnected) return;
  photoUrls.forEach(u=>URL.revokeObjectURL(u)); photoUrls=[];
  box.dataset.orderId = o.id;
  box.innerHTML = `
    <div class="photos" ${photos.length ? '' : 'hidden'}>${photos.map(photoTile).join('')}</div>
    <div class="note" data-photo-empty ${photos.length ? 'hidden' : ''}>Фото пока нет</div>
    <div class="add-ph">
      <label>📷 Камера<input type="file" accept="image/*" capture="environment"></label>
      <label>🖼 Галерея<input type="file" accept="image/*" multiple></label></div>
    <label class="link small add-file">Галерея не открывает фото? Выбрать файлом<input type="file" multiple hidden></label>
    <div class="note" style="margin-top:6px" data-photo-pending ${photos.some((p) => !p.uploaded && p.blob) ? '' : 'hidden'}>↑ — ещё не отправлено на Диск</div>`;
  $$('input[type=file]', box).forEach((inp) => inp.onchange = async () => {
    // из «Папок» можно выбрать что угодно — берём только картинки
    const files = [...inp.files].filter((f) => /^image\//.test(f.type) || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name));
    const picked = inp.files.length; inp.value = '';
    if (!files.length) { if (picked) toast('Это не фото'); return; }
    toast('Сохраняю фото…');
    let saved = 0;
    let error = '';
    try {
      for (const f of files) {
        // Крупнее и чётче, чтобы текст договора читался. Расширения файла недостаточно.
        const blob = await compressImage(f, 2000, 0.8, true).catch(() => null);
        if (!blob) continue;
        const id = uid();
        const photo = { id, orderId: o.id, kind: 'extra', blob, thumb:await makeThumb(blob), blobRevision: id, createdAt: Date.now(), uploaded: 0 };
        await dbSavePhoto(photo);
        saved++;
        showSavedPhoto(o, photo);
      }
    } catch (e) { error = e.message; }
    const message = saved ? 'Фото сохранено: ' + saved : 'Не удалось добавить фото';
    toast(message + (error ? ' · ' + error : picked > saved ? ' · пропущено файлов: ' + (picked - saved) : ''), 4000);
    if (saved) changed();
  });
  $$('.ph[data-id]', box).forEach((b) => bindPhotoTile(b, o, box));
  $$('.ph[data-remote]', box).forEach((b) => b.onclick = async () => {
    b.disabled = true; b.textContent = 'Загружаю…';
    try { await fetchPhoto(b.dataset.remote, askCopyPassword); await photoWidget(o, box); } catch (e) { toast(e.message); b.disabled = false; b.innerHTML = 'на Диске<br>открыть'; }
  });
  restorePhotoViewer(box);
  fillThumbs(photos,box).catch(()=>{});
}

// Просмотр фото занимает отдельный шаг истории. «Вперёд» восстанавливает тот же снимок.
let activePhotoViewer = null;
let openingPhotoViewer = false;
let closingPhotoViewer = Promise.resolve();

function restorePhotoViewer(box = $('#photos')) {
  const entry = history.state?.viewer;
  if (entry?.orderId && box?.dataset.orderId === entry.orderId && location.hash === (entry.page || '#/order/' + entry.orderId)) {
    openViewer(entry.photoId, { id: entry.orderId }, box, true).catch((e) => toast('Не удалось открыть фото: ' + e.message, 4000));
  }
}
window.addEventListener('popstate', () => {
  if (activePhotoViewer) activePhotoViewer.finish();
  restorePhotoViewer();
});
window.addEventListener('hashchange', () => {
  if (activePhotoViewer && location.hash !== activePhotoViewer.page) activePhotoViewer.finish();
  restorePhotoViewer();
});

async function openViewer(photoId, o, box, fromHistory = false) {
  if (activePhotoViewer || openingPhotoViewer) return;
  const orderHash=location.hash;
  if (!['#/order/'+o.id,'#/close/'+o.id].includes(orderHash)) return;
  openingPhotoViewer = true;
  let list;
  try {
    await closingPhotoViewer;
    list = (await dbByIndex('photos', 'orderId', o.id)).filter((x) => x.blob).sort((a, b) => a.createdAt - b.createdAt);
    if (location.hash !== orderHash || !box.isConnected || (fromHistory && history.state?.viewer?.orderId !== o.id)) return;
    if (!list.length) {
      if (fromHistory) {
        const { viewer, ...state } = history.state;
        history.replaceState(state, '');
      }
      return;
    }
  } finally { openingPhotoViewer = false; }
  let i = Math.max(0, list.findIndex((x) => x.id === photoId));
  const urls = [];
  const url = (blob) => { const u = URL.createObjectURL(blob); urls.push(u); return u; };
  const v = $('#viewer');
  v.innerHTML = '<div class="stage"><div class="track">' +
    list.map(() => '<div class="slide"><img alt="" draggable="false"></div>').join('') +
    '</div><span class="cnt"></span>' +
    '<button class="nav prev" data-a="prev" aria-label="Предыдущее фото">‹</button>' +
    '<button class="nav next" data-a="next" aria-label="Следующее фото">›</button></div>' +
    '<div class="bar"><button data-a="del" style="background:#3a1512;color:#ff8a80">Удалить</button>' +
    '<button data-a="rotl" class="rot" aria-label="Повернуть против часовой">↺</button>' +
    '<button data-a="rot" class="rot" aria-label="Повернуть по часовой">↻</button>' +
    '<button data-a="ocr" class="ocr">Считать модель</button><button data-a="x">Закрыть</button></div>';
  v.hidden = false;
  const track = $('.track', v);
  const btn = (name) => $('[data-a=' + name + ']', v);
  const ocrBtn = btn('ocr');
  const delBtn = btn('del');
  const count = () => {
    list.forEach((p,k)=>{
      const img=track.children[k].firstChild;
      if (Math.abs(k-i)<=1) {
        if (!img.hasAttribute('src')) img.src=url(p.blob);
      } else if (img.hasAttribute('src')) {
        URL.revokeObjectURL(img.src); img.removeAttribute('src');
      }
    });
    $('.cnt', v).textContent = list.length > 1 ? (i + 1) + ' / ' + list.length : '';

    btn('prev').hidden = i === 0;
    btn('next').hidden = i >= list.length - 1;
  };
  const viewerState = () => ({ ...history.state, viewer: { page:orderHash, orderId: o.id, photoId: list[i].id } });
  const rememberPhoto = () => {
    if (history.state?.viewer?.orderId === o.id) history.replaceState(viewerState(), '');
  };
  if (fromHistory) rememberPhoto(); else history.pushState(viewerState(), '');
  const goTo = (k, smooth) => track.scrollTo({ left: k * track.clientWidth, behavior: smooth ? 'smooth' : 'auto' });
  goTo(i, false); count();

  let closed = false;
  let closing = false;
  let deleting = false;
  let reading = null;
  let rotation = null;
  let photoWork = Promise.resolve();
  const enqueue = (task, whenFailed) => {
    photoWork = photoWork.then(task).catch((e) => toast(whenFailed + ': ' + e.message, 4000));
    return photoWork;
  };
  const refreshPhotos = () => {
    const panel = $('#photos');
    if (location.hash === orderHash && panel?.dataset.orderId === o.id) return photoWidget(o, panel);
  };
  const saveRotation = async () => {
    const pending = rotation;
    if (!pending?.blob) { rotation = null; return; }
    const { photo, blob } = pending;
    const thumb=await makeThumb(blob);
    const saved=await dbUpdatePhoto(photo.id,fresh=>{
      if (fresh.blobRevision!==photo.blobRevision) throw new Error('Снимок уже изменился');
      return {...fresh,blob,thumb,blobRevision:uid(),uploaded:0};
    });
    rotation = null;
    if (!saved) return;
    photo.blob=blob; photo.blobRevision=saved.blobRevision;
    changed();
    await refreshPhotos();
  };
  const turn = (by) => {
    if (deleting || closing || closed) return;
    const photo = list[i];
    const img = $('img', track.children[i]);
    enqueue(async () => {
      if (rotation && rotation.photo !== photo) await saveRotation();
      const angle = ((rotation?.angle || 0) + by + 360) % 360;
      const blob = angle ? await rotateImage(photo.blob, angle) : null;
      rotation = { photo, angle, blob };
      if (!closed && img.isConnected) img.src = url(blob || photo.blob);
    }, 'Не получилось повернуть');
  };
  btn('rot').onclick = () => turn(90);
  btn('rotl').onclick = () => turn(-90);

  const cancelReading = () => {
    if (!reading) return;
    const job = reading;
    reading = null;
    job.controller.abort();
    if (job.dialog) $('[data-a=no]', job.dialog)?.click();
    ocrBtn.textContent = 'Считать модель';
    ocrBtn.disabled = false;
  };
  track.addEventListener('scroll', () => {
    if (closed) return;
    const k = Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
    if (k === i || k < 0 || k >= list.length) return;
    const previous = list[i];
    i = k; count(); rememberPhoto();
    cancelReading();
    enqueue(() => rotation?.photo === previous ? saveRotation() : undefined, 'Не получилось сохранить поворот');
  }, { passive: true });
  const step = (d) => {
    const k = Math.min(list.length - 1, Math.max(0, i + d));
    if (k !== i) goTo(k, true);
  };
  const onKey = (e) => {
    if (reading?.dialog?.open) return;
    if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
    else if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);
  btn('prev').onclick = () => step(-1);
  btn('next').onclick = () => step(1);
  const onResize = () => goTo(i, false);
  window.addEventListener('resize', onResize);

  const finish = () => {
    if (closed) return;
    closed = true;
    cancelReading();
    activePhotoViewer = null;
    window.removeEventListener('resize', onResize);
    document.removeEventListener('keydown', onKey);
    v.hidden = true; v.innerHTML = ''; urls.forEach((u) => URL.revokeObjectURL(u));
    closingPhotoViewer = enqueue(saveRotation, 'Не получилось сохранить поворот');
  };
  activePhotoViewer = { page:orderHash, orderId: o.id, finish };
  const close = () => {
    if (closing || closed) return;
    closing = true;
    cancelReading();
    if (history.state?.viewer?.orderId === o.id) history.back(); else finish();
  };
  btn('x').onclick = close;
  delBtn.onclick = () => {
    if (deleting || closing || closed) return;
    const photo = list[i];
    if (!confirm('Удалить это фото?')) return;
    deleting = true; delBtn.disabled = true;
    cancelReading();
    enqueue(async () => {
      try {
        await dbRemovePhoto(photo.id);
        if (rotation?.photo === photo) rotation = null;
        changed();
        const current = list[i];
        const removed = list.indexOf(photo);
        list.splice(removed, 1);
        track.children[removed].remove();
        if (!closed) {
          if (!list.length) close();
          else {
            i = current === photo ? Math.min(i, list.length - 1) : list.indexOf(current);
            goTo(i, false); count(); rememberPhoto();
          }
        }
        await refreshPhotos();
      } finally { deleting = false; delBtn.disabled = false; }
    }, 'Не удалось удалить фото');
  };

  ocrBtn.onclick = async () => {
    if (reading || deleting || closing || closed) return;
    const photo = list[i];
    const job = { controller: new AbortController(), dialog: null };
    reading = job;
    ocrBtn.disabled = true;
    const current = () => reading === job && !closing && !closed && location.hash === orderHash && list[i] === photo;
    try {
      await photoWork;
      if (!current()) return;
      const blob = rotation?.photo === photo && rotation.blob ? rotation.blob : photo.blob;
      const result = await readPlate(blob, (t) => { if (current()) ocrBtn.textContent = t; }, job.controller.signal);
      if (!current()) return;
      const fresh = await dbGet('orders', o.id);
      if (!fresh || !current()) return;
      const res = await plateDialog(result, fresh.model || '', fresh.device, (d) => { job.dialog = d; });
      if (!res || !current()) return;
      const saved = [];
      await dbUpdateOrder(o.id, (rec) => {
        if (!current()) return null;
        if (res.model) { rec.model = res.model; delete rec.modelAuto; saved.push('модель ' + res.model); }
        if (res.dev === 'on' && result.device && !rec.device) { rec.device = result.device; delete rec.deviceAuto; saved.push(result.device); }
        if (!saved.length) return null;
        rec.updatedAt = Date.now();
        return rec;
      });
      if (!saved.length) return;
      toast(saved.join(', ').replace(/^./, (c) => c.toUpperCase()) + ' — записано'); changed();
      if (current()) close();
      if (location.hash === orderHash && orderHash.startsWith('#/order/')) route();
    } catch (e) { if (current()) toast(e.message || 'Не получилось прочитать', 4000); }
    finally { if (reading === job) cancelReading(); }
  };

}

function plateDialog(r, cur, curDevice, onOpen) {
  const guess = r.models[0] ? plateLabel(r.brand, r.models[0]) : r.brand;
  return formDialog('Модель с шильдика', `
    ${r.note ? `<p class="small warn-text" style="margin-top:0">${esc(r.note)}</p>` : ''}
    ${r.device && !curDevice ? `<label class="check" style="margin-bottom:10px"><input type="checkbox" name="dev" checked> Вписать вид техники: <b>${esc(r.device)}</b></label>` : ''}
    ${r.models.length ? `<p class="note" style="margin-top:0">Нажмите подходящую и сверьте буквы и цифры с фото:</p>
      <div class="chips" style="margin-bottom:10px">${r.models.map((m) => `<button type="button" class="chip" data-m="${esc(plateLabel(r.brand, m))}">${esc(m)}</button>`).join('')}</div>`
      : '<p class="note" style="margin-top:0">Модель не нашлась. Выберите строку из текста ниже или впишите вручную. Лучше всего читается снимок прямо, без блика.</p>'}
    <div class="field"><label>Марка / модель</label><input class="input" name="model" value="${esc(guess || cur)}" autocapitalize="characters"></div>
    ${cur && cur !== guess ? `<p class="note" style="margin-top:-4px">Сейчас записано: ${esc(cur)}</p>` : ''}
    ${r.lines.length ? `<details class="tg"><summary>Весь текст с шильдика</summary>
      <div class="chips" style="margin-top:8px">${r.lines.map((l) => `<button type="button" class="chip" data-m="${esc(l)}">${esc(l)}</button>`).join('')}</div></details>` : ''}`,
  (d) => {
    $$('[data-m]', d).forEach((b) => b.onclick = () => { $('[name=model]', d).value = b.dataset.m; });
    if (onOpen) onOpen(d);
  });
}

// ---------- Закрытие заявки ----------
function pastCostNames(orders, exceptId) {
  const closed = orders.filter((o) => o.status === 'closed' && o.id !== exceptId)
    .sort((a, b) => (b.closedAt || b.updatedAt || 0) - (a.closedAt || a.updatedAt || 0));
  const names = new Set();
  for (const order of closed) {
    if (!Array.isArray(order.costs)) continue;
    for (const cost of order.costs) {
      if (typeof cost?.name === 'string' && cost.name.trim()) names.add(cost.name);
    }
  }
  return [...names];
}

async function renderClose(id) {
  const hash = location.hash;
  const [o, orders] = await Promise.all([dbGet('orders', id), dbAll('orders')]);
  if (location.hash !== hash) return;
  if (!o) return go('#/orders', true);
  const wasClosed = o.status === 'closed';
  setTitle('Отчёт · №' + o.num, true);
  const draftKey='reportDraft-'+id+((await getMeta('draftEpoch'))||'');
  if (location.hash!==hash) return;
  const basis=reportBasis(o);
  const oldDraft=readOrderDraft(draftKey,null);
  const draft=oldDraft?.basis===basis ? oldDraft : null;
  const costs=draft?.costs || (o.costs?.length ? o.costs : [{name:'',amount:''}]);
  const history = pastCostNames(orders, id);
  const source = o.leadSource;
  // Гарантия: число + дней/месяцев; по умолчанию 12 дней, у уже закрытой — как было
  let warN=draft?.warN ?? (o.warrantyMonths || o.warrantyDays || (wasClosed?'':12));
  let warU=draft?.warU || (o.warrantyMonths ? 'm' : 'd');
  view.innerHTML = `
    <form id="f" autocomplete="off">
      <div class="draft-strip" id="reportDraft" hidden><span>Черновик сохранён</span><button type="button" class="link" id="clearReport">Сбросить</button></div>
      <div class="card">
        <div class="field"><label>Оплата клиента, ₽ — вся сумма</label>
          <input class="input big" name="income" inputmode="decimal" placeholder="0" value="${esc(draft?.income ?? (o.income || ''))}">
          ${o.sd?.advance ? `<p class="small warn-text" style="margin:6px 0 0">Аванс был ${money(o.sd.advance)} — впишите общую сумму вместе с ним.</p>` : ''}
          <label class="check" style="margin-top:8px"><input type="checkbox" id="diag" ${(draft?.diag ?? o.diagOnly) ? 'checked' : ''}> Была только диагностика</label></div>
        <span class="label">Расходы — что купили по заявке</span>
        <div id="costs"></div>
        <button type="button" class="link" id="addCost">+ Добавить расход</button>
        <div class="chips cost-history" id="costHistory" role="group" aria-label="Прошлые расходы" ${history.length ? '' : 'hidden'}></div>
        <button type="button" class="link small" id="moreCostHistory" hidden>Ещё расходы</button>
        ${source?.mode === 'manual' ? `<div class="field lead-charge">
          <label for="partnerPayment">Заявка от ${esc(source.name)} · оплачено, ₽</label>
          <input class="input" type="number" id="partnerPayment" inputmode="decimal" min="0" step="0.01"
            placeholder="0" value="${esc(draft?.partner ?? (source.amount || ''))}">
        </div>` : ''}
        <div class="total" id="total"></div>
      </div>
      <div class="card">
        <div class="field"><label>Гарантия <span class="muted">— пусто или 0, если без гарантии</span></label>
          <div class="war-row"><input class="input" id="warN" inputmode="numeric" placeholder="нет" value="${esc(warN)}">
            <div class="seg" id="warU"><button type="button" data-u="d" class="${warU === 'd' ? 'on' : ''}">дней</button><button type="button" data-u="m" class="${warU === 'm' ? 'on' : ''}">месяцев</button></div>
            <button type="button" class="chip" id="warNone">без гарантии</button></div></div>
        <div class="field"><label>Что сделано <span class="muted">— если пусто, подставятся запчасти</span></label><textarea class="input" name="workDone" placeholder="Например: замена компрессора, заправка">${esc(draft?.work ?? o.workDone)}</textarea></div>
        <div class="field"><label>Дата</label><input class="input" type="date" required name="date" value="${esc(draft?.date || toDateInput(o.closedAt || Date.now()))}"></div>
      </div>
      <div class="card"><h2>Фото</h2><div id="photos"></div></div>
      <div class="close-bar"><div class="cb-sum" id="netBar"></div>
        <button class="btn" type="submit">${wasClosed ? 'Сохранить отчёт' : 'Закрыть заявку'}</button></div>
    </form>`;
  const box = $('#costs');
  const addRow = (c = { name: '', amount: '' }, focus) => {
    const row = document.createElement('div');
    row.className = 'cost-row';
    row.innerHTML = `<input class="input" placeholder="Что купил" aria-label="Что купил" value="${esc(c.name)}">
      <input class="input" inputmode="decimal" placeholder="₽" aria-label="Сумма расхода, ₽" value="${c.amount !== '' && c.amount != null ? esc(c.amount) : ''}">
      <button type="button" class="x" aria-label="Убрать">×</button>`;
    $('.x', row).onclick = () => { row.remove(); if (!box.children.length) addRow(); recalc(); saveDraft(); };
    box.appendChild(row);
    if (focus) $('input', row).focus();
    return row;
  };
  const readCosts = () => $$('.cost-row', box).map((r) => {
    const [n, a] = $$('input', r);
    return { name: n.value.trim(), amount: parseMoney(a.value) };
  }).filter((c) => c.name || c.amount);
  const partnerPayment = $('#partnerPayment');
  const recalc = () => {
    const inc = parseMoney($('[name=income]').value);
    const preview = { status: 'closed', income: inc, costs: readCosts(),
      leadSource: partnerPayment ? leadWithAmount(source, Number(partnerPayment.value) || 0) : source };
    const cs = orderCosts(preview);
    const fee = leadCost(preview);
    const net = orderNet(preview);
    $('#total').innerHTML = `<span>Оплата клиента</span><span>${money(inc)}</span>
      <span>Расходы на ремонт</span><span>− ${money(cs)}</span>
      ${source?.name ? `<span>Партнёру · ${esc(source.name)}${source.mode === 'percent' ? ` (${esc(source.rate)}%)` : ''}</span><span>− ${money(fee)}</span>` : ''}
      <span class="sum">Чистыми</span><span class="sum ${net >= 0 ? 'pos' : 'neg'}">${money(net)}</span>`;
    // итог рядом с кнопкой — сумма и действие видны вместе
    $('#netBar').innerHTML = `<span class="muted small">Чистыми</span><b class="${net >= 0 ? 'pos' : 'neg'}">${money(net)}</b>
      <span class="muted small">${money(inc)}${cs + fee ? ' − ' + money(cs + fee) : ''}</span>`;
  };
  costs.forEach((c) => addRow(c));
  $('#addCost').onclick = () => { addRow({ name: '', amount: '' }, true); saveDraft(); };
  const historyBox = $('#costHistory');
  const historyMore = $('#moreCostHistory');
  const appendCostHistory = () => {
    const first = historyBox.childElementCount;
    for (const name of history.slice(first, first + 8)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chip';
      button.textContent = name;
      button.onclick = () => {
        const row = $$('.cost-row', box).find((r) => $$('input', r).every((input) => !input.value.trim())) || addRow();
        const [nameInput, amount] = $$('input', row);
        nameInput.value = name;
        amount.focus(); saveDraft();
      };
      historyBox.appendChild(button);
    }
    historyMore.hidden = historyBox.childElementCount >= history.length;
  };
  historyMore.onclick = appendCostHistory;
  appendCostHistory();
  $$('#warU button').forEach((b) => b.onclick = () => { warU = b.dataset.u; saveDraft(); $$('#warU button').forEach((x) => x.classList.toggle('on', x === b)); });
  $('#warNone').onclick = () => { $('#warN').value = ''; saveDraft(); };
  $('#warN').oninput = () => { $('#warN').value = $('#warN').value.replace(/\D/g, '').slice(0, 3); };
  $('#diag').onchange = () => {
    const w = $('[name=workDone]');
    if ($('#diag').checked) { $('#warN').value = ''; if (!w.value.trim()) w.value = 'Диагностика'; }
    else if (w.value.trim() === 'Диагностика') w.value = '';
    saveDraft();
  };
  const form=$('#f'), saveButton=$('[type=submit]',form);
  const strip=$('#reportDraft');
  if (draft) { strip.hidden=false; $('span',strip).textContent='Черновик восстановлен'; }
  if (oldDraft && !draft) toast('Сохранённый отчёт изменился. Открыта актуальная версия',5000);
  function saveDraft() {
    if (!form.isConnected || saveButton.disabled) return;
    const record={ basis, income:form.elements.income.value, date:form.elements.date.value,
      work:form.elements.workDone.value, diag:$('#diag',form).checked, partner:partnerPayment?.value,
      warN:$('#warN',form).value, warU, costs:$$('.cost-row',box).map(row=>{
        const [n,a]=$$('input',row); return {name:n.value,amount:a.value};
      }) };
    strip.hidden=false;
    try {
      localStorage.setItem(draftKey, JSON.stringify(record));
      $('span',strip).textContent='Черновик сохранён';
    } catch { $('span',strip).textContent='Черновик не сохранён'; }
  }
  $('#clearReport').onclick=()=>{
    if (!confirm('Сбросить несохранённые изменения отчёта?')) return;
    localStorage.removeItem(draftKey); renderClose(id);
  };
  form.addEventListener('input',()=>{ recalc(); saveDraft(); });
  form.addEventListener('change',saveDraft);
  recalc();
  form.onsubmit=async e=>{
    e.preventDefault();
    if (saveButton.disabled || !validAmounts([form.elements.income,...$$('.cost-row input[inputmode=decimal]',box)])) return;
    const date=form.elements.date.value;
    const costs=readCosts(), diag=$('#diag',form).checked;
    const workDone=form.elements.workDone.value.trim() || costs.map(c=>c.name).filter(Boolean).join(', ') || (diag?'Диагностика':'');
    const closedAt=fromDateInput(date,o.closedAt);
    const n=parseInt($('#warN',form).value,10)||0;
    const warrantyMonths=warU==='m' && n ? n : null;
    const warrantyDays=warrantyMonths ? warrantyInDays(closedAt,n) : n || null;
    const income=parseMoney(form.elements.income.value);
    const amount=partnerPayment ? Number(partnerPayment.value) : null;
    saveButton.disabled=true;
    try {
      const fresh=await dbUpdateOrder(id,current=>{
        if (reportBasis(current)!==basis) throw new Error('Отчёт изменился. Откройте его заново');
        if (partnerPayment) current.leadSource=leadWithAmount(current.leadSource,amount);
        return {...current, income,costs,workDone,diagOnly:diag || undefined,warrantyDays,warrantyMonths,
          status:'closed',closedAt,updatedAt:Date.now()};
      });
      if (!fresh) throw new Error('Заявка была удалена');
      try { localStorage.removeItem(draftKey); } catch {}
      toast('№'+fresh.num+' закрыта · чистыми '+money(orderNet(fresh)));
      changed();
      if (form.isConnected) go('#/order/'+id,true);
    } catch (err) { saveButton.disabled=false; toast('Не сохранилось: '+err.message,5000); }
  };
  await photoWidget(o,$('#photos'));
  if (form.isConnected && !wasClosed && !draft && !history.state?.viewer) form.elements.income.focus();

}

// ================= РЕКЛАМА И ПРОЧЕЕ (живут в «Отчёте») =================
async function renderExpenseForm(id) {
  const hash=location.hash;
  const e0=id ? await dbGet('expenses',id) : null;
  if (hash!==location.hash) return;
  if (id && !e0) return go('#/report', true);
  setTitle(e0 ? 'Реклама и прочее' : 'Новый расход', true);
  // новый расход — в тот месяц, который открыт в отчёте
  const [ry, rm] = state.month.split('-').map(Number);
  const defDate = state.month === monthKey(Date.now()) ? Date.now() : new Date(ry, rm - 1, 1, 12).getTime();
  let cat = e0 ? e0.category : 'Реклама';
  let month = e0 ? monthKey(e0.date) : state.month;
  const cats = EXP_CATS.includes(cat) ? EXP_CATS : [...EXP_CATS, cat]; // старые категории не теряем
  view.innerHTML = `
    <form id="f" autocomplete="off">
      <div class="field"><label>Что за расход</label>
        <div class="chips" id="cats">${cats.map((c) => `<button type="button" class="chip ${c === cat ? 'on' : ''}" data-v="${c}">${c}</button>`).join('')}</div></div>
      <div class="field" id="monthF"><label>За какой месяц</label>
        <div class="month-nav" style="margin:0"><button type="button" id="mPrev">‹</button><b id="mName"></b><button type="button" id="mNext">›</button></div></div>
      <div class="field"><label>Сумма, ₽</label><input class="input big" name="amount" inputmode="decimal" placeholder="0" value="${e0 ? esc(e0.amount) : ''}"></div>
      <div class="field"><label id="cLabel"></label><input class="input" name="comment" value="${esc(e0?.comment)}"></div>
      <div class="field" id="dateF"><label>Дата</label><input class="input" type="date" name="date" value="${toDateInput(e0 ? e0.date : defDate)}"></div>
      <button class="btn" type="submit">Сохранить</button>
      ${e0 ? '<button class="btn danger" type="button" id="del">Удалить</button>' : ''}
    </form>`;
  const sync = () => {
    const monthly = EXP_MONTHLY.includes(cat);
    $('#monthF').hidden = !monthly; $('#dateF').hidden = monthly;
    $('#mName').textContent = monthName(month);
    $('#cLabel').innerHTML = monthly ? 'Комментарий <span class="muted">— можно не писать</span>' : 'За что заплачено';
    $('[name=comment]').placeholder = cat === 'Реклама' ? 'Например: Авито' : cat === 'Колибри' ? 'колл-трекинг'
      : cat === DIRECT_EXPENSE ? '' : 'Например: бензин, инструмент, связь';
  };
  $$('#cats .chip').forEach((c) => c.onclick = () => { cat = c.dataset.v; $$('#cats .chip').forEach((x) => x.classList.toggle('on', x === c)); sync(); });
  $('#mPrev').onclick = () => { month = shiftMonth(month, -1); sync(); };
  $('#mNext').onclick = () => { month = shiftMonth(month, 1); sync(); };
  sync();
  if (!e0) $('[name=amount]').focus();
  const form = $('#f');
  const save = $('[type=submit]', form);
  const del = $('#del');
  const lock = (on) => { save.disabled = on; if (del) del.disabled = on; };
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    if (save.disabled) return;
    if (!validAmounts([$('[name=amount]')])) return;
    const amount=parseMoney($('[name=amount]').value);
    if (!amount) { toast('Введите сумму'); return; }
    const monthly = EXP_MONTHLY.includes(cat);
    const comment = $('[name=comment]').value.trim();
    if (!monthly && !comment) { toast('Напишите, за что заплачено'); $('[name=comment]').focus(); return; }
    const [y, m] = month.split('-').map(Number);
    const date = monthly ? new Date(y, m - 1, 1, 12).getTime() : fromDateInput($('[name=date]').value, e0?.date);
    const rec = { ...(e0 || { id: uid(), createdAt: Date.now() }), category: cat, amount, comment, date, monthly: monthly || undefined, updatedAt: Date.now() };
    lock(true);
    try {
      if (e0) {
        const updated=await dbUpdateExpense(e0.id,current=>{
          if (current.updatedAt!==e0.updatedAt) throw new Error('Расход изменился. Откройте его заново');
          return rec;
        });
        if (!updated) throw new Error('Расход удалён');
      } else await dbPut('expenses',rec);
      state.month = monthKey(date); // показать отчёт за тот месяц, куда записали
      toast('Расход сохранён'); changed();
      if (form.isConnected) go('#/report', true);
    } catch (err) { toast('Расход не сохранился: ' + err.message, 5000); lock(false); }
  };
  if (del) del.onclick = async () => {
    if (!confirm('Удалить расход?')) return;
    lock(true);
    try {
      await dbDel('expenses', e0.id); changed();
      if (form.isConnected) go('#/report', true);
    } catch (err) { toast('Расход не удалён: ' + err.message, 5000); lock(false); }
  };
}

// ================= ОТЧЁТ =================
function monthStats(orders, expenses, key) {
  const done = orders.filter((o) => !isActive(o.status) && o.closedAt && monthKey(o.closedAt) === key);
  const closed = done.filter((o) => o.status === 'closed');
  const income = closed.reduce((s, o) => s + (Number(o.income) || 0), 0);
  const parts = closed.reduce((s, o) => s + orderCosts(o), 0);
  const fees = orders.flatMap((o) => {
    const date = leadCostDate(o);
    const amount = date && monthKey(date) === key ? leadCost(o) : 0;
    return amount ? [{ date, amount }] : [];
  });
  const partner = fees.reduce((s, f) => s + f.amount, 0);
  const exps = expenses.filter((e) => monthKey(e.date) === key);
  const byCat = {};
  exps.forEach((e) => { byCat[e.category] = (byCat[e.category] || 0) + e.amount; });
  const other = exps.reduce((s, e) => s + e.amount, 0);
  const net = income - parts - partner;
  return { done, closed, refused: done.filter((o) => o.status === 'refused').length, cancelled: done.filter((o) => o.status === 'cancelled').length,
    income, parts, fees, partner, net, byCat, other, profit: net - other };
}

function sourceStats(orders,expenses,period) {
  const within=date=>date && monthKey(date).startsWith(period);
  const groups=new Map();
  function group(key,name,partner=false) {
    if (!groups.has(key)) groups.set(key,{ key,name,own:!partner,received:0,closed:0,income:0,parts:0,fees:0,
      fresh:0,paid:0,repeats:0,warranties:0,refused:0,cancelled:0,active:0,margin:0,acquisition:0 });
    return groups.get(key);
  }
  for (const o of orders) {
    const received=within(o.createdAt);
    const closed=o.status==='closed' && within(o.closedAt);
    const fee=within(leadCostDate(o)) ? leadCost(o) : 0;
    if (!received && !closed && !fee) continue;
    const channel=Object.hasOwn(OWN_CHANNELS,o.channel) ? o.channel : 'unknown';
    const name=o.leadSource?.name;
    const row=name ? group('p:'+leadNameKey(name),name,true)
      : o.isWarranty ? group('warranty','Гарантия') : o.isRepeat ? group('repeat','Повторные клиенты')
      : group(channel,OWN_CHANNELS[channel]);
    if (received) {
      row.received++;
      if (o.isWarranty) row.warranties++;
      else if (o.isRepeat) row.repeats++;
      else {
        row.fresh++;
        row.acquisition+=leadCost(o);
        if (o.status==='closed') {
          if (o.income>0) row.paid++;
          row.margin+=(Number(o.income)||0)-orderCosts(o);
        }
      }
      if (o.status==='refused') row.refused++;
      if (o.status==='cancelled') row.cancelled++;
      if (isActive(o.status)) row.active++;
    }
    if (closed) {
      row.closed++;row.income+=Number(o.income)||0;row.parts+=orderCosts(o);
    }
    row.fees+=fee;
  }
  for (const e of expenses) if (e.category===DIRECT_EXPENSE && within(e.date)) {
    const row=group('direct',DIRECT_EXPENSE);
    row.fees+=e.amount;row.acquisition+=e.amount;
  }
  return [...groups.values()].sort((a,b)=>Number(b.key==='direct')-Number(a.key==='direct') || b.received-a.received);
}

function renderSourceReport(orders, expenses, month) {
  const card = $('#sourceReport');
  const year = state.sourceYear;
  const rows = sourceStats(orders, expenses, year ? String(year) : month);
  card.innerHTML = `<h2>Источники заявок</h2>
    <div class="seg" role="group" aria-label="Период отчёта по источникам">
      <button type="button" id="sourceMonth" aria-pressed="${!year}" class="${year ? '' : 'on'}">Месяц</button>
      <button type="button" id="sourceYear" aria-pressed="${!!year}" class="${year ? 'on' : ''}">Год</button>
    </div>
    ${year ? `<div class="month-nav"><button type="button" id="sourcePrev" aria-label="Предыдущий год">‹</button>
      <b>${year}</b><button type="button" id="sourceNext" aria-label="Следующий год">›</button></div>`
      : `<p class="source-period muted small">${monthName(month)}</p>`}
    ${rows.length ? rows.map(sourceCard).join('') +
      '<p class="note small">Сверху показаны деньги по датам закрытия и расходов. В деталях — судьба заявок, поступивших за период. Старые свои заявки без источника отнесены к Директу. Повторные и гарантийные обращения учтены отдельно.</p>'
      : '<p class="note">За выбранный период данных пока нет.</p>'}`;

  const select = (value) => { state.sourceYear = value; drawSources(month); };
  $('#sourceMonth', card).onclick = () => select(null);
  $('#sourceYear', card).onclick = () => select(year || Number(month.slice(0, 4)));
  if (year) {
    $('#sourcePrev', card).onclick = () => select(Math.max(1900,year - 1));
    $('#sourceNext', card).onclick = () => select(Math.min(9999,year + 1));
  }
}

async function drawSources(month, loaded) {
  const year=state.sourceYear;
  const card=$('#sourceReport');
  const start=year ? new Date(year,0,1) : new Date(month+'-01T00:00');
  const data=!year && loaded ? loaded : await reportData(start,
    new Date(start.getFullYear(),start.getMonth()+(year?12:1),1));
  if (card?.isConnected && state.sourceYear===year && month===state.month)
    renderSourceReport(data.orders,data.expenses,month);
}
async function renderReport() {
  setTitle('Отчёт');
  const hash=location.hash;
  const key = state.month;
  const {orders,expenses,openNow,sdNow}=await reportData(new Date(shiftMonth(key,-5)+'-01T00:00'),
    new Date(shiftMonth(key,1)+'-01T00:00'));
  if (location.hash!==hash || key!==state.month) return;
  const s = monthStats(orders, expenses, key);
  // Средний чек — только по новым клиентам (из рекламы). Деньги с гарантий и повторных — сверху, клиентов от них не прибавляется.
  // Закрытые с оплатой 0 ₽ в средний чек не идут.
  const by = { new: { n: 0, paid: 0, inc: 0 }, repeat: { n: 0, paid: 0, inc: 0 }, warranty: { n: 0, paid: 0, inc: 0 } };
  s.closed.forEach((o) => { const k = by[kindOf(o)]; const inc = Number(o.income) || 0; k.n++; k.inc += inc; if (inc > 0) k.paid++; });
  const avg = by.new.paid ? by.new.inc / by.new.paid : 0;
  const perClient = by.new.paid ? s.income / by.new.paid : 0;
  const ads = EXP_MONTHLY.reduce((sum, category) => sum + (s.byCat[category] || 0), 0);
  const orDash = (x) => (x ? money(x) : '—');

  const months = [-5, -4, -3, -2, -1, 0].map((k) => shiftMonth(key, k));
  const profits=profitSeries(orders,expenses,months);
  const maxAbs = Math.max(1, ...profits.map(Math.abs));
  const short = (n) => Math.abs(n) >= 1000 ? Math.round(n / 1000) + 'к' : Math.round(n);
  // Заработок по дням месяца (чистыми с заявок)
  const [yy, mm] = key.split('-').map(Number);
  const nDays = new Date(yy, mm, 0).getDate();
  const perDay = Array(nDays).fill(0);
  s.closed.forEach((o) => { perDay[new Date(o.closedAt).getDate() - 1] += (Number(o.income) || 0) - orderCosts(o); });
  s.fees.forEach(({ date, amount }) => { perDay[new Date(date).getDate() - 1] -= amount; });
  const maxDay = Math.max(1, ...perDay.map(Math.abs));
  const workDays = new Set(s.closed.map((o) => new Date(o.closedAt).getDate())).size;
  const today = monthKey(Date.now()) === key ? new Date().getDate() : 0;
  const total = s.closed.length + s.refused + s.cancelled;
  const exps = expenses.filter((e) => monthKey(e.date) === key).sort((a, b) => b.date - a.date);

  view.innerHTML = `
    <div class="month-nav"><button id="prev">‹</button><b>${monthName(key)}</b><button id="next">›</button></div>
    <div class="card">
      <h2>Прибыль за месяц</h2>
      <div class="big-num ${s.profit >= 0 ? 'pos' : 'neg'}">${money(s.profit)}</div>
      ${compareProfit(s.profit,profits[4],months[4])}
      <div class="stat" style="margin-top:12px">
        <span>Оплата клиентов</span><b>${money(s.income)}</b>
        <span>Расходы на ремонт</span><span>− ${money(s.parts)}</span>
        ${s.partner ? `<span>Оплата партнёрам</span><span>− ${money(s.partner)}</span>` : ''}
        <span>Чистыми с заявок</span><b>${money(s.net)}</b>
        ${Object.entries(s.byCat).map(([c, v]) => `<span class="muted">− ${esc(c)}</span><span class="muted">${money(v)}</span>`).join('')}
        <div class="sep"></div>
        <span class="em">Итого прибыль</span><span class="em ${s.profit >= 0 ? 'pos' : 'neg'}">${money(s.profit)}</span>
      </div>
    </div>
    <section class="card" id="sourceReport"></section>
    ${deviceAnalysis(orders,key,s)}
    <div class="card">
      <div class="row card-head"><h2 class="grow">Реклама и прочее</h2><a class="btn sec mini" href="#/expense/new">+ Добавить</a></div>
      ${exps.length ? `<div class="list">${exps.map((e) => `<a class="item" href="#/expense/${e.id}" style="border:0;padding:6px 0">
        <div class="row small"><span class="grow">${esc(e.category)}${e.comment ? ' · ' + esc(e.comment) : ''}</span>
        <span class="muted">${e.monthly ? 'за месяц' : esc(dayShort(e.date))}</span><span class="neg">${money(e.amount)}</span></div></a>`).join('')}</div>`
        : '<p class="note" style="margin:0">В этом месяце пусто. Реклама, бензин и всё, что не относится к одной заявке.</p>'}
    </div>
    <div class="card">
      <h2>Заработок по дням</h2>
      <div class="bars days">${perDay.map((v, i) => `<div class="bar ${i + 1 === today ? 'cur' : ''}" title="${i + 1}: ${money(v)}">
        <span class="v">${v && Math.abs(v) / maxDay > 0.45 ? short(v) : ''}</span>
        <i class="${v < 0 ? 'neg' : ''}" style="height:${Math.round(Math.abs(v) / maxDay * 100)}%"></i>
        <span>${(i + 1) % 5 === 0 || i === 0 ? i + 1 : ''}</span></div>`).join('')}</div>
      <p class="note" style="margin-bottom:0">Дней с закрытыми заявками: ${workDays}${workDays ? ', в среднем ' + money(s.net / workDays) + ' в день' : ''}</p>
      <details class="fold"><summary><h2>Как считаются дни</h2></summary>
        <p class="note">Выручка и запчасти учитываются в день закрытия. Покупка заявки вычитается в день оплаты партнёру. В карточке и в списке закрытых заявок она вычитается сразу из результата ремонта.</p>
        ${perDay.map((v,i)=>v ? '<div class="row small"><span class="grow">'+(i+1)+' '+esc(monthName(key,true))+'</span><b>'+money(v)+'</b></div>':'').join('')}
      </details>
    </div>
    <div class="card">
      <h2>Выезды</h2>
      <div class="stat">
        <span>Сделал</span><b>${s.closed.length}</b>
        <span>Отказ</span><span>${s.refused}</span>
        <span>Отмена</span><span>${s.cancelled}</span>
        ${total ? `<span class="muted">Доля выездов с деньгами</span><span class="muted">${Math.round(s.closed.filter((o) => (Number(o.income) || 0) > 0).length / Math.max(1, s.closed.length + s.refused) * 100)}%</span>` : ''}
        <div class="sep"></div>
        <span>Средний чек <span class="muted">— новые клиенты</span></span><b>${orDash(avg)}</b>
        <span>С одного нового клиента <span class="muted">— с гарантиями и повторными</span></span><b>${orDash(perClient)}</b>
        <span class="muted">Новые с оплатой</span><span class="muted">${by.new.paid}${by.new.inc ? ' · ' + money(by.new.inc) : ''}</span>
        <span class="muted">Повторные</span><span class="muted">${by.repeat.n}${by.repeat.inc ? ' · ' + money(by.repeat.inc) : ''}</span>
        <span class="muted">Гарантия</span><span class="muted">${by.warranty.n}${by.warranty.inc ? ' · ' + money(by.warranty.inc) : ''}</span>
        ${ads && by.new.paid ? `<span class="muted">Реклама и Колибри на 1 нового клиента</span><span class="muted">${money(ads / by.new.paid)}</span>` : ''}
        <div class="sep"></div>
        <span>Сейчас на СД</span><span>${sdNow}</span>
        <span>Сейчас в работе</span><span>${openNow}</span>
        <div class="stat-note">Расчёт по видам техники показан выше, после источников.</div>

      </div>
    </div>
    <div class="card">
      <h2>Прибыль по месяцам</h2>
      <div class="bars">${months.map((m, i) => `<div class="bar ${m === key ? 'cur' : ''}">
        <span class="v">${profits[i] ? short(profits[i]) : ''}</span>
        <i class="${profits[i] < 0 ? 'neg' : ''}" style="height:${Math.round(Math.abs(profits[i]) / maxAbs * 100)}%"></i>
        <span>${monthName(m, true)}</span></div>`).join('')}</div>
    </div>
    ${s.done.length ? `<div class="card"><h2>Закрытые в этом месяце</h2><div class="list">${s.done.sort((a, b) => b.closedAt - a.closedAt).map((o) => `
      <a class="item" href="#/order/${o.id}" style="border:0;padding:6px 0">
        <div class="row small"><b>№${o.num}</b><span class="grow">${esc([o.device, o.name || shortAddress(o)].filter(Boolean).join(' · '))}</span>
        ${o.status === 'closed' ? `<span class="${orderNet(o) >= 0 ? 'pos' : 'neg'}">${money(orderNet(o))}</span>` : `<span class="badge ${o.status}">${STATUS[o.status]}</span>`}</div></a>`).join('')}</div></div>` : ''}`;
  $('#prev').onclick = () => { state.month = shiftMonth(key, -1); renderReport(); };
  $('#next').onclick = () => { state.month = shiftMonth(key, 1); renderReport(); };
  await drawSources(key,{orders,expenses});
}

// ================= ПАРОЛЬ, ДИСК И КОПИИ =================
const redirectUri = () => location.origin + location.pathname;

// Окно ввода пароля. Возвращает пароль или null, если нажали «Отмена».
function passwordDialog({ title, text, repeat }) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'pw';
    d.innerHTML = `<form>
      <h3>${esc(title)}</h3>
      ${text ? `<p class="note">${esc(text)}</p>` : ''}
      <input class="input" type="password" name="p1" placeholder="Пароль" autocomplete="${repeat ? 'new-password' : 'current-password'}">
      ${repeat ? '<input class="input" type="password" name="p2" placeholder="Ещё раз тот же пароль" autocomplete="new-password" style="margin-top:8px">' : ''}
      <label class="small muted show"><input type="checkbox"> показать пароль</label>
      <p class="small neg" data-err hidden></p>
      <div class="btns"><button type="button" class="btn sec" data-a="no">Отмена</button><button class="btn">Готово</button></div>
    </form>`;
    document.body.appendChild(d);
    const f = $('form', d);
    const err = $('[data-err]', d);
    const done = (v) => { d.close(); d.remove(); resolve(v); };
    $('.show input', d).onchange = (e) => $$('input.input', d).forEach((i) => { i.type = e.target.checked ? 'text' : 'password'; });
    $('[data-a=no]', d).onclick = () => done(null);
    d.addEventListener('cancel', (e) => { e.preventDefault(); done(null); });
    f.onsubmit = (e) => {
      e.preventDefault();
      const p1 = f.p1.value;
      if (repeat && p1.length < 8) { err.textContent = 'Нужно не меньше 8 символов'; err.hidden = false; return; }
      if (repeat && p1 !== f.p2.value) { err.textContent = 'Пароли не совпадают'; err.hidden = false; return; }
      if (!p1) return;
      done(p1);
    };
    d.showModal();
    f.p1.focus();
  });
}

const askCopyPassword = (attempt) => passwordDialog({
  title: 'Пароль от копии',
  text: attempt ? 'Пароль не подошёл. Попробуйте ещё раз.' : 'Копия зашифрована. Введите пароль, который задавали в приложении.',
});

const syncMessage = (r) => ({
  ok: 'Готово, отправлено', nothing: 'Всё уже на Диске',
  waiting: r.why === 'busy' ? 'Диск попросил подождать — продолжу позже' : 'Нет связи — отправлю позже',
  busy: 'Уже отправляется', paused: 'Отправка на паузе — проверьте копию на Диске', nokey: 'Сначала задайте пароль', off: 'Диск не подключён',
}[r.status] || r.error || 'Ошибка');

// ---------- Отправка на Диск с процентом ----------
const WAIT_WHY = {
  offline: 'Нет интернета — отправлю, когда появится.',
  busy: 'Яндекс Диск попросил подождать: много файлов подряд. Продолжу сам через пару минут.',
  net: 'Связь с Диском обрывалась. Так бывает, когда гаснет экран или приложение свёрнуто: Android отключает интернет приложениям в фоне. Нажмите «Отправить» и не сворачивайте приложение.',
};
let sendingAll = false;

function diskProgressHtml(done, all) {
  const pct = all ? Math.floor(done * 100 / all) : 100;
  return `<div class="dprog"><div class="dprog-bar"><i style="width:${pct}%"></i></div>
    <div class="small"><b>${pct}%</b> · фото на Диске: ${done} из ${all}</div></div>`;
}
function updateDiskProgress(done, all) {
  const box = $('.dprog'); if (!box) return;
  box.outerHTML = diskProgressHtml(done, all);
  const sn = $('#syncNow'); if (sn && sendingAll) sn.textContent = `Отправляю… ${Math.floor(done * 100 / all)}%`;
}

// Отправляет всё, что ждёт, держа экран включённым. Диск занят или связь мигнула — ждёт и продолжает,
// пока приложение открыто. Свернули — пауза, продолжит обычная отправка при открытии.
async function sendAll() {
  if (sendingAll) return;
  sendingAll = true;
  // Экран включённым не держим: мешало датчику у уха во время звонка. Свернули — отправка подождёт возвращения.
  await setMeta('syncError', null);
  renderSettings();
  let r, fails = 0;
  try {
    for (;;) {
      r = await syncNow();
      updateSyncBadge();
      if (r.status !== 'waiting' && r.status !== 'busy') break;
      if (r.sent) fails = 0; else fails++;
      if (fails > 30 || !navigator.onLine) break;                // долго не идёт или нет интернета — сдаёмся
      const pause = r.status === 'busy' ? 3000 : r.why === 'busy' ? 60000 : 15000;
      await new Promise((ok) => setTimeout(ok, pause));
      while (document.hidden) await new Promise((ok) => setTimeout(ok, 5000)); // свернули — ждём возвращения
    }
  } finally {
    sendingAll = false;
  }
  toast(syncMessage(r));
  updateSyncBadge();
  if (location.hash.startsWith('#/settings')) renderSettings();
}

// Редко нужные разделы «Диска» свёрнуты; открытые остаются открытыми при обновлении экрана
const foldOpen = new Set();
const foldAttr = (id) => (foldOpen.has(id) ? 'open' : '');

async function renderSettings() {
  const hash=location.hash;
  setTitle('Настройки');
  const s = await syncStatus();
  const clientId = (await getMeta('ydClientId')) || '';
  let est = '';
  try { const e = await navigator.storage.estimate(); est = Math.round(e.usage / 1048576) + ' МБ'; } catch (e) { /* нет данных */ }

  const lock = s.hasKey ? `
    <p class="small" style="margin-top:0">🔒 <b>Пароль задан.</b> Всё, что уходит на Яндекс Диск и в файл копии, зашифровано.
      Без пароля это не откроет ни Яндекс, ни тот, кто войдёт в ваш аккаунт.</p>
    <button class="btn sec" id="checkPw">Проверить, помню ли пароль</button>`
    : `
    <p class="small" style="margin-top:0">Задайте пароль. Им шифруется всё, что уходит с телефона: копия на Яндекс Диске и файл копии.
      Без пароля Диск ничего не получает.</p>
    <p class="small"><b>Запишите пароль</b> и храните отдельно от телефона. Если его забыть, копию на Диске и в файлах открыть будет
      нельзя никак. Данные в самом телефоне останутся.</p>
    <p class="note">Переезжаете на новый телефон? Задайте тот же пароль, что и на старом.</p>
    <button class="btn" id="setPw">Задать пароль</button>`;

  const disk = s.connected ? `
    <div class="stat">
      <span>Состояние</span><b>${s.error ? '<span class="neg">ошибка</span>' : !s.hasKey ? '<span class="neg">нужен пароль</span>' : 'подключён'}</b>
      <span>Последняя отправка</span><span>${s.lastSync ? esc(fmtDate(s.lastSync)) : '—'}</span>
      <span>Ждут отправки</span><span>${s.pendingPhotos} фото${s.dataPending ? ' + данные' : ''}</span>
    </div>
    ${s.pendingPhotos ? diskProgressHtml(s.uploadedPhotos, s.uploadedPhotos + s.pendingPhotos) : ''}
    ${s.paused ? `<div class="client-hint bad" style="margin-top:10px"><b>⏸ Отправка на паузе.</b>
      ${s.paused === 'file' ? 'Восстановлен файл. Выберите, какую копию оставить.' : s.paused === 'both' ? 'Данные в телефоне и на Диске различаются — выберите, какую копию оставить.'
        : comparingDisk ? 'Сравниваю копии телефона и Диска.' : 'Не удалось проверить копию на Диске (нет связи или другой пароль).'}
      <br><button type="button" class="link" id="checkCopy" ${comparingDisk ? 'disabled' : ''}>Проверить копию на Диске</button></div>` : ''}
    ${s.error ? `<p class="small neg">${esc(s.error)}</p>` : ''}
    ${!s.hasKey ? '<p class="small neg">Задайте пароль выше — без него на Диск ничего не отправляется.</p>' : ''}
    ${s.waiting && !s.error && !sendingAll ? `<p class="small muted">${WAIT_WHY[s.waitWhy] || WAIT_WHY.net}</p>` : ''}
    <button class="btn" id="syncNow" style="margin-top:12px" ${sendingAll ? 'disabled' : ''}>${sendingAll ? 'Отправляю…' : s.pendingPhotos > 20 ? 'Отправить всё' : 'Отправить сейчас'}</button>
    <button class="btn sec" id="verifyDisk">Проверить Диск без восстановления</button>
    <button class="btn sec" id="fromDisk">Восстановить с Диска</button>
    <button class="btn sec" id="fromDisk">Восстановить с Диска</button>
    <button class="btn danger" id="disconnect">Отключить Диск</button>
    <p class="note">На Диске в папке «Приложения» лежат только зашифрованные файлы <b>data.bin</b> и папка <b>Фото</b>.
      Открыть их можно только здесь, с вашим паролем. Фото, которых нет в телефоне, открываются кнопкой «на Диске» в заявке.</p>`
    : !s.hasKey ? '<p class="small">Сначала задайте пароль выше, потом здесь появится подключение.</p>' : `
    <p class="small">Подключается один раз. После этого заявки и фото сами уходят на ваш Яндекс Диск, когда есть интернет. Уходят в зашифрованном виде.</p>
    <ol class="steps">
      <li>Откройте <a href="https://oauth.yandex.ru/client/new" target="_blank" rel="noopener">oauth.yandex.ru/client/new</a> и войдите в свой Яндекс.</li>
      <li>Тип приложения: <b>Для доступа к API или отладки</b>.</li>
      <li>Название: <b>Мои заявки</b>. Почта — ваша.</li>
      <li>В поле «Название доступа» напечатайте <b>папке</b> и выберите <b>Доступ к папке приложения на Диске</b> (под ним серым <code>cloud_api:disk.app_folder</code>). Больше ничего. <b>Не</b> выбирайте «Доступ к Яндекс.Диску для приложений» (<code>yadisk:disk</code>): он открывает весь Диск и приложению не подходит.</li>
      <li>Адрес возврата не меняйте. Нажмите «Создать приложение» и скопируйте <b>ClientID</b> сюда:</li>
    </ol>
    <div class="field"><input class="input" id="cid" placeholder="ClientID" value="${esc(clientId)}" autocomplete="off"></div>
    <button class="btn sec" id="getToken">Получить ключ доступа</button>
    <p class="note">Откроется страница Яндекса. Разрешите доступ, и Яндекс покажет длинный ключ (токен).
      Скопируйте его, вернитесь сюда и вставьте:</p>
    <div class="field"><input class="input" id="token" placeholder="Ключ доступа" autocomplete="off"></div>
    <button class="btn" id="connect">Подключить Яндекс Диск</button>
    <p class="small neg" id="connErr" hidden></p>`;

  const tgLeft = Object.keys((await getMeta('tgPhotoMap')) || {}).length;
  const visitHours = Number(await getMeta('visitHours')) || 1.5;
  const ocrUrl = (await getMeta('ocrUrl')) || '';
  const ocrKey = (await getMeta('ocrKey')) || '';
  const st = await streetsInfo().catch(() => null);
  const stChecked = await getMeta('streetsCheckedAt');
  const fmtDay = (d) => (d ? d.split('-').reverse().join('.') : 'старая, без даты');
  const [safety,trashCount]=await Promise.all([getMeta('safetyInfo'),dbCount('trash')]);
  if (hash!==location.hash) return;
  view.innerHTML = `
    ${s.hasKey ? `<div class="card"><h2>Яндекс Диск</h2>${disk}</div>
    <details class="card fold" data-fold="pw" ${foldAttr('pw')}><summary><h2>Пароль для шифрования</h2><span class="fold-note">🔒 задан</span></summary>${lock}</details>`
    : `<div class="card"><h2>Пароль для шифрования</h2>${lock}</div>
    <div class="card"><h2>Яндекс Диск</h2>${disk}</div>`}
    <details class="card fold" data-fold="backup" ${foldAttr('backup')}><summary><h2>Копии и восстановление</h2></summary>
      <p class="note">Обычная копия содержит заявки, расходы и ещё не отправленные снимки. Остальные фото открываются с Диска.</p>
      <button class="btn sec" id="share">Отправить копию…</button>
      <button class="btn sec" id="download">Скачать копию файлом</button>
      <button class="btn sec" id="fullArchive">Полный архив с фото</button>
      <p class="note">Архив зашифрован и подходит для переезда. Для недостающих фото нужны Диск, интернет и свободное место.</p>
      <label class="btn sec">Проверить файл<input type="file" id="verifyFile" accept=".txt,.json,.bin" hidden></label>
      <label class="btn danger" style="margin-top:8px">Восстановить из файла<input type="file" id="restore" accept=".txt,.json,.bin,text/plain,application/json,application/octet-stream" hidden></label>
      ${safety ? `<button class="btn sec" id="undoRestore">Вернуть данные до замены</button><p class="note">${esc(fmtDate(safety.at))} · заявок ${safety.count}. Хранится на этом телефоне.</p>` : ''}
    </details>
    <details class="card fold" data-fold="trash" ${foldAttr('trash')}><summary><h2>Корзина</h2><span class="fold-note">${trashCount} · 14 дней</span></summary>
      <p class="note">Только на этом телефоне. Заявки можно вернуть вместе с фото в течение 14 дней.</p>
      <div id="trashItems"></div>
    </details>

    <details class="card fold" data-fold="csv" ${foldAttr('csv')}><summary><h2>Таблица для Excel</h2></summary>
      <p class="note" style="margin-top:0">Скачать можно только с паролем. Сам файл <b class="neg">не зашифрован</b>:
        он сохраняется в «Загрузки» этого телефона. Не пересылайте его и удалите, когда он больше не нужен.</p>
      <button class="btn sec" id="csv">🔒 Скачать таблицу заявок</button>
    </details>
    ${tgLeft ? `<div class="card"><h2>Фото из Telegram</h2>
      <p class="small" style="margin-top:0">Не дошли фото к старым заявкам: <b>${tgLeft}</b>. Выберите архив <b>фото.zip</b> из папки импорта —
        приложение само разложит снимки по заявкам. Лучше по Wi-Fi и не закрывать приложение, пока идёт.</p>
      <label class="btn sec"><span>Добавить фото из архива</span><input type="file" id="tgZip" accept=".zip,application/zip,application/x-zip-compressed" hidden></label>
      <label class="link small" style="display:block;margin-top:8px">или выбрать снимки по одному<input type="file" id="tgPhotos" accept="image/*" multiple hidden></label>
      <p class="note">После этого удалите архив из телефона: он не зашифрован.</p>
    </div>` : ''}
    <details class="card fold" data-fold="ocr" ${foldAttr('ocr')}><summary><h2>Считывание шильдиков</h2></summary>
      <p class="small" style="margin-top:0">Откройте фото шильдика и нажмите «Считать модель».
        Если настроено распознавание Яндекса, в Яндекс Облако отправится только выбранное фото без данных о месте съёмки.</p>
      <div class="field"><label>Ссылка функции</label>
        <input class="input" id="ocrUrl" inputmode="url" autocomplete="off" placeholder="https://functions.yandexcloud.net/…" value="${esc(ocrUrl)}"></div>
      <div class="field"><label>Секретный ключ <span class="muted">— тот же, что APP_KEY в функции</span></label>
        <input class="input" id="ocrKey" type="password" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" value="${esc(ocrKey)}">
        <label class="small muted show" style="display:flex;align-items:center;gap:6px;margin-top:6px"><input type="checkbox" id="ocrShow"> показать ключ
          <span id="ocrLen" style="margin-left:auto"></span></label></div>
      <div class="btns"><button class="btn" id="ocrSave">Сохранить</button><button class="btn sec" id="ocrTest">Проверить</button></div>
      <p class="note">${ocrUrl && ocrKey ? '✓ Настроено.' : 'Не настроено — тогда фото читается прямо в телефоне, но заметно хуже.'}
        Ключ хранится только в этом телефоне и на Диск не отправляется.</p>
    </details>
    <details class="card fold" data-fold="streets" ${foldAttr('streets')}><summary><h2>Справочник улиц</h2><span class="fold-note">${st && st.date ? 'от ' + esc(fmtDay(st.date)) : ''}</span></summary>
      ${st ? `<div class="stat" style="margin-top:0">
        <span>База от</span><b>${esc(fmtDay(st.date))}</b>
        <span>Улиц и сёл</span><span>${st.streets.toLocaleString('ru-RU')}</span>
        <span>Домов</span><span>${st.houses.toLocaleString('ru-RU')}</span>
        <span>Проверено</span><span>${stChecked ? esc(dayShort(stChecked)) + ' ' + hhmm(new Date(stChecked)) : 'ещё нет'}</span>
      </div>
      <p class="note">Источник: ${esc(st.src)}. Уфа и Уфимский район. Справочник лежит в телефоне и работает без интернета.</p>` : ''}
      <button class="btn sec" id="updStreets">Проверить обновление справочника</button>
      <p class="note">Справочник обновляется сам: раз в сутки, когда есть интернет, телефон проверяет сайт и скачивает новую базу,
        если она вышла. Кнопка — проверить прямо сейчас. На сайт ничего не уходит.</p>
    </details>
    <div class="card"><h2>Приложение</h2>
      <div class="stat">
        <span>Версия</span><b>${APP_VERSION}</b>
        <span>Занято в телефоне</span><span>${est || '—'}</span>
      </div>
      <div class="field" style="margin-top:12px"><label>Длительность выезда <span class="muted">— для предупреждения о пересечении по времени</span></label>
        <select class="input" id="visitHours">${[1, 1.5, 2, 3].map((h) => `<option value="${h}" ${h === visitHours ? 'selected' : ''}>${String(h).replace('.', ',')} ч</option>`).join('')}</select></div>
      <button class="btn sec" id="checkUpd">Проверить обновление</button>
      <p class="note">Обновление не трогает заявки, фото и пароль — они остаются в телефоне.</p>
    </div>
    <p class="note">Справочник улиц: © участники OpenStreetMap (ODbL)</p>`;

  $('#visitHours').onchange = async (e) => { await setMeta('visitHours', Number(e.target.value)); toast('Сохранено'); };
  $$('details.fold', view).forEach((d) => d.ontoggle = () => { if (d.open) foldOpen.add(d.dataset.fold); else foldOpen.delete(d.dataset.fold); });

  // Считывание шильдиков через Яндекс
  const ocrRead = () => ({ url: $('#ocrUrl').value.trim(), key: $('#ocrKey').value.trim() });
  const ocrLen = () => { const n = $('#ocrKey').value.trim().length; $('#ocrLen').textContent = n ? 'символов: ' + n : ''; };
  $('#ocrShow').onchange = (e) => { $('#ocrKey').type = e.target.checked ? 'text' : 'password'; };
  $('#ocrKey').addEventListener('input', ocrLen); ocrLen();
  const ocrOk = (c) => {
    if (c.url && !/^https:\/\/functions\.yandexcloud\.net\/[\w-]+\/?$/.test(c.url)) { toast('Ссылка должна быть вида https://functions.yandexcloud.net/…', 4000); return false; }
    if (c.url && c.key.length < 12) { toast('Ключ слишком короткий — нужен тот же, что APP_KEY в функции', 4000); return false; }
    return true;
  };
  $('#ocrSave').onclick = async () => {
    const c = ocrRead(); if (!ocrOk(c)) return;
    await setMeta('ocrUrl', c.url || null); await setMeta('ocrKey', c.url ? c.key : null);
    toast(c.url ? 'Сохранено' : 'Отключено'); renderSettings();
  };
  $('#ocrTest').onclick = async (e) => {
    const c = ocrRead(); if (!c.url || !ocrOk(c)) { if (!c.url) toast('Вставьте ссылку и ключ'); return; }
    const b = e.target; b.disabled = true; b.textContent = 'Проверяю…';
    try {
      // проверочная картинка с надписью — не фото клиента
      const cv = document.createElement('canvas'); cv.width = 900; cv.height = 260;
      const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 900, 260);
      g.fillStyle = '#000'; g.font = 'bold 64px Arial'; g.fillText('MODEL TEST-123', 40, 150);
      const blob = await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.9));
      const text = await cloudOcrText(blob, c);
      if (/123/.test(text)) { await setMeta('ocrUrl', c.url); await setMeta('ocrKey', c.key); toast('Работает: Яндекс прочитал «' + text.trim().slice(0, 30) + '». Сохранено.', 5000); renderSettings(); }
      else toast('Функция ответила, но текст не прочитан: «' + text.slice(0, 40) + '»', 5000);
    } catch (err) { toast(err.message, 6000); }
    b.disabled = false; b.textContent = 'Проверить';
  };
  $('#updStreets').onclick = async (e) => {
    const b = e.target; b.disabled = true; b.textContent = 'Проверяю…';
    try {
      const r = await updateStreets();
      await setMeta('streetsCheckedAt', Date.now());
      const day =(d) => (d ? d.split('-').reverse().join('.') : 'без даты');
      toast(r.updated ? `Справочник обновлён: база от ${day(r.after.date)}, улиц ${r.after.streets.toLocaleString('ru-RU')} (было ${r.before.streets.toLocaleString('ru-RU')})`
        : `У вас самый свежий справочник: база от ${day(r.after.date)}`, 6000);
      renderSettings();
    } catch (err) { toast(navigator.onLine ? err.message : 'Нет интернета', 5000); b.disabled = false; b.textContent = 'Проверить обновление справочника'; }
  };
  $('#checkUpd').onclick = async (e) => {
    const b = e.target; b.disabled = true; b.textContent = 'Проверяю…';
    const l = await latestVersion();
    b.disabled = false; b.textContent = 'Проверить обновление';
    if (!l) { toast('Нет связи — проверьте интернет'); return; }
    if (isNewer(l.version, APP_VERSION)) {
      if (confirm('Есть новая версия ' + l.version + (l.notes ? ':\n' + l.notes : '') + '\n\nОбновить сейчас?')) updateApp();
    } else {
      toast('У вас последняя версия ' + APP_VERSION);
    }
  };

  const sp = $('#setPw'); if (sp) sp.onclick = async () => {
    const pw = await passwordDialog({ title: 'Новый пароль', text: 'Не меньше 8 символов. Запишите его.', repeat: true });
    if (!pw) return;
    toast('Сохраняю пароль…');
    await setPassword(pw);
    toast('Пароль задан');
    updateSyncBadge(); renderSettings(); requestSync();
  };
  const cp = $('#checkPw'); if (cp) cp.onclick = async () => {
    const pw = await passwordDialog({ title: 'Проверка пароля', text: 'Введите пароль, который задавали.' });
    if (!pw) return;
    toast('Проверяю…');
    toast(await checkPassword(pw) ? '✓ Пароль верный' : '✗ Не тот пароль');
  };
  const gt = $('#getToken'); if (gt) gt.onclick = async () => {
    const id = $('#cid').value.trim();
    if (!/^[0-9a-f]{32}$/i.test(id)) { toast('ClientID — это 32 символа из букв и цифр'); return; }
    await setMeta('ydClientId', id);
    // У приложений «для доступа к API» Яндекс показывает ключ на своей странице (verification_code).
    window.open('https://oauth.yandex.ru/authorize?response_type=token&client_id=' + id, '_blank', 'noopener');
  };
  const c = $('#connect'); if (c) c.onclick = async () => {
    const errBox = $('#connErr');
    const fail = (msg) => { errBox.textContent = msg; errBox.hidden = false; c.disabled = false; c.textContent = 'Подключить Яндекс Диск'; };
    errBox.hidden = true;
    let token = $('#token').value.trim().replace(/^["'«]|["'»]$/g, '');
    const m = token.match(/access_token=([^&\s]+)/); if (m) token = m[1]; // вставили всю ссылку целиком
    if (!token) return fail('Поле «Ключ доступа» пустое. Вставьте ключ со страницы Яндекса.');
    if (token === $('#cid').value.trim() || /^[0-9a-f]{32}$/i.test(token)) {
      return fail('Это ClientID, а нужен другой, более длинный ключ. Нажмите «Получить ключ доступа», разрешите доступ и скопируйте ключ, который покажет Яндекс.');
    }
    if (token.length < 20 || /\s/.test(token)) return fail('Похоже, ключ скопирован не целиком (' + token.length + ' символов). Скопируйте его ещё раз кнопкой «Копировать» на странице Яндекса.');
    c.disabled = true; c.textContent = 'Проверяю ключ…';
    let r;
    try {
      r = await ydFetch(token, '/resources?limit=1&path=' + encodeURIComponent(ROOT));
    } catch (e) {
      if (e instanceof AuthError) return fail('Яндекс не принял ключ (ошибка 401). Нажмите «Получить ключ доступа» ещё раз и вставьте новый ключ целиком.');
      return fail(e.message + '. Проверьте интернет (и VPN: попробуйте его выключить) и нажмите ещё раз.');
    }
    // 404 — папки приложения ещё нет, она появится при первой отправке
    if (!(r.ok || r.status === 404)) {
      let d = ''; try { const j = await r.json(); d = j.message || j.description || ''; } catch (e) { /* пусто */ }
      return fail('Яндекс ответил ошибкой ' + r.status + (d ? ': ' + d : '') +
        (r.status === 403 ? '. Видимо, в приложении на oauth.yandex.ru не отмечен доступ к Диску.' : ''));
    }
    toast('Яндекс Диск подключён');
    await onDiskConnected(token);
  };
  const sn = $('#syncNow'); if (sn) sn.onclick = () => sendAll();
  const cc = $('#checkCopy'); if (cc) cc.onclick = async () => { cc.disabled = true; cc.textContent = 'Проверяю…'; await checkDiskCopy(); };
  const fd = $('#fromDisk'); if (fd) fd.onclick = async () => {
    if (comparingDisk) return;
    if (!confirm('Проверить копию на Диске и сравнить с телефоном?')) return;
    comparingDisk = true;
    try {
      const previousPause = await getMeta('syncPaused');
      await beginDiskCheck();
      const backup = await downloadDiskBackup(askCopyPassword);
      if (!backup) { await setMeta('syncPaused', previousPause || null); toast('На Диске ещё нет копии'); return; }
      const version=(await getMeta('dataVersion'))||0;
      const local=await buildDump();
      if (!await previewBackup(backup.dump,true,'Яндекс Диск',local)) { await setMeta('syncPaused',previousPause||null); return; }
      if (local.orders.length + local.expenses.length) await saveHistoryCopy('phone', local, backup.enc);
      await restoreDump(backup.dump,true,backup.enc,version);
      await setMetaEntries({ diskLayout: 2, syncPaused: null });
      toast('Восстановлено с Диска'); go('#/orders');
    } catch (e) { toast(e.message); }
    finally {
      comparingDisk = false;
      updateSyncBadge();
      if (location.hash.startsWith('#/settings')) renderSettings();
    }
  };
  const dc = $('#disconnect'); if (dc) dc.onclick = async () => {
    if (!confirm('Отключить Яндекс Диск? Данные в телефоне останутся.')) return;
    await setMeta('ydToken', null); await setMeta('syncError', null);
    updateSyncBadge(); renderSettings();
  };

  const dumpFile = async () => {
    if (!(await hasPassword())) { toast('Сначала задайте пароль'); return null; }
    try {
      const dump = await includePendingPhotoBytes(await buildDump());
      const bytes = await encryptBytes(JSON.stringify(dump));
      const text = 'Мои заявки: зашифрованная копия. Открывается только в приложении с паролем.\n' + toBase64(bytes) + '\n';
      return new File([text], 'заявки-копия-' + toDateInput(Date.now()) + '.txt', { type: 'text/plain' });
    } catch (err) {
      toast('Не удалось подготовить копию: ' + err.message, 5000);
      return null;
    }
  };
  const saveFile = (file) => {
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };
  $('#share').onclick = async () => {
    const f = await dumpFile(); if (!f) return;
    if (navigator.canShare && navigator.canShare({ files: [f] })) {
      try { await navigator.share({ files: [f], title: 'Копия заявок' }); } catch (e) { /* отменено */ }
    } else { saveFile(f); toast('Отправка недоступна — файл скачан'); }
  };
  $('#download').onclick = async () => { const f = await dumpFile(); if (f) saveFile(f); };
  $('#csv').onclick = async () => {
    // Открытая таблица — только тому, кто знает пароль (защита от чужих рук на разблокированном телефоне)
    if (!(await hasPassword())) { toast('Сначала задайте пароль выше'); return; }
    for (let attempt = 0; ; attempt++) {
      const pw = await passwordDialog({
        title: 'Пароль для таблицы',
        text: attempt ? 'Пароль не подошёл. Попробуйте ещё раз.' : 'Таблица не зашифрована. Чтобы скачать её, введите пароль приложения.',
      });
      if (pw == null) return;
      toast('Проверяю…');
      if (await checkPassword(pw)) break;
      if (attempt >= 4) { toast('Слишком много неверных попыток'); return; }
    }
    const d = await buildDump();
    saveFile(new File([ordersCsv(d.orders)], 'заявки-' + toDateInput(Date.now()) + '.csv', { type: 'text/csv' }));
  };
  bindBackups(saveFile);

  // items: [{ name, blob() }] — из архива или выбранные по одному
  const addTgPhotos = async (items, btn) => {
    const map = (await getMeta('tgPhotoMap')) || {};
    const todo = items.filter((f) => map[f.name]);
    if (!todo.length) { toast('Здесь нет фото из импорта (или они уже добавлены)', 4000); return; }
    const label = btn.querySelector('span') || btn; const was = label.textContent;
    btn.classList.add('busy');
    let done = 0;
    try {
      for (const f of todo) {
        let blob = null;
        for (const oid of [].concat(map[f.name])) {
          const o = await dbGet('orders', oid);
          if (!o) continue;
          blob = blob || await compressImage(await f.blob(), 1600, 0.75);
          if ((await dbByIndex('photos', 'orderId', o.id)).some((p) => p.tgName === f.name)) continue;   // уже добавлено до обрыва
          await dbSavePhoto({ id: uid(), orderId: o.id, kind: 'extra', blob, createdAt: o.createdAt || Date.now(), uploaded: 0, from: 'telegram', tgName: f.name });
        }
        delete map[f.name];
        done++;
        label.textContent = 'Добавляю фото: ' + done + ' из ' + todo.length + '…';
        if (done % 10 === 0) await setMeta('tgPhotoMap', map);  // прервётся — продолжит с этого места
      }
    } finally {
      await setMeta('tgPhotoMap', map);
      btn.classList.remove('busy'); label.textContent = was;
    }
    await changed();
    toast('Фото добавлены: ' + done + (Object.keys(map).length ? ', ещё ждут: ' + Object.keys(map).length : ''), 5000);
    renderSettings();
  };
  const tz = $('#tgZip'); if (tz) tz.onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try { await addTgPhotos(await readZipEntries(f), tz.closest('label')); } catch (err) { toast(err.message, 5000); }
  };
  const tp = $('#tgPhotos'); if (tp) tp.onchange = async (e) => {
    const files = [...e.target.files]; e.target.value = ''; if (!files.length) return;
    await addTgPhotos(files.map((f) => ({ name: f.name, blob: async () => f })), tp.closest('label'));
  };
}

// Чтение zip-архива без распаковки целиком: каждый файл берётся кусочком прямо из архива (память телефона не забивается)
async function readZipEntries(file) {
  const tailLen = Math.min(file.size, 65557);
  const tail = new DataView(await file.slice(file.size - tailLen).arrayBuffer());
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Это не zip-архив');
  const count = tail.getUint16(eocd + 10, true);
  const cdSize = tail.getUint32(eocd + 12, true); const cdOff = tail.getUint32(eocd + 16, true);
  const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
  const dec = new TextDecoder();
  const out = [];
  for (let p = 0, n = 0; n < count && p + 46 <= cd.byteLength; n++) {
    if (cd.getUint32(p, true) !== 0x02014b50) throw new Error('Архив повреждён');
    const method = cd.getUint16(p + 10, true); const csize = cd.getUint32(p + 20, true);
    const nlen = cd.getUint16(p + 28, true); const xlen = cd.getUint16(p + 30, true); const clen = cd.getUint16(p + 32, true);
    const loc = cd.getUint32(p + 42, true);
    const path = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nlen));
    p += 46 + nlen + xlen + clen;
    const name = path.split('/').pop();
    if (!name || !/\.(jpe?g|png|webp)$/i.test(name)) continue;
    out.push({ name, blob: async () => {
      const h = new DataView(await file.slice(loc, loc + 30).arrayBuffer());
      const start = loc + 30 + h.getUint16(26, true) + h.getUint16(28, true);
      const raw = file.slice(start, start + csize, 'image/jpeg');
      if (method === 0) return raw;                                   // без сжатия — как есть
      if (method === 8) return new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
      throw new Error('Неподдерживаемый архив');
    } });
  }
  return out;
}

// ================= ЗАПУСК =================
async function handleOAuthReturn() {
  if (!location.hash.includes('access_token=')) {
    if (location.hash.includes('error=')) { toast('Яндекс не дал доступ'); history.replaceState(null, '', location.pathname + '#/settings'); }
    return;
  }
  const p = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + '#/settings');
  toast('Яндекс Диск подключён');
  await onDiskConnected(p.get('access_token'));
}

async function onDiskConnected(token) {
  await checkDiskCopy(token);
}

// Можно продолжать, если в телефоне есть все данные и фото из копии, в той же или более новой версии.
function _isOlderCopyOfThis(disk, local) {
  const has = (list, other) => { const m = new Map(other.map((x) => [x.id, x])); return list.every((x) => m.has(x.id) && (m.get(x.id).updatedAt || 0) >= (x.updatedAt || 0)); };
  if (!has(disk.orders, local.orders) || !has(disk.expenses || [], local.expenses)) return false;
  const orderIds = new Set(disk.orders.map((o) => o.id));
  const photos = new Map(local.photos.map((p) => [p.id, p]));
  return (disk.photos || []).every((p) => {
    if (!orderIds.has(p.orderId)) return true;
    const current = photos.get(p.id);
    return current?.orderId === p.orderId && (!p.remotePath || p.remotePath === current.remotePath);
  });
}
const _lastEdit = (d) => Math.max(0, ...d.orders.map((o) => o.updatedAt || o.createdAt || 0), ...(d.expenses || []).map((e) => e.updatedAt || e.createdAt || 0));
const _copyLine = (d, when) => `заявок <b>${d.orders.length}</b>, расходов ${(d.expenses || []).length}${when ? ', ' + esc(when) : ''}`;

// Проверить копию на Диске перед тем, как что-то туда отправлять. Сомнение — отправка на паузе.
let comparingDisk = false;
async function checkDiskCopy(token) {
  if (comparingDisk) return;
  comparingDisk = true;
  try {
    await beginDiskCheck(token);
    updateSyncBadge();
    const backup = await downloadDiskBackup(askCopyPassword);
    const d = backup?.dump;
    if (d) validateDump(d);
    const local=await buildDump();
    const hasLocal = local.orders.length + local.expenses.length > 0;
    const diskHas = d && d.orders.length + (d.expenses || []).length > 0;
    const sameKey = backup && await matchesActiveBackupKey(backup.enc);
    const requireChoice=await getMeta('requireChoice');
    if (!d || (!requireChoice && sameKey && ((!diskHas && !hasLocal) || (diskHas && _isOlderCopyOfThis(d,local))))) {
      await prepareDiskWrite(d || null);
      if (hasLocal) await markDirty();
      await setMetaEntries({...(d ? {diskLayout:2}:{}),syncPaused:null,requireChoice:false});
      requestSync();
      return;
    }
    await setMeta('syncPaused', 'both');
    updateSyncBadge();
    await diskChoiceDialog(backup, local);
  } catch (e) {
    toast('Не удалось проверить копию на Диске (' + e.message + '). Отправка на паузе — «Настройки» → «Проверить копию на Диске».', 7000);
  } finally {
    comparingDisk = false;
    updateSyncBadge();
    if (location.hash.startsWith('#/settings')) renderSettings();
  }
}

// В телефоне и на Диске разные данные. Ничего не затираем молча: показываем обе копии, выбираете вы.
async function diskChoiceDialog(backup, local) {
  const disk = backup.dump;
  const dd = document.createElement('dialog');
  dd.className = 'pw';
  dd.innerHTML = `<div class="dlg"><h3>На Диске другая копия</h3>
    <p class="small" style="margin-top:0">Сравните копии и выберите, какую оставить. Обычная отправка на Диск пока на паузе.</p>
    <div class="stat">
      <span>📱 В телефоне</span><span>${_copyLine(local, _lastEdit(local) ? 'правка ' + fmtDate(_lastEdit(local)) : '')}</span>
      <span>☁ На Диске</span><span>${_copyLine(disk, disk.exportedAt ? 'сохранена ' + fmtDate(new Date(disk.exportedAt).getTime()) : '')}</span>
    </div>
    <button type="button" class="btn" data-v="disk" style="margin-top:12px">Загрузить с Диска в телефон</button>
    <p class="note" style="margin-top:4px">Данные телефона сначала сохраню отдельной копией на Диске, в папке «История».</p>
    <button type="button" class="btn sec" data-v="phone">Оставить телефон, заменить Диск</button>
    <p class="note" style="margin-top:4px">Копия Диска сначала сохранится в «Историю».</p>
    <button type="button" class="btn sec" data-v="later">Решу позже</button></div>`;
  document.body.appendChild(dd);
  const choice = await new Promise((res) => {
    $$('[data-v]', dd).forEach((b) => b.onclick = () => res(b.dataset.v));
    dd.addEventListener('cancel', (e) => { e.preventDefault(); res('later'); });   // «Назад» — решу позже
    dd.showModal();
  });
  dd.close();
  dd.remove();
  try {
    if (choice === 'disk') {
      toast('Сохраняю копию телефона…');
      const version=(await getMeta('dataVersion'))||0;
      const current=await buildDump();
      if (current.orders.length + current.expenses.length) await saveHistoryCopy('phone', current, backup.enc);
      await restoreDump(disk,true,backup.enc,version);
      await setMetaEntries({ diskLayout: 2, syncPaused: null });
      toast('Загружено с Диска', 5000);
    } else if (choice === 'phone') {
      if (!confirm('Заменить копию на Диске данными телефона? Прежняя копия Диска сохранится в «Истории».')) return await diskChoiceDialog(backup, local);
      await prepareDiskWrite(disk);
      toast('Сохраняю копию Диска…');
      await saveHistoryCopy('disk');
      await markDirty();
      await setMetaEntries({diskLayout:2,syncPaused:null,requireChoice:false});
      toast('Отправляю данные телефона на Диск', 4000);
      requestSync();
    }
  } catch (e) { toast('Не получилось завершить: ' + e.message, 6000); }
}

// ================= ОБНОВЛЕНИЕ ПРИЛОЖЕНИЯ =================
const _verNum = (v) => String(v || '0').split('.').map((x) => parseInt(x, 10) || 0);
function isNewer(a, b) {
  const x = _verNum(a); const y = _verNum(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

// Какая версия лежит на сайте. null — нет связи.
async function latestVersion() {
  try {
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) { return null; }
}

// Скачать новую версию и перезапустить приложение. Данные в телефоне не трогаются.
async function updateApp() {
  toast('Обновляю приложение…');
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) {
      await reg.update();
      const w = reg.installing || reg.waiting;
      if (w && w.state !== 'activated') {
        await new Promise((res) => {
          w.addEventListener('statechange', () => { if (w.state === 'activated' || w.state === 'redundant') res(); });
          setTimeout(res, 20000);
        });
      }
    }
  } catch (e) { /* перезапустим как есть */ }
  location.reload();
}

let _lastUpdateCheck = 0;
async function checkUpdateBanner(force) {
  if (!navigator.onLine || (!force && Date.now() - _lastUpdateCheck < 30 * 60 * 1000)) return;
  _lastUpdateCheck = Date.now();
  const l = await latestVersion();
  const bar = $('#updBar');
  if (!l || !isNewer(l.version, APP_VERSION)) { bar.hidden = true; return; }
  bar.innerHTML = `<span>Доступна новая версия ${esc(l.version)}${l.notes ? '<small>' + esc(l.notes) + '</small>' : ''}</span>
    <button type="button">Обновить</button>`;
  bar.hidden = false;
  $('button', bar).onclick = updateApp;
}

// Справочник улиц обновляется сам: не чаще раза в сутки, когда есть интернет.
// Если файл на сайте не менялся, заново он не скачивается (браузер только сверяет его с сайтом).
let _streetsChecking = false;
async function autoUpdateStreets() {
  if (!navigator.onLine || _streetsChecking) return;
  _streetsChecking = true;
  try {
    if (Date.now() - ((await getMeta('streetsCheckedAt')) || 0) < 864e5) return;
    const r = await updateStreets();
    await setMeta('streetsCheckedAt', Date.now());
    if (r.updated) {
      toast(`Справочник улиц обновился: база от ${r.after.date.split('-').reverse().join('.')}`, 5000);
      if (location.hash.startsWith('#/settings') && !document.activeElement?.matches('input, textarea')) renderSettings();
    }
  } catch (e) { console.warn('streets', e); } finally { _streetsChecking = false; }
}

// Дата и время в шапке: «вт 17.11 · 14:35»
function tickClock() {
  const d = new Date();
  // дата и время на всех экранах — двумя строчками, чтобы заголовок не обрезался
  $('#clock').innerHTML = '<span class="c-d">' + d.toLocaleDateString('ru-RU', { weekday: 'short' }) + ' ' +
    String(d.getDate()).padStart(2, '0') + '.' + String(d.getMonth() + 1).padStart(2, '0') + '</span><span class="c-t">' + hhmm(d) + '</span>';
  const tab = (location.hash || '#/today').split('/')[1];
  const datedList = tab === 'today' ? $('#todayDate') : tab === 'orders' ? $('#list[data-day]') : null;
  if (datedList && datedList.dataset.day !== toDateInput(d)) route();
}

// Номера в старых заявках (и после восстановления копии) — к виду +7 (965) 932-45-76
async function tidyPhones() {
  let n = 0;
  for (const o of await dbAll('orders')) {
    if (!o.phone) continue;
    const f = fmtPhone(o.phone);
    if (f !== o.phone) { o.phone = f; await dbPut('orders', o); n++; }
  }
  if (n) await markDirty();
  return n;
}

// Старые заявки (до 1.28): если у этого телефона раньше уже был выезд — заявка повторная. Один раз.
// Заявки, где тип выбран в форме (kindSet), и гарантийные не трогаются.
async function markOldRepeats() {
  if (await getMeta('repeatsMarked')) return 0;
  const all = (await dbAll('orders')).sort((a, b) => a.createdAt - b.createdAt);
  const firstVisit = new Map();   // телефон → когда мастер у него впервые был
  let n = 0;
  for (const o of all) {
    const tel = digits(o.phone).slice(-10);
    if (tel.length < 10) continue;
    const seen = firstVisit.get(tel);
    if (seen != null && seen < o.createdAt && !o.isWarranty && !o.isRepeat && !o.kindSet) {
      o.isRepeat = true; await dbPut('orders', o); n++;
    }
    if (o.status === 'closed' || o.status === 'refused') {
      const t = o.closedAt || o.createdAt;
      if (seen == null || t < seen) firstVisit.set(tel, t);
    }
  }
  await setMeta('repeatsMarked', Date.now());
  if (n) await markDirty();
  return n;
}

function backfillDirectExpenses() {
  return dbBackfillOnce({
    table:'expenses', field:'category', value:DIRECT_EXPENSE, matches:e=>e.category === 'Реклама',
    flag:'directExpensesBackfilled', historyKey:'directExpenses158',
  });
}

async function migrateLegacyData() {
  const notices = [];
  try {
    const repeats = await markOldRepeats();
    const direct = await backfillDirect();
    if (direct) notices.push('«Яндекс Директ» указан для ' + direct + ' ' + plural(direct,'заявки','заявок','заявок'));
    if (repeats) notices.push('Отмечено повторных заявок — ' + repeats);
  } catch (e) {
    console.warn('orders', e);
    notices.push('Не удалось обновить старые заявки. Повторим при следующем запуске');
  }
  try {
    const moved = await backfillDirectExpenses();
    if (moved) notices.push('В «Яндекс Директ» перенесено расходов — ' + moved);
  } catch (e) {
    console.warn('expenses', e);
    notices.push('Не удалось перенести расходы. Повторим при следующем запуске');
  }
  if (notices.length) toast(notices.join('. '), notices.length > 1 ? 9500 : 6500);
}

async function start() {
  tickClock();
  setInterval(tickClock, 10 * 1000);
  $('#backBtn').onclick = () => (history.length > 1 ? history.back() : go('#/today'));
  try { if (!await getMeta('phonesTidied')) { await tidyPhones(); await setMeta('phonesTidied',true); } } catch (e) { console.warn('phones', e); }
  await migrateLegacyData();
  setTimeout(prefetchOcr, 20 * 1000); // распознавание шильдика — скачать заранее, чтобы работало без сети
  // Пока печатают (клавиатура открыта), нижние панели убираем, чтобы не закрывали поле
  const typingEl = (el) => el && el.matches && el.matches('textarea, select, input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=button])');
  document.addEventListener('focusin', (e) => { if (typingEl(e.target)) document.body.classList.add('typing'); });
  document.addEventListener('focusout', () => setTimeout(() => { if (!typingEl(document.activeElement)) document.body.classList.remove('typing'); }, 50));
  // Список проверенных фото от массового считывания (убрано в 1.25) больше не нужен
  getMeta('plateScan').then((ps) => { if (ps) setMeta('plateScan', null); });
  checkUpdateBanner(true);
  setTimeout(autoUpdateStreets, 30 * 1000); // не мешать запуску
  await handleOAuthReturn();
  window.addEventListener('hashchange', route);
  // Запуск с ярлыка (старый ярлык открывал «Заявки») — начинаем с актуальных заявок
  if (history.length <= 1 && (!location.hash || location.hash === '#/orders')) history.replaceState(null, '', location.pathname + '#/today');
  await route();
  purgeExpiredTrash().catch(e=>console.warn('trash', e));

  if ('serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
      if (reg.periodicSync) {
        try {
          const st = await navigator.permissions.query({ name: 'periodic-background-sync' });
          if (st.state === 'granted') await reg.periodicSync.register('disk-sync', { minInterval: 60 * 60 * 1000 });
        } catch (e) { /* не поддерживается */ }
      }
    } catch (e) { console.warn('SW', e); }
  }
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) { /* пусто */ }

  if (syncChannel) syncChannel.onmessage = (ev) => {
    const m = ev.data || {};
    updateSyncBadge();
    if (!location.hash.startsWith('#/settings')) return;
    if (m.type === 'progress') { if (m.all) updateDiskProgress(m.done, m.all); return; }  // только полоска, без перерисовки
    if (!document.activeElement?.matches('input')) renderSettings();
  };
  window.addEventListener('online', () => { updateSyncBadge(); requestSync(); });
  window.addEventListener('offline', updateSyncBadge);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    tickClock();
    if (navigator.onLine) { requestSync(); checkUpdateBanner(); autoUpdateStreets(); }
  });
  window.addEventListener('online', () => { checkUpdateBanner(); autoUpdateStreets(); });
  setInterval(() => { if (navigator.onLine) syncNow().then(updateSyncBadge); }, 5 * 60 * 1000);
  if (navigator.onLine) requestSync();
}

start();

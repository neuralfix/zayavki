// Синхронизация с Яндекс Диском. Работает и со страницы, и из фона (service worker).
// Всё складывается в папку приложения: «Диск / Приложения / <имя приложения>».
// На Диск уходят только зашифрованные файлы (см. crypto.js), без имён и адресов в названиях:
//   data.bin            — все заявки и расходы;
//   Фото/<номер>.bin    — фото договоров и деталей.
'use strict';

const YD_API = 'https://cloud-api.yandex.net/v1/disk';
const ROOT = 'app:/';
const PHOTOS_DIR = 'app:/Фото';
const LEGACY_DIR = 'app:/Заявки'; // старая незашифрованная раскладка (версия 1.0)
const HIST_DIR = 'app:/История';   // прошлые копии data.bin: по одной в день, последние 10
const HIST_KEEP = 10;
const PHOTO_DELETE_AFTER = 14 * 864e5;   // фото стирается с Диска через 14 дней после удаления в приложении
const syncChannel = (typeof BroadcastChannel !== 'undefined') ? new BroadcastChannel('zayavki-sync') : null;

class NetError extends Error {}
class BusyError extends NetError {} // Диск временно занят («Resource is locked», слишком часто) — повторим
class AuthError extends Error {}

const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const _busy = (status) => status === 423 || status === 429 || status >= 500;

// Повтор при временной занятости Диска: через 3, 10 и 30 секунд
async function _retry(fn) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      if (!(e instanceof BusyError) || i >= 3) throw e;
      await _sleep([3000, 10000, 30000][i]);
    }
  }
}

async function ydFetch(token, path, opts = {}) {
  let r;
  try {
    r = await fetch(YD_API + path, {
      ...opts,
      headers: { ...(opts.headers || {}), Authorization: 'OAuth ' + token },
    });
  } catch (e) {
    throw new NetError('Нет связи с Яндекс Диском');
  }
  if (r.status === 401) throw new AuthError('Доступ к Диску истёк — подключите заново');
  return r;
}

async function ydFail(r) {
  if (_busy(r.status)) throw new BusyError('Яндекс Диск временно занят — отправка продолжится сама');
  let msg = '';
  try { const j = await r.json(); msg = j.description || j.message || ''; } catch (e) { /* пусто */ }
  throw new Error('Яндекс Диск: ' + (msg || ('ошибка ' + r.status)));
}

async function ydMkdir(token, path) {
  const r = await ydFetch(token, '/resources?path=' + encodeURIComponent(path), { method: 'PUT' });
  if (r.status === 201 || r.status === 409) return; // 409 — папка уже есть
  await ydFail(r);
}

async function ydUpload(token, path, body) {
  const r = await ydFetch(token, '/resources/upload?overwrite=true&path=' + encodeURIComponent(path));
  if (!r.ok) await ydFail(r);
  const { href, method } = await r.json();
  let u;
  try {
    u = await fetch(href, { method: method || 'PUT', body });
  } catch (e) {
    // Запрос к API прошёл, а загрузка файла — нет: обрыв связи или запрет браузера.
    throw new NetError('Не удалось отправить файл на Диск');
  }
  if (_busy(u.status)) throw new BusyError('Яндекс Диск временно занят — отправка продолжится сама');
  if (!(u.ok || u.status === 201 || u.status === 202)) throw new Error('Яндекс Диск: файл не принят (' + u.status + ')');
}

async function ydDelete(token, path, permanently) {
  const r = await ydFetch(token, '/resources?permanently=' + (permanently ? 'true' : 'false') + '&path=' + encodeURIComponent(path), { method: 'DELETE' });
  if (r.ok || r.status === 202 || r.status === 204 || r.status === 404) return;
  await ydFail(r);
}

async function ydCopy(token, from, path) {
  const r = await ydFetch(token, '/resources/copy?overwrite=true&from=' + encodeURIComponent(from) + '&path=' + encodeURIComponent(path), { method: 'POST' });
  if (r.status === 201) return true;
  if (r.status === 202) {
    // Не заменяем исходный файл, пока Диск не закончил копирование.
    const { href } = await r.json();
    if (!href || !href.startsWith(YD_API + '/operations/')) throw new Error('Диск не подтвердил копирование');
    for (let i=0; i<30; i++) {
      await _sleep(1000);
      const reply = await ydFetch(token, href.slice(YD_API.length));
      if (!reply.ok) await ydFail(reply);
      const { status } = await reply.json();
      if (status === 'success') return true;
      if (status !== 'in-progress') break;
    }
    throw new Error('Диск не закончил копирование. Повторите позже');
  }
  if (r.status === 404) return false;   // копировать нечего
  await ydFail(r);
}

async function ydList(token, path, offset = 0) {
  const r = await ydFetch(token, '/resources?limit=200&offset=' + offset + '&fields=_embedded.items.name&path=' + encodeURIComponent(path));
  if (r.status === 404) return [];
  if (!r.ok) await ydFail(r);
  const j = await r.json();
  return ((j._embedded || {}).items || []).map((x) => x.name);
}

const _day = (ts = Date.now()) => { const d = new Date(ts); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

// Раз в день, перед заменой data.bin, прежняя копия сохраняется в «Историю». Хранятся последние 10.
async function _historyCopy(token) {
  const day = _day();
  if ((await getMeta('histDay')) === day) return;
  await _retry(() => ydMkdir(token, HIST_DIR));
  const copied = await _retry(() => ydCopy(token, ROOT + 'data.bin', HIST_DIR + '/data-' + day + '.bin'));
  if (!copied) return;
  await setMeta('histDay', day);
  const old = (await ydList(token, HIST_DIR)).filter((n) => /^data-\d{4}-\d\d-\d\d\.bin$/.test(n)).sort().reverse().slice(HIST_KEEP);
  for (const n of old) await _retry(() => ydDelete(token, HIST_DIR + '/' + n));
}

// Сохранить в «Историю» отдельную копию (данные телефона перед восстановлением, копию Диска перед заменой)
async function saveHistoryCopy(kind, dump, fallbackKey) {
  const token = await getMeta('ydToken');
  if (!token) return;
  await _retry(() => ydMkdir(token, ROOT));
  await _retry(() => ydMkdir(token, HIST_DIR));
  const name = HIST_DIR + '/' + kind + '-' + _day() + '-' + Date.now().toString(36) + '.bin';
  if (dump) {
    const owned = _ownedPhotos(dump.orders, dump.photos || []);
    const missing = await _missingPhotoFiles(token, owned);
    const copy = await includePendingPhotoBytes(dump, missing);
    const unavailable = copy.photos.filter((p) => missing.has(p.id) && !p.inlinePhoto);
    if (unavailable.length) throw _missingPhotosError(unavailable.length);
    const body = new Blob([await encryptBytes(JSON.stringify(copy), fallbackKey)]);
    await _retry(() => ydUpload(token, name, body));
  } else {
    const saved = await _retry(() => ydCopy(token, ROOT + 'data.bin', name));
    if (!saved) throw new Error('Копия на Диске исчезла. Проверьте её ещё раз');
  }
}

// Снимки, которые ещё не были отправлены, нужны внутри архива: на Диске для них может не быть файла.
async function includePendingPhotoBytes(dump, missing = new Set()) {
  const orderIds = new Set(dump.orders.map((o) => o.id));
  const local = new Map((await dbAll('photos')).map((p) => [p.id, p]));
  const photos = [];
  for (const p of dump.photos || []) {
    const current = local.get(p.id);
    if (orderIds.has(p.orderId) && current?.orderId === p.orderId && current.blob
        && (!p.uploaded || !p.remotePath || missing.has(p.id) || current.blobRevision !== p.blobRevision)) {
      const inlinePhoto = toBase64(new Uint8Array(await current.blob.arrayBuffer()));
      photos.push({ ...p, inlinePhoto, photoType: current.blob.type });
    } else photos.push(p);
  }
  return { ...dump, photos };
}

async function ydDownloadBytes(token, path) {
  const r = await ydFetch(token, '/resources/download?path=' + encodeURIComponent(path));
  if (r.status === 404) return null;
  if (!r.ok) await ydFail(r);
  const { href } = await r.json();
  let d;
  try { d = await fetch(href); } catch (e) { throw new NetError('Не удалось скачать файл с Диска'); }
  if (!d.ok) throw new Error('Яндекс Диск: файл не скачан (' + d.status + ')');
  return new Uint8Array(await d.arrayBuffer());
}

// Скачать с Диска и расшифровать фото, которого нет в телефоне (например, после переезда на новый телефон).
async function fetchPhoto(id, askPassword) {
  const p = await dbGet('photos', id);
  if (!p || p.blob) return p;
  const token = await getMeta('ydToken');
  if (!token) throw new Error('Подключите Яндекс Диск');
  if (!p.remotePath) throw new Error('Этого фото нет на Диске');
  const bytes = await ydDownloadBytes(token, p.remotePath);
  if (!bytes) throw new Error('Фото не найдено на Диске');
  let plain;
  try { plain = await decryptBytes(bytes, askPassword); } catch (e) {
    if (e instanceof WrongPassword) throw new Error('Фото зашифровано другим паролем');
    throw e;
  }
  return dbUpdatePhoto(id, (current) => {
    if (current.blob || current.orderId !== p.orderId || current.remotePath !== p.remotePath
        || current.blobRevision !== p.blobRevision) return null;
    return { ...current, blob: new Blob([plain], { type: 'image/jpeg' }), uploaded: 1 };
  }, {localOnly:true});
}

async function _readEncryptedBackup(bytes, askPassword) {
  const { plain, enc } = await decryptWithKey(bytes, askPassword);
  return { dump: JSON.parse(new TextDecoder().decode(plain)), enc };
}

// Скачать копию с Диска для проверки. Телефон продолжает использовать текущий пароль.
async function downloadDiskBackup(askPassword) {
  const bytes = await ydDownloadBytes(await getMeta('ydToken'), ROOT + 'data.bin');
  if (!bytes) return null;
  return _readEncryptedBackup(bytes, askPassword);
}

async function readBackupFile(file, askPassword) {
  if (await file.slice(0,4).text() === 'MZA1') return readFullArchive(file, askPassword);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (encInfo(bytes)) return _readEncryptedBackup(bytes, askPassword);
  const text = new TextDecoder().decode(bytes);
  if (text.trimStart().startsWith('{')) return { dump: JSON.parse(text), enc: null };
  const b64 = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => /^[A-Za-z0-9+/=]+$/.test(line)).join('');
  if (!b64) throw new Error('Это не файл копии заявок');
  return _readEncryptedBackup(fromBase64(b64), askPassword);
}

// ---------- Выгрузка данных ----------

async function buildDump() {
  const d = await openDB();
  const tx = d.transaction(['orders','expenses','photos','meta']);
  const [orders,expenses,pictures,next,directBackfilled,directExpensesBackfilled] = await Promise.all([
    ...['orders','expenses','photos'].map(n=>_req(tx.objectStore(n).getAll())),
    _req(tx.objectStore('meta').get('nextNum')),
    _req(tx.objectStore('meta').get('directBackfilled')),
    _req(tx.objectStore('meta').get('directExpensesBackfilled')),
  ]);
  const photos = _ownedPhotos(orders,pictures).map(({blob,thumb,_queue,...p}) => p);
  return { app:'master-zayavki', format:1, exportedAt:new Date().toISOString(), nextNum:next || 1,
    directBackfilled:directBackfilled === true, directExpensesBackfilled:directExpensesBackfilled === true,
    orders: orders.map(({_phone,_end,...o}) => o), expenses, photos };
}

// Полный архив. Каждый кадр шифруется отдельно и привязан к манифесту.
// Память для расшифровки нужна по одному фото, а не для общей строки base64.
function sizedBlock(bytes) {
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0,bytes.byteLength);
  return new Blob([size,bytes]);
}
async function fullArchive(askPassword, progress) {
  const version = await getMeta('dataVersion');
  const dump = await buildDump();
  const archiveId = uid();
  const parts = ['MZA1', sizedBlock(await encryptBytes(JSON.stringify({...dump,archiveId})))];
  for (const [i,p] of dump.photos.entries()) {
    progress(i+1,dump.photos.length);
    const current = await fetchPhoto(p.id,askPassword);
    if (!current?.blob || current.orderId !== p.orderId || current.blobRevision !== p.blobRevision)
      throw new Error('Снимок недоступен или изменился. Повторите создание архива');
    const blob = new Blob([archiveId + '/' + i + '\n',current.blob]);
    parts.push(sizedBlock(await encryptBytes(blob)));
  }
  if (await getMeta('dataVersion') !== version) throw new Error('Заявки изменились. Повторите создание архива');
  return new File(parts, 'заявки-все-фото-' + _day() + '.bin', {type:'application/octet-stream'});
}
async function readFullArchive(file,askPassword) {
  let offset = 4;
  const block = async () => {
    if (offset+4 > file.size) throw new Error('Архив обрывается раньше конца');
    const len = new DataView(await file.slice(offset,offset+4).arrayBuffer()).getUint32(0);
    offset += 4;
    if (!len || offset + len > file.size) throw new Error('Повреждён блок архива');
    offset += len;
    return new Uint8Array(await file.slice(offset-len,offset).arrayBuffer());
  };
  const backup = await _readEncryptedBackup(await block(), askPassword);
  validateDump(backup.dump, true);
  const {dump,enc} = backup;
  for (const [i,p] of dump.photos.entries()) {
    const info = encInfo(await block());
    if (!info) throw new Error('Блок фотографии повреждён');
    const bytes = await crypto.subtle.decrypt({name:'AES-GCM',iv:info.iv},enc.key,info.ct);
    const prefix = dump.archiveId + '/' + i + '\n';
    if (new TextDecoder().decode(bytes.slice(0,prefix.length)) !== prefix || bytes.byteLength <= prefix.length)
      throw new Error('Нарушена последовательность фото в архиве');
    p.archiveBlob = new Blob([bytes.slice(prefix.length)],{type:'image/jpeg'});
  }
  if (offset !== file.size) throw new Error('Лишние данные в архиве');
  validateDump(dump);
  return backup;
}

function _csvCell(v) {
  const s = String(v ?? '');
  return /[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function _csv(rows) {
  return '﻿' + rows.map((r) => r.map(_csvCell).join(';')).join('\r\n');
}
function _d(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleDateString('ru-RU') + ' ' + d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}
const STATUS_RU = { open: 'В работе', sd: 'На СД', closed: 'Закрыта', refused: 'Отказ', cancelled: 'Отмена' };

function ordersCsv(orders) {
  const rows = [['№', 'Создана', 'Статус', 'Закрыта', 'Имя', 'Телефон', 'Адрес', 'Кв.', 'Техника', 'Модель', 'Проблема',
    'Что сделано', 'Гарантия, дней', 'Тип заявки','Оплата клиента', 'Расходы (что)', 'Расходы, сумма', 'Чистыми', 'Источник заявки', 'Оплата партнёру']];
  orders.slice().sort((a, b) => a.num - b.num).forEach((o) => rows.push([
    o.num, _d(o.createdAt), STATUS_RU[o.status] || o.status, _d(o.closedAt), o.name, o.phone, o.address, o.apt,
    o.device, o.model, o.problem, o.workDone, o.warrantyDays || '', o.isWarranty ? 'Гарантия' : o.isRepeat ? 'Повторная' : 'Новая',
    o.status === 'closed' ? (o.income || 0) : '',
    (o.costs || []).map((c) => (c.name || 'расход') + ' ' + c.amount).join(', '),
    o.status === 'closed' ? orderCosts(o) : '', o.status === 'closed' ? orderNet(o) : '',
    o.leadSource?.name || (o.isWarranty ? 'Гарантия' : o.isRepeat ? 'Повторный клиент' :
      ({direct:'Яндекс Директ', referral:'Рекомендация', other:'Другой источник'})[o.channel] || 'Своя · без уточнения'),
    o.leadSource ? leadCost(o) : '',
  ]));
  return _csv(rows);
}

function expensesCsv(expenses) {
  const rows = [['Дата', 'Категория', 'Сумма', 'Комментарий']];
  expenses.slice().sort((a, b) => a.date - b.date).forEach((e) => rows.push([
    new Date(e.date).toLocaleDateString('ru-RU'), e.category, e.amount, e.comment,
  ]));
  return _csv(rows);
}

// ---------- Синхронизация ----------

async function syncStatus() {
  const token = await getMeta('ydToken');
  const [pendingPhotos,uploadedPhotos] = await dbPhotoCounts();
  const dataVersion = (await getMeta('dataVersion')) || 0;
  const syncedVersion = (await getMeta('syncedVersion')) || 0;
  return {
    connected: !!token,
    hasKey: await hasPassword(),
    pendingPhotos,
    uploadedPhotos,
    dataPending: dataVersion !== syncedVersion,
    pendingDeletes: _dueDeletes((await getMeta('pendingDeletes')) || []).length,
    paused: await getMeta('syncPaused'),   // check | both — отправка остановлена до решения
    lastSync: await getMeta('lastSync'),
    error: await getMeta('syncError'),
    waiting: await getMeta('syncWaiting'),
    waitWhy: await getMeta('syncWaitWhy'),   // offline | busy | net — почему ждём
  };
}

function withDiskSyncLock(task, ifAvailable = false) {
  if (!self.navigator?.locks) return task();
  return navigator.locks.request('zayavki-disk-sync', { ifAvailable },
    (lock) => (lock ? task() : { status: 'busy' }));
}

function syncNow() {
  return withDiskSyncLock(_doSync, true);
}

// Фоновая отправка не должна увидеть новый ключ, пока проверка копии не поставлена на паузу.
function beginDiskCheck(token) {
  const entries = { syncPaused: 'check', syncError: null };
  if (token !== undefined) entries.ydToken = token;
  return withDiskSyncLock(() => setMetaEntries(entries));
}

const _photoPath = (photo) => PHOTOS_DIR + '/' + photo.id
  + (photo.blobRevision && photo.blobRevision !== photo.id ? '-' + photo.blobRevision : '') + '.bin';
const _pendingDeletePath = (entry) => typeof entry === 'string' ? entry : entry.path;
const _dueDeletes = (list) => list.filter((x) => typeof x === 'string' || Date.now() - (x.at || 0) >= PHOTO_DELETE_AFTER)
  .map(_pendingDeletePath);

function _ownedPhotos(orders, photos) {
  const orderIds = new Set(orders.map((o) => o.id));
  return photos.filter((p) => orderIds.has(p.orderId));
}

function _livePhotoPaths(orders, photos) {
  const paths = new Set();
  for (const p of _ownedPhotos(orders, photos)) {
    if (p.remotePath) paths.add(p.remotePath);
    paths.add(_photoPath(p));
  }
  return paths;
}

async function _pending() {
  const photos = await dbByIndex('photos','queue',0);
  const deletes = _dueDeletes((await getMeta('pendingDeletes')) || []);
  const version = (await getMeta('dataVersion')) || 0;
  const dataPending = version !== ((await getMeta('syncedVersion')) || 0);
  return { photos, deletes, version, dataPending };
}

// После смены папки отметка «отправлено» в телефоне может относиться к прежнему Диску.
async function prepareDiskWrite(diskDump) {
  return withDiskSyncLock(async () => {
    const token = await getMeta('ydToken');
    if (!token) throw new Error('Подключите Яндекс Диск');
    await _preparePhotoWrites(token);
    if (!diskDump) await setMeta('histDay', null);
  });
}

async function _preparePhotoWrites(token) {
  const photos = _ownedPhotos(await dbAll('orders'), await dbAll('photos'));
  const missing = await _missingPhotoFiles(token, photos);
  const unavailable = photos.filter((p) => missing.has(p.id) && !p.blob);
  if (unavailable.length) throw _missingPhotosError(unavailable.length);
  for (const p of photos) {
    if (missing.has(p.id)) {
      await dbUpdatePhoto(p.id, (current) => ({ ...current, uploaded: 0, remotePath: null }));
    } else if (!p.blob && !p.uploaded) {
      await dbUpdatePhoto(p.id, (current) => current.blob ? null : { ...current, uploaded: 1 });
    }
  }
  await setMeta('photosNeedCheck', null);
}

function _missingPhotosError(count) {
  return new Error('Фото без доступной копии: ' + count + '. Подключите прежний Диск или восстановите фото из копии');
}

async function _missingPhotoFiles(token, photos) {
  const prefix = PHOTOS_DIR + '/';
  const inPhotoFolder = (p) => typeof p.remotePath === 'string' && p.remotePath.startsWith(prefix)
    && !p.remotePath.slice(prefix.length).includes('/');
  const listed = new Set();
  if (photos.some(inPhotoFolder)) {
    for (let offset = 0; ; offset += 200) {
      const names = await _retry(() => ydList(token, PHOTOS_DIR, offset));
      for (const name of names) listed.add(prefix + name);
      if (names.length < 200) break;
    }
  }
  const exists = async (p) => {
    if (!p.remotePath) return false;
    if (inPhotoFolder(p)) return listed.has(p.remotePath);
    const r = await _retry(async () => {
      const r = await ydFetch(token, '/resources?fields=type&path=' + encodeURIComponent(p.remotePath));
      if (!(r.ok || r.status === 404)) await ydFail(r);
      return r;
    });
    return r.ok;
  };
  const missing = new Set();
  for (const photo of photos) {
    if (!await exists(photo)) missing.add(photo.id);
  }
  return missing;
}

// Переход с версии 1.0: там файлы лежали на Диске открыто, а папки назывались по имени и адресу клиента.
// Удаляем их насовсем (не в корзину) и отправляем всё заново в зашифрованном виде.
async function _migrateToEncrypted(token) {
  const photos = await dbAll('photos');
  const orders = new Set((await dbAll('orders')).map((o) => o.id));
  const legacyPhoto = (p) => p.remotePath && !p.remotePath.startsWith(PHOTOS_DIR + '/');
  if (photos.some((p) => legacyPhoto(p) && !p.blob && orders.has(p.orderId))) {
    throw new Error('Для перехода на зашифрованные копии нужны снимки со старого телефона');
  }
  for (const f of ['data.json', 'Заявки.csv', 'Расходы.csv']) await ydDelete(token, ROOT + f, true);
  await ydDelete(token, LEGACY_DIR, true);
  for (const p of photos) {
    if (legacyPhoto(p)) {
      await dbUpdatePhoto(p.id, (current) => ({ ...current, uploaded: 0, remotePath: null }));
    }
  }
  for (const o of await dbAll('orders')) {
    if (o.remoteFolder) { delete o.remoteFolder; await dbPut('orders', o); }
  }
  await setMeta('pendingDeletes', []);
  await setMeta('diskLayout', 2);
  await markDirty();
}

async function _uploadPendingPhotos(token, photos) {
  if (!photos.length) return 0;
  const [,before] = await dbPhotoCounts();
  await _retry(() => ydMkdir(token, PHOTOS_DIR));
  let sent = 0;
  for (const photo of photos) {
    const path = _photoPath(photo);
    const body = new Blob([await encryptBytes(photo.blob)]);
    await _retry(() => ydUpload(token, path, body));
    if (photos.length > 20) await _sleep(250);
    const fresh = await dbConfirmPhotoUpload(photo, path);
    // Пока шла отправка, снимок могли удалить или повернуть. Новая версия остаётся в очереди.
    if (!fresh || fresh.remotePath !== path) await addPendingDelete(path);
    sent++;
    _notify({ type: 'progress', sent, total: photos.length, done: before + sent, all: before + photos.length });
  }
  return sent;
}

async function _doSync() {
  const token = await getMeta('ydToken');
  if (!token) return { status: 'off' };
  // Без пароля ничего не отправляем: на Диск попадает только зашифрованное.
  if (!(await hasPassword())) return { status: 'nokey' };
  // Копия на Диске не проверена или отличается от телефона — ничего не отправляем, пока не решите
  if (await getMeta('syncPaused')) return { status: 'paused' };

  const needMigrate = (await getMeta('diskLayout')) !== 2;
  const needsPhotoCheck = await getMeta('photosNeedCheck');
  let q = await _pending();
  if (!needMigrate && !needsPhotoCheck && !q.photos.length && !q.deletes.length && !q.dataPending) {
    await setMeta('syncWaiting', false);
    return { status: 'nothing' };
  }

  _notify({ type: 'start' });
  let sent = 0;
  try {
    if (needsPhotoCheck) { await _preparePhotoWrites(token); q = await _pending(); }
    await _retry(() => ydMkdir(token, ROOT));
    if (needMigrate) { await _migrateToEncrypted(token); q = await _pending(); }
    for (;;) {
      sent += await _uploadPendingPhotos(token, q.photos);
      q = await _pending();
      if (q.photos.length) continue;
      if (!q.dataPending && !sent) break;

      // До записи data.bin все снимки, на которые ссылается копия, уже должны быть на Диске.
      const dump = await buildDump();
      const owners = new Set(dump.orders.map((o) => o.id));
      if (dump.photos.some((p) => owners.has(p.orderId) && (!p.uploaded || !p.remotePath))) {
        q = await _pending();
        if (q.photos.length) continue;
        throw new Error('Не все фото готовы к сохранению. Проверьте копию на Диске');
      }
      await _historyCopy(token);   // прежняя копия — в «Историю»
      const body = new Blob([await encryptBytes(JSON.stringify(dump))]);
      await _retry(() => ydUpload(token, ROOT + 'data.bin', body));
      await setMeta('syncedVersion', q.version);
      break;
    }

    // 3. Удалённое в приложении (больше 14 дней назад) — в корзину Диска (там тоже только зашифрованное)
    if (q.deletes.length) {
      const live = _livePhotoPaths(await dbAll('orders'), await dbAll('photos'));
      const protectedPaths = new Set((await getMeta('safetyInfo'))?.paths || []);
      for (const path of q.deletes) {
        if (protectedPaths.has(path)) continue;
        // Старые версии могли оставить в очереди фото, уже восстановленное вместе с заявкой.
        if (!live.has(path)) await _retry(() => ydDelete(token, path));
        await setMetaEntries({ pendingDeletes: (list) => (list || []).filter((x) => _pendingDeletePath(x) !== path) });
      }
    }

    await setMeta('lastSync', Date.now());
    await setMeta('syncError', null);
    await setMeta('syncWaiting', false);
    _notify({ type: 'done', sent });
    return { status: 'ok', sent };
  } catch (e) {
    if (e instanceof NetError) {
      await setMeta('syncError', null);   // временное — не ошибка, повторим позже
      await setMeta('syncWaiting', true);
      const why = e instanceof BusyError ? 'busy' : (self.navigator && navigator.onLine === false ? 'offline' : 'net');
      await setMeta('syncWaitWhy', why);
      _notify({ type: 'waiting', why });
      return { status: 'waiting', why, sent, error: e.message };
    }
    await setMeta('syncError', e.message);
    _notify({ type: 'error', error: e.message });
    return { status: 'error', error: e.message };
  }
}

function _notify(msg) {
  try { syncChannel && syncChannel.postMessage(msg); } catch (e) { /* пусто */ }
}

// Восстановить данные из выгрузки (файл или Диск). Фото, которых нет в телефоне, остаются на Диске.
function validateDump(d, readingBlocks = false) {
  const invalid = () => { throw new Error('Копия повреждена или несовместима. База телефона сохранена'); };
  if (!d || d.app !== 'master-zayavki' || !Array.isArray(d.orders) ||
      (d.format != null && d.format !== 1)) invalid();
  const idOk = v => typeof v === 'string' && /^[a-z0-9_-]+$/i.test(v);
  const date = v => Number.isFinite(v) && v > 0 && Number.isFinite(+new Date(v));
  const amount = v => typeof v === 'number' && Number.isFinite(v);
  const number = v => Number.isSafeInteger(v) && v>0;
  if (d.nextNum != null && !number(d.nextNum)) invalid();
  for (const list of [d.orders,d.expenses ?? [],d.photos ?? []]) {
    if (!Array.isArray(list) || !list.every(x=>idOk(x?.id)) || new Set(list.map(x=>x.id)).size!==list.length) invalid();
  }
  const numbers = new Set();
  for (const o of d.orders) {
    if (!Object.hasOwn(STATUS_RU,o.status) || !number(o.num) || numbers.has(o.num) || !date(o.createdAt)) invalid();
    numbers.add(o.num);
    if (o.closedAt != null && !date(o.closedAt) || o.status==='closed' && !o.closedAt ||
        o.visitAt != null && !date(o.visitAt) || o.income != null && !amount(o.income) ||
        o.costs != null && (!Array.isArray(o.costs) || o.costs.some(c=>!amount(c?.amount)))) invalid();
    if (o.leadSource && (typeof o.leadSource.name !== 'string' || !['percent','manual'].includes(o.leadSource.mode) ||
        !amount(o.leadSource.mode==='manual' ? o.leadSource.amount : o.leadSource.rate))) invalid();
    if (['warrantyDays','warrantyMonths'].some(k=>o[k]!=null && !Number.isSafeInteger(o[k])) ||
        ['device','name','model','phone','address','visitDate'].some(k=>o[k]!=null && typeof o[k]!=='string')) invalid();
  }
  for (const e of d.expenses || []) if (!date(e.date) || !amount(e.amount) || typeof e.category !== 'string') invalid();
  const ids = new Set(d.orders.map(o=>o.id));
  for (const p of d.photos || []) {
    if (!ids.has(p.orderId) || (p.blobRevision && !idOk(p.blobRevision)) ||
        p.remotePath && !/^app:\/Фото\/[a-z0-9_-]+\.bin$/i.test(p.remotePath) ||
        (!readingBlocks && !p.remotePath && !p.inlinePhoto && !(p.archiveBlob instanceof Blob) && !(p.blob instanceof Blob))) invalid();
    if (p.inlinePhoto !== undefined) {
      if (typeof p.inlinePhoto !== 'string' || !p.inlinePhoto) invalid();
      try { if (!atob(p.inlinePhoto).length) invalid(); } catch { invalid(); }
    }
  }
  return d;
}

async function restoreDump(d, fromDisk, enc, expectedVersion, rollback = false) {
  validateDump(d);
  const expenses = d.expenses || [], photos = d.photos || [];
  await withDiskSyncLock(async () => {
    const version = (await getMeta('dataVersion')) || 0;
    const local = await dbAll('photos');
    const byId = new Map(local.map(p=>[p.id,p]));
    const allPhotos = photos.map(({inlinePhoto,photoType,archiveBlob,blob,thumb,...p})=>{
      const packed = archiveBlob instanceof Blob ? archiveBlob
        : inlinePhoto ? new Blob([fromBase64(inlinePhoto)], {type:photoType || 'image/jpeg'}) : null;
      if (packed) return {...p,blob:packed,blobRevision:uid(),uploaded:0,remotePath:null};
      if (rollback && blob instanceof Blob) return {...p,blob,thumb};
      if (!p.remotePath) throw new Error('Отсутствует снимок в копии');
      const cached = byId.get(p.id);
      const same = cached?.orderId === p.orderId && cached.blobRevision === p.blobRevision &&
        (p.blobRevision || cached.remotePath===p.remotePath);
      return {...p,uploaded:1,blob:same ? cached.blob : null,thumb:same ? cached.thumb : null};
    });
    const maxNum = d.orders.reduce((m, o) => Math.max(m, o.num || 0), 0);
    const v = version + 1;
    const live = _livePhotoPaths(d.orders, allPhotos);
    // repeatsMarked сбрасываем: в старой копии (до 1.28) повторные заявки ещё не отмечены
    const meta = {
      nextNum: Math.max(d.nextNum || 1, maxNum + 1), dataVersion: v, repeatsMarked: null,
      directBackfilled: d.directBackfilled === true,
      directExpensesBackfilled: d.directExpensesBackfilled === true,
      pendingDeletes: (rollback ? d.pendingDeletes || [] : []).filter(x=>!live.has(_pendingDeletePath(x))),
      syncPaused: fromDisk ? null : 'file', requireChoice: !fromDisk,
      phonesTidied: null, syncError: null, draftEpoch: uid(),
      photosNeedCheck: !fromDisk,
      ...(await backupKeyMeta(enc)),
    };
    if (fromDisk) meta.syncedVersion = v;
    // 3. Заменяем данные и очередь фото одной операцией, пока отправка ждёт.
    await dbReplaceAll({ orders: d.orders, expenses, photos: allPhotos }, meta, true, expectedVersion ?? version);
  });
  // 4. Применить только те обновления заявок и расходов, которых ещё нет в копии.
  if (typeof migrateLegacyData === 'function') await migrateLegacyData();
}

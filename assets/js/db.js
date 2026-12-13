// Хранилище в телефоне (IndexedDB). Используется и страницей, и фоновым service worker.
'use strict';

const DB_NAME = 'master-zayavki';
const DB_VER = 2;
const phoneKey = (tel) => String(tel || '').replace(/\D/g, '').slice(-10);
function indexedRecord(table, v) {
  if (table === 'orders') return { ...v, _phone: phoneKey(v.phone),
    _end: v.status === 'open' || v.status === 'sd' ? 0 : (v.closedAt || v.createdAt || 1) };
  if (table === 'photos') return { ...v, _queue: v.uploaded ? 1 : v.blob ? 0 : 2 };
  return v;
}
let _dbPromise = null;

function openDB() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onblocked = () => {
      if (typeof document !== 'undefined') document.querySelector('#view').textContent =
        'Закройте остальные окна «Мои заявки» для завершения обновления. Данные останутся в телефоне.';
    };
    r.onupgradeneeded = ({ oldVersion }) => {
      const d = r.result;
      if (!oldVersion) {
        d.createObjectStore('orders', { keyPath: 'id' });
        d.createObjectStore('photos', { keyPath: 'id' }).createIndex('orderId', 'orderId');
        d.createObjectStore('expenses', { keyPath: 'id' });
        d.createObjectStore('meta');
      }
      const orders = r.transaction.objectStore('orders');
      orders.createIndex('status', 'status');
      orders.createIndex('phone', '_phone');
      orders.createIndex('end', '_end');
      orders.createIndex('createdAt', 'createdAt');
      orders.createIndex('paidAt', 'leadSource.paidAt');
      r.transaction.objectStore('expenses').createIndex('date','date');
      const photos = r.transaction.objectStore('photos');
      photos.createIndex('queue', '_queue');
      d.createObjectStore('trash', { keyPath: 'id' }).createIndex('until', 'until');
      d.createObjectStore('safety');
      const detached = d.createObjectStore('detached', { keyPath: 'id' });
      if (oldVersion) {
        // Пересчёт и создание индексов входят в одну транзакцию обновления.
        const keys = orders.getAllKeys();
        keys.onsuccess = () => {
          const owners = new Set(keys.result);
          for (const store of [orders, photos]) {
            store.openCursor().onsuccess = ({ target }) => {
              const c = target.result;
              if (!c) return;
              if (store === photos && !owners.has(c.value.orderId)) {
                detached.put(c.value); c.delete();
              } else c.update(indexedRecord(store.name, c.value));
              c.continue();
            };
          }
        };
      }
    };
    r.onsuccess = () => {
      const d = r.result;
      d.onversionchange = () => { d.close(); _dbPromise = null; };
      resolve(d);
    };
    r.onerror = () => reject(r.error);
  });
  return _dbPromise;
}

function _req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function _store(name, mode = 'readonly') {
  const d = await openDB();
  return d.transaction(name, mode).objectStore(name);
}

const dbAll = async (n) => _req((await _store(n)).getAll());
const dbGet = async (n, k) => _req((await _store(n)).get(k));
// Успех запроса ещё не означает, что вся транзакция записана на диск.
function dbWrite(d, tables, run) {
  return new Promise((resolve, reject) => {
    const tx = d.transaction(tables, 'readwrite');
    let value;
    tx.oncomplete = () => resolve(value);
    tx.onabort = () => reject(tx.error || new Error('Изменения не сохранены'));
    const fail = (err) => { try { tx.abort(); } catch {} reject(err); };
    try { run(tx, (result) => { value = result; }, fail); } catch (e) { fail(e); }
  });
}
function noteWrite(t) {
  _writeMetaEntries(t.objectStore('meta'), { dataVersion: _nextDataVersion });
}
async function dbMutate(n, method, v, k) {
  const dirty = ['orders', 'expenses', 'photos'].includes(n);
  return dbWrite(await openDB(), dirty ? [n, 'meta'] : [n], (tx, done) => {
    const store = tx.objectStore(n);
    const req = method === 'put' ? store.put(indexedRecord(n, v), k)
      : method === 'delete' ? store.delete(v) : store.clear();
    req.onsuccess = () => done(req.result);
    if (dirty) noteWrite(tx);
  });
}
const dbPut = (n, v, k) => dbMutate(n, 'put', v, k);
const dbDel = (n, k) => dbMutate(n, 'delete', k);
const dbClear = (n) => dbMutate(n, 'clear');
const dbCount = async (n) => _req((await _store(n)).count());

// Изменение одного поля в старых данных. Маркер, предыдущие значения и записи
// сохраняются вместе, в том числе при одновременном запуске в двух окнах.
async function dbBackfillOnce({table,field,value,matches,flag,historyKey,requires}) {
  return dbWrite(await openDB(), [table,'meta','safety'], (tx,done,fail) => {
    const meta = tx.objectStore('meta');
    const ready = requires && meta.get(requires);
    const applied = meta.get(flag);
    applied.onsuccess = () => {
      if (applied.result || (ready && !ready.result)) return done(0);
      const store = tx.objectStore(table);
      const all = store.getAll();
      all.onsuccess = () => {
        try {
          const previous = [];
          for (const row of all.result) {
            if (!matches(row)) continue;
            previous.push({ id:row.id, [field]:row[field] });
            store.put({ ...row, [field]:value });
          }
          if (previous.length) {
            tx.objectStore('safety').put({ at:Date.now(), previous }, historyKey);
            noteWrite(tx);
          }
          meta.put(true, flag);
          done(previous.length);
        } catch (e) { fail(e); }
      };
    };
  });
}

function backfillDirect() {
  return dbBackfillOnce({
    table:'orders', field:'channel', value:'direct', requires:'repeatsMarked',
    flag:'directBackfilled', historyKey:'direct157',
    matches:o=>!o.leadSource && !o.isRepeat && !o.isWarranty && !o.repeatOf && !o.warrantyOf &&
      (o.channel == null || o.channel === '' || o.channel === 'unknown'),
  });
}

async function dbActiveOrders() {
  const ix = (await _store('orders')).index('status');
  return (await Promise.all(['open','sd'].map(s => _req(ix.getAll(s))))).flat();
}
async function dbPhotoCounts() {
  const ix = (await _store('photos')).index('queue');
  return Promise.all([_req(ix.count(0)), _req(ix.count(1))]);
}
const dbByIndex = async (n, i, v) => _req((await _store(n)).index(i).getAll(v));

// Выезд, закрытие и покупка заявки могут попасть в разные месяцы.
async function reportData(from, until) {
  const db=await openDB();
  const tx=db.transaction(['orders','expenses']);
  const range=IDBKeyRange.bound(+from,+until,false,true);
  const orders=tx.objectStore('orders');
  // На небольшой базе одна выборка дешевле трёх пересекающихся наборов.
  const [total, inRange] = await Promise.all([_req(orders.count()),_req(orders.index('createdAt').count(range))]);
  const [lists,expenses,openNow,sdNow]=await Promise.all([
    inRange*2>=total ? Promise.all([_req(orders.getAll())])
      : Promise.all(['createdAt','end','paidAt'].map(key=>_req(orders.index(key).getAll(range)))),
    _req(tx.objectStore('expenses').index('date').getAll(range)),
    _req(orders.index('status').count('open')), _req(orders.index('status').count('sd')),
  ]);
  const byId=new Map();
  for (const list of lists) for (const o of list) byId.set(o.id,o);
  return {orders:[...byId.values()],expenses,openNow,sdNow};
}

async function dbSavePhoto(photo) {
  return dbWrite(await openDB(), ['orders','photos','meta'], (tx, done, fail) => {
    const req = tx.objectStore('orders').getKey(photo.orderId);
    req.onsuccess = () => {
      if (!req.result) return fail(new Error('Заявка была удалена'));
      tx.objectStore('photos').add(indexedRecord('photos', photo));
      noteWrite(tx);
    };
  });
}

// Восстановление и контрольная копия атомарны, в том числе при нехватке места.
async function dbReplaceAll(data, meta, protect = false, expectedVersion) {
  const tables = ['orders','expenses','photos'];
  return dbWrite(await openDB(), [...tables, 'meta', 'safety'], (tx, done, fail) => {
    const m = tx.objectStore('meta');
    const write = () => {
      try {
        for (const n of tables) {
          const s = tx.objectStore(n); s.clear();
          for (const v of data[n] || []) s.put(indexedRecord(n,v));
        }
        _writeMetaEntries(m, meta || {});
      } catch (e) { fail(e); }
    };
    if (!protect) return write();
    const snapshot = { at:Date.now(), app:'master-zayavki', format:1 };
    const reads = [...tables.map(n => [n,tx.objectStore(n).getAll()]),
      ['nextNum',m.get('nextNum')], ['version',m.get('dataVersion')], ['pendingDeletes',m.get('pendingDeletes')],
      ['directBackfilled',m.get('directBackfilled')],
      ['directExpensesBackfilled',m.get('directExpensesBackfilled')]];
    let count = reads.length;
    for (const [k, req] of reads) req.onsuccess = () => {
      snapshot[k] = req.result;
      if (--count) return;
      if (expectedVersion !== undefined && (snapshot.version || 0) !== expectedVersion)
        return fail(new Error('Заявки изменились. Проверьте копию ещё раз'));
      if (tables.some(n => snapshot[n].length)) {
        const paths = snapshot.photos.map(p => p.remotePath).filter(Boolean);
        tx.objectStore('safety').put(snapshot,'last');
        m.put({ at:snapshot.at, count:snapshot.orders.length, paths }, 'safetyInfo');
      }
      write();
    };
  });
}

const getMeta = (k) => dbGet('meta', k);
const setMeta = (k, v) => dbPut('meta', v, k);

function _writeMetaEntries(store, entries) {
  for (const [key, value] of Object.entries(entries)) {
    if (typeof value !== 'function') {
      store.put(value, key);
      continue;
    }
    const current = store.get(key);
    current.onsuccess = () => store.put(value(current.result), key);
  }
}

async function setMetaEntries(entries) {
  const d = await openDB();
  return new Promise((resolve, reject) => {
    const t = d.transaction('meta', 'readwrite');
    t.oncomplete = () => resolve();
    t.onabort = () => reject(t.error || new Error('Не удалось записать настройки'));
    _writeMetaEntries(t.objectStore('meta'), entries);
  });
}

function uid() {
  return (self.crypto && crypto.randomUUID) ? crypto.randomUUID()
    : Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

// Новая заявка: номер выдаётся и заявка записывается одной операцией — два быстрых нажатия не дадут один номер дважды
async function dbCreateOrder(rec) {
  const d = await openDB();
  return new Promise((resolve, reject) => {
    const t = d.transaction(['orders', 'meta'], 'readwrite');
    const m = t.objectStore('meta');
    const g = m.get('nextNum');
    g.onsuccess = () => {
      const n = g.result || 1;
      rec.num = n;
      m.put(n + 1, 'nextNum');
      t.objectStore('orders').add(indexedRecord('orders', rec));
      noteWrite(t);
    };
    t.oncomplete = () => resolve(rec);
    t.onerror = () => reject(t.error || new Error('Не удалось сохранить заявку'));
    t.onabort = () => reject(t.error || new Error('Заявка не сохранилась'));
  });
}

// Правки формы и распознавания применяются к последней сохранённой версии заявки.
const dbUpdateOrder = (id, update) => _updateRecord('orders', id, update);
const dbUpdatePhoto = (id, update, options) => _updateRecord('photos', id, update, options);
const dbUpdateExpense = (id, update) => _updateRecord('expenses', id, update);

function dbConfirmPhotoUpload(photo, path) {
  return _updateRecord('photos', photo.id, (current) => {
    if (current.blobRevision !== photo.blobRevision || !current.blob) return null;
    return { ...current, uploaded: 1, remotePath: path };
  }, { photoUploaded: true });
}

async function _updateRecord(table, id, update, { photoUploaded = false, localOnly = false } = {}) {
  const d = await openDB();
  return new Promise((resolve, reject) => {
    const t = d.transaction(localOnly ? table : [table, 'meta'], 'readwrite');
    const store = t.objectStore(table);
    const request = store.get(id);
    let result;
    request.onsuccess = () => {
      const current = request.result;
      if (!current) return;
      try {
        const next = update(current);
        if (next) {
          store.put(indexedRecord(table,next));
          if (!localOnly && !photoUploaded) noteWrite(t);
          if (photoUploaded) {
            const entries = { dataVersion: _nextDataVersion };
            const previousPath = current.remotePath;
            if (previousPath && previousPath !== next.remotePath) {
              entries.pendingDeletes = (list) => _enqueuePhotoDelete(list, previousPath);
            }
            _writeMetaEntries(t.objectStore('meta'), entries);
          }
        }
        result = next || current;
      } catch (e) {
        t.abort();
        reject(e);
      }
    };
    t.oncomplete = () => resolve(result);
    t.onabort = () => reject(t.error || new Error('Не удалось сохранить изменения'));
  });
}

// Отметка «данные изменились, надо отправить на Диск».
const _nextDataVersion = (current) => (current || 0) + 1;
async function markDirty() {
  let version;
  await setMetaEntries({ dataVersion: (current) => {
    version = _nextDataVersion(current);
    return version;
  } });
  return version;
}

// Удалённое фото стирается с Диска не сразу, а через 14 дней: на него ещё ссылаются прошлые копии в «Истории».
async function addPendingDelete(path) {
  if (!path) return;
  await setMetaEntries({ pendingDeletes: (list) => _enqueuePhotoDelete(list, path) });
}

function _enqueuePhotoDelete(current, path) {
  const list = current || [];
  if (!list.some((x) => (x.path || x) === path)) list.push({ path, at: Date.now() });
  return list;
}

// Удаляем запись и ставим в очередь путь из той же версии фото, которую удалили.
async function dbRemovePhoto(id) {
  const d = await openDB();
  return new Promise((resolve, reject) => {
    const t = d.transaction(['photos', 'meta'], 'readwrite');
    const photos = t.objectStore('photos');
    const request = photos.get(id);
    request.onsuccess = () => {
      const photo = request.result;
      if (!photo) return;
      photos.delete(id);
      noteWrite(t);
      if (photo.remotePath) {
        _writeMetaEntries(t.objectStore('meta'), {
          pendingDeletes: (list) => _enqueuePhotoDelete(list, photo.remotePath),
        });
      }
    };
    t.oncomplete = () => resolve();
    t.onabort = () => reject(t.error || new Error('Не удалось удалить фото'));
  });
}

// В корзине лежат и карточка, и снимки. В обычную выгрузку они не входят.
async function trashOrder(id) {
  return dbWrite(await openDB(), ['orders','photos','trash','meta'], (tx,done,fail) => {
    const orders = tx.objectStore('orders'), photos = tx.objectStore('photos');
    const order = orders.get(id), images = photos.index('orderId').getAll(id);
    images.onsuccess = () => {
      if (!order.result) return fail(new Error('Заявка уже удалена'));
      const until = Date.now() + 14 * 864e5;
      tx.objectStore('trash').add({id, until, order:order.result, photos:images.result});
      for (const p of images.result) photos.delete(p.id);
      orders.delete(id);
      noteWrite(tx);
    };
  });
}
async function undoTrash(id) {
  return dbWrite(await openDB(), ['orders','photos','trash','meta'], (tx,done,fail) => {
    const trash = tx.objectStore('trash'), rec = trash.get(id);
    const meta = tx.objectStore('meta'), num = meta.get('nextNum');
    num.onsuccess = () => {
      const item = rec.result;
      if (!item || Date.now() >= item.until) return fail(new Error('Срок хранения истёк'));
      const order = item.order;
      const numbers = tx.objectStore('orders').getAll();
      numbers.onsuccess = () => {
        if (numbers.result.some(o=>o.id===id)) return fail(new Error('Заявка уже есть в телефоне'));
        if (numbers.result.some(o=>o.num===order.num)) order.num=num.result || 1;
        meta.put(Math.max(num.result || 1, order.num+1), 'nextNum');
        order.updatedAt = Date.now();
        tx.objectStore('orders').add(indexedRecord('orders',order));
        for (const p of item.photos) tx.objectStore('photos').add(indexedRecord('photos',p));
        if (item.photos.length) meta.put(true, 'photosNeedCheck');
        trash.delete(id);
        noteWrite(tx);
      };
    };
  });
}
async function purgeExpiredTrash() {
  return dbWrite(await openDB(), ['trash','meta'], tx => {
    const store = tx.objectStore('trash');
    const req = store.index('until').getAll(IDBKeyRange.upperBound(Date.now()));
    req.onsuccess = () => {
      if (!req.result.length) return;
      const paths = [];
      for (const entry of req.result) {
        paths.push(...entry.photos.map(p=>p.remotePath).filter(Boolean));
        store.delete(entry.id);
      }
      _writeMetaEntries(tx.objectStore('meta'), {
        pendingDeletes: list => paths.reduce(_enqueuePhotoDelete, list || []),
      });
    };
  });
}

// Сразу включаем все закрытия сегодня и вчера, чтобы суммы за день были точными.
async function dbRecentClosed() {
  const index = (await _store('orders')).index('end');
  const yesterday = new Date();
  yesterday.setHours(0,0,0,0); yesterday.setDate(yesterday.getDate()-1);
  const boundary = +yesterday;
  const recent = _req(index.getAll(IDBKeyRange.lowerBound(boundary)));
  const older = new Promise((resolve,reject) => {
    const rows = [];
    const cursor = index.openCursor(IDBKeyRange.bound(1,boundary,true,true),'prev');
    cursor.onerror = () => reject(cursor.error);
    cursor.onsuccess = () => {
      const c = cursor.result;
      if (!c || rows.length === 50) return resolve(rows);
      rows.push(c.value); c.continue();
    };
  });
  return (await Promise.all([recent,older])).flat();
}

// Расчёты по заявке
function orderCosts(o) {
  return (o.costs || []).reduce((s, c) => s + (Number(c.amount) || 0), 0);
}
function leadCost(o) {
  const source = o.leadSource;
  if (source?.mode === 'manual') return Math.max(0, Number(source.amount) || 0);
  if (source?.mode !== 'percent' || o.status !== 'closed') return 0;
  const base = Math.max(0, (Number(o.income) || 0) - orderCosts(o));
  const rate = Math.max(0, Math.min(100, Number(source.rate) || 0));
  return Math.round(base * rate) / 100;
}
function leadCostDate(o) {
  return o.leadSource?.mode === 'manual' ? o.leadSource.paidAt || o.createdAt : o.closedAt;
}
function orderNet(o) {
  return (Number(o.income) || 0) - orderCosts(o) - leadCost(o);
}

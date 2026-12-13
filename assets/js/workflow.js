'use strict';

function moneyValue(input) {
  const raw = String(input ?? '').trim().replace(/\s*₽$/, '');
  if (!raw) return 0;
  if (!/^(?:\d+|\d{1,3}(?:[\s\u00a0]\d{3})+)(?:[.,]\d{1,2})?$/.test(raw)) return null;
  const amount = Number(raw.replace(/\s/g,'').replace(',','.'));
  return Number.isSafeInteger(Math.round(amount*100)) ? amount : null;
}
function validAmounts(fields) {
  const invalid = fields.find(f => moneyValue(f.value) === null);
  if (!invalid) return true;
  invalid.focus();
  invalid.setCustomValidity('Введите сумму без минуса, например 2 500,50');
  invalid.reportValidity();
  invalid.addEventListener('input',()=>invalid.setCustomValidity(''),{once:true});
  return false;
}

function warrantyInDays(closedAt,n) {
  const end=new Date(closedAt);
  const day=end.getDate();
  end.setDate(1);
  end.setMonth(end.getMonth()+n);
  const last=new Date(end.getFullYear(),end.getMonth()+1,0).getDate();
  end.setDate(Math.min(last,day));
  return Math.round((end-closedAt)/864e5);
}

function sdReminderCard(o) {
  const when = o.sd.followUp === toDateInput(Date.now()) ? 'Сегодня' : 'Просрочено';
  return `<a class="item sd-link late" href="#/order/${o.id}">
    <b>${esc(o.name || o.phone || '№'+o.num)}</b> · ${esc(o.sd.part || o.sd.what || o.device)}
    <div class="small muted">${when} · ${esc(shortAddress(o))}</div></a>`;
}
function sdDetails(o) {
  const sd=o.sd || {};
  return `<div class="card">
    <div class="row"><b class="grow">Контроль СД</b><button class="link" id="sdReminder">Изменить</button></div>
    ${sd.part ? '<div>Жду · '+esc(sd.part)+'</div>' : ''}
    <div class="small muted">${sd.followUp ? 'Связаться '+esc(fmtDate(new Date(sd.followUp+'T12:00').getTime(),false))
      : 'Назначьте дату следующего звонка'}</div>
    ${sd.followUp ? '<button class="link" id="sdDone">Связался · убрать напоминание</button>' : ''}
  </div>`;
}
function orderTools(o,history) {
  const paid=history.filter(x=>x.status==='closed').reduce((n,x)=>n+(Number(x.income)||0),0);
  return `<div class="card order-tools">
    <div class="quick-actions">
      ${isActive(o.status)?'<button type="button" class="btn sec" id="moveVisit">Перенести выезд</button>':''}
      <button type="button" class="btn sec" id="makeMessage">Сообщение клиенту</button>
    </div>
    ${history.length ? `<details class="fold client-history">
      <summary><h2>История клиента</h2><span class="fold-note">${history.length} · ${money(paid)}</span></summary>
      <p class="note">Другие заявки по этому телефону. Нажмите на ремонт, чтобы открыть его фото и отчёт.</p>
      ${history.map(x=>`<a class="item" data-history-id="${x.id}" href="#/order/${x.id}">
        <div class="row"><b class="grow">№${x.num} · ${esc(x.device || x.model || STATUS[x.status])}</b>
          <span>${x.status==='closed'?money(x.income):esc(STATUS[x.status])}</span></div>
        <div class="small muted">${esc(fmtDate(x.closedAt||x.createdAt,false))} · ${esc(x.workDone || x.problem || x.address)}</div>
        ${onWarranty(x)?'<div class="small pos">Гарантия до '+new Date(warEndOf(x)).toLocaleDateString('ru-RU')+'</div>':''}
      </a>`).join('')}
    </details>`:''}
  </div>`;
}
async function moveVisit(o,save) {
  const now=new Date(), tomorrow=new Date();
  tomorrow.setDate(tomorrow.getDate()+1);
  const [day,clock]=visitFormValue(o).split('T');
  const result=await formDialog('Перенести выезд',`
    <div class="chips">
      <button type="button" class="chip" data-day="${toDateInput(now)}">Сегодня</button>
      <button type="button" class="chip" data-day="${toDateInput(tomorrow)}">Завтра</button>
    </div>
    <div class="field"><label>Дата</label><input class="input" type="date" name="day" required value="${esc(day||toDateInput(now))}"></div>
    <div class="field"><label>Время · можно оставить пустым</label><input class="input" type="time" name="clock" value="${esc(clock)}"></div>
    <div class="move-hint small" role="status"></div>`,d=>{
      const {day,clock}=$('form',d).elements;
      let seq=0;
      const check=async()=>{
        const ticket=++seq;
        const visits=await visitConflicts(day.value+(clock.value?'T'+clock.value:''),o.id);
        if (ticket===seq) $('.move-hint',d).innerHTML=visits.map(({o:x,near,time})=>
          `<p class="${near?'neg':'muted'}">${near?'Близко · ':''}${time?hhmm(time):'Без времени'} · ${esc(shortAddress(x)||x.name||'№'+x.num)}</p>`).join('');
      };
      $$('[data-day]',d).forEach(b=>b.onclick=()=>{day.value=b.dataset.day;check();});
      day.onchange=clock.onchange=check;check();
    },'Перенести');
  if (!result) return;
  const val=result.day+(result.clock?'T'+result.clock:'');
  if ((await visitConflicts(val,o.id)).some(x=>x.near) && !confirm('Рядом по времени есть другой выезд. Всё равно перенести?')) return;
  if (await save(visitFields(val))) toast('Выезд перенесён · '+visitLabel(visitFields(val)));
}
async function clientMessage(o) {
  const day=visitDate(o);
  const when=day ? ' '+new Date(day+'T12:00').toLocaleDateString('ru-RU',{day:'numeric',month:'long'})+
      (visitTimestamp(o)?' в '+hhmm(o.visitAt):'') : '';
  const variants={
    'Выезд': 'Здравствуйте! Подтверждаю выезд'+when+'. Перед выездом позвоню.',
    'Перенос':'Здравствуйте! Предлагаю перенести выезд'+(when?' на'+when:' на другой день')+'. Вам удобно?',
    'Готово':'Здравствуйте! Ремонт завершён. Когда вам будет удобно принять технику?',
  };
  const labels=Object.keys(variants);
  const initial=o.status==='closed'?'Готово':'Выезд';
  const msg=await formDialog('Сообщение клиенту',`<div class="chips">${labels.map(k=>`<button type="button" class="chip ${k===initial?'on':''}">${k}</button>`).join('')}</div>
    <textarea class="input" name="text" rows="5" aria-label="Текст сообщения">${esc(variants[initial])}</textarea>
    <p class="note">Текст скопируется. Отправить его можно вручную.</p>`,d=>{
      const buttons=$$('.chip',d);
      buttons.forEach(b=>b.onclick=()=>{
        $('textarea',d).value=variants[b.textContent];buttons.forEach(x=>x.classList.toggle('on',x===b));
      });
    },'Скопировать');
  if (msg?.text) toast(await copyText(msg.text)?'Текст скопирован':'Не удалось скопировать');
}
function bindOrderTools(o,save) {
  const history=$('.client-history');
  if (history) history.ontoggle=async()=>{
    if (!history.open || history.dataset.loaded) return;
    history.dataset.loaded='1';
    for (const link of $$('[data-history-id]',history)) {
      const photos=await dbByIndex('photos','orderId',link.dataset.historyId);
      if (!link.isConnected) break;
      if (!photos.length) continue;
      const strip=document.createElement('div');
      strip.className='history-photos small muted';
      for (const p of photos.filter(p=>p.blob).slice(0,4)) {
        const img=new Image();
        img.loading='lazy'; img.alt='';
        img.src=URL.createObjectURL(p.thumb || p.blob);
        historyUrls.push(img.src);
        strip.append(img);
      }
      strip.append('Фото · '+photos.length);
      link.append(strip);
    }
  };
  const move=$('#moveVisit');
  if (move) move.onclick=()=>moveVisit(o,save);
  $('#makeMessage').onclick=()=>clientMessage(o);
  if ($('#sdReminder')) $('#sdReminder').onclick=()=>$('[data-a=sd]').click();
  if ($('#sdDone')) $('#sdDone').onclick=()=>save({sd:{...o.sd,followUp:''}});
}

function reportBasis(o) {
  return JSON.stringify([o.status,o.closedAt,o.income,o.costs,o.workDone,o.warrantyDays,o.warrantyMonths,
    o.diagOnly,o.leadSource,o.sd?.advance]);
}
async function makeThumb(blob) {
  const small=await compressImage(blob,224,0.68,true).catch(()=>null);
  return small && small.size<blob.size ? small : null;
}
async function fillThumbs(photos,box) {
  for (const p of photos) {
    if (!box.isConnected || document.hidden) return;
    if (p.thumb || !p.blob || p.blob.size<40000) continue;
    await _sleep(80);
    if (!box.isConnected) return;
    const thumb=await makeThumb(p.blob);
    if (thumb) await dbUpdatePhoto(p.id,current=>current.blobRevision===p.blobRevision ? {...current,thumb}:null,{localOnly:true});
  }
}

async function previewBackup(d, replace, name, local) {
  validateDump(d);
  const pictures=d.photos || [];
  const packed=pictures.filter(p=>p.inlinePhoto || p.archiveBlob || p.blob).length;
  const remote=pictures.filter(p=>p.remotePath && !p.inlinePhoto && !p.archiveBlob && !p.blob);
  let check='';
  if (remote.length) {
    check='Нужен Диск для '+remote.length+' фото. Наличие файлов не проверено.';
    const token=await getMeta('ydToken');
    if (token && navigator.onLine) {
      try {
        const missing=await _missingPhotoFiles(token,remote);
        check='На Диске найдено '+(remote.length-missing.size)+' из '+remote.length+' фото. Проверены имена файлов.';
      } catch { check='Нет доступа к Диску. Наличие '+remote.length+' фото не проверено.'; }
    }
  }
  const summary=x=>'Заявки '+x.orders.length+' · расходы '+(x.expenses||[]).length+' · фото '+(x.photos||[]).length;
  const date=d.at || Date.parse(d.exportedAt);
  return formDialog(replace?'Заменить данные телефона?':'Копия читается',`
    <b>${esc(name)}</b> ${date ? '· '+esc(fmtDate(date)) : ''}
    <p class="small">${summary(d)}</p>
    ${packed ? '<p class="small">Внутри копии '+packed+' фото.</p>' : ''}
    ${check ? '<p class="note">'+check+'</p>' : ''}
    ${replace ? `<b>Сейчас на телефоне</b><p class="small">${summary(local)}</p>
    <p class="small">Предыдущая база останется в настройках до следующей замены. Черновики в копию не входят.</p>
    ${name!=='Яндекс Диск' ? '<p class="small warn-text">Отправка на Диск будет приостановлена до сравнения копий.</p>':''}`
    : '<p class="small">Данные телефона не меняются.</p>'}`,null,replace?'Заменить':'Готово');
}

async function restoreLocal(backup,rollback=false) {
  const version=(await getMeta('dataVersion'))||0;
  const local=await buildDump();
  if (!await previewBackup(backup.dump,true,rollback?'До замены':'Из файла',local)) return;
  await restoreDump(backup.dump,false,backup.enc,version,rollback);
  state.search='';state.filter='all';
  toast('Восстановлено. Проверьте копию на Диске в настройках',5500);
  go('#/orders');
}
let backupTask=false;
function bindBackups(saveFile) {
  const run=async (button,task)=>{
    if (backupTask || comparingDisk) { toast('Дождитесь завершения проверки');return; }
    backupTask=true; button.disabled=true;
    try { await task(); } catch(err) { toast(err.message,6500); }
    finally { backupTask=false; button.disabled=false; }
  };
  const full=$('#fullArchive');
  full.onclick=()=>run(full,async()=>{
    if (!await hasPassword()) throw new Error('Сначала задайте пароль');
    if (!confirm('Собрать все фотографии в один зашифрованный файл? Оставьте приложение открытым.')) return;
    try {
      const file=await withDiskSyncLock(()=>fullArchive(askCopyPassword,(i,n)=>{full.textContent='Фото '+i+' из '+n;}));
      saveFile(file);toast('Полный архив подготовлен');
    } finally { full.textContent='Полный архив с фото'; }
  });
  for (const id of ['verifyFile','restore']) {
    const input=$('#'+id);
    input.onchange=()=>{
      const file=input.files[0];input.value='';if (!file) return;
      run(input,async()=>{
        toast('Читаю копию…');
        const backup=await readBackupFile(file,askCopyPassword);
        if (id==='restore') await restoreLocal(backup);
        else await previewBackup(backup.dump,false,'Из файла');
      });
    };
  }
  const verify=$('#verifyDisk');
  if (verify) verify.onclick=()=>run(verify,async()=>{
    const backup=await downloadDiskBackup(askCopyPassword);
    if (!backup) throw new Error('На Диске нет копии');
    await previewBackup(backup.dump,false,'Яндекс Диск');
  });
  const undo=$('#undoRestore');
  if (undo) undo.onclick=()=>run(undo,async()=>{
    const dump=await dbGet('safety','last');
    if (!dump) throw new Error('Не найдена предыдущая копия');
    await restoreLocal({dump},true);
  });
  const box=$('#trashItems');
  const renderTrash=async()=>{
    const items=(await dbAll('trash')).filter(x=>x.until>Date.now()).sort((a,b)=>b.until-a.until);
    if (!box.isConnected) return;
    box.innerHTML=items.map(({order:o,until,photos})=>`
      <div class="trash-entry"><b>№${o.num} · ${esc(o.name || o.device)}</b>
      <div class="small muted">${esc(shortAddress(o))} · фото ${photos.length}<br>До ${esc(fmtDate(until))}</div>
      <button class="link" data-undo="${esc(o.id)}">Вернуть заявку</button></div>`).join('') || '<p class="muted">Корзина пуста</p>';
    $$('[data-undo]',box).forEach(btn=>btn.onclick=()=>run(btn,async()=>{
      await undoTrash(btn.dataset.undo);
      changed();toast('Заявка возвращена');go('#/order/'+btn.dataset.undo);
    }));
  };
  const fold=box.closest('details');
  fold.addEventListener('toggle',()=>{if (fold.open) renderTrash();});
  if (fold.open) renderTrash();
}

function profitSeries(orders,expenses,months) {
  const values=new Map(months.map(m=>[m,0]));
  const add=(date,v)=>{
    if (!date) return;
    const key=monthKey(date);
    if (values.has(key)) values.set(key,values.get(key)+v);
  };
  for (const o of orders) {
    if (o.status==='closed') add(o.closedAt,(Number(o.income)||0)-orderCosts(o));
    if (o.leadSource) add(leadCostDate(o),-leadCost(o));
  }
  for (const e of expenses) add(e.date,-e.amount);
  return [...values.values()];
}
function compareProfit(current,previous,month) {
  const delta=Math.round((current-previous)*100)/100;
  const pct=previous>0 ? ' · '+(delta>0?'+':'')+Math.round(delta/previous*100)+'%' : '';
  return `<div class="small comparison"><span class="muted">${esc(monthName(month))} · ${money(previous)}</span>
    <b class="${delta<0?'neg':'pos'}">${delta>0?'+':''}${money(delta)}${pct}</b></div>`;
}
function sourceCard(r) {
  const net=r.income-r.parts-r.fees;
  const rate=n=>r.received? Math.round(100*n/r.received)+'%':'—';
  const unit=n=>n && r.acquisition ? money(r.acquisition/n) : '—';
  const roi=r.acquisition && r.fresh ? Math.round((r.margin-r.acquisition)/r.acquisition*100)+'%' : '—';
  const marketing=r.key==='direct'||!r.own;
  return `<div class="source-result">
    <div class="source-result-head"><b>${esc(r.name)}</b><b class="${net<0?'neg':'pos'}">${money(net)}</b></div>
    <div class="small muted">Получено ${r.received} · Закрыто ${r.closed}</div>
    <div class="small muted">Оплата ${money(r.income)} · Запчасти ${money(r.parts)}</div>
    ${marketing?`<div class="small">${r.own?'Расходы на Директ':'Партнёру'} ${money(r.fees)}</div>`:''}
    <details class="fold source-details"><summary><span class="grow">Итоги обращений</span><span class="small">Новых с оплатой · ${r.paid}</span></summary>
      <div class="stat small">
        <span>Новые заявки</span><b>${r.fresh}</b>
        <span>Повторные · гарантии</span><b>${r.repeats} · ${r.warranties}</b>
        <span>Отказ</span><b>${r.refused} · ${rate(r.refused)}</b>
        <span>Отмена</span><b>${r.cancelled} · ${rate(r.cancelled)}</b>
        <span>В работе и на СД</span><b>${r.active}</b>
        ${marketing ? `<div class="sep"></div>
        <span>За новую заявку</span><b>${unit(r.fresh)}</b>
        <span>За оплаченный ремонт</span><b>${unit(r.paid)}</b>
        <span>Окупаемость привлечения</span><b>${roi}</b>` : ''}
      </div>
      ${marketing ? `<p class="note small">Только новые заявки за период. Из выручки по ним вычитаются запчасти и привлечение. Остаток делится на расходы на привлечение. Общие расходы не входят. Пока ремонты открыты, итог предварительный.</p>`:''}
      ${r.key==='direct'?'<p class="note small">Для новых заявок по умолчанию выбран «Яндекс Директ». Если клиент пришёл из другого источника, измените его в заявке. Бюджет берётся из расходов на Директ.</p>':''}
    </details>
  </div>`;
}
function deviceAnalysis(orders,month,s) {
  const rows=new Map();
  const group=d=>{
    const key=d || 'Не указано';
    if (!rows.has(key)) rows.set(key,{name:key,count:0,net:0,fees:0,leads:0});
    return rows.get(key);
  };
  for (const o of s.closed) {
    const r=group(o.device);r.count++;r.net+=(Number(o.income)||0)-orderCosts(o);
  }
  let leads=0;
  for (const o of orders) {
    if (o.leadSource && leadCost(o) && monthKey(leadCostDate(o))===month) group(o.device).fees+=leadCost(o);
    if (!o.leadSource && o.channel==='direct' && kindOf(o)==='new' && monthKey(o.createdAt)===month) {
      group(o.device).leads++;leads++;
    }
  }
  const ad=s.byCat[DIRECT_EXPENSE] || 0;
  if (ad && !leads) group('Директ без распределения').fees+=ad;
  if (!rows.size) return '';
  let allocated=0,seen=0;
  return `<details class="card fold"><summary><h2>Результат по технике</h2></summary>
    ${[...rows.values()].map(r=>{
      seen+=r.leads;
      const cumulative=leads ? Math.round(ad*100*seen/leads)/100 : 0;
      const fees=r.fees+cumulative-allocated;allocated=cumulative;
      const value=r.net-fees;
      return `<div class="source-result"><div class="row"><b class="grow">${esc(r.name)} · ${r.count}</b>
        <b class="${value<0?'neg':'pos'}">${money(value)}</b></div>
        <div class="small muted">После запчастей ${money(r.net)} · Привлечение ${money(fees)}</div></div>`;
    }).join('')}
    <p class="note">Оценка за месяц. Бюджет Директа распределён поровну между новыми заявками с указанным Директом. Оплата партнёрам привязана к технике в заявке. Прочие расходы не распределяются.</p>
  </details>`;
}

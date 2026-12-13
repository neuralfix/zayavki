// Из корня проекта: node --test tests/release-155.cjs (нужен Playwright с Chromium).
// Используется временный профиль и сервер на loopback. Удалённые запросы запрещены.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { chromium } = require('playwright');

test('Мои заявки · локальные сценарии', async t => {
  const files = /^(index\.html|version\.json|sw\.js|manifest\.webmanifest|streets\.json|entrances\.json|assets\/(js|css)\/[\w.-]+|icons\/[\w.-]+)$/;
  const server=http.createServer((req,res)=>{
    const f=new URL(req.url,'http://127.0.0.1/').pathname.slice(1) || 'index.html';
    if (!files.test(f) || !fs.existsSync(f)) return res.writeHead(404).end();
    const type=f.endsWith('.js')?'application/javascript':f.endsWith('.css')?'text/css':
      f.endsWith('.html')?'text/html':f.endsWith('.png')?'image/png':'application/json';
    res.writeHead(200,{'Content-Type':type+'; charset=utf-8'});res.end(fs.readFileSync(f));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const browser=await chromium.launch({channel:process.env.PW_CHANNEL || undefined,headless:true});
  t.after(()=>browser.close());
  const origin='http://127.0.0.1:'+server.address().port;
  const ctx=await browser.newContext({serviceWorkers:'block',timezoneId:'Asia/Yekaterinburg',locale:'ru-RU',
    viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin ? r.continue() : r.abort());
  const p=await ctx.newPage(),errors=[];
  p.setDefaultTimeout(4000);
  p.on('pageerror',e=>errors.push(e.message));p.on('dialog',d=>d.accept());
  await p.clock.setFixedTime(new Date('2026-12-14T05:10:00Z'));
  await p.goto(origin+'/#/today'); await p.waitForSelector('#todayDate');
  const route=hash=>p.evaluate(async hash=>{history.replaceState(null,'','#/'+hash);await route()},hash);
  const click=s=>p.locator(s).first().click();
  const fill=(s,v)=>p.locator(s).fill(v);
  const visible=s=>p.waitForSelector(s);
  const item=()=>p.evaluate(()=>dbGet('orders','a'));
  await t.test('Текст, суммы и гарантия',async()=>{
    assert.deepEqual(await p.evaluate(()=>{
      const a=parseOrderText('Телефон: 79123456789\nДата: 19.12\nВремя: 15:30');
      return [a.phone,toDTInput(a.visitAt),parseOrderText('завтра').visitDate,parseOrderText('завтра с 14 до 16').whenNote,
        moneyValue('2 500,50'),moneyValue('2.500,00'),moneyValue('-300'),warrantyInDays(+new Date(2026,0,31),1),warrantyInDays(+new Date(2024,0,31),1)];
    }),['+7 (912) 345-67-89','2026-12-19T15:30','2026-12-15','Когда: завтра с 14 до 16',2500.5,null,null,28,29]);
  });
  await t.test('Клиент, перенос, СД, повторный ремонт',async()=>{
    await p.evaluate(async()=>{
      const a={id:'a',num:1,status:'open',phone:fmtPhone('89000000000'),createdAt:Date.now(),updatedAt:Date.now(),name:'Тест',visitAt:+new Date(2026,11,14,13,30),device:'Телевизор'};
      const b={...a,num:2,id:'b',status:'closed',income:4500,createdAt:a.createdAt-864e5,closedAt:a.createdAt-30000,costs:[]};
      await dbReplaceAll({orders:[a,b]},{nextNum:3});
    });
    await route('order/a');await visible('.client-history');
    await click('#moveVisit');await click('dialog [data-day="2026-12-15"]');await click('dialog [type=submit]');
    await p.waitForFunction(async()=>visitFormValue(await dbGet('orders','a'))==='2026-12-15T13:30');
    await click('#makeMessage');assert.match(await p.inputValue('dialog textarea'),/15 декабря в 13:30/);await p.keyboard.press('Escape');
    await click('[data-a=sd]');await fill('dialog [name=part]','Шлейф');await fill('dialog [name=followUp]','2026-12-14');await click('dialog [type=submit]');
    await visible('#sdDone');await route('today');assert.match(await p.innerText('#view'),/Шлейф/);
    await route('order/a');await click('#sdDone');await p.waitForFunction(()=>!document.querySelector('#sdDone'));
    assert.equal((await item()).sd.followUp,'');
    await route('new/b/repeat');assert.equal(await p.inputValue('#orderName'),'Тест');
    assert.equal(await p.getAttribute('#kind .on','data-v'),'repeat');
    await click('#orderLead');await click('[data-channel=direct]');await p.waitForFunction(()=>!document.querySelector('dialog'));
    await click('#topSave');await visible('.ord-meta');
    const order=await p.evaluate(async()=>(await dbAll('orders')).find(x=>x.num===3));
    assert.deepEqual([order.isRepeat,order.repeatOf,order.channel],[true,'b','direct']);
  });
  await t.test('Черновик, проверка ввода, фото в отчёте, корзина',async()=>{
    await p.evaluate(async()=>{
      const c=document.createElement('canvas');c.width=200;c.height=100;
      const blob=await new Promise(r=>c.toBlob(r,'image/jpeg'));
      await dbSavePhoto({id:'photo',orderId:'a',blob,blobRevision:'photo',uploaded:0,createdAt:Date.now()});
    });
    await route('close/a');await fill('[name=income]','5100');await fill('.cost-row input:last-of-type','1100');
    await fill('[name=workDone]','Тест ремонта');await click('[data-u=m]');await fill('#warN','1');
    await fill('[name=date]','2026-01-31');await click('.ph[data-id]');await visible('#viewer:not([hidden])');
    await click('#viewer [data-a=x]');await p.waitForSelector('#viewer',{state:'hidden'});
    await route('today');await route('close/a');assert.equal(await p.inputValue('[name=income]'),'5100');
    await fill('[name=income]','2.500,00');await click('.close-bar button');assert.equal((await item()).status,'sd');
    await fill('[name=income]','5100');await click('.close-bar button');await visible('.ord-meta');
    const o=await item();assert.deepEqual([o.status,o.warrantyDays,o.workDone,o.costs[0].amount],['closed',28,'Тест ремонта',1100]);
    assert.equal(await p.evaluate(()=>localStorage.getItem('reportDraft-a')),null);
    await click('.more-act summary');await click('.more-act [data-a=del]');await visible('.search');
    assert.equal(await item(),undefined);assert.equal(await p.evaluate(()=>dbCount('photos')),0);
    await route('settings');await click('[data-fold=trash] summary');await click('[data-undo=a]');await visible('.ph[data-id]');
    assert.equal((await item()).status,'closed');
  });
  await t.test('Проверка копии, восстановление, пауза, возврат, полный архив',async()=>{
    const result=await p.evaluate(async()=>{
      await setPassword('test-password-only');
      const archive=await fullArchive(null,()=>{});
      const {dump,enc}=await readBackupFile(archive);
      const size=dump.photos[0].archiveBlob.size;
      const excluded=await dbCreateOrder({id:'late',status:'open',createdAt:Date.now()});
      await dbSavePhoto({id:'extra',orderId:excluded.id,blob:new Blob(['demo']),uploaded:0});
      let refused=false;
      try { await restoreDump({app:'master-zayavki',orders:[{id:'empty'}]},false); } catch { refused=true; }
      const unchanged=await dbCount('orders');
      await restoreDump(dump,false,enc);
      const restored=await dbGet('photos','photo');
      const q=await _pending();
      await setMeta('ydToken','fixture-only');
      const status=(await syncNow()).status;
      await setMeta('ydToken',null);
      const safety=await dbGet('safety','last');
      await restoreDump(safety,false,null,undefined,true);
      return [refused,unchanged,restored.blob.size===size,q.photos.length,status,await dbCount('orders'),await dbCount('photos')];
    });
    assert.deepEqual(result,[true,4,true,1,'paused',4,2]);
  });
  await t.test('Откат транзакции не подтверждает сохранение',async()=>{
    const result=await p.evaluate(async()=>{
      const put=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(...args){
        const r=put.apply(this,args);
        if(this.name==='orders')r.addEventListener('success',()=>this.transaction.abort(),{once:true});
        return r;
      };
      try {await dbPut('orders',{id:'a',status:'open'});return false;}catch{return true;}finally{IDBObjectStore.prototype.put=put;}
    });
    assert.equal(result,true);assert.equal((await item()).status,'closed');
  });
  await t.test('Доход, платные обращения и сравнение периодов',async()=>{
    const result=await p.evaluate(()=>{
      const a={status:'closed',income:5000,costs:[{amount:1200}],createdAt:Date.now(),closedAt:Date.now(),channel:'direct'};
      const orders=[a,{...a,isRepeat:true},{...a,isWarranty:true,income:0,costs:[]},{...a,status:'refused'},{...a,leadSource:{name:'Мастер',mode:'percent',rate:20}}];
      const expenses=[{date:Date.now(),category:DIRECT_EXPENSE,amount:900}];
      const rows=sourceStats(orders,expenses,'2026-12');
      const ad=rows.find(x=>x.key==='direct');
      const stats=monthStats(orders,expenses,'2026-12');
      return [ad.paid,ad.fresh,ad.refused,ad.acquisition,stats.partner,stats.profit,...profitSeries(orders,expenses,['2026-12']),rows.reduce((n,x)=>n+x.income-x.parts-x.fees,0)];
    });
    assert.deepEqual(result,[1,2,1,900,760,9740,9740,9740]);
    await route('report');await click('#sourceYear');await click('#sourcePrev');await click('#sourceMonth');
  });
  await t.test('Источник новой заявки, черновик, повторный клиент и старые записи',async()=>{
    await p.evaluate(async()=>{
      const old={id:'old',num:1,status:'closed',phone:fmtPhone('89000000000'),
        createdAt:Date.now()-86400000,closedAt:Date.now()-3600000,income:3500,costs:[]};
      await dbReplaceAll({orders:[old]},{nextNum:2});
    });
    const source=()=>p.innerText('#orderLead b');
    const save=async()=>{
      await click('#topSave');await visible('.ord-meta');
      return p.evaluate(()=>dbGet('orders',location.hash.split('/').pop()));
    };
    const choose=async key=>{
      await click('#orderLead');await click('[data-channel="'+key+'"]');
      await p.waitForFunction(()=>!document.querySelector('dialog'));
    };
    await route('new');
    assert.equal(await source(),'Яндекс Директ');
    assert.equal(await p.evaluate(()=>localStorage.getItem('newOrderDraft')),null);
    await fill('#orderName','Новый клиент');await route('today');await route('new');
    await fill('#orderPhone','89000000000');await visible('#kind [data-v=repeat].on');
    assert.equal(await source(),'Своя · без уточнения');
    await fill('#orderPhone','89000000001');await visible('#kind [data-v=new].on');
    assert.equal(await source(),'Яндекс Директ');
    const fresh=await save();assert.equal(fresh.channel,'direct');
    await route('new');await choose('referral');await fill('#orderName','Знакомый');
    await route('today');await route('new');assert.equal(await source(),'Рекомендация');
    assert.equal((await save()).channel,'referral');
    await route('new');assert.equal(await source(),'Яндекс Директ');
    await choose('unknown');await route('today');await route('new');
    assert.equal(await source(),'Своя · без уточнения');
    await click('#discardDraft');await p.waitForFunction(()=>document.querySelector('#discardDraft')?.hidden);
    assert.equal(await source(),'Яндекс Директ');
    await route('new/old');assert.equal(await source(),'Своя · без уточнения');
    assert.equal((await save()).channel,'unknown');
    await route('new/old/repeat');assert.equal(await source(),'Своя · без уточнения');
    assert.equal((await save()).channel,'unknown');
    await route('edit/old');assert.equal(await source(),'Своя · без уточнения');
    await fill('#orderName','Старый клиент');assert.equal((await save()).channel,undefined);
    const directCount=()=>p.evaluate(async()=>sourceStats(await dbAll('orders'),[],'2026-12')
      .find(x=>x.key==='direct')?.fresh || 0);
    assert.equal(await directCount(),1);
    await route('edit/'+fresh.id);await choose('other');assert.equal((await save()).channel,'other');
    assert.equal(await directCount(),0);
    await route('new');await fill('#orderName','От партнёра');
    await click('#orderLead');await click('#newPartner');await fill('#leadName','Мастер');
    await click('dialog button[type=submit]');await p.waitForFunction(()=>!document.querySelector('dialog'));
    const partner=await save();assert.equal(partner.leadSource.name,'Мастер');
    assert.equal(partner.channel,null);assert.equal(await directCount(),0);
  });
  await t.test('Старые свои заявки · однократное заполнение без изменения чужих источников и сумм',async()=>{
    const r=await p.evaluate(async()=>{
      const now=Date.now();
      const orders=[
        {status:'closed',closedAt:now,income:3500,costs:[{amount:550}],warrantyDays:30},
        {status:'sd',channel:'unknown'},{status:'cancelled',channel:null},{status:'refused',channel:''},
        {isRepeat:true},{isWarranty:true,channel:'unknown'},{repeatOf:'o1'},{warrantyOf:'o1'},
        {channel:'other'},{channel:'referral'},{channel:'direct'},{channel:'custom'},
        {leadSource:{name:'Мастер',mode:'percent',rate:25},channel:'unknown'},
        {leadSource:{name:'Диспетчер',mode:'manual',amount:500},channel:null}
      ].map((v,i)=>({id:'o'+(i+1),num:i+1,status:'open',createdAt:now-86400000,updatedAt:now-1000,...v}));
      const expenses=[{id:'ads',category:DIRECT_EXPENSE,amount:900,date:now}];
      await dbReplaceAll({orders,expenses},{directBackfilled:null,repeatsMarked:now,dataVersion:20,syncedVersion:20});
      const before=await dbAll('orders');
      const counts=await Promise.all([backfillDirect(),backfillDirect()]);
      const after=await dbAll('orders');
      const previous=(await dbGet('safety','direct157')).previous;
      const total=rows=>monthStats(rows,expenses,'2026-12').profit;
      const group=sourceStats(after,expenses,'2026-12').find(x=>x.key==='direct');
      return {counts,before,after,previous,version:await getMeta('dataVersion'),pending:(await _pending()).dataPending,
        sameProfit:total(before)===total(after),direct:[group.fresh,group.paid,group.income]};
    });
    assert.deepEqual(r.counts.sort(),[0,4]);
    assert.deepEqual(r.after,r.before.map(o=>o.num<=4?{...o,channel:'direct'}:o));
    assert.deepEqual(r.previous.map(x=>x.id),['o1','o2','o3','o4']);
    assert.deepEqual([r.version,r.pending,r.sameProfit,r.direct],[21,true,true,[5,1,3500]]);
  });
  await t.test('Старая копия · сначала повторы, затем Директ. Ручной выбор переживает восстановление',async()=>{
    const r=await p.evaluate(async()=>{
      const now=Date.now(),phone=fmtPhone('89000000000');
      const old={app:'master-zayavki',orders:[
        {id:'first',num:1,status:'closed',phone,createdAt:now-86400000,closedAt:now-5000},
        {id:'again',num:2,status:'open',phone,createdAt:now},
        {id:'war',num:3,status:'open',phone,isWarranty:true,createdAt:now}
      ]};
      await restoreDump(old,true);
      const original=await dbGet('orders','first'),repeat=await dbGet('orders','again'),war=await dbGet('orders','war');
      await dbUpdateOrder('first',o=>({...o,channel:'unknown'}));
      await migrateLegacyData();
      const dump=await buildDump();
      const backup=await readBackupFile(await fullArchive(null,()=>{}));
      await restoreDump(backup.dump,false,backup.enc);
      const safety=await dbGet('safety','last');
      const version=await getMeta('dataVersion');
      await migrateLegacyData();
      return [original.channel,repeat.isRepeat,repeat.channel,war.channel,dump.directBackfilled,
        safety.directBackfilled,(await dbGet('orders','first')).channel,await getMeta('syncPaused'),
        version===await getMeta('dataVersion')];
    });
    assert.deepEqual(r,['direct',true,undefined,undefined,true,true,'unknown','file',true]);
  });
  await t.test('Сбой при заполнении источников полностью отменяет запись и допускает повторную попытку',async()=>{
    const r=await p.evaluate(async()=>{
      const orders=[1,2].map(num=>({id:'a'+num,num,createdAt:Date.now(),status:'open'}));
      await dbReplaceAll({orders},{repeatsMarked:Date.now(),directBackfilled:null,dataVersion:30});
      const put=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(...args){
        const request=put.apply(this,args);
        if(this.name==='meta' && args[1]==='directBackfilled') request.onsuccess=()=>this.transaction.abort();
        return request;
      };
      let failed=false;
      try {await backfillDirect();} catch {failed=true;} finally {IDBObjectStore.prototype.put=put;}
      return [failed,await getMeta('directBackfilled'),await getMeta('dataVersion'),
        (await dbAll('orders')).every(o=>!o.channel),await backfillDirect(),await backfillDirect()];
    });
    assert.deepEqual(r,[true,null,30,true,2,0]);
  });
  await t.test('Расходы на Директ · исходные месяцы, окупаемость, отсутствие дублей и неизменная прибыль',async()=>{
    const r=await p.evaluate(async()=>{
      const nov=+new Date(2026,10,1,12),oct=+new Date(2026,9,1,12),dec=+new Date(2025,11,1,12);
      const orders=[nov,nov,oct].map((date,i)=>({id:'job'+i,num:i+1,status:'closed',channel:'direct',
        createdAt:date,closedAt:date+86400000,income:i===0?8000:6000,costs:[{amount:1000}]}));
      const expenses=[
        [nov,'Реклама',600],[nov,'Реклама',400],[nov,'Яндекс Директ',3000],[nov,'Колибри',500],
        [oct,'Реклама',1250],[oct,'Прочее',100],[dec,'Реклама',450.25],[dec,'Реклама на сайте',30]
      ].map(([date,category,amount],i)=>({id:'e'+i,date,category,amount,comment:'Расход '+i,
        monthly:i!==5,createdAt:Date.now(),updatedAt:Date.now()}));
      await dbReplaceAll({orders,expenses},{directBackfilled:true,directExpensesBackfilled:null,
        dataVersion:40,syncedVersion:40,repeatsMarked:Date.now()});
      const before=await buildDump();
      const counts=await Promise.all([backfillDirectExpenses(),backfillDirectExpenses()]);
      const after=await buildDump();
      const profit=data=>['2025-12','2026-10','2026-11'].map(key=>monthStats(orders,data,key).profit);
      const row=period=>sourceStats(orders,after.expenses,period).find(x=>x.key==='direct');
      const n=row('2026-11');
      return {counts,before,after,oldProfit:profit(before.expenses),profit:profit(after.expenses),
        costs:['2025','2026-10','2026-11','2026'].map(key=>row(key).acquisition),
        roi:sourceCard(n).includes('200%'),fee:n.fees,paid:n.paid,version:await getMeta('dataVersion'),
        pending:(await _pending()).dataPending,previous:(await dbGet('safety','directExpenses158')).previous};
    });
    assert.deepEqual(r.counts.sort(),[0,4]);
    assert.deepEqual(r.after.orders,r.before.orders);
    assert.deepEqual(r.after.expenses,r.before.expenses.map(e=>e.category==='Реклама'?{...e,category:'Яндекс Директ'}:e));
    assert.deepEqual(r.previous.map(e=>e.id),['e0','e1','e4','e6']);
    assert.deepEqual(r.profit,r.oldProfit);assert.equal(r.profit[2],7500);
    assert.deepEqual(r.costs,[450.25,1250,4000,5250]);
    assert.deepEqual([r.roi,r.fee,r.paid,r.version,r.pending,r.after.directExpensesBackfilled],[true,4000,2,41,true,true]);
  });
  await t.test('Реклама после переноса · сохраняется при перезапуске и восстановлении копии',async()=>{
    const result=await p.evaluate(async()=>{
      const old={app:'master-zayavki',orders:[],expenses:[{id:'ads',category:'Реклама',amount:400,date:Date.now()}]};
      await restoreDump(old,true);
      const first=await dbGet('expenses','ads');
      await dbPut('expenses',{...first,id:'other',category:'Реклама'});
      await migrateLegacyData();
      const copy=await readBackupFile(await fullArchive(null,()=>{}));
      await restoreDump(copy.dump,false,copy.enc);
      const safety=await dbGet('safety','last');
      const category=async()=> (await dbGet('expenses','other')).category;
      const manual=await category();
      await restoreDump(safety,false,null,undefined,true);
      return [first.category,manual,await category(),safety.directExpensesBackfilled,await getMeta('syncPaused')];
    });
    assert.deepEqual(result,['Яндекс Директ','Реклама','Реклама',true,'file']);
  });
  await t.test('Сбой переноса расходов · полная отмена и повторная попытка',async()=>{
    const result=await p.evaluate(async()=>{
      const expenses=['a','b'].map(id=>({id,category:'Реклама',amount:500,date:Date.now()}));
      await dbReplaceAll({expenses},{directExpensesBackfilled:null,dataVersion:50});
      const put=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(...args){
        const request=put.apply(this,args);
        if(this.name==='meta' && args[1]==='directExpensesBackfilled') request.onsuccess=()=>this.transaction.abort();
        return request;
      };
      let failed=false;
      try {await backfillDirectExpenses();} catch {failed=true;} finally {IDBObjectStore.prototype.put=put;}
      return [failed,await getMeta('directExpensesBackfilled'),await getMeta('dataVersion'),
        (await dbAll('expenses')).every(e=>e.category==='Реклама'),await backfillDirectExpenses(),await backfillDirectExpenses()];
    });
    assert.deepEqual(result,[true,null,50,true,2,0]);
  });
  assert.deepEqual(errors,[]);
});

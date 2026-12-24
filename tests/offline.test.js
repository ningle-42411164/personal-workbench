import test from 'node:test';import assert from 'node:assert/strict';import {IDBFactory} from 'fake-indexeddb';
import {createOfflineStore} from '../src/offline/store.js';import {createSyncStore} from '../src/sync/syncStore.js';
import {createSimpleItem,createImportantDate,createProject,createNote,createRoutine,createTodo,toggleTodo,validateWorkbenchData} from '../src/data/workbenchData.js';import {parseBackup,exportBackup} from '../src/data/achievements.js';import {setReminderDate,activeReminder,applyDueReminders,createReminderQueue} from '../src/data/reminders.js';
const data=items=>({schemaVersion:2,items});
test('脱机事务与含云数据库隔离，保存和提醒不生成同步队列',async t=>{
 const indexedDB=new IDBFactory(),offline=createOfflineStore({indexedDB}),cloud=createSyncStore({indexedDB,storage:{getItem:()=>null}});t.after(async()=>{await offline.close();await cloud.close()});
 const c=await cloud.read(),item=setReminderDate(createSimpleItem('waiting','隔离提醒'),'2026-11-20');
 let state=await offline.read();assert.deepEqual(state.data.items,[]);
 state=await offline.save(data([item]),state.revision,{reminderNow:new Date(2026,10,19).toISOString()});assert.equal(activeReminder(state.data.items[0]),true);assert.equal(state.outbox,undefined);assert.deepEqual((await cloud.read()).data,c.data);
 const completed=toggleTodo(state.data.items[0]);state=await offline.save(data([completed]),state.revision);state=await offline.save(data([toggleTodo(completed)]),state.revision);assert.equal(activeReminder(state.data.items[0]),false);
 await assert.rejects(offline.save(data([]),state.revision-1));assert.deepEqual((await offline.read()).data,state.data);
 assert.deepEqual(validateWorkbenchData(JSON.parse(JSON.stringify(state.data))),state.data);
 const peer=createOfflineStore({indexedDB});t.after(()=>peer.close());assert.deepEqual((await peer.read()).data,state.data);
});

test('八类回收记录、完成与历史数据在脱机重开和备份往返后可按原 ID 恢复',async t=>{
  const indexedDB=new IDBFactory(), offline=createOfflineStore({indexedDB});
  const now=new Date(2026,11,1,12).toISOString();
  const source=[
    {...toggleTodo(createTodo('已完成且收藏',false,now),now),favorite:true},
    createProject('有历史的项目',{currentSituation:'当前情况',status:'done',dueDate:'2026-12-15'},now),
    createNote('随笔',now),createRoutine('日常',now),
    createImportantDate('重要日','2026-12-31',now),
    ...['shopping','waiting','creation'].map(type=>createSimpleItem(type,type,now)),
  ];
  const trash = source.map(item=>({...item,trashedAt:now}));
  const initial = await offline.read();
  await offline.save(data(trash),initial.revision,{reminderNow:now});
  await offline.close();
  const peer=createOfflineStore({indexedDB});
  t.after(()=>peer.close());
  const reopened=await peer.read();
  assert.deepEqual(reopened.data.items,trash);
  assert.deepEqual(parseBackup(JSON.parse(JSON.stringify(exportBackup(reopened.data,reopened.achievements)))).data.items,trash);
  assert.deepEqual(parseBackup(data(source)).data.items,source);
  const restored = reopened.data.items.map(({trashedAt,...item})=>item);
  const saved = await peer.save(data(restored),reopened.revision,{reminderNow:now});
  assert.deepEqual(saved.data.items,source);
  assert.deepEqual(saved.localEffects,{unlocked:[],project:null});
});

test('有效提醒回收期间不显示，恢复沿用一小时冷却；取消和完成不会重启',()=>{
  const now = new Date(2026,11,1,12);
  const waiting = setReminderDate(createSimpleItem('waiting','提醒'),'2026-12-02');
  const [active] = applyDueReminders([waiting],now);
  const cancelled = setReminderDate(active,null);
  const completed = toggleTodo(active);
  const shown = new Map();
  let clock = now.getTime();
  const queue = createReminderQueue({now:()=>clock,storage:{getItem:k=>shown.get(k),setItem:(k,v)=>shown.set(k,v)}});
  assert.equal(queue.open([active]).id,active.id);
  const trashed = {...active,trashedAt:now.toISOString()};
  assert.equal(queue.reconcile([trashed]),null);
  clock += 30*60*1000;
  assert.equal(queue.open([active]),null);
  clock += 30*60*1000;
  assert.equal(queue.open([active]).id,active.id);
  assert.equal(activeReminder(cancelled),false);
  assert.equal(activeReminder(completed),false);
  assert.deepEqual(applyDueReminders([cancelled,completed],now),[cancelled,completed]);
});

test('脱机事务拒绝跨日撤销，即使本机版本和完成标识均未变化', async t => {
  const store = createOfflineStore({indexedDB:new IDBFactory()});
  t.after(()=>store.close());
  const item = {...createRoutine('昨日日常'), schedule:{frequency:'daily',paused:false,timeZone:'Asia/Shanghai'}};
  const anchor = {...item,routineCompletion:{lastCompletedDate:'2001-01-01',completionId:crypto.randomUUID()}};
  const saved = await store.save(data([anchor]),(await store.read()).revision);
  await assert.rejects(store.save(data([item]),saved.revision,{routineUndo:anchor}),/跨日/);
  assert.deepEqual((await store.read()).data,data([anchor]));
});

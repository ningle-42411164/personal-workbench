import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { createSyncStore } from '../src/sync/syncStore.js';
import { createSyncEngine } from '../src/sync/syncEngine.js';
import { createSyncApi } from '../src/sync/syncApi.js';
import { convertNote, createTodo, createProject, createNote, createRoutine, renameItem, toggleTodo, updateImportantDate, updateProject, STORAGE_KEY } from '../src/data/workbenchData.js';
import { WorkbenchService, READ_SCOPE, WRITE_SCOPE } from '../services/workbench-api/src/service.js';
import { D1Store } from '../services/workbench-api/src/store.js';
import { sqliteD1 } from '../services/workbench-api/test/sqlite-d1.js';
import { handleApi } from '../services/workbench-api/src/http.js';
import { createConnectionRecovery } from '../src/cloud/connectionRecovery.js';
import { syncDisplayMode } from '../src/sync/syncDisplay.js';
import { setReminderDate } from '../src/data/reminders.js';
import { resolveConflict } from '../src/sync/resolveConflict.js';
import { toggleFavorite } from '../src/data/completedItems.js';

const at = '2026-10-26T08:00:00.000Z';
const data = items => ({ schemaVersion: 2, items });

test('列表操作在本地修订号相同但目标绑定版本过期时中止', async t => {
  const s = setup(t);
  await s.store.read();
  await s.store.setEnabled(true);
  const todo = createTodo('版本校验', false, at);
  await add(s.store, todo);
  const pending = await s.store.read();
  await s.engine.run();
  const synced = await s.store.read();
  assert.equal(synced.revision, pending.revision);
  assert.notEqual(synced.bindings[todo.id].version, pending.bindings[todo.id].version);
  const expectedVersions = new Map([[todo.id, pending.bindings[todo.id].version]]);
  await assert.rejects(s.store.save(data([toggleTodo(todo)]), pending.revision, { expectedVersions }), /同步版本已变化/);
  assert.deepEqual((await s.store.read()).data, synced.data);
});

test('收藏通过严格 REST 同步跨端保留，旧队列不覆盖新收藏，项目更新保留收藏且不新增收藏历史', async t => {
  const s=setup(t);await s.store.read();await s.store.setEnabled(true);
  const project=updateProject(createProject('收藏跨端项目',{},at),{status:'done'},at);
  await add(s.store,project);await s.engine.run();
  const old=(await s.service.getItem({id:project.id}));
  await change(s.store,project.id,item=>toggleFavorite(item));await s.engine.run();
  let remote=await s.service.getItem({id:project.id});assert.equal(remote.item.favorite,true);
  assert.deepEqual(remote.item.updates,project.updates);
  await assert.rejects(s.service.sync({id:project.id,requestId:'stale-old-favorite-request',expectedVersion:old.version,item:{...old.item,title:'旧客户端排队修改'}}),{code:'VERSION_CONFLICT'});
  const other=createSyncStore({indexedDB:new IDBFactory(),storage:memoryStorage(),ownerPhone:true});
  await other.read();await other.setEnabled(true);
  const engine=createSyncEngine({store:other,api:s.api,schedule:()=>1,cancel:()=>{}});
  t.after(async()=>{engine.stop();await other.close();});
  await engine.run();assert.equal((await other.read()).data.items[0].favorite,true);
  await s.service.updateProject({id:project.id,requestId:'existing-mcp-update-preserves-favorite',expectedVersion:remote.version,fields:{status:'active'}});
  await s.engine.run();let local=(await s.store.read()).data.items[0];
  assert.equal(local.favorite,true);assert.equal(local.status,'active');assert.deepEqual(local.updates,project.updates);
  await change(s.store,project.id,item=>updateProject(item,{status:'done'}));await s.engine.run();await engine.run();
  local=(await other.read()).data.items[0];assert.equal(local.favorite,true);assert.equal(local.status,'done');
  await change(other,project.id,item=>toggleFavorite(item));await engine.run();await s.engine.run();
  assert.equal((await s.store.read()).data.items[0].favorite,false);
});

test('授权已恢复但同步回执迟到：三秒提示一次，队列保留到有效回执后才显示已同步', async t => {
  const s = setup(t); await s.store.read(); await s.store.setEnabled(true);
  const todo = createTodo('隔离慢同步请求', false, at); await add(s.store, todo);
  const jobs = new Map(); let sequence = 0, notices = 0, release, entered, localFallback = false;
  const waiting = new Promise(resolve => { release = resolve; });
  const sending = new Promise(resolve => { entered = resolve; });
  const engine = createSyncEngine({ store:s.store, managed:true,
    api:{...s.api, async send(job, signal) { entered(); await waiting; return s.api.send(job, signal); }},
    onStatus:value=>s.controls.statuses.push(value),
  });
  const recovery = createConnectionRecovery({
    auth:{getStatus:()=>({state:'connected',remembered:true}),restore:async()=>{}},
    onFallback:()=>{notices++;localFallback=true;},onRecovered:()=>{localFallback=false;},
    schedule(fn,ms){jobs.set(++sequence,{fn,ms});return sequence;},cancel(id){jobs.delete(id);},
  });
  t.after(()=>{release();recovery.stop();engine.stop();});
  recovery.setSynchronize(async()=>{await engine.run();return s.controls.statuses.at(-1);});
  const running = recovery.run(); await sending;
  const original = await s.store.read();
  const timeout = [...jobs.values()].find(job=>job.ms===3000);
  assert.ok(timeout, '授权成功后仍须保留三秒计时');
  timeout.fn(); timeout.fn(); assert.equal(notices,1);
  let state = await s.store.read();
  assert.deepEqual(state.dirty,original.dirty); assert.equal(Object.keys(state.dirty).length,1);
  assert.deepEqual(state.outbox,original.outbox);
  assert.equal(syncDisplayMode(state,s.controls.statuses.at(-1),{canWrite:true},localFallback),'fallback');
  assert.equal(s.controls.statuses.at(-1).phase,'syncing');
  assert.equal(s.controls.statuses.some(status=>status.phase==='ready'),false);
  s.controls.online=false; release(); await running;
  assert.equal(notices,1); assert.equal(s.controls.statuses.at(-1).phase,'failed');
  assert.deepEqual((await s.store.read()).outbox,original.outbox);
  s.controls.online=true;
  [...jobs.values()].at(-1).fn(); // 后台定时恢复，无需 online 事件或手动清队列。
  await recovery.run();
  state = await s.store.read();
  assert.deepEqual(state.dirty,{}); assert.deepEqual(state.outbox,{});
  assert.equal(s.controls.statuses.at(-1).phase,'ready'); assert.equal(notices,1);
  assert.equal(syncDisplayMode(state,s.controls.statuses.at(-1),{canWrite:true},localFallback),'ready');
  const writes=s.controls.calls.filter(call=>call.method==='PUT');
  assert.equal(writes.length,2); assert.equal(writes[0].body,writes[1].body);
});

test('恢复调度器无 online 事件自动补传既有请求，暂停和退出仍阻止发送', async t => {
  const s = setup(t); await s.store.read(); await s.store.setEnabled(true);
  const todo = createTodo('隔离自动恢复待办', false, at); await add(s.store, todo);
  const jobs = new Map(); let sequence = 0, notices = 0;
  const authState = { state:'connected', remembered:true };
  const recovery = createConnectionRecovery({
    auth:{getStatus:()=>authState,restore:async()=>{}}, onFallback:()=>notices++,
    schedule(fn,ms){ jobs.set(++sequence,{fn,ms}); return sequence; }, cancel(id){jobs.delete(id);},
  });
  t.after(()=>recovery.stop());
  recovery.setSynchronize(async()=>{await s.engine.run();return s.controls.statuses.at(-1);});
  s.controls.online=false;await recovery.run();
  const original=(await s.store.read()).outbox[todo.id];assert.ok(original);
  assert.equal(notices,1);assert.equal([...jobs.values()].at(-1).ms,5000);
  s.controls.online=true; // 不发送 online 事件，由已安排的定时器发起恢复。
  [...jobs.values()].at(-1).fn();
  for(let i=0;i<100 && Object.keys((await s.store.read()).dirty).length;i++) await new Promise(resolve=>setTimeout(resolve,1));
  assert.deepEqual((await s.store.read()).dirty,{});
  assert.equal((await s.service.getItem({id:todo.id})).item.title,todo.title);
  const writes=s.controls.calls.filter(call=>call.method==='PUT');
  assert.equal(writes[0].body,writes[1].body);
  await recovery.run();
  await s.store.setEnabled(false); await change(s.store,todo.id,item=>renameItem(item,'暂停草稿'));
  const calls=s.controls.calls.length; await recovery.run();assert.equal(s.controls.calls.length,calls);
  assert.equal((await s.store.read()).enabled,false);
  await s.store.setEnabled(true);authState.state='disconnected';authState.remembered=false;
  await recovery.run();assert.equal(s.controls.calls.length,calls);
  assert.ok((await s.store.read()).dirty[todo.id]);
});
function memoryStorage(value = null) { let raw = value; return { getItem: () => raw, setItem: (_key, value) => { raw = value; } }; }
function setup(t, items = [], sharedService) {
  const indexedDB = new IDBFactory(), storage = memoryStorage(JSON.stringify(data(items)));
  const store = createSyncStore({ indexedDB, storage, ownerPhone: true });
  const db = sharedService ? null : sqliteD1();
  const service = sharedService ?? new WorkbenchService(new D1Store(db, 'fictional-owner'), { id: 'fictional-owner', scopes: [READ_SCOPE, WRITE_SCOPE] });
  const controls = { online: true, workerFailure: null, loseReply: false, corruptReply: false, denied: false, calls: [], statuses: [] };
  const api = createSyncApi({ issuer: 'https://sync.test', auth: { getAccessToken: async () => 'fake-local-test-access', getStatus: () => ({ canWrite: !controls.denied }) },
    async fetcher(url, init) {
      controls.calls.push({ path: url.pathname, method: init.method, body: init.body });
      if (!controls.online) throw new TypeError('fictional network unavailable');
      if (controls.workerFailure === 'network') throw new TypeError('fictional Worker unreachable while online');
      if (controls.workerFailure === '503') return Response.json({ code: 'SERVICE_UNAVAILABLE' }, { status: 503 });
      const response = await handleApi(new Request(url, init), service, 'https://sync.test');
      if (controls.loseReply && init.method === 'PUT') { controls.loseReply = false; throw new TypeError('fictional reply lost after commit'); }
      if (controls.corruptReply && init.method === 'PUT') { controls.corruptReply = false; const value = await response.json(); return Response.json({ ...value, item: { ...value.item, title: '错误回执内容' } }); }
      return response;
    },
  });
  const engine = createSyncEngine({ store, api, isOnline: () => controls.online, onStatus: value => controls.statuses.push(value), schedule: () => 1, cancel: () => {} });
  t.after(async () => { engine.stop(); await store.close(); db?.close(); });
  return { indexedDB, storage, store, service, api, engine, controls };
}
async function add(store, item) { const state = await store.read(); return store.save(data([...state.data.items, item]), state.revision); }
async function change(store, id, operation) { const state = await store.read(); return store.save(data(state.data.items.map(item => item.id === id ? operation(item) : item)), state.revision); }

test('浏览器保持 online 但 Worker 连接失败/503 时明确显示同步失败与待同步，保留原请求并在恢复后唯一提交', async t => {
  for (const failure of ['network', '503']) await t.test(failure, async t => {
    const s = setup(t); await s.store.read(); await s.store.setEnabled(true);
    const todo = createTodo(`虚构 Worker 失败 ${failure}`, false, at); await add(s.store, todo);
    s.controls.workerFailure = failure;
    await s.engine.run();
    const state = await s.store.read();
    assert.equal(s.controls.online, true); assert.equal(s.controls.statuses.at(-1).phase, 'failed');
    assert.match(s.controls.statuses.at(-1).message, /同步失败.*待同步/);
    assert.ok(state.dirty[todo.id]); assert.ok(state.outbox[todo.id]); assert.equal(state.data.items[0].title, todo.title);
    assert.equal((await s.service.list({ includeCompleted: true })).items.length, 0);
    const first = s.controls.calls.find(call => call.method === 'PUT');
    s.controls.workerFailure = null; await s.engine.run();
    const writes = s.controls.calls.filter(call => call.method === 'PUT'); assert.equal(writes[1].body, first.body);
    assert.deepEqual((await s.store.read()).dirty, {}); assert.equal(s.controls.statuses.at(-1).phase, 'ready');
    assert.equal((await s.service.list({ includeCompleted: true })).items.length, 1);
  });
});

test('底层仓库不替代手机授权门控：初始化保留 v2，显式启用后新建分类自动排队，旧记录不隐式覆盖', async t => {
  const formal = createTodo('虚构的既有本机记录', false, at), s = setup(t, [formal]);
  const original = s.storage.getItem(STORAGE_KEY);
  let state = await s.store.read(); assert.deepEqual(state.data.items, [formal]); assert.deepEqual(state.bindings, {});
  await s.store.setEnabled(true);
  const note = createRoutine('新增日常持续', at); await add(s.store, note);
  const todo = createTodo('开启后新建', true, at); await add(s.store, todo);
  await s.engine.run();
  assert.deepEqual(new Set((await s.service.list({ includeCompleted: true })).items.map(r => r.item.id)), new Set([todo.id, note.id]));
  state = await s.store.read(); assert.equal(state.bindings[formal.id], undefined); assert.equal(state.bindings[note.id].version, 1);
  await assert.rejects(s.store.enroll([formal.id], state.revision - 1), /预览|更新/);
  await s.store.enroll([formal.id], state.revision); await s.engine.run();
  assert.equal((await s.service.list({ includeCompleted: true })).items.length, 3);
  assert.equal(s.storage.getItem(STORAGE_KEY), original);
});

test('断网编辑、完成和恢复先落盘；重开仓库后补传，保留本机创建时间；GPT 更新经变更流回到同一首页集合', async t => {
  const s = setup(t); await s.store.read(); await s.store.setEnabled(true);
  s.controls.online = false;
  const todo = createTodo('离线虚构待办', true, at); await add(s.store, todo);
  await change(s.store, todo.id, item => toggleTodo(renameItem(item, '离线已改名'), '2026-10-26T08:01:00.000Z'));
  await s.engine.run(); assert.equal(s.controls.calls.length, 1); // 实际请求确认断线，保留原队列。
  const reopened = createSyncStore({ indexedDB: s.indexedDB, storage: s.storage }); t.after(() => reopened.close());
  assert.equal((await reopened.read()).data.items[0].done, true);
  s.controls.online = true; await s.engine.run();
  let record = await s.service.getItem({ id: todo.id }); assert.equal(record.item.createdAt, at); assert.equal(record.item.done, true);
  await s.service.patchItem({ id: todo.id, requestId: 'fictional-gpt-edit-1', expectedVersion: record.version, fields: { title: 'GPT 虚构修改' } });
  await s.engine.run();
  assert.equal((await s.store.read()).data.items[0].title, 'GPT 虚构修改');
  await change(s.store, todo.id, item => toggleTodo(item, '2026-10-26T08:02:00.000Z')); await s.engine.run();
  record = await s.service.getItem({ id: todo.id }); assert.equal(record.item.done, false); assert.equal(record.item.completedAt, null);
});

test('服务端已提交但响应丢失时，刷新和重试使用同一请求体与 requestId，不重复创建或追加项目历史', async t => {
  const s = setup(t); await s.store.read(); await s.store.setEnabled(true);
  const project = createProject('虚构重试项目', { currentSituation: '离线推进' }, at); await add(s.store, project);
  s.controls.loseReply = true; await s.engine.run();
  const before = (await s.store.read()).outbox[project.id]; assert.ok(before);
  assert.equal((await s.service.list({ includeCompleted: true })).items.length, 1);
  await s.engine.run();
  const puts = s.controls.calls.filter(call => call.method === 'PUT'); assert.equal(puts.length, 2); assert.equal(puts[0].body, puts[1].body);
  const record = await s.service.getProject({ id: project.id }); assert.equal(record.version, 1); assert.deepEqual(record.item.updates, project.updates);
  assert.deepEqual((await s.store.read()).dirty, {});
});

test('发送过程中继续本机编辑：旧回执不覆盖新内容，下一轮使用新版本提交', async t => {
  const s = setup(t); await s.store.read(); await s.store.setEnabled(true);
  const todo = createTodo('发送前', false, at); await add(s.store, todo);
  const job = await s.store.prepare(); const response = await s.api.send(job);
  await change(s.store, todo.id, item => renameItem(item, '发送过程中又修改'));
  await s.store.acknowledge(job, response);
  assert.equal((await s.store.read()).data.items[0].title, '发送过程中又修改');
  const next = await s.store.prepare(); assert.equal(next.expectedVersion, 1); assert.notEqual(next.requestId, job.requestId);
  await s.engine.run(); assert.equal((await s.service.getItem({ id: todo.id })).item.title, '发送过程中又修改');
  await s.store.acknowledge(job, response); assert.equal((await s.store.read()).bindings[todo.id].version, 2);
});

test('成功状态但回执内容与原请求不符时不清队列、不改本机，后续自动重放核对唯一提交', async t => {
  const s = setup(t); await s.store.read(); await s.store.setEnabled(true);
  const todo = createTodo('虚构回执核对', false, at); await add(s.store, todo);
  s.controls.corruptReply = true; await s.engine.run();
  let state = await s.store.read(); assert.ok(state.outbox[todo.id]); assert.equal(state.data.items[0].title, todo.title);
  await s.engine.run(); state = await s.store.read(); assert.deepEqual(state.dirty, {});
  const writes = s.controls.calls.filter(value => value.method === 'PUT'); assert.equal(writes[0].body, writes[1].body);
  assert.equal((await s.service.getItem({ id: todo.id })).version, 1);
});

test('项目版本冲突保留双方及离线历史，其他记录继续同步；人工采用云端时保留本机副本且不自动上传', async t => {
  const s = setup(t); await s.store.read(); await s.store.setEnabled(true);
  const project = createProject('冲突虚构项目', { currentSituation: '基准' }, at); await add(s.store, project); await s.engine.run();
  await change(s.store, project.id, item => updateProject(item, { currentSituation: '手机离线推进' }, '2026-10-26T08:03:00.000Z'));
  await s.service.updateProject({ id: project.id, requestId: 'fictional-gpt-conflict', expectedVersion: 1, fields: { currentSituation: 'GPT 同时推进' } });
  const other = createTodo('冲突不阻塞其他事项', false, at); await add(s.store, other);
  await s.engine.run();
  let state = await s.store.read();
  assert.equal(state.data.items.find(item => item.id === project.id).currentSituation, '手机离线推进');
  assert.equal(state.blocked[project.id].remote.item.currentSituation, 'GPT 同时推进');
  assert.equal((await s.service.getItem({ id: other.id })).version, 1);
  await s.store.resolveWithCopy(project.id, state.revision); state = await s.store.read();
  const localCopy = state.data.items.find(item => item.title.endsWith('（冲突副本）'));
  assert.equal(localCopy.currentSituation, '手机离线推进'); assert.equal(state.bindings[localCopy.id], undefined);
  assert.equal(state.archive.length, 1); await s.engine.run();
  assert.equal((await s.service.list({ includeCompleted: true })).items.length, 2);
});

test('删除标记拉取后旧设备不能复活；本机删除结果不明重复发送仍只删除一次', async t => {
  const s = setup(t); await s.store.read(); await s.store.setEnabled(true);
  const todo = createTodo('虚构删除', false, at); await add(s.store, todo); await s.engine.run();
  const state = await s.store.read(); await s.store.save(data([]), state.revision);
  const job = await s.store.prepare(); const removed = await s.api.send(job); assert.equal(removed.deleted, true);
  assert.deepEqual(await s.api.send(job), removed); await s.store.acknowledge(job, removed);
  await s.engine.run(); assert.equal((await s.store.read()).data.items.length, 0);
  await add(s.store, { ...todo, title: '旧 ID 复活尝试' }); await s.engine.run();
  assert.equal((await s.store.read()).blocked[todo.id].remote.deleted, true);
  await assert.rejects(s.service.getItem({ id: todo.id }), { code: 'ITEM_DELETED' });
});

test('多窗口事务版本拒绝旧快照；坏保存不改事项或队列；旧版窗口写 v2 后暂停而不覆盖', async t => {
  const s = setup(t); const a = await s.store.read(), b = await s.store.read();
  const todo = createTodo('窗口 A', false, at); await s.store.save(data([todo]), a.revision);
  await assert.rejects(s.store.save(data([createTodo('窗口 B', false, at)]), b.revision), /另一个窗口/);
  let state = await s.store.read();
  await assert.rejects(s.store.save(data([{ ...todo, createdAt: 'bad' }]), state.revision));
  assert.deepEqual((await s.store.read()).data.items, [todo]);
  s.storage.setItem(STORAGE_KEY, JSON.stringify(data([createTodo('旧窗口另存', false, at)])));
  await assert.rejects(s.store.read(), /旧版窗口/);
});

test('暂停/退出时迟到响应不清队列，断网期间不循环跳转；缺写权限保留待同步事项', async t => {
  const s = setup(t); await s.store.read(); await s.store.setEnabled(true);
  const todo = createTodo('虚构退出竞态', false, at); await add(s.store, todo);
  let release; const waiting = new Promise(resolve => { release = resolve; });
  const engine = createSyncEngine({ store: s.store, api: { ...s.api, async send(job) { const response = await s.api.send(job); await waiting; return response; } }, schedule: () => 1, cancel: () => {} });
  t.after(() => engine.stop()); const active = engine.run();
  while (!s.controls.calls.some(call => call.method === 'PUT')) await new Promise(resolve => setTimeout(resolve, 1));
  engine.interrupt(); await s.store.setEnabled(false); release(); await active;
  assert.ok((await s.store.read()).outbox[todo.id]);
  await s.store.setEnabled(true); s.controls.denied = true; await s.engine.run();
  assert.equal(s.controls.statuses.at(-1).phase, 'permission'); assert.ok((await s.store.read()).dirty[todo.id]);
  s.controls.denied = false; await s.engine.run(); assert.deepEqual((await s.store.read()).dirty, {});
});

test('两端回收与恢复同 ID：断网、原请求重试、冲突和旧客户端保护', async t => {
  const a = setup(t);
  const b = setup(t, [], a.service);
  await a.store.setEnabled(true);
  await b.store.setEnabled(true);
  const project = createProject('回收验证项目', {status:'done', currentSituation:'保留历史'}, at);
  await add(a.store, project);
  await a.engine.run();
  await b.engine.run();
  const initial = (await b.store.read()).data.items[0];
  const stamp = '2026-12-01T07:10:00.000Z';
  a.controls.online = false;
  await change(a.store, project.id, item => ({...item, trashedAt:stamp}));
  await a.engine.run();
  assert.ok((await a.store.read()).outbox[project.id]);
  await change(b.store, project.id, item => updateProject(item, {nextStep:'B 设备离线期间的修改'}));
  await b.engine.run();
  a.controls.online = true;
  await a.engine.run();
  let state = await a.store.read();
  assert.equal(state.blocked[project.id].remote.item.nextStep,'B 设备离线期间的修改');
  assert.equal(state.data.items[0].trashedAt, stamp);
  await resolveConflict({store:a.store, api:a.api, id:project.id, choice:'local', revision:state.revision});
  a.controls.loseReply = true;
  await a.engine.run();
  assert.equal((await a.service.list({includeCompleted:true})).items.length, 0);
  await a.engine.run();
  const sent = a.controls.calls.filter(call => call.method === 'PUT');
  assert.equal(sent.at(-1).body,sent.at(-2).body);
  await b.engine.run();
  state = await b.store.read();
  assert.deepEqual(state.data.items,[{...initial,trashedAt:stamp}]);

  const version = state.bindings[project.id].version;
  for (const [method,path,body] of [
    ['PUT','/api/sync/items/'+project.id,{requestId:'legacy-delayed-edit',expectedVersion:version,item:initial}],
    ['DELETE','/api/items/'+project.id,{requestId:'legacy-delayed-delete',expectedVersion:version}],
    ['GET','/api/changes?since=0'],
    ['GET','/api/sync/items/'+project.id],
  ]) {
    const res = await handleApi(new Request('https://sync.test'+path,{method,...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})}),a.service,'https://sync.test');
    assert.ok([409,410].includes(res.status),path);
  }
  assert.equal((await a.api.get(project.id)).item.trashedAt, stamp);
  await change(b.store, project.id, ({trashedAt,...item}) => item);
  await b.engine.run();
  await a.engine.run();
  assert.deepEqual((await a.store.read()).data.items,[initial]);
  assert.deepEqual((await a.service.getProject({id:project.id})).item,initial);
  assert.equal((await a.service.list({includeCompleted:true})).items.length, 1);

  const restored = await a.api.get(project.id);
  await a.service.deleteItem({requestId:'mcp-normal-delete',id:project.id,expectedVersion:restored.version});
  await assert.rejects(a.api.send({requestId:'must-not-recreate',expectedVersion:0,id:project.id,item:initial}),{code:'ITEM_DELETED'});
});

test('随笔与目标交错移入回收，恢复时提醒同 ID 转待办且关联完整',async t=>{
  const a = setup(t);
  const b = setup(t, [], a.service);
  await a.store.setEnabled(true);
  await b.store.setEnabled(true);
  const note = createNote('关联随笔',at);
  const converted = convertNote([note],note.id,'waiting',undefined,at);
  const waiting = setReminderDate(converted[1],'2026-12-02',at);
  let state = await a.store.read();
  await a.store.save(data([converted[0],waiting]),state.revision);
  await a.engine.run();
  await b.engine.run();
  const trashedAt = '2026-11-30T00:00:00.000Z';
  await change(a.store,waiting.id,item=>({...item,trashedAt}));
  await a.engine.run();
  await b.engine.run();
  assert.equal((await b.store.read()).data.items.find(item=>item.id===note.id).convertedToId,waiting.id);
  await change(b.store,note.id,item=>({...item,trashedAt}));
  await b.engine.run();
  await a.engine.run();
  const due = new Date(2026,11,1,12).toISOString();
  state = await a.store.checkReminders(due);
  assert.equal(state.data.items.find(item=>item.id===waiting.id).type,'waiting');
  const restored = state.data.items.map(item=>{
    if(item.id!==waiting.id)return item;
    const {trashedAt,...active}=item;
    return active;
  });
  await a.store.save(data(restored),state.revision,{reminderNow:due});
  await a.engine.run();
  await b.engine.run();
  state = await b.store.read();
  assert.deepEqual(state.blocked,{});
  assert.equal(state.data.items.find(item=>item.id===waiting.id).reminder.state,'active');
  const archivedNote=state.data.items.find(item=>item.id===note.id);
  assert.equal(archivedNote.trashedAt,trashedAt);
  assert.equal(archivedNote.convertedToType,'todo');
  assert.equal(archivedNote.convertedAt,converted[0].convertedAt);
  await change(b.store,note.id,({trashedAt,...item})=>item);
  await b.engine.run();
  await a.engine.run();
  assert.equal((await a.store.read()).data.items.find(item=>item.id===note.id).convertedToId,waiting.id);
  assert.equal((await a.service.list({includeCompleted:true})).items.length,2);
});


test('重要日编辑经既有同步传到另一端，保留同一 ID、排序和随笔关联', async t => {
  const a = setup(t);
  const b = setup(t, [], a.service);
  await a.store.setEnabled(true);
  await b.store.setEnabled(true);
  const note = createNote('纪念活动', at);
  const [origin, date] = convertNote([note], note.id, 'importantDate', '2050-01-05', at);
  const state = await a.store.read();
  await a.store.save(data([origin, {...date,tags:['生活'],pinned:true,rank:7}]), state.revision);
  await a.engine.run();
  await b.engine.run();
  const before = (await b.store.read()).data.items.find(item => item.id === date.id);
  const updatedAt = '2026-12-05T06:00:00.000Z';
  await change(b.store,date.id,item=>updateImportantDate(item,before,'  新名称  ','2050-01-22',updatedAt));
  await b.engine.run();
  await a.engine.run();
  const items = (await a.store.read()).data.items;
  assert.equal(items.length, 2);
  const expected = {...before,title:'新名称',targetDate:'2050-01-22',updatedAt};
  assert.deepEqual(items.find(item=>item.id===date.id),expected);
  assert.deepEqual((await a.service.getItem({id:date.id})).item,expected);
  assert.equal(items.find(item=>item.id===origin.id).convertedToId,date.id);
});

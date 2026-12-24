import test from 'node:test';
import assert from 'node:assert/strict';
import {handleApi} from '../src/http.js';
import {D1Store} from '../src/store.js';
import {WorkbenchService,READ_SCOPE,WRITE_SCOPE} from '../src/service.js';
import {sqliteD1} from './sqlite-d1.js';
import {fixtureMcpClient} from './mcp-fixture.js';
import {setReminderDate,applyDueReminders,initialReminderSnapshot} from '../../../src/data/reminders.js';
const setup=t=>{const db=sqliteD1();t.after(()=>db.close());return new WorkbenchService(new D1Store(db,'reminder-test'),{id:'reminder-test',scopes:[READ_SCOPE,WRITE_SCOPE]});};
async function waiting(service){return service.create({requestId:crypto.randomUUID(),type:'waiting',title:'隔离日期提醒'});}
const move=item=>applyDueReminders([setReminderDate(item,'2026-11-20')],new Date(2026,10,19,9))[0];
test('严格提醒转换保留原内容，拒绝任意分类覆盖、伪造属性和过期版本',async t=>{
 const s=setup(t),old=await waiting(s),item=move(old.item);
 const input={requestId:'reminder-valid-move',id:item.id,expectedVersion:1,moveFrom:'waiting',item};
 await assert.rejects(s.sync({...input,requestId:'reminder-forged-title',item:{...item,title:'偷改内容'}}),{code:'INVALID_MOVE'});
 await assert.rejects(s.sync({...input,requestId:'reminder-no-discriminant',moveFrom:undefined}),{code:'IMMUTABLE_FIELD'});
 await assert.rejects(s.sync({...input,requestId:'reminder-bad-structure',item:{...item,reminder:{...item.reminder,extra:true}}}));
 const first=await s.sync(input);assert.deepEqual(await s.sync(input),first);
 await assert.rejects(s.sync({...input,requestId:'reminder-stale-version'}),{code:'VERSION_CONFLICT'});
 const oldClient=await waiting(s);const updated=await s.sync({requestId:'old-client-unaffected',id:oldClient.item.id,expectedVersion:1,item:{...oldClient.item,title:'旧客户端无提醒'}});assert.equal(updated.item.reminder,undefined);
});
test('MCP SDK 读取、修改、完成、恢复和删除的真实协议保留提醒生命周期',async t=>{
 const s=setup(t),old=await waiting(s),item=move(old.item);
 await s.sync({requestId:'mcp-reminder-seed',id:item.id,expectedVersion:1,moveFrom:'waiting',item});
 const client=await fixtureMcpClient(s);t.after(()=>client.close());
 const call=async(name,args)=>{const r=await client.callTool({name,arguments:args});assert.notEqual(r.isError,true,JSON.stringify(r));return r.structuredContent;};
 let result=await call('get_item',{id:item.id});assert.deepEqual(result.item.reminder,item.reminder);
 result=await call('update_item',{requestId:'mcp-reminder-name',id:item.id,expectedVersion:result.version,fields:{title:'隔离改名',tags:['提醒']}});assert.deepEqual(result.item.reminder,item.reminder);
 result=await call('set_item_completion',{requestId:'mcp-reminder-done',id:item.id,expectedVersion:result.version,done:true});assert.equal(result.item.reminder.state,'stopped');
 result=await call('set_item_completion',{requestId:'mcp-reminder-restore',id:item.id,expectedVersion:result.version,done:false});assert.equal(result.item.reminder.state,'stopped');
 result=await call('delete_item',{requestId:'mcp-reminder-delete',id:item.id,expectedVersion:result.version});assert.equal(result.deleted,true);
});

test('定时能力独立保护同步读写和整批删除，REST 与 MCP SDK 改名保留规则与完成锚点',async t => {
  const service = setup(t), origin = 'https://isolated.test';
  const request = (path,method='GET',body) => handleApi(new Request(origin+path,{
    method, headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
  }),service,origin);
  const blocked = async promise => {
    const response = await promise;
    assert.equal(response.status,409);
    assert.equal((await response.json()).code,'CLIENT_UPDATE_REQUIRED');
  };
  const create = async title => (await service.create({requestId:crypto.randomUUID(),type:'routine',title})).item;
  const plain = await create('常驻'), other = await create('另一条');
  const id = plain.id, path = '/api/sync/items/'+id;
  const schedule = {frequency:'weekly',days:[1,2,7],paused:false,timeZone:'Asia/Shanghai'};
  const routineCompletion = {lastCompletedDate:'2026-12-27',completionId:crypto.randomUUID()};
  const item = {...plain,schedule,routineCompletion};
  const write = (value,expectedVersion=1) => ({requestId:crypto.randomUUID(),item:value,expectedVersion});
  await blocked(request(path+'?trash=1','PUT',write(item)));
  for (const invalid of [{...plain,routineCompletion},{...item,schedule:{...schedule,days:[2,1]}},
    {...item,schedule:{...schedule,timeZone:'Not/Real'}},{...item,schedule:{...schedule,extra:1}}]) {
    assert.equal((await request(path+'?schedule=1','PUT',write(invalid))).status,400);
  }
  assert.equal((await request(path+'?schedule=1','PUT',write(item))).status,200);
  await blocked(request('/api/changes?trash=1'));
  await blocked(request(path+'?trash=1'));
  await blocked(request(path,'PUT',write(plain,2)));
  await blocked(request(path,'PUT',write(plain,0)));
  await blocked(request('/api/items/'+id,'DELETE',{requestId:crypto.randomUUID(),expectedVersion:2}));
  const batch = value => ({requestId:crypto.randomUUID(),entries:[
    {id:other.id,item:{...other,title:'批量改名'},expectedVersion:1},{id,item:value,expectedVersion:2},
  ]});
  await blocked(request('/api/sync/batch?trash=1','POST',batch(plain)));
  await blocked(request('/api/sync/batch','POST',batch(null)));
  assert.equal((await service.getItem({id:other.id})).version,1);
  assert.equal((await request('/api/changes?schedule=1')).status,200);
  assert.deepEqual((await (await request(path+'?schedule=1')).json()).item,item);
  const page = await (await request('/api/items?type=routine')).json();
  assert.deepEqual(page.items.find(row=>row.item.id===id).item,item);
  assert.equal((await request('/api/sync/batch?schedule=1','POST',batch(item))).status,200);
  const client = await fixtureMcpClient(service);
  t.after(()=>client.close());
  const call = async (name,args) => {
    const r = await client.callTool({name,arguments:args});
    assert.notEqual(r.isError,true,JSON.stringify(r));
    assert.deepEqual(r.structuredContent.item.schedule,schedule);
    assert.deepEqual(r.structuredContent.item.routineCompletion,routineCompletion);
    return r.structuredContent;
  };
  const read = await call('get_item',{id});
  const updated = await call('update_item',{id,requestId:crypto.randomUUID(),expectedVersion:read.version,fields:{title:'改名后'}});
  assert.equal(updated.item.title,'改名后');
  assert.equal((await request('/api/sync/items/'+other.id,'PUT',write({...other,title:'旧客户端常驻'},2))).status,200);
});

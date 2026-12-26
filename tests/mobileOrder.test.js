import test from 'node:test';
import assert from 'node:assert/strict';
import { orderDate, compareRows, subgroup, moveRank, returnTodo, togglePin } from '../src/data/itemOrder.js';
import { createNote, createProject, convertNote, validateWorkbenchData } from '../src/data/workbenchData.js';
import { syncSchema, syncItem, patchProject } from '../services/workbench-api/src/domain.js';

test('项目列表与排序共用日期，优先显示截止日期，其次显示开始日期', () => {
  const early = createProject('仅开始', {startDate:'2030-03-04'});
  const later = createProject('有截止', {startDate:'2030-03-01',dueDate:'2030-03-05'});
  assert.equal(orderDate(early),'2030-03-04');
  assert.equal(orderDate({...early,dueDate:'旧日期'}),'2030-03-04');
  assert.equal(orderDate(later),'2030-03-05');
  assert.ok(compareRows(early,later)<0);
});

test('目标日、预计截止、开始和有效提醒按日历排序，同日才允许拖动', () => {
  const rows = [
    {id:'plain', rank:-100, dueDate:'旧备份无日期', reminder:{state:'stopped', date:'2001-01-01'}},
    {id:'due', rank:-50, dueDate:'2030-03-05', startDate:'2029-01-01'},
    {id:'start', rank:10, startDate:'2030-03-04'},
    {id:'target', rank:5, targetDate:'2030-03-03'},
    {id:'waiting', rank:2, reminder:{state:'scheduled', date:'2030-03-03'}},
    {id:'past', rank:100, targetDate:'2000-12-31'},
  ].sort(compareRows);
  assert.deepEqual(rows.map(row => row.id), ['past','waiting','target','start','due','plain']);
  assert.equal(moveRank(rows, 1, 3), null);
  const moved = {...rows[1], ...moveRank(rows, 1, 2)};
  assert.ok(compareRows(moved, rows[2]) > 0);
  assert.ok(compareRows(moved, rows[3]) < 0);
  assert.ok(compareRows(togglePin(rows[4]), rows[0]) < 0);
});

test('激活提醒按目标日优先，同日按进入时间，置顶可撤销', () => {
  const todo = (id, date, enteredAt) => ({id, type:'todo', reminder:{state:'active',date,enteredAt}});
  const later = todo('a','2030-01-03','2030-01-01');
  const earlier = todo('b','2030-01-02','2030-01-02');
  assert.ok(compareRows(earlier, later) < 0);
  assert.ok(compareRows(togglePin(later), earlier) < 0);
  assert.ok(compareRows(togglePin(togglePin(later)), earlier) > 0);
});
test('项目状态和置顶分组独立，拖动跨组失败且不会生成历史',()=>{
 const items=[['paused',false],['active',false],['paused',true],[null,true]].map(([status,pinned])=>({...createProject('夹具',{status}),pinned}));
 assert.deepEqual(items.sort(compareRows).map(subgroup),[0,1,2,3]);
 assert.equal(moveRank(items,0,3),null);
 const old=items[0], next=patchProject(old,{nextStep:'新步骤'});
 assert.equal(next.pinned,true);assert.ok(Number.isFinite(next.rank));assert.deepEqual(next.updates.slice(0,-1),old.updates);assert.equal(next.updates.at(-1).field,'nextStep');
 assert.equal(patchProject(next,{nextStep:'新步骤'}),next);
});
test('同一毫秒的相邻旧事项中间插入只改被拖动项',()=>{
 const rows=['a','b','c'].map(id=>({...createNote(id,'2026-01-01T00:00:00.000Z'),id})).sort(compareRows);
 const moved={...rows[2],...moveRank(rows,2,1)};
 assert.deepEqual([rows[0],rows[1],moved].sort(compareRows).map(x=>x.id),['a','c','b']);
});
test('退回已关联待办，同 ID 保留来源和标签，可导出及双端校验',()=>{
 const source=createNote('来源'), old=convertNote([source],source.id,'todo');
 const target=old.find(x=>x.type==='todo');target.tags=['工作'];target.urgent=true;
 const result=returnTodo(old,target.id), note=result.find(x=>x.id===target.id);
 assert.equal(note.type,'note');assert.equal(note.createdAt,target.createdAt);assert.equal(note.urgent,undefined);assert.deepEqual(note.tags,['工作']);
 assert.deepEqual(result.find(x=>x.id===source.id),old.find(x=>x.id===source.id));
 validateWorkbenchData(JSON.parse(JSON.stringify({schemaVersion:2,items:result})));
 const input=syncSchema.parse({id:note.id,expectedVersion:1,requestId:'isolated-return',item:note});assert.deepEqual(syncItem(input,target,result),note);
 assert.throws(()=>syncItem(input,{...target,done:true},result));assert.throws(()=>returnTodo([{...target,done:true}],target.id));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoutine, createTodo, createSimpleItem, validateWorkbenchData } from '../src/data/workbenchData.js';
import { exportBackup, parseBackup } from '../src/data/achievements.js';
import { searchItems, itemStateLabel } from '../src/data/searchItems.js';
import { createReminderQueue, setReminderDate, applyDueReminders } from '../src/data/reminders.js';
import { equal } from '../src/sync/syncStore.js';
import { scheduleDate, nextScheduleDate, nextMidnight, matchesSchedule, routineState,
  setSchedule, pauseRoutine, completeRoutine, undoRoutine } from '../src/data/routineSchedule.js';

const daily = {frequency:'daily', paused:false, timeZone:'Asia/Shanghai'};
const weekly = {...daily,frequency:'weekly',days:[1,3,7]};
const monthly = dayOfMonth => ({...daily,frequency:'monthly',dayOfMonth});
const now = new Date('2026-12-27T15:59:59Z'), tomorrow = new Date('2026-12-27T16:00:00Z');
const plain = createRoutine('读书'), routine = setSchedule(plain,daily,now);
const done = completeRoutine(routine,now,crypto.randomUUID());
const data = (...items) => ({schemaVersion:2,items});

test('周期只按规则时区的自然日命中，跨夏令时精确换日', () => {
  assert.equal(scheduleDate(daily,now),'2026-12-27');
  assert.equal(scheduleDate(daily,tomorrow),'2026-12-28');
  assert.equal(nextMidnight(daily,now),tomorrow.getTime());
  const ny = {timeZone:'America/New_York'};
  assert.equal(scheduleDate(ny,tomorrow),'2026-12-27');
  assert.equal(nextMidnight(ny,new Date('2026-03-08T05:00Z')),Date.parse('2026-03-09T04:00Z'));
  assert.equal(nextMidnight(ny,new Date('2026-11-01T04:00Z')),Date.parse('2026-11-02T05:00Z'));
  assert.equal(nextScheduleDate(daily,'2026-12-31'),'2027-01-01');
  assert.deepEqual([21,22,23,24,25,26,27].map(day=>matchesSchedule(weekly,'2026-12-'+day)),[true,false,true,false,false,false,true]);
  assert.equal(nextScheduleDate(weekly,'2026-12-23'),'2026-12-27');
  assert.equal(routineState(setSchedule(plain,{...weekly,days:[7]},now),tomorrow),'next');
});

test('每月 29、30、31 号不补到月末，小月精确跳过', () => {
  for (const [day,after,next] of [
    [29,'2027-01-29','2027-03-29'],[29,'2028-01-29','2028-02-29'],[29,'2100-01-29','2100-03-29'],
    [30,'2028-01-30','2028-03-30'],[31,'2028-01-31','2028-03-31'],[31,'2028-03-31','2028-05-31'],
    [31,'2028-05-31','2028-07-31'],[31,'2028-08-31','2028-10-31'],[31,'2028-10-31','2028-12-31'],
  ]) assert.equal(nextScheduleDate(monthly(day),after),next);
  assert.equal(matchesSchedule(monthly(31),'2026-04-30'),false);
});

test('完成、快照撤销、暂停恢复、改规则保留时区、取消定时清理', () => {
  assert.equal(routineState(done,now),'completed');
  assert.equal(completeRoutine(done,now,crypto.randomUUID()),null);
  assert.equal(routineState(done,tomorrow),'due');
  assert.equal(undoRoutine(done,done,now,equal).routineCompletion,undefined);
  assert.equal(undoRoutine(done,done,tomorrow,equal),null);
  for (const changed of [{...done,title:'云端'}, {...done,updatedAt:tomorrow.toISOString()},
    {...done,routineCompletion:{...done.routineCompletion,completionId:crypto.randomUUID()}}, {...done,tags:['修改']}]) {
    assert.equal(undoRoutine(changed,done,now,equal),null);
  }
  const paused = pauseRoutine(done,true,now);
  assert.equal(routineState(paused,now),'paused');
  assert.deepEqual(pauseRoutine(paused,false,now),done);
  const changed = setSchedule(paused,{...weekly,timeZone:'UTC'},now);
  assert.equal(changed.schedule.timeZone,daily.timeZone);
  assert.equal(changed.schedule.paused,true);
  assert.deepEqual(setSchedule(changed,null,now),{...plain,updatedAt:now.toISOString()});
  assert.equal(itemStateLabel(plain),'');
  assert.equal(itemStateLabel(changed),'已暂停');
  assert.deepEqual(searchItems([plain,changed],'每周一'),[changed]);
  assert.deepEqual(parseBackup(JSON.parse(JSON.stringify(exportBackup(data(changed))))).data,data(changed));
  assert.deepEqual(parseBackup(data(plain)).data,data(plain));
});

test('备份严格拒绝非法组合、时区、日期、字段、星期顺序和完成锚点', () => {
  for (const schedule of [null, {...daily,days:[1]}, {...daily,paused:1}, {...daily,timeZone:'Bad/Invalid'},
    {...daily,timeZone:'+08:00'}, {...daily,extra:true}, {...daily,frequency:'yearly'}, monthly(0),monthly(32),monthly(1.2),
    ...[[],[1,1],[0],[8],[2,1],[1.5],['1'],null].map(days=>({...weekly,days}))]) {
    assert.throws(()=>validateWorkbenchData(data({...plain,schedule})),/定时/);
  }
  for (const item of [{...createTodo('非日常',false),schedule:daily},{...plain,routineCompletion:done.routineCompletion},
    ...[null,{completionId:''},{completionId:'bad'},{lastCompletedDate:'2026-02-29'},{x:1}].map(patch=>({
      ...done,routineCompletion:patch && {...done.routineCompletion,...patch},
    }))]) assert.throws(()=>validateWorkbenchData(data(item)),/定时/);
});

test('混合队列保持当前条，独立冷却，次日重新入队，错过的周提醒归静', () => {
  let time = now.getTime() - 7200000, raw = '{}';
  const storage = { getItem:()=>raw, setItem:(_,v)=>{raw=v;} };
  const make = () => createReminderQueue({storage,now:()=>time});
  const queue = make();
  const date = applyDueReminders([setReminderDate(createSimpleItem('waiting','日期'),'2026-12-27')],now)[0];
  const sunday = setSchedule(createRoutine('仅周日'),{...weekly,days:[7]},now);
  const items = [date,routine,sunday];
  assert.equal(queue.open([routine]),routine);
  assert.equal(queue.reconcile(items),routine);
  assert.equal(queue.remaining,2);
  assert.equal(queue.acknowledge(items),date);
  assert.equal(JSON.parse(raw)[routine.id+':routine:2026-12-27'],time);
  assert.equal(queue.acknowledge(items),sunday);
  assert.equal(queue.acknowledge(items),null);
  time += 3599999;
  assert.equal(make().open(items),null);
  time++;
  assert.equal(make().open([routine]),routine);
  time = now.getTime();
  assert.equal(queue.open([routine,sunday]),routine);
  queue.acknowledge([routine,sunday]);
  time = tomorrow.getTime();
  assert.equal(queue.reconcile([routine,sunday]),routine);
  assert.equal(queue.remaining,0);
});

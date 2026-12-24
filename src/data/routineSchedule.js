import { isCalendarDate } from './workbenchData.js';

const formatters = new Map();
function calendar(zone) {
  if (!formatters.has(zone)) {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone:zone, year:'numeric', month:'2-digit', day:'2-digit', calendar:'gregory',
    });
    formatters.set(zone, formatter);
  }
  return formatters.get(zone);
}

export function validTimeZone(zone) {
  if (typeof zone !== 'string' || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(zone)) return false;
  try { calendar(zone); return true; } catch { return false; }
}

export function browserTimeZone() {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return validTimeZone(zone) ? zone : 'Asia/Shanghai';
}

const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value,key));
export function validSchedule(rule) {
  if (!rule || typeof rule.paused !== 'boolean' || !validTimeZone(rule.timeZone)) return false;
  const base = ['frequency','paused','timeZone'];
  switch (rule.frequency) {
    case 'daily': return exact(rule,base);
    case 'weekly': return exact(rule,[...base,'days']) && Array.isArray(rule.days)
      && rule.days.length > 0 && rule.days.length <= 7
      && [...rule.days].every((day,i) => Number.isInteger(day) && day > (rule.days[i-1] ?? 0) && day <= 7);
    case 'monthly': return exact(rule,[...base,'dayOfMonth']) && Number.isInteger(rule.dayOfMonth)
      && rule.dayOfMonth >= 1 && rule.dayOfMonth <= 31;
    default: return false;
  }
}

export function validateRoutine(item) {
  if (!Object.hasOwn(item,'schedule') && !Object.hasOwn(item,'routineCompletion')) return;
  if (item.type !== 'routine' || !validSchedule(item.schedule)) throw new Error('定时提醒规则或时区无效。');
  const done = item.routineCompletion;
  if (Object.hasOwn(item,'routineCompletion') && (!exact(done,['lastCompletedDate','completionId'])
    || !isCalendarDate(done.lastCompletedDate) || typeof done.completionId !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(done.completionId))) {
    throw new Error('定时提醒完成记录无效。');
  }
}

export function scheduleDate(rule, instant) {
  const parts = Object.fromEntries(calendar(rule.timeZone).formatToParts(instant).map(p => [p.type,p.value]));
  return parts.year.padStart(4,'0') + '-' + parts.month + '-' + parts.day;
}

// 在真实时间轴找下一个自然日的边界，兼容 23/25 小时以及非整点时区。
export function nextMidnight(rule, now) {
  const today = scheduleDate(rule,now);
  let low = now.getTime(), high = low + 36 * 3600000;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (scheduleDate(rule,mid) === today) low = mid;
    else high = mid;
  }
  return high;
}

export const isoDay = date => new Date(date + 'T00:00:00Z').getUTCDay() || 7;
export const matchesSchedule = (rule, date) => rule.frequency === 'daily'
  || (rule.frequency === 'weekly' ? rule.days.includes(isoDay(date)) : Number(date.slice(-2)) === rule.dayOfMonth);

// 只在日历上向前走，不将超出月长的日号归一到下月。
export function nextScheduleDate(rule, after) {
  const date = new Date(after + 'T00:00:00Z');
  for (let i = 0; i < 62; i++) {
    date.setUTCDate(date.getUTCDate()+1);
    const day = date.toISOString().slice(0,10);
    if (matchesSchedule(rule,day)) return day;
  }
  throw new Error('无法计算下次定时提醒。');
}

export function routineState(item, now) {
  if (item.schedule.paused) return 'paused';
  const date = scheduleDate(item.schedule,now);
  if (item.routineCompletion?.lastCompletedDate === date) return 'completed';
  return matchesSchedule(item.schedule,date) ? 'due' : 'next';
}
export const dueRoutine = (item, now) => item.type === 'routine' && !item.trashedAt && item.schedule && routineState(item,now) === 'due';
export const weekdays = [...'一二三四五六日'];
export function scheduleLabel(rule) {
  if (rule.frequency === 'daily') return '每天';
  if (rule.frequency === 'weekly') return '每周' + rule.days.map(day => weekdays[day-1]).join('、');
  return '每月' + rule.dayOfMonth + ' 号';
}

export function setSchedule(item, rule, now) {
  const { schedule, routineCompletion, ...base } = item;
  base.updatedAt = now.toISOString();
  if (!rule) return base;
  return { ...item, updatedAt:base.updatedAt, schedule:{
    ...rule, paused:schedule?.paused ?? false, timeZone:schedule?.timeZone ?? rule.timeZone,
  }};
}

export function pauseRoutine(item, paused, now) {
  return { ...item, schedule:{...item.schedule, paused}, updatedAt:now.toISOString() };
}

export function completeRoutine(item, now, completionId) {
  if (!dueRoutine(item,now)) return null;
  return { ...item, updatedAt:now.toISOString(),
    routineCompletion:{lastCompletedDate:scheduleDate(item.schedule,now), completionId} };
}

export function undoRoutine(item, expected, now, equal) {
  if (!item?.schedule || item.trashedAt || !item.routineCompletion
    || item.routineCompletion.lastCompletedDate !== scheduleDate(item.schedule,now)
    || item.routineCompletion.completionId !== expected?.routineCompletion?.completionId
    || !equal(item,expected)) return null;
  const { routineCompletion, ...base } = item;
  return { ...base, updatedAt:now.toISOString() };
}

import { activeReminder, compareReminders, stopReminder } from './reminders.js';
import { isCalendarDate } from './workbenchData.js';
import { generateKeyBetween } from 'fractional-indexing';
// 旧待办可能只有 urgent。直接推导有效置顶，无须为读取旧数据创建同步操作。
export function isPinned(item) {
  return item.pinned === true || (item.type === 'todo' && item.urgent === true);
}
export function togglePin(item) {
  const next = { ...item, pinned: !isPinned(item) };
  if (item.type === 'todo' && item.urgent) next.urgent = false;
  return next;
}
export function subgroup(item) {
  if (item.type === 'project') return (item.status === 'paused' ? 2 : 0) + (item.pinned ? 0 : 1);
  if (activeReminder(item)) return isPinned(item) ? -2 : -1;
  if (item.type === 'todo') return item.urgent ? 0 : item.pinned ? 1 : 2;
  return item.pinned ? 0 : 1;
}
// 老备份按创建时间及稳定 ID 回退。手动排序只改 rank，不改业务时间或项目历史。
export const rankOf = item => item.rank ?? -Date.parse(item.createdAt);
const tieOf = item => item.rankTie ?? 'a0'+Array.from(item.id,c=>c.codePointAt(0).toString(16).padStart(6,'0')).join('')+'V';
const compareText = (a,b) => a<b?-1:a>b?1:0;
// 日期均为本地日历的 YYYY-MM-DD，直接比较可避免跨时区偏移。
export function orderDate(item) {
  const reminderDate = item.reminder?.state !== 'stopped' && item.reminder?.date;
  return [item.targetDate, item.dueDate, reminderDate, item.startDate].find(isCalendarDate) ?? '';
}
// 项目开始日期仅用于排序和详情，列表（含手动排序）不展示。
export function listDate(item) {
  if (item.type !== 'project') return orderDate(item);
  return isCalendarDate(item.dueDate) ? item.dueDate : '';
}
export function dragGroup(item) {
  return subgroup(item) + ':' + orderDate(item);
}
export function compareRows(a,b) {
  const group = subgroup(a) - subgroup(b);
  if (group) return group;
  const leftDate = orderDate(a), rightDate = orderDate(b);
  if (leftDate !== rightDate) {
    if (!leftDate) return 1;
    if (!rightDate) return -1;
    return compareText(leftDate, rightDate);
  }
  if (activeReminder(a) && activeReminder(b)) return compareReminders(a,b);
  return rankOf(a)-rankOf(b) || compareText(tieOf(a),tieOf(b)) || compareText(a.id,b.id);
}
export function frontRank(items, item, now = Date.now()) {
  return items.filter(x => !x.trashedAt && x.id !== item.id && x.type === item.type && subgroup(x) === subgroup(item)).reduce((v,x) => Math.min(v,rankOf(x)-1), -now);
}
export function moveRank(rows, from, to) {
  const current = rows[from];
  if (activeReminder(current)) return null;
  if (!current || !rows[to] || from === to || dragGroup(current) !== dragGroup(rows[to])) return null;
  const rest = rows.filter(x => x.id !== current.id);
  const left = rest[to-1], right = rest[to];
  const hasLeft = left && dragGroup(left) === dragGroup(current), hasRight = right && dragGroup(right) === dragGroup(current);
  if (!hasLeft) return {rank:frontRank(rows,current)};
  if (!hasRight) return {rank:rankOf(left)+1};
  const middle = rankOf(left)+(rankOf(right)-rankOf(left))/2;
  if (middle > rankOf(left) && middle < rankOf(right)) return {rank:middle};
  // 同毫秒创建或多次插入导致数字间距耗尽时，细分相邻位置，只写被拖动项。
  const upper = rankOf(left) === rankOf(right) ? tieOf(right) : null;
  return {rank:rankOf(left),rankTie:generateKeyBetween(tieOf(left),upper)};
}
export function returnTodo(items,id) {
  const old = items.find(x => x.id === id);
  if (old?.type !== 'todo' || old.done) throw new Error('只能退回未完成待办。');
  const {urgent, ...note} = stopReminder(old, true);
  note.type = 'note'; note.returnedFromTodo = true; note.rank = frontRank(items,note); note.updatedAt = new Date().toISOString();
  return items.map(x => x.id === id ? note : x);
}

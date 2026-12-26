import { DEFAULT_USER_TAGS, normalizeUserTags } from './userTags.js';
import { matchingRules } from './tagRules.js';

const builtins = [
  [/六级|cet-?6/, '六级'], [/英语|英文|听力|单词|雅思|托福/, '英语'],
  [/复习|作业|课程|考试|预习|论文|实验报告|数据结构|真题|背单词|上课|期末|听课|笔记/, '学习'],
  [/写代码|写程序|编程|算法|调试|修复|bug|python|java|vue|github|前端|后端|接口|脚本|数据库|小程序|开发/, '代码'],
  [/简历|面试|投递|招聘|求职/, '求职'], [/实习|实训/, '实习'],
  [/备份|归档|导出数据/, '备份'], [/跑步|运动|训练|健身|游泳|骑行|打球/, '健身'],
  [/体检|挂号|复诊|医院|看病|睡觉|吃药|早睡|牙医|体重/, '健康'],
  [/买|下单|采购|超市|补货/, '购物'], [/洗衣|打扫|做饭|取快递|打车|交电费|收拾/, '生活'],
  [/看书|读书|阅读|图书馆/, '阅读'], [/画画|剪辑|拍摄|写稿|写文章|写小说/, '创作'],
  [/看电影|追剧|打游戏/, '娱乐'],
];
const defaults = [...new Set([...DEFAULT_USER_TAGS, ...builtins.map(([, tag]) => tag)])];

export function tagError(tag) {
  if (!tag || tag.length > 60) return '标签名应为 1–60 个字符。';
  if (['优先处理', '急需处理', '需要处理'].includes(tag)) return '系统状态不能作为标签。';
  return '';
}

// 别名只以固定的内置名称为键。空字符串表示停用该内置标签。
export function tagCatalog(items, { aliases = {} }) {
  const counts = new Map();
  for (const item of items) {
    for (const tag of normalizeUserTags(item.tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  const names = normalizeUserTags([...defaults.map(tag => aliases[tag] ?? tag), ...counts.keys()]);
  const sorted = [...names].sort((a,b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0));
  return { names, sorted, counts };
}

export function suggestTags(title, { rules, enabled = true, aliases = {} }, available, manual, removed) {
  let text = title.toLowerCase();
  const hits = matchingRules(title, rules, available);
  const fixed = normalizeUserTags([...hits.map(rule => rule.tag), ...manual]).filter(tag => !removed.includes(tag));
  const suggested = [];
  if (enabled && fixed.length < 2) {
    // 自定义规则已覆盖的词，即使用户划掉了匹配标签，也不再拿来猜测。
    for (const rule of hits) text = text.replaceAll(rule.keyword.toLowerCase(), ' ');
    const candidates = new Set(available.filter(tag => tag.length >= 2 && text.includes(tag.toLowerCase())));
    for (const [pattern, name] of builtins) {
      if (pattern.test(text)) candidates.add(aliases[name] ?? name);
    }
    for (const tag of candidates) {
      if (!tagError(tag) && !fixed.includes(tag) && !removed.includes(tag)) suggested.push(tag);
      if (fixed.length + suggested.length === 2) break;
    }
  }
  // 手选优先保留，极端情况下只截断超出同步契约容量的自动规则。
  const tags = [...fixed, ...suggested];
  if (tags.length > 30) {
    const keep = new Set(manual);
    for (const tag of fixed) if (keep.size < 30) keep.add(tag);
    return { tags: fixed.filter(tag => keep.has(tag)), suggested };
  }
  return { tags, suggested };
}

export function replaceTag(tags, source, target) {
  return [...new Set(tags.map(tag => tag === source ? target : tag).filter(Boolean))];
}

export function changeTagSettings(settings, source, target) {
  const aliases = { ...settings.aliases };
  for (const name of defaults) if ((aliases[name] ?? name) === source) aliases[name] = target;
  const rules = [];
  for (const rule of settings.rules) {
    const tag = rule.tag === source ? target : rule.tag;
    if (tag && !rules.some(r => r.keyword === rule.keyword && r.tag === tag)) rules.push({ ...rule, tag });
  }
  return { ...settings, aliases, rules };
}

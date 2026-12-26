import test from 'node:test';
import assert from 'node:assert/strict';
import { createTodo, createNote, createImportantDate, createSimpleItem, validateWorkbenchData } from '../src/data/workbenchData.js';
import { normalizeUserTags } from '../src/data/userTags.js';
import { IDBFactory } from 'fake-indexeddb';
import { createSyncStore } from '../src/sync/syncStore.js';
import { createOfflineStore } from '../src/offline/store.js';
import { searchItems } from '../src/data/searchItems.js';
import { changeTagSettings, replaceTag, suggestTags, tagCatalog, tagError } from '../src/data/quickTags.js';

test('快速记录各类型的多标签保持原格式并兼容完整备份，空标签仍有效', () => {
  const factories = [() => createTodo('标签待办', false), () => createNote('标签随笔'),
    () => createImportantDate('标签重要日', '2027-01-01'),
    ...['project', 'waiting', 'shopping', 'creation'].map(type => () => createSimpleItem(type, '标签事项'))];
  for (const make of factories) {
    const item = make(); item.tags = normalizeUserTags(['#学习', ' 生活 ', '学习']);
    const restored = validateWorkbenchData(JSON.parse(JSON.stringify({ schemaVersion: 2, items: [item] })));
    assert.deepEqual(restored.items[0].tags, ['学习', '生活']);
    item.tags = []; assert.doesNotThrow(() => validateWorkbenchData({ schemaVersion: 2, items: [item] }));
  }
});

const settings = { enabled:true, rules:[{ keyword:'六级', tag:'英语' }] };
const suggestions = (text, preferences = settings, manual = [], removed = []) =>
  suggestTags(text, preferences, tagCatalog([], preferences).names, manual, removed);

test('快捷标签仅补足两枚，自定义命中词不再用于内置匹配，移除后不补回', () => {
  assert.deepEqual(suggestions('复习六级听力'), { tags:['英语','学习'], suggested:['学习'] });
  assert.deepEqual(suggestions('六级',settings,[],['英语']).tags, []);
  assert.deepEqual(suggestions('复习六级',settings,['手选','英语']).tags, ['英语','手选']);
  assert.deepEqual(suggestions('复习六级听力',{...settings,enabled:false},['手选']).tags, ['英语','手选']);
  assert.deepEqual(suggestions('调试 Vue 写 BUG 做作业买菜').tags, ['学习','代码']);
  assert.deepEqual(suggestions('gpt备份').tags, ['备份']);
  assert.deepEqual(suggestTags('明天面试',settings,['面试'],[],[]).tags, ['面试','求职']);
  assert.deepEqual(suggestions('普通文本').tags, []);
  assert.ok(tagError('优先处理') && tagError('a'.repeat(61)));
});

test('内置标签的改名、合并和删除可连续操作，不复活已停用的匹配，规则与事项去重', () => {
  const renamed = changeTagSettings(settings,'英语','语言');
  assert.deepEqual(suggestions('听力',renamed).tags,['语言']);
  assert.deepEqual(suggestions('六级',renamed).tags,['语言']);
  const merged = changeTagSettings({...renamed, rules:[...renamed.rules,{keyword:'六级',tag:'学习'}]},'语言','学习');
  assert.deepEqual(merged.rules,[{keyword:'六级',tag:'学习'}]);
  assert.deepEqual(replaceTag(['语言','学习','手选'],'语言','学习'), ['学习','手选']);
  const deleted = changeTagSettings(merged,'学习','');
  assert.deepEqual(suggestions('听力 作业',deleted).tags,[]);
  assert.deepEqual(deleted.rules,[]);
  assert.ok(!tagCatalog([],deleted).names.includes('学习'));
  assert.deepEqual(replaceTag(['语言','学习'],'学习',''),['语言']);
});

test('搜索名称或标签，# 只匹配标签且可结合完成筛选', () => {
  const a = {...createTodo('听力',false),tags:['English'],done:true};
  const b = createTodo('English',false);
  const c = {...createTodo('翻译',false),tags:['English']};
  const items = [a,b,c,{...a,trashedAt:'2026-01-01'}];
  assert.deepEqual(searchItems(items,'Eng'),[a,b,c]);
  assert.deepEqual(searchItems(items,'#'),[a,c]);
  assert.deepEqual(searchItems(items,'#english'),[a,c]);
  assert.deepEqual(searchItems(items,' #EN ',true),[a]);
});

for (const offline of [true,false]) test((offline?'离线':'云端')+'版本机标签设置与事项同事务保存，过期写入整体拒绝',async t => {
  const indexedDB = new IDBFactory();
  const store = offline ? createOfflineStore({indexedDB}) : createSyncStore({indexedDB,storage:{getItem:()=>null}});
  t.after(()=>store.close());
  const initial = await store.read();
  const data = {schemaVersion:2,items:[{...createTodo('听力',false),tags:['英语']}]};
  const first = await store.save(data,initial.revision,{tagSettings:settings});
  const renamed = changeTagSettings(settings,'英语','语言');
  const next = { ...data, items:[{...data.items[0],tags:['语言']}] };
  const toggled = await store.save(data,first.revision,{tagSettings:{...settings,enabled:false}});
  assert.ok(toggled.revision > first.revision);
  await assert.rejects(store.save(next,first.revision,{tagSettings:renamed}),/窗口/);
  assert.equal((await store.read()).tagSettings.enabled,false);
  assert.deepEqual((await store.read()).data,data);
  await store.save(next,toggled.revision,{tagSettings:renamed});
  const saved = await store.read();
  assert.deepEqual(saved.data,next);
  assert.deepEqual(saved.tagSettings,renamed);
  if (!offline) assert.deepEqual(saved.outbox,{});
});

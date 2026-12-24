import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {parse,compileScript,compileTemplate} from '@vue/compiler-sfc';
import {Window} from 'happy-dom';
import {IDBFactory} from 'fake-indexeddb';
import {createOfflineStore} from '../src/offline/store.js';
import {createImportantDate,createTodo,toggleTodo} from '../src/data/workbenchData.js';

test('脱机页面的项目卡片、回收、撤销和重要日编辑保护', async t => {
  const window = new Window({url:'https://isolated.invalid/'});
  for (const key of ['document','Document','ShadowRoot','Element','HTMLElement','SVGElement','Node','MutationObserver','ResizeObserver','localStorage','sessionStorage','Image']) globalThis[key] = window[key];
  globalThis.window = window;
  globalThis.requestAnimationFrame = fn => setTimeout(() => fn(performance.now()),16);
  globalThis.cancelAnimationFrame = clearTimeout;
  globalThis.indexedDB = new IDBFactory();
  window.HTMLDialogElement.prototype.showModal = function(){this.open=true;};
  window.HTMLDialogElement.prototype.close = function(){this.open=false;};
  window.HTMLElement.prototype.showPopover = function(){};
  window.HTMLElement.prototype.scrollIntoView = function(){};
  window.confirm = () => true;
  const matchMedia = window.matchMedia.bind(window);
  window.matchMedia = query => {
    const media = matchMedia(query);
    if (query === '(prefers-reduced-motion: reduce)') Object.defineProperty(media,'matches',{value:true});
    return media;
  };
  localStorage.setItem('personal-workbench.splash.enabled.v1','false');
  localStorage.setItem('personal-workbench.tag-rules.v1',JSON.stringify([{keyword:'项目',tag:'自动'},{keyword:'项目',tag:'移除'}]));

  const {createApp,shallowRef,nextTick} = await import('vue');
  const store = createOfflineStore();
  const snapshot = shallowRef(null);
  let fail = false;
  globalThis.isolatedSync = {
    snapshot, status:shallowRef({phase:'local'}),
    async initialize(){return snapshot.value=await store.read();},
    async save(...args){if(fail)throw Error('隔离注入保存失败');return snapshot.value=await store.save(...args);},
    async checkReminders(...args){return snapshot.value=await store.checkReminders(...args);}
  };
  const todo = createTodo('用于撤销的待办',false);
  const done = toggleTodo(createTodo('已完成样本',false));
  const important = {...createImportantDate('原重要日','2050-01-05'), tags:['原标签'], pinned:true, rank:7};
  const initial = await store.read();
  await store.save({schemaVersion:2,items:[todo,done,{...createTodo('提供规则可选标签',false),tags:['自动','移除']},important]},initial.revision);
  const output = path.resolve('.ui-fixture-'+crypto.randomUUID()+'.mjs');
  t.after(async()=>{await store.close();await window.happyDOM.abort();fs.rmSync(output,{force:true});});
  const aliases = new Map([
    ['./cloud/useCloudWorkbench.js','src/offline/cloud.js'],
    ['./sync/useSyncWorkbench.js','sync'],
    ['virtual:pwa-register/vue','pwa']
  ]);
  await build({entryPoints:['src/App.vue'],outfile:output,bundle:true,platform:'node',format:'esm',external:['vue'],define:{'import.meta.env.MODE':'"offline"','import.meta.hot':'undefined'},plugins:[{name:'isolated-app',setup(b){
    b.onResolve({filter:/.*/},({path:spec})=>{
      const target=aliases.get(spec);
      if(target)return target.startsWith('src/')?{path:path.resolve(target)}:{namespace:'fixture',path:target};
    });
    b.onLoad({filter:/.*/,namespace:'fixture'},({path:spec})=>({contents:spec==='sync'
      ? 'export const useSyncWorkbench = () => globalThis.isolatedSync;'
      : "export const useRegisterSW = () => ({needRefresh:false});"}));
    b.onLoad({filter:/\.vue$/},({path:file})=>{
      const {descriptor}=parse(fs.readFileSync(file,'utf8'));
      const contents=descriptor.scriptSetup||descriptor.script
        ? compileScript(descriptor,{id:file,inlineTemplate:true}).content
        : compileTemplate({source:descriptor.template.content,filename:file,id:file}).code+'\nexport default {render};';
      return {contents,resolveDir:path.dirname(file)};
    });
  }}]});
  const App = (await import(pathToFileURL(output).href)).default;
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(App);
  app.mount(host);
  t.after(()=>{app.unmount();host.remove();});

  const button = (label,root=document) => {
    const found = [...root.querySelectorAll('button')].find(el=>el.textContent.trim()===label||el.getAttribute('aria-label')===label);
    assert.ok(found,label);
    return found;
  };
  const set = (el,value) => {el.value=value;el.dispatchEvent(new window.Event('input',{bubbles:true}));};
  const submit = form => form.dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true}));
  const tick = async()=>{await nextTick();await new Promise(resolve=>setTimeout(resolve,10));await nextTick();};
  const wait = async(fn)=>{for(let i=0;i<50;i++){await tick();if(fn())return;}assert.fail(document.body.textContent.slice(0,600));};
  const inline = document.querySelector('main form.quick-entry');
  const inlineTitle = inline.querySelector('#task-title');
  const todoCheck = inline.querySelector('input[type=checkbox]');
  const quickTrigger = button('更多选项',inline);
  const quick = () => document.querySelector('dialog[open] .quick-form');
  const quickTitle = () => quick()?.querySelector('#quick-dialog-title');
  const dialog = () => document.querySelector('dialog[aria-label="新增项目"]');
  await wait(()=>!quickTrigger.disabled);
  assert.equal(quick(),null);
  assert.equal(inlineTitle.placeholder,'记录一下...');
  submit(inline);
  await wait(()=>inline.querySelector('[role=alert]'));
  set(inlineTitle,'项目草稿');
  await tick();
  button('移除标签 移除',inline).click();
  quickTrigger.focus();
  quickTrigger.click();
  await wait(()=>quickTitle());
  assert.equal(document.activeElement,quickTitle());
  assert.equal(quickTitle().value,'项目草稿');
  assert.equal(document.querySelectorAll('#task-title').length,1);
  button('标签',quick()).click();
  await tick();
  set(quick().querySelector('[type=search]'),'手选');
  await tick();
  button('将「手选」加入本次草稿').click();
  await tick();
  button('项目',quick()).click();
  await wait(()=>dialog()?.open);
  assert.equal(document.activeElement,dialog().querySelector('input'));
  assert.equal(document.querySelectorAll('dialog[open]').length,1);
  assert.equal(dialog().querySelector('textarea'),null);
  assert.equal(dialog().querySelectorAll('input').length,1);
  button('展开详情、标签和日期',dialog()).click();
  await tick();
  const fields = [...dialog().querySelectorAll('label')].map(el=>el.firstChild.textContent);
  assert.equal(dialog().querySelector('input').value,'项目草稿');
  assert.deepEqual([...dialog().querySelectorAll('input[type=checkbox]:checked')].map(el=>el.value),['自动','手选']);
  button('取消',dialog()).click();
  await wait(()=>!dialog());
  assert.equal(quickTitle().value,'项目草稿');
  assert.ok(button('移除标签 手选',quick()));
  assert.equal((await store.read()).data.items.length,4);

  submit(quick());
  await wait(()=>dialog()?.open);
  button('展开详情、标签和日期',dialog()).click();
  await tick();
  set(dialog().querySelector('textarea'),'保留的卡片输入');
  button('收起详情',dialog()).click();
  await tick();
  button('展开详情、标签和日期',dialog()).click();
  await tick();
  fail=true;
  submit(dialog().querySelector('form'));
  await wait(()=>dialog().querySelector('[role=alert]'));
  assert.equal(dialog().querySelector('textarea').value,'保留的卡片输入');
  assert.equal(dialog().querySelector('input').value,'项目草稿');
  fail=false;
  submit(dialog().querySelector('form'));submit(dialog().querySelector('form'));
  await wait(()=>!dialog());
  let items = (await store.read()).data.items;
  assert.equal(items.filter(item=>item.type==='project').length,1);
  assert.equal(items.find(item=>item.type==='project').currentSituation,'保留的卡片输入');
  assert.equal(quick(),null);
  assert.equal(inlineTitle.value,'');
  set(inlineTitle,'首页原稿');
  todoCheck.click();
  await tick();
  quickTrigger.click();
  await wait(()=>quickTitle());
  assert.equal(quickTitle().value,'首页原稿');
  assert.equal(quick().querySelector('input[type=checkbox]').checked,true);

  set(quickTitle(),'保留的另一个草稿');
  window.confirm = () => false;
  button('取消',quick()).click();
  await tick();
  assert.equal(quickTitle().value,'保留的另一个草稿');
  window.confirm = () => true;
  button('取消',quick()).click();
  await wait(()=>!quick());
  assert.equal(inlineTitle.value,'首页原稿');
  assert.equal(todoCheck.checked,true);
  button('添加项目').click();
  await wait(()=>dialog()?.open);
  assert.ok(dialog().classList.contains('create-sheet'));
  assert.ok(dialog().querySelector('input').required);
  set(dialog().querySelector('input'),'   ');
  submit(dialog().querySelector('form'));
  await wait(()=>dialog().querySelector('[role=alert]'));
  set(dialog().querySelector('input'),'');
  button('展开详情、标签和日期',dialog()).click();
  await tick();
  const categoryFields = [...dialog().querySelectorAll('label')].map(el=>el.firstChild.textContent).filter(n=>!n.startsWith('#'));
  assert.deepEqual(categoryFields,fields.filter(n=>!n.startsWith('#')));
  assert.equal(dialog().querySelector('input').value,'');
  button('收起详情',dialog()).click();
  await tick();
  set(dialog().querySelector('input'),'分类入口');
  submit(dialog().querySelector('form'));
  await wait(()=>!dialog());
  assert.equal(quick(),null);
  assert.equal(inlineTitle.value,'首页原稿');

  const row = id => document.getElementById('item-'+id);
  row(todo.id).querySelector('.todo-title').click();
  await wait(()=>row(todo.id).querySelector('.todo-detail'));
  row(todo.id).querySelector('.edit-button').click();
  await wait(()=>row(todo.id).querySelector('.ordinary-name-editor input'));
  set(row(todo.id).querySelector('.ordinary-name-editor input'),'折叠须保留草稿');
  fail=true;
  button('收起待办').click();
  await tick();
  assert.equal(row(todo.id).querySelector('.ordinary-name-editor input').value,'折叠须保留草稿');
  fail=false;
  button('收起待办').click();
  await wait(()=>!row(todo.id));
  button('展开待办').click();
  await wait(()=>row(todo.id));
  assert.equal(row(todo.id).querySelector('.todo-detail'),null);

  row(todo.id).querySelector('.todo-title').click();
  await wait(()=>row(todo.id).querySelector('.delete-button'));
  row(todo.id).querySelector('.delete-button').click();
  await wait(()=>!row(todo.id));
  assert.ok((await store.read()).data.items.find(item=>item.id===todo.id).trashedAt);
  assert.equal(document.querySelector('.trash-row'),null);
  button('撤销').click();
  await wait(()=>row(todo.id));
  assert.equal((await store.read()).data.items.find(item=>item.id===todo.id).trashedAt,undefined);

  button('展开已完成').click();
  const doneRow = () => document.getElementById('completed-'+done.id);
  await wait(()=>doneRow());
  doneRow().querySelector('.todo-title').click();
  await wait(()=>doneRow().querySelector('.todo-title').getAttribute('aria-expanded')==='true');
  assert.equal(doneRow().querySelector('.edit-button'),null);
  assert.ok(doneRow().querySelector('.favorite-star'));
  assert.ok(doneRow().querySelector('.compact-action.delete-button'));
  button('收起已完成',document.querySelector('.completed-actions')).click();
  await wait(()=>!doneRow());
  button('展开已完成').click();
  await wait(()=>doneRow());
  assert.equal(doneRow().querySelector('.todo-title').getAttribute('aria-expanded'),'false');
  doneRow().querySelector('.todo-title').click();
  await wait(()=>doneRow().querySelector('.delete-button'));
  doneRow().querySelector('.delete-button').click();
  await wait(()=>!doneRow());
  button('展开已删除').click();
  await wait(()=>document.querySelector('.trash-row'));
  const trashRow = document.querySelector('.trash-row');
  assert.ok(!trashRow.textContent.includes('查看'));
  assert.ok(button('恢复',trashRow).classList.contains('compact-action'));
  trashRow.querySelector('.trash-title').click();
  await wait(()=>document.querySelector('dialog[aria-label="已删除事项"]')?.open);
  button('恢复',document.querySelector('dialog[aria-label="已删除事项"]')).click();
  await wait(()=>doneRow());
  assert.deepEqual((await store.read()).data.items.find(item=>item.id===done.id),done);

  const dateRow = () => row(important.id);
  const dateDialog = () => document.querySelector('dialog[aria-label="编辑重要日"]');
  dateRow().querySelector('.day-name').click();
  await wait(()=>dateRow().querySelector('.day-actions'));
  const editDate = async () => {
    button('编辑',dateRow()).click();
    await wait(()=>dateDialog()?.open);
  };
  await editDate();
  const before = await store.read();
  assert.equal(dateDialog().querySelector('#important-edit-title').value,important.title);
  assert.equal(dateDialog().querySelector('#important-edit-date').value,important.targetDate);
  set(dateDialog().querySelector('#important-edit-title'),'取消这次编辑');
  button('取消',dateDialog()).click();
  await wait(()=>!dateDialog());
  assert.equal((await store.read()).revision,before.revision);
  await editDate();
  set(dateDialog().querySelector('#important-edit-title'),'  原重要日  ');
  submit(dateDialog().querySelector('form'));
  await wait(()=>!dateDialog());
  assert.equal((await store.read()).revision,before.revision);

  await editDate();
  set(dateDialog().querySelector('#important-edit-title'),'  新名称  ');
  set(dateDialog().querySelector('#important-edit-date'),'2050-01-12');
  fail=true;
  submit(dateDialog().querySelector('form'));
  await wait(()=>dateDialog().querySelector('[role=alert]')?.textContent.includes('隔离注入保存失败'));
  assert.equal(dateDialog().querySelector('#important-edit-title').value,'  新名称  ');
  assert.equal(dateDialog().querySelector('#important-edit-date').value,'2050-01-12');
  assert.deepEqual((await store.read()).data.items,before.data.items);
  fail=false;
  submit(dateDialog().querySelector('form'));
  await wait(()=>!dateDialog());
  const saved=await store.read();
  const item=saved.data.items.find(item=>item.id===important.id);
  assert.equal(saved.data.items.length,before.data.items.length);
  assert.deepEqual(item,{...important,title:'新名称',targetDate:'2050-01-12',updatedAt:item.updatedAt});

  await editDate();
  set(dateDialog().querySelector('#important-edit-title'),'未合并草稿');
  const remoteChange = async fields => {
    const state=await store.read();
    snapshot.value=await store.save({...state.data,items:state.data.items.map(item=>item.id===important.id?{...item,...fields}:item)},state.revision);
    await tick();
  };
  await remoteChange({targetDate:'2050-01-15'});
  submit(dateDialog().querySelector('form'));
  await wait(()=>dateDialog().querySelector('[role=alert]')?.textContent.includes('名称或日期已变化'));
  assert.equal(dateDialog().querySelector('#important-edit-title').value,'未合并草稿');
  assert.equal((await store.read()).data.items.find(item=>item.id===important.id).targetDate,'2050-01-15');
  await remoteChange({trashedAt:new Date().toISOString()});
  submit(dateDialog().querySelector('form'));
  await wait(()=>dateDialog().querySelector('[role=alert]')?.textContent.includes('已删除'));
  assert.equal(dateDialog().querySelector('#important-edit-title').value,'未合并草稿');
  assert.equal(dateRow(),null);
  assert.ok((await store.read()).data.items.find(item=>item.id===important.id).trashedAt);

  button('取消',dateDialog()).click();
  await wait(()=>!dateDialog());
  const stackDates = Array.from({length:12},(_,index)=>({
    ...createImportantDate(`堆叠重要日 ${index+1} 号`,'2050-02-01'), rank:index
  }));
  const deck = () => document.querySelector('.date-section .day-deck');
  const page = () => deck().querySelector('.page')?.textContent.trim();
  const front = () => deck().querySelector('.day-face');
  const order = () => [...deck().querySelectorAll('.date-tile')].map(tile=>tile.id);
  async function seedStack(count) {
    const state = await store.read();
    const items = state.data.items.filter(item=>!stackDates.some(date=>date.id===item.id));
    snapshot.value = await store.save({...state.data,items:[...items,...stackDates.slice(0,count)]},state.revision);
    await tick();
  }
  await seedStack(7);
  assert.equal(deck().querySelectorAll('.peek-select').length,6);
  assert.equal(page(),'1 / 7');
  assert.equal(front().id,'item-'+stackDates[0].id);
  assert.ok(button('重要日滑动提示',document.querySelector('.date-section')));
  const beforeBrowse = await store.read();
  const touchCard = front();
  const initialOrder = order();
  const touchTitle = touchCard.querySelector('.day-name span');
  touchCard.setPointerCapture = () => {};
  const dispatchTouch = (target,type,clientX) => target.dispatchEvent(new window.PointerEvent(type,{
    bubbles:true,pointerType:'touch',pointerId:1,isPrimary:true,button:0,clientX,clientY:60
  }));
  dispatchTouch(touchTitle,'pointerdown',160);
  dispatchTouch(touchTitle,'pointermove',130);
  // 触屏先捕获标题，前卡接管时标题会发出冒泡的 lostpointercapture。
  dispatchTouch(touchTitle,'lostpointercapture',130);
  dispatchTouch(touchCard,'pointerup',90);
  await wait(()=>page()==='2 / 7');
  const rotated = [initialOrder.at(-1),...initialOrder.slice(0,-1)];
  assert.deepEqual(order(),rotated);
  assert.equal(deck().querySelector('.date-tile'),touchCard);
  deck().dispatchEvent(new window.KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true,cancelable:true}));
  await wait(()=>page()==='1 / 7');
  const rightTitle = front().querySelector('.day-name span');
  dispatchTouch(rightTitle,'pointerdown',90);
  dispatchTouch(rightTitle,'pointermove',125);
  dispatchTouch(rightTitle,'lostpointercapture',125);
  dispatchTouch(touchCard,'pointerup',160);
  await wait(()=>page()==='2 / 7');
  assert.deepEqual(order(),rotated);
  dispatchTouch(front().querySelector('.day-name span'),'pointerdown',160);
  front().setPointerCapture = () => {};
  dispatchTouch(front(),'pointermove',135);
  dispatchTouch(front(),'pointercancel',135);
  dispatchTouch(front(),'pointerup',100);
  assert.equal(page(),'2 / 7');
  button(stackDates[5].title,deck()).click();
  await wait(()=>page()==='6 / 7');
  assert.equal((await store.read()).revision,beforeBrowse.revision);

  await seedStack(12);
  const overflowRevision = (await store.read()).revision;
  const allDialog = () => document.querySelector('dialog[aria-label="全部重要日 · 12 个"]');
  const allButton = button('全部 12 个',deck());
  allButton.focus();
  allButton.click();
  await wait(()=>allDialog()?.open);
  assert.equal(allDialog().querySelectorAll('.date-choice').length,12);
  allDialog().querySelector('.date-choice:last-child').click();
  await wait(()=>page()==='12 / 12' && !allDialog());
  assert.equal(document.activeElement,allButton);
  assert.equal((await store.read()).revision,overflowRevision);

  const search = document.querySelector('.global-search input');
  set(search,stackDates[0].title);
  const firstResult = () => document.querySelector(`[data-result-id="${stackDates[0].id}"]`);
  await wait(()=>firstResult());
  firstResult().click();
  await wait(()=>page()==='1 / 12' && front().classList.contains('located'));
  assert.equal((await store.read()).revision,overflowRevision);
  button('上一个重要日',deck()).click();
  await wait(()=>page()==='12 / 12');

  front().querySelector('.day-name').click();
  await wait(()=>front().querySelector('.day-actions'));
  button('编辑',front()).click();
  await wait(()=>dateDialog()?.open);
  assert.equal(dateDialog().querySelector('#important-edit-title').value,stackDates[11].title);
  set(dateDialog().querySelector('#important-edit-title'),'堆叠内编辑后的名称');
  submit(dateDialog().querySelector('form'));
  await wait(()=>!dateDialog() && front().querySelector('.day-name').textContent==='堆叠内编辑后的名称');
  const beforeDelete = (await store.read()).revision;
  window.confirm = () => false;
  button('删除',front()).click();
  assert.equal((await store.read()).revision,beforeDelete);
  const previousUndo = new Set(document.querySelectorAll('.undo-action'));
  window.confirm = () => true;
  button('删除',front()).click();
  await wait(()=>page()==='1 / 11');
  assert.ok((await store.read()).data.items.find(item=>item.id===stackDates[11].id).trashedAt);
  const activeUndo = [...document.querySelectorAll('.undo-action')].find(action=>!previousUndo.has(action));
  assert.ok(activeUndo);
  activeUndo.click();
  await wait(()=>page()?.endsWith('/ 12'));
  assert.equal((await store.read()).data.items.find(item=>item.id===stackDates[11].id).trashedAt,undefined);

  await seedStack(2);
  assert.equal(deck().querySelectorAll('.day-face').length,2);
  assert.equal(page(),undefined);
  await seedStack(3);
  assert.equal(deck().querySelectorAll('.peek-select').length,2);
  assert.equal(deck().querySelectorAll('.day-face').length,1);
  await seedStack(0);
  assert.match(document.querySelector('.date-section .empty').textContent,/还没有重要日/);

  // 故意用同名、存储顺序和显示顺序相反的记录，逐次从本机事务核对真实目标。
  const far = createImportantDate('同名日期','2050-03-31');
  const near = createImportantDate('同名日期','2050-03-01');
  const first = {...createTodo('同名待办',false), rank:1};
  const second = {...createTodo('同名待办',false), rank:2};
  const state = await store.read();
  snapshot.value = await store.save({schemaVersion:2,items:[far,near,second,first]},state.revision);
  await wait(()=>row(near.id) && row(first.id));
  assert.equal(front().id, 'item-'+near.id);
  row(far.id).querySelector('.day-name').click();
  await tick();
  row(far.id).querySelector('.pin-control').click();
  await wait(()=>front().id === 'item-'+far.id);
  assert.deepEqual((await store.read()).data.items.find(item=>item.id===near.id),near);
  row(far.id).querySelector('.pin-control').click();
  await wait(()=>front().id === 'item-'+near.id);
  button('删除',row(far.id)).click();
  await wait(()=>!row(far.id));
  assert.deepEqual((await store.read()).data.items.find(item=>item.id===near.id),near);

  row(second.id).querySelector('.todo-title').click();
  await wait(()=>row(second.id).querySelector('.pin-control'));
  row(second.id).querySelector('.pin-control').click();
  await wait(()=>document.querySelector('.ordinary-item') === row(second.id));
  assert.equal(row(second.id).querySelector('.pin-control').getAttribute('aria-pressed'),'true');
  row(second.id).querySelector('.edit-button').click();
  await tick();
  set(row(second.id).querySelector('.ordinary-name-editor input'),'移动后编辑');
  submit(row(second.id).querySelector('form'));
  await wait(()=>row(second.id).querySelector('.todo-title').textContent.includes('移动后编辑'));
  row(second.id).querySelector('input[type=checkbox]').click();
  await wait(()=>!row(second.id));
  const result = (await store.read()).data.items;
  assert.deepEqual(result.find(item=>item.id===first.id),first);
  assert.equal(result.find(item=>item.id===second.id).done,true);
  assert.equal(result.find(item=>item.id===second.id).title,'移动后编辑');
  const footer = document.querySelector('footer.workbench-footer');
  assert.equal(footer.children.length,2);
  assert.match(footer.textContent,/Personal Workbench · 脱机版/);
  assert.equal(footer.querySelector('button,input'),null);
  button('设置',document.querySelector('header')).click();
  await wait(()=>document.querySelector('.settings-list'));
  const settings = document.querySelector('.settings-list');
  for (const label of ['导出备份','导入备份','启动动画','夜间模式','标签自动匹配','成就馆']) assert.ok(settings.textContent.includes(label));
  assert.ok(!settings.textContent.includes('云端连接'));
  button('关闭设置').click();
  await tick();
  const links = [...document.querySelectorAll('.workbench-links a')];
  assert.deepEqual(links.map(link=>link.href),['https://ningle.app/',...['','/issues'].map(path=>'https://github.com/ningle-42411164/personal-workbench'+path)]);
  for (const link of links) {
    assert.equal(link.target,'_blank');
    assert.equal(link.rel,'noopener noreferrer');
  }

  for (const [label,type] of Object.entries({
    日常持续:'routine', 重要日:'importantDate', 待办:'todo', 随笔:'note',
    等待中:'waiting', 购物:'shopping', '娱乐/创作':'creation'
  })) {
    const trigger = button('添加'+label);
    if (!['importantDate','creation'].includes(type)) {
      const section = trigger.closest('section');
      const input = () => section.querySelector('#add-'+type);
      const key = (key, isComposing=false) => input().dispatchEvent(new window.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,isComposing}));
      const toggle = section.querySelector('.category-expand');
      if (toggle?.getAttribute('aria-expanded')==='true') { toggle.click(); await tick(); }
      trigger.click();
      await wait(()=>input());
      assert.equal(document.activeElement,input());
      if (toggle) assert.equal(toggle.getAttribute('aria-expanded'),'true');
      assert.equal(document.querySelector('dialog[open]'),null);
      set(input(),'草稿');
      key('Enter',true);
      await tick();
      assert.equal(input().value,'草稿');
      if (toggle) {
        toggle.click();
        await tick();
        assert.equal(input().form.style.display,'none');
        trigger.click();
        await tick();
        assert.equal(input().value,'草稿');
        assert.equal(document.activeElement,input());
      }
      key('Escape');
      await wait(()=>!input());
      assert.equal(document.activeElement,trigger);
      trigger.click();
      await wait(()=>input());
      set(input(),'内联'+label);
      fail = true;
      key('Enter');
      await wait(()=>section.querySelector('.inline-create [role=alert]'));
      assert.equal(input().value,'内联'+label);
      fail = false;
      key('Enter');
      submit(input().form);
      await wait(()=>!input());
      const saved = (await store.read()).data.items.filter(item=>item.title==='内联'+label);
      assert.deepEqual(saved.map(row=>row.type),[type]);
      assert.ok(section.querySelector('#item-'+saved[0].id));
      continue;
    }
    trigger.focus();
    trigger.click();
    const card = () => document.querySelector(`dialog[open][aria-label="新增${label}"]`);
    await wait(()=>card());
    const form = card().querySelector('form');
    const input = form.querySelector('input');
    assert.equal(document.activeElement,input);
    submit(form);
    await wait(()=>form.querySelector('[role=alert]'));
    if (type === 'importantDate') {
      assert.ok(card().classList.contains('create-sheet'));
      assert.ok(form.querySelector('[type=date]').required);
      set(input,'日期必填');
      submit(form);
      await wait(()=>form.querySelector('[role=alert]')?.textContent.includes('目标日期'));
      set(form.querySelector('[type=date]'),'2050-09-12');
    }
    else set(input,'弹窗'+label);
    window.confirm = () => false;
    card().dispatchEvent(new window.Event('cancel',{cancelable:true}));
    await tick();
    assert.ok(card());
    window.confirm = () => true;
    set(input,'弹窗'+label);
    fail = true;
    submit(form);
    await wait(()=>form.querySelector('[role=alert]')?.textContent.includes('保存失败'));
    assert.equal(input.value,'弹窗'+label);
    fail = false;
    submit(form);
    submit(form);
    await wait(()=>!card());
    assert.equal(document.activeElement,trigger);
    const savedRows = (await store.read()).data.items.filter(item=>item.title==='弹窗'+label);
    assert.equal(savedRows.length,1);
    assert.equal(savedRows[0].type,type);
  }

  button('更多选项',document.querySelector('.quick-entry')).click();
  await wait(()=>quickTitle());
  set(quickTitle(),'带提醒的快速记录');
  button('等待中',quick()).click();
  await tick();
  set(quick().querySelector('#quick-reminder-date'),'2050-09-12');
  quick().querySelector('[type=checkbox]').click();
  button('收起选项',quick()).click();
  await tick();
  assert.equal(quick().querySelector('.more-options'),null);
  assert.match(quick().querySelector('.quick-heading').textContent,/等待中/);
  button('更多选项',quick()).click();
  await tick();
  assert.equal(quick().querySelector('#quick-reminder-date').value,'2050-09-12');
  assert.equal(button('等待中',quick()).getAttribute('aria-pressed'),'true');
  submit(quick());
  await wait(()=>!quick());
  const waiting = (await store.read()).data.items.find(item=>item.title==='带提醒的快速记录');
  assert.equal(waiting.reminder.date,'2050-09-12');
  assert.equal(waiting.priority,true);

  assert.equal(inlineTitle.value,'');
  assert.equal(todoCheck.checked,false);
  set(inlineTitle,'直接记随笔');
  fail = true;
  submit(inline);
  await wait(()=>document.body.textContent.includes('隔离注入保存失败'));
  assert.equal(inlineTitle.value,'直接记随笔');
  fail = false;
  submit(inline);
  submit(inline);
  await wait(()=>!inlineTitle.value);
  const notes = (await store.read()).data.items.filter(item=>item.title==='直接记随笔');
  assert.deepEqual(notes.map(item=>item.type),['note']);

  set(inlineTitle,'直接记待办');
  todoCheck.click();
  await tick();
  inline.querySelectorAll('input[type=checkbox]')[1].click();
  button('记录',inline).click();
  await wait(()=>!inlineTitle.value);
  const urgentTodo = (await store.read()).data.items.find(item=>item.title==='直接记待办');
  assert.equal(urgentTodo.type,'todo');
  assert.equal(urgentTodo.urgent,true);

  // 已完成项目也能直接收藏/删除，回收详情和恢复始终按同一 ID 操作。
  button('添加项目').click();
  await wait(()=>dialog()?.open);
  set(dialog().querySelector('input'),'已完成的项目');
  button('展开详情、标签和日期', dialog()).click();
  await tick();
  const status = dialog().querySelector('select');
  status.value = 'done';
  status.dispatchEvent(new window.Event('change',{bubbles:true}));
  set(dialog().querySelector('[type=date]'),'2030-03-12');
  submit(dialog().querySelector('form'));
  await wait(()=>!dialog());
  const project = (await store.read()).data.items.find(item=>item.title==='已完成的项目');
  const projectRow = () => document.getElementById('completed-'+project.id);
  if (!document.querySelector('.completed-actions')) button('展开已完成').click();
  await wait(()=>projectRow());
  assert.ok(!projectRow().textContent.includes('2030-03-12'));
  projectRow().querySelector('.favorite-star').click();
  await wait(()=>projectRow().querySelector('.favorite-star[aria-pressed=true]'));
  button('删除',projectRow()).click();
  await wait(()=>!projectRow());
  if (document.querySelector('.trash-section .category-expand').getAttribute('aria-expanded')==='false') button('展开已删除').click();
  const deleted = () => [...document.querySelectorAll('.trash-row')].find(el=>el.textContent.includes(project.title));
  await wait(()=>deleted());
  button('查看',deleted()).click();
  const detail = () => document.querySelector('dialog[aria-label="已删除事项"]');
  await wait(()=>detail()?.open);
  assert.match(detail().textContent,/2030-03-12/);
  button('关闭已删除事项').click();
  await tick();
  button('恢复',deleted()).click();
  await wait(()=>projectRow());
  assert.ok(projectRow().querySelector('.favorite-star[aria-pressed=true]'));
  assert.equal(todoCheck.checked,false);
  assert.equal(document.querySelector('dialog[open]'),null);

  await t.test('日常原地升级、浮卡完成撤销、抽屉四态、编辑与搜索定位', async () => {
    const strip = document.querySelector('.routine-strip');
    const banner = () => document.querySelector('.reminder-banner');
    const manager = () => document.querySelector('dialog[open] .schedule-manager');
    const editor = () => document.querySelector('.routine-editor');
    const card = name => [...document.querySelectorAll('.schedule-card')].find(el=>el.textContent.includes(name));
    button('编辑日常持续：内联日常持续',strip).click();
    await wait(editor);
    set(editor().querySelector('input'),'每日复习');
    button('每天',editor()).click();
    submit(editor());
    await wait(banner);
    assert.equal(strip.querySelector('.routine-chip'),null);
    assert.match(strip.textContent,/定时提醒共 1 条/);
    assert.match(banner().textContent,/定时 · 今天 · 每天/);
    assert.equal(document.body.style.overflow || '', '');
    button('本次完成',banner()).click();
    const undo = () => [...document.querySelectorAll('.success-entry')].find(el=>el.textContent.includes('本次已完成'))?.querySelector('.undo-action');
    await wait(()=>!banner() && undo());
    undo().click();
    await wait(banner);
    button('定时 1',strip).click();
    await wait(manager);
    assert.ok(manager().closest('.create-sheet'));
    button('本次完成',card('每日复习')).click();
    await wait(()=>card('每日复习')?.classList.contains('completed'));
    button('暂停',card('每日复习')).click();
    await wait(()=>card('每日复习')?.classList.contains('paused'));
    button('恢复',card('每日复习')).click();
    await wait(()=>card('每日复习')?.classList.contains('completed'));
    for (const name of ['今日新增','下次新增','暂停新增']) {
      button('+ 新增定时',manager()).click();
      await wait(editor);
      assert.equal(editor().querySelectorAll('.frequencies button').length,3);
      const selected = editor().querySelector('.weekdays [aria-pressed=true]');
      assert.equal(selected.textContent,'日一二三四五六'[new Date().getDay()]);
      set(editor().querySelector('input'),name);
      if (name==='下次新增') {
        selected.click();
        editor().querySelector('.weekdays [aria-pressed=false]').click();
      }
      submit(editor());
      await wait(()=>!editor() && card(name));
    }
    button('暂停',card('暂停新增')).click();
    await wait(()=>card('暂停新增')?.classList.contains('paused'));
    assert.deepEqual([...manager().querySelectorAll('article')].map(el=>el.classList[1]),['due','completed','next','paused']);
    button('编辑',card('暂停新增')).click();
    await wait(editor);
    set(editor().querySelector('input'),'每月盘点');
    button('每月',editor()).click();
    await tick();
    const select = editor().querySelector('select');
    select.value='31';
    select.dispatchEvent(new window.Event('change',{bubbles:true}));
    await tick();
    assert.match(editor().textContent,/2、4、6、9、11 月不提醒/);
    submit(editor());
    await wait(()=>!editor() && card('每月盘点'));
    button('撤销',card('每日复习')).click();
    await wait(()=>card('每日复习')?.classList.contains('due'));
    button('关闭定时提醒').click();
    await wait(()=>!manager() && banner()?.textContent.includes('还有 1 条'));
    assert.match(banner().textContent,/每日复习/);
    button('知道了',banner()).click();
    await wait(()=>banner()?.textContent.includes('今日新增'));
    button('知道了',banner()).click();
    await wait(()=>!banner());
    set(document.querySelector('.global-search input'),'每月盘点');
    await wait(()=>document.querySelector('.search-results button'));
    const result = document.querySelector('.search-results button');
    assert.match(result.textContent,/已暂停/);
    result.click();
    await wait(()=>card('每月盘点')?.classList.contains('located'));
    assert.equal(card('每月盘点').id,'item-'+result.dataset.resultId);
    button('编辑',card('每月盘点')).click();
    await wait(editor);
    button('常驻',editor()).click();
    submit(editor());
    await wait(()=>strip.querySelector('.routine-chip')?.textContent.includes('每月盘点'));
    button('关闭定时提醒').click();
  });
});

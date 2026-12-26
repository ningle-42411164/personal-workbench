<script setup>
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { useRegisterSW } from 'virtual:pwa-register/vue';
import AchievementHall from './components/AchievementHall.vue';
import CelebrationEffects from './components/CelebrationEffects.vue';
import { emptyAchievements, parseBackup, exportBackup } from './data/achievements.js';
import RoutineEditor from './components/RoutineEditor.vue';
import RoutineManager from './components/RoutineManager.vue';
import { completeRoutine, dueRoutine, nextMidnight, undoRoutine } from './data/routineSchedule.js';
import ReminderBanner from './components/ReminderBanner.vue';
import {setReminderDate,createReminderQueue} from './data/reminders.js';
import {PRODUCT,OFFLINE} from './product.js';
import QuickTagPicker from './components/QuickTagPicker.vue';
import { sortedCompleted, completedBatchLimit, toggleFavorite } from './data/completedItems.js';
import TagRuleSettings from './components/TagRuleSettings.vue';
import TagBubbles from './components/TagBubbles.vue';
import TagManager from './components/TagManager.vue';
import { readTagRules, validateTagRules } from './data/tagRules.js';
import { tagCatalog, suggestTags, replaceTag, changeTagSettings } from './data/quickTags.js';
import GlobalSearch from './components/GlobalSearch.vue';
import CategoryChevron from './components/CategoryChevron.vue';
import ProjectCard from './components/ProjectCard.vue';
import { isCompletedItem } from './data/searchItems.js';
import LaunchSplash from './components/LaunchSplash.vue';
import ImportantDateForm from './components/ImportantDateForm.vue';
import ImportantDateDeck from './components/ImportantDateDeck.vue';
import SuccessMessages from './components/SuccessMessages.vue';
import FavoriteStar from './components/FavoriteStar.vue';
import ItemDate from './components/ItemDate.vue';
import PinnedMark from './components/PinnedMark.vue';
import SyncSymbol from './components/SyncSymbol.vue';
import QuickHelp from './components/QuickHelp.vue';
import SortList from './components/SortList.vue';
import SortToggle from './components/SortToggle.vue';
import { togglePin, compareRows, frontRank, moveRank, returnTodo } from './data/itemOrder.js';
import ProjectDialog from './components/ProjectDialog.vue';
import TrashSection from './components/TrashSection.vue';
import ItemCreate from './components/ItemCreate.vue';
import ProjectCreate from './components/ProjectCreate.vue';
import OrdinaryItem from './components/OrdinaryItem.vue';
import CloudConnection from './components/CloudConnection.vue';
import SyncSettings from './components/SyncSettings.vue';
import { useSyncWorkbench } from './sync/useSyncWorkbench.js';
import { equal } from './sync/syncStore.js';
import { isKnownTestRecord } from './sync/knownTestRecords.js';
import { useCloudWorkbench, fallbackNotice, localFallback } from './cloud/useCloudWorkbench.js';
import { normalizeUserTags } from './data/userTags.js';
import { readSplashEnabled, writeSplashEnabled } from './data/splashPreference.js';
import { COMPLETABLE_TYPES, moveNote, createImportantDate, updateImportantDate, createNote, createSimpleItem, createTodo, emptyWorkbenchData, isCalendarDate, readWorkbenchData, toggleTodo, validateWorkbenchData } from './data/workbenchData.js';

// 只有原首页这一套工作视图；手机更新后按已授权的节点一规则自动纳入待办和项目。
const cloud = useCloudWorkbench();
const cloudState = cloud.state;
const sync = useSyncWorkbench();
const syncSnapshot = sync.snapshot;
const syncStatus = sync.status;
const achievementArchive = computed(() => syncSnapshot.value?.achievements ?? emptyAchievements());
const achievementHallOpen = ref(false), selectedAchievement = ref(null), celebrationEffects = ref(null);
function openAchievement(id = null) { selectedAchievement.value = typeof id==='string' ? id : null; achievementHallOpen.value=true; }
// 仅合并同一次离线事件产生的重复提示；其他授权/读取/同步错误原样保留。
const repeatedOffline = computed(() => syncStatus.value.phase === 'offline' && cloudState.value.message === '离线／内容可能已过期。联网后可重新读取；本批没有离线写入。');
const splashEnabled = ref(readSplashEnabled());
// 进入时先决定是否挂载动画；开关修改影响下一次进入，已挂载动画仍按原会话/关闭逻辑运行。
//readSplashEnabled()读取浏览器本地存储的启动动画开关状态，返回 true 或 false
const showSplash = splashEnabled.value;
const splashPreferenceError = ref('');

function toggleSplashPreference() {
  try {
    const nextEnabled = !splashEnabled.value;
    // 写入成功才改变开关，刷新时读取同一个 key；失败时不显示“已保存”的假状态。
    writeSplashEnabled(nextEnabled);
    splashEnabled.value = nextEnabled;
    splashPreferenceError.value = '';
  } catch {
    splashPreferenceError.value = '启动动画设置未保存，请检查浏览器是否允许本地存储。';
  }
}

// 唯一的持久化数据入口：保存成功后替换 .value，Vue 会更新依赖它的列表，不需要手动改 DOM。
const workbenchData = ref(emptyWorkbenchData());
// 已知测试记录按固定 ID 从正式视图排除，完整本机原文仍保留，避免破坏旧备份或转换关联。
const personalItems = computed(() => workbenchData.value.items.filter(item => !item.trashedAt && !isKnownTestRecord(item.id)));
const trashItems = computed(() => workbenchData.value.items
  .filter(item => item.trashedAt && !isKnownTestRecord(item.id))
  .sort((a, b) => b.trashedAt.localeCompare(a.trashedAt) || a.id.localeCompare(b.id)));
const trashError = ref('');
// 编辑中的普通事项固定留在原分组；云端完成/删除不能卸载控件并丢掉尚未提交的输入。
const editingOrdinary = ref({});
const viewItems = computed(() => [
  ...personalItems.value.map(item => editingOrdinary.value[item.id] ?? item),
  ...Object.values(editingOrdinary.value).filter(item => !isKnownTestRecord(item.id) && !personalItems.value.some(current => current.id === item.id)),
]);
function protectOrdinary(id, item) {
  if (item) editingOrdinary.value = { ...editingOrdinary.value, [id]: item };
  else { const next = { ...editingOrdinary.value }; delete next[id]; editingOrdinary.value = next; queueMicrotask(()=>void checkReminders()); }
}
// computed 是“从已有数据算出结果”，不是第二份数据库；items 改变时，这个待办视图也会重新计算。
const tasks = computed(() => viewItems.value.filter(item => item.type === 'todo'));
const title = ref('');//保存输入框当前的文字。
const urgent = ref(false);//保存“急需处理”复选框是否勾选。
const message = ref('');//保存需要展示给用户的错误提示
const needProcessing = ref(false);
const inlineDraft = ref(null);
const quickOpen = computed(() => inlineDraft.value !== null);
const quickError = ref('');
const showMoreOptions = ref(false);
const quickType = ref('default');
// 标签随整份草稿保留；收起和切换类型不清空，保存成功才清空。
const quickTags = ref([]);
const tagPickerOpen = ref(false), tagRulesOpen = ref(false), removedQuickTags = ref([]);
const tagManagerOpen = ref(false);
const initialTags = { enabled:true, rules:[] };
let legacyError = '';
try { initialTags.rules = readTagRules(); } catch { legacyError = '本机标签规则读取失败，原设置未覆盖。'; }
const tagSettings = computed(() => syncSnapshot.value?.tagSettings ?? initialTags);
const tagRulesError = computed(() => syncSnapshot.value?.tagSettings ? '' : legacyError);
const catalog = computed(() => tagCatalog(personalItems.value, tagSettings.value));
const availableProjectTags = computed(() => catalog.value.names);
const quickSelection = computed(() => suggestTags(title.value, tagSettings.value, availableProjectTags.value,
  quickTags.value, removedQuickTags.value));
const selectedQuickTags = computed(() => quickSelection.value.tags);
function selectQuickTag(tag) {
  quickTags.value = normalizeUserTags([...quickTags.value, tag]);
  removedQuickTags.value = removedQuickTags.value.filter(value => value !== tag);
}
function removeQuickTag(tag) {
  quickTags.value = quickTags.value.filter(value => value !== tag);
  removedQuickTags.value = [...new Set([...removedQuickTags.value, tag])];
}
async function saveTagSettings(settings, items = workbenchData.value.items) {
  if (tagRulesError.value) throw new Error(tagRulesError.value);
  if (!await saveTasks(items, undefined, undefined, settings)) throw new Error(message.value || '标签设置未保存。');
}
async function toggleAutoTags() {
  try { await saveTagSettings({ ...tagSettings.value, enabled:!tagSettings.value.enabled }); }
  catch (error) { quickError.value = error.message; }
}
function saveTagRules(rules) {
  return saveTagSettings({ ...tagSettings.value, rules:validateTagRules(rules) });
}
async function changeTag({ source, target, revision }) {
  if (revision !== localRevision) throw new Error('记录已更新，请取消后重新核对影响范围。');
  if (Object.keys(editingOrdinary.value).length) throw new Error('请先保存或取消正在编辑的事项。');
  const now = new Date().toISOString();
  const replace = tags => replaceTag(tags, source, target);
  const items = workbenchData.value.items.map(item => {
    if (item.trashedAt || isKnownTestRecord(item.id)) return item;
    const tags = normalizeUserTags(item.tags);
    if (!tags.includes(source)) return item;
    if (syncSnapshot.value?.blocked?.[item.id]) throw new Error('请先处理关联事项的同步冲突。');
    return { ...item, tags:replace(tags), updatedAt:now };
  });
  await saveTagSettings(changeTagSettings(tagSettings.value, source, target), items);
  // 弹窗草稿和打开前的快照都要跟随改名，取消弹窗也不能恢复已经删除的标签。
  quickTags.value = replace(quickTags.value);
  removedQuickTags.value = replace(removedQuickTags.value).filter(tag => !quickTags.value.includes(tag));
  const original = inlineDraft.value;
  original.tags = replace(original.tags);
  original.removed = replace(original.removed).filter(tag => !original.tags.includes(tag));
}
const quickTargetDate = ref('');
const quickReminderDate = ref('');
const quickTypes = [
  { type: 'todo', label: '待办' }, { type: 'importantDate', label: '重要日' },
  { type: 'project', label: '项目' }, { type: 'shopping', label: '购物' },
  { type: 'waiting', label: '等待中' }, { type: 'creation', label: '娱乐/创作' },
];
const quickTypeLabel = computed(() => quickTypes.find(option => option.type === quickType.value)?.label);
const routineEditor = ref(null), managerOpen = ref(false);
const editingRoutine = ref(null);
async function toggleRoutine(item) {
  if (!canEditLocal.value) return;
  const closing = editingRoutine.value?.id === item.id;
  if (editingRoutine.value && !await routineEditor.value?.save()) return;
  if (!closing) editingRoutine.value = currentItem(item);
}
const importantEdit = ref(null);
const importantEditError = ref('');
const categories = [
  { type: 'note', label: '随笔' },
  { type: 'waiting', label: '等待中' },
  { type: 'creation', label: '娱乐/创作' },
  { type: 'shopping', label: '购物' },
];
// 草稿、选中的详情和折叠状态只服务当前页面，不写入备份；刷新回到默认浏览状态。
const expandedCategories = ref({ note: false, waiting: false, creation: false, shopping: false });
const addingCategory = ref(null);
// 未挂载时没有该键；再次点加号只隐藏输入，提交或取消后才移除草稿。
const inlineOpen = ref({});
const settingsOpen = ref(false);
const projectSource = ref(null), projectSeed = ref(null);
const selectedNoteId = ref(null);
const conversionType = ref('todo');
const conversionDate = ref('');
const selectedTodoId = ref(null);
const selectedDetailId = ref(null);
const selectedProjectId = ref(null);
const projectAtOpen = ref(null);
const projectDialog = ref(null);
// 唯一详情从正式集合取项目，完成/恢复改变分组也不会先卸载编辑器。
const selectedProject = computed(() => selectedProjectId.value && (personalItems.value.find(item => item.type === 'project' && item.id === selectedProjectId.value)
  ?? (projectAtOpen.value?.id === selectedProjectId.value ? projectAtOpen.value : null)));
const showCompleted = ref(false);
const completedLimit = ref(10);
const themeKey = 'personal-workbench.theme.v1';
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
const themeMode = ref('system');
const themeError = ref('');
try {
  const saved = localStorage.getItem(themeKey);
  if (['system', 'light', 'dark'].includes(saved)) themeMode.value = saved;
} catch { /* 偏好不可读时跟随系统。 */ }
function applyTheme() {
  document.documentElement.dataset.theme = themeMode.value === 'system'
    ? (systemTheme.matches ? 'dark' : 'light') : themeMode.value;
}
function selectTheme(mode) {
  themeMode.value = mode;
  applyTheme();
  try { localStorage.setItem(themeKey, mode); themeError.value = ''; }
  catch { themeError.value = '主题已切换，但本机设置未保存。'; }
}
applyTheme();
systemTheme.addEventListener('change', applyTheme);
onBeforeUnmount(() => systemTheme.removeEventListener('change', applyTheme));
const showProjects = ref(false);
const projectPreview = ref(true);
const showOpenTodos = ref(true);
const today = ref(new Date());
const pendingImport = ref(null), pendingAchievements = ref(undefined);
const importOpen = ref(false), readingImport = ref(false);
let importReadSequence = 0;
function openImport() {
  importReadSequence++;
  pendingImport.value = null; pendingAchievements.value = undefined; pendingFileName.value = ''; importError.value = '';
  readingImport.value = false; importOpen.value = true;
}
const pendingFileName = ref('');
const backupInput = ref(null), importError = ref(''), importing = ref(false), cloudSettingsOpen = ref(false);
const importBound = computed(() => Object.keys(syncSnapshot.value?.bindings ?? {}).length > 0);
const dateDeck = ref(null), searchMessage = ref('');
// 搜索只调整视图，不调用会保存输入的 flushOrdinary / locateCompleted。
async function locateSearch(id) {
  searchMessage.value = '';
  const item = personalItems.value.find(value => value.id === id);
  if (!item) { searchMessage.value = '该事项已不存在，请重新搜索。'; return; }
  if (selectedProjectId.value || projectSource.value || addingCategory.value || quickOpen.value || importOpen.value || tagRulesOpen.value) {
    searchMessage.value = '请先保存或取消当前弹窗中的编辑，再定位。'; return;
  }
  const protectedItem = editingOrdinary.value[id];
  if (protectedItem && (protectedItem.type !== item.type || isCompletedItem(protectedItem) !== isCompletedItem(item))) {
    searchMessage.value = '此事项仍在编辑，分类或完成状态已有变化；请先保存或取消，再定位。'; return;
  }
  sorting.value = null;
  if (item.schedule) managerOpen.value = true;
  else if (isCompletedItem(item)) revealCompleted(id);
  else if (item.type === 'project') { showProjects.value = true; projectPreview.value = false; }
  else if (item.type === 'todo') showOpenTodos.value = true;
  else if (Object.hasOwn(expandedCategories.value, item.type)) expandedCategories.value[item.type] = true;
  await nextTick();
  if (item.type === 'importantDate') { dateDeck.value?.locate(id); await nextTick(); }
  if (!personalItems.value.some(value => value.id === id)) { searchMessage.value = '该事项已不存在，请重新搜索。'; return; }
  const row = document.getElementById((isCompletedItem(item) ? 'completed-' : 'item-') + id);
  if (!row) { searchMessage.value = '当前编辑状态暂不允许定位，请先保存或取消后重试。'; return; }
  row.scrollIntoView({ block: 'center' });
  highlighted.value = id;
  clearTimeout(highlightTimer); highlightTimer = setTimeout(() => { highlighted.value = null; }, 1000);
}
function cancelImport() { if (!importing.value) { importReadSequence++; importOpen.value = false; readingImport.value = false; pendingImport.value = null; pendingAchievements.value = undefined; pendingFileName.value = ''; importError.value = ''; } }
// 插件把 SW 的安装/更新事件转换成 Vue 状态；这不是 LocalStorage 保存成功的通知。
const { offlineReady, needRefresh, updateServiceWorker } = useRegisterSW();

// 浏览器保存的数据需要先校验，读取失败时不能悄悄覆盖旧数据。
const storageReadable = ref(false);
const localSaving = ref(false);
const canEditLocal = computed(() => storageReadable.value && !localSaving.value);
let localRevision = -1;
const reminderQueue=createReminderQueue({storage:localStorage}), reminderBanner=ref(null);
const remainingReminders = ref(0);
let reminderCheck, dialogObserver;
function showReminders(){
  if (!storageReadable.value || document.visibilityState==='hidden' || document.documentElement.classList.contains('splash-pending')
      || document.querySelector('dialog[open]')) return;
  reminderBanner.value = reminderQueue.open(personalItems.value);
  remainingReminders.value = reminderQueue.remaining;
}
async function checkReminders(){
  if(!storageReadable.value || document.visibilityState==='hidden')return;
  if(reminderCheck)return reminderCheck;
  reminderCheck=(async()=>{
    try{await sync.checkReminders(new Date().toISOString(),Object.keys(editingOrdinary.value));showReminders();}
    catch(error){message.value=error.message;}
    finally{reminderCheck=null;}
  })();
  return reminderCheck;
}
function acknowledgeReminder(){
  reminderBanner.value = reminderQueue.acknowledge(personalItems.value);
  remainingReminders.value = reminderQueue.remaining;
}
watch(personalItems,()=>{
  showReminders();
  // 云端新日期在本机自然日检查；编辑保护仍由 ID 排除。
  if(storageReadable.value && !localSaving.value)void checkReminders();
});
try {
  workbenchData.value = readWorkbenchData();//先显示旧 v2 备份；事务存储就绪后才开放编辑。
} catch (error) {
  storageReadable.value = false;
  message.value = error.message;
}
watch(syncSnapshot, next => {
  if (next && next.revision !== localRevision) { workbenchData.value = next.data; localRevision = next.revision; }
});
void sync.initialize().then(next => {
  workbenchData.value = next.data; localRevision = next.revision; storageReadable.value = true;
  void checkReminders();
}).catch(error => { storageReadable.value = false; message.value = error.message; });

// filter 先生成新数组，再 sort 排序，所以首页分组不会直接重排持久化的 items。
const routines = computed(() => personalItems.value.filter(item => item.type === 'routine' && !item.schedule));
const scheduled = computed(() => personalItems.value.filter(item => item.schedule));
const dueCount = computed(() => scheduled.value.filter(item => dueRoutine(item,today.value)).length);
const zones = computed(() => [...new Set(scheduled.value.map(item => item.schedule.timeZone))].sort().join(','));
const importantDates = computed(() => personalItems.value.filter(item => item.type === 'importantDate').sort(compareRows));
const openTodos = computed(() => tasks.value.filter(task => !task.done).sort(compareRows));
const completedTodos = computed(() => viewItems.value.filter(item => COMPLETABLE_TYPES.includes(item.type) && item.done).sort((a, b) => b.completedAt.localeCompare(a.completedAt)));
const projects = computed(() => personalItems.value.filter(item => item.type === 'project' && item.status !== 'done').sort(compareRows));
const completedProjects = computed(() => personalItems.value.filter(item => item.type === 'project' && item.status === 'done').sort((a, b) => b.completedAt.localeCompare(a.completedAt)));
const completedItems = computed(() => sortedCompleted([...completedTodos.value, ...completedProjects.value]));
const visibleCompletedItems = computed(() => completedItems.value.slice(0, completedLimit.value));
function revealCompleted(id) {
  completedLimit.value = completedBatchLimit(completedItems.value, id, completedLimit.value);
  showCompleted.value = true;
}
async function collapseCompleted() {
  if (!showCompleted.value || !await toggleCategory('completed')) return;
  await nextTick();
  document.getElementById('completed-heading')?.scrollIntoView({ block: 'start' });
}
const completedCount = computed(() => completedTodos.value.length + completedProjects.value.length);
const visibleProjects = computed(() => showProjects.value ? projects.value : projectPreview.value ? projects.value.filter(item => item.status !== 'paused').slice(0, 2) : []);
const visibleOpenTodos = computed(() => showOpenTodos.value ? openTodos.value : []);

// 已完成只改变原记录的状态，不搬到另一份数据；这里筛走 done 的事项，已完成区再筛出它们。
function categoryItems(type) {
  return viewItems.value.filter(item => item.type === type && !item.done).sort(compareRows);
}
function visibleCategoryItems(type) {
  const items = categoryItems(type);
  // 普通分类折叠只影响展示，原事项继续保存在完整集合。
  return expandedCategories.value[type] ? items : [];
}

const projectCreate = ref(null);
const sorting = ref(null), successMessages = ref(null), highlighted = ref(null);
let highlightTimer, sortSession = null;
// 每次进出/切换分类都换会话；刷新不会续接存档中的旧拖动进度。
watch(sorting, type => { sortSession = type ? crypto.randomUUID() : null; }, {flush:'sync'});
const notify = (text, target, options) => successMessages.value?.push(text, target, options);
watch(fallbackNotice, () => notify('已转为本地模式'));
const creationText = { note:'随笔+1', todo:'待办+1', project:'已创建新项目！' };
function completedMessage(item, done) {
  if (done) notify(`已完成「${item.title}」`, { id:item.id, type:item.type });
  else notify(`已恢复「${item.title}」为未完成`);
}
async function locateCompleted(target) {
  const exists = () => [...completedTodos.value, ...completedProjects.value].some(item => item.id === target.id && item.type === target.type);
  if (!exists() || !await flushOrdinary()) return;
  if (addingCategory.value || quickOpen.value) return;
  if (projectSource.value && !projectCreate.value?.requestClose()) return;
  if (editingRoutine.value && !await routineEditor.value?.save()) return;
  if (selectedProjectId.value) {
    if (!await projectDialog.value?.saveBeforeLeave()) return;
    selectedProjectId.value = null;
  }
  if (!exists()) return;
  revealCompleted(target.id);
  await nextTick();
  const row = document.getElementById('completed-' + target.id);
  if (!row || !exists()) return;
  row.scrollIntoView({ block:'center' });
  highlighted.value = target.id;
  clearTimeout(highlightTimer);
  highlightTimer = setTimeout(() => { highlighted.value = null; }, 1000);
}
const ordinaryEditors = new Map();
function registerEditor(id, component) { if(component) ordinaryEditors.set(id,component); else ordinaryEditors.delete(id); }
async function flushOrdinary(){
  for(const id of Object.keys(editingOrdinary.value)) if(!await ordinaryEditors.get(id)?.finishEditing())return false;
  return true;
}
async function expandOrdinary(item){
  if(!await flushOrdinary())return;
  if(item.type==='note' && !item.done)openNoteDetails(item);
  else {const selected=item.type==='todo'||item.done?selectedTodoId:selectedDetailId; selected.value=selected.value===item.id?null:item.id;}
}
async function toggleCategory(type) {
  if (!await flushOrdinary()) return false;
  const open = type === 'todo' ? showOpenTodos : type === 'completed' ? showCompleted : type === 'project' ? showProjects : null;
  const closing = open ? open.value : expandedCategories.value[type];
  if (closing) {
    const belongs = (id) => {
      const item = personalItems.value.find(value => value.id === id);
      return item && (isCompletedItem(item) ? type === 'completed' : item.type === type);
    };
    if (belongs(selectedProjectId.value)) {
      if (!await projectDialog.value?.saveBeforeLeave()) return false;
      selectedProjectId.value = null;
    }
    for (const selection of [selectedTodoId, selectedNoteId, selectedDetailId]) {
      if (belongs(selection.value)) selection.value = null;
    }
    if (sorting.value === type) sorting.value = null;
  }
  if (type === 'project') projectPreview.value = false;
  if (type === 'completed' && !closing) completedLimit.value = 10;
  if (open) open.value = !closing;
  else expandedCategories.value[type] = !closing;
  return true;
}
async function toggleSort(type) {
  if(!await flushOrdinary())return;
  sorting.value = sorting.value === type ? null : type;
  if (!sorting.value) return;
  if (type === 'project') { projectPreview.value=false; showProjects.value=true; }
  else if(type === 'todo') showOpenTodos.value=true;
  else expandedCategories.value[type]=true;
}
function sortRows(type){return type==='project'?projects.value:type==='todo'?openTodos.value:type==='importantDate'?importantDates.value:categoryItems(type);}
async function moveRow(rows, id, to) {
  const from = rows.findIndex(row => row.id === id);
  if (from < 0 || !sorting.value) return;
  if (!equal(rows,sortRows(sorting.value))) {message.value='列表已变化，请按最新顺序重新拖动。';return;}
  try {
    const rank = moveRank(rows, from, to);
    if (!rank) return;
    const items = workbenchData.value.items.map(item => item.id === rows[from].id ? { ...item, ...rank } : item);
    if (await saveTasks(items, {source:'ui',kind:'move',id:rows[from].id,category:sorting.value,session:sortSession})) notify('排序已更新');
  } catch (error) { message.value = error.message; }
}
// 列表顺序、分类和同步状态都可能在点击前发生变化。只写回仍与显示快照一致的记录。
function currentItem(expected) {
  const item = personalItems.value.find(row => row.id === expected?.id);
  if (item && equal(item, expected)) return item;
  message.value = '事项已变化，请核对最新内容后重试。';
  return null;
}

async function pinRow(expected) {
  const item = currentItem(expected);
  if (!item || isCompletedItem(item) || item.type === 'routine') return false;
  const next = togglePin(item);
  next.rank = frontRank(personalItems.value, next);
  const saved = await saveTasks(workbenchData.value.items.map(row => row.id === item.id ? next : row));
  if (saved) notify(next.pinned ? '已置顶' : '已取消置顶');
  return saved;
}
async function sendBack(item) {
  if (!currentItem(item)) return;
  const { id } = item;
  if (await saveTasks(returnTodo(workbenchData.value.items, id))) {
    selectedTodoId.value = null;
    notify('已退回随笔');
  }
}
let midnightTimer;
function scheduleMidnight() {
  clearTimeout(midnightTimer);
  const now = new Date();
  let midnight = new Date(now.getFullYear(),now.getMonth(),now.getDate()+1).getTime();
  for (const timeZone of zones.value.split(',').filter(Boolean)) {
    midnight = Math.min(midnight,nextMidnight({timeZone},now));
  }
  midnightTimer = setTimeout(refreshToday, midnight - now.getTime() + 100);
}
function refreshToday() {
  today.value = new Date();
  scheduleMidnight();
  showReminders();
  void checkReminders();
}
watch(zones,scheduleMidnight);
onMounted(() => {
  refreshToday();
  document.addEventListener('visibilitychange', refreshToday);
  window.addEventListener('pageshow',refreshToday);
  dialogObserver = new MutationObserver(showReminders);
  dialogObserver.observe(document.body,{subtree:true,attributes:true,attributeFilter:['open']});
});
onBeforeUnmount(() => {
  // 组件移除时同时清理定时器与 document 监听，避免旧页面逻辑继续运行。
  clearTimeout(midnightTimer);
  clearTimeout(highlightTimer);
  document.removeEventListener('visibilitychange', refreshToday);
  dialogObserver?.disconnect();
  window.removeEventListener('pageshow',refreshToday);
});

async function toggleProjectDetails(id) {
  // 切换项目也经过同一保存检查；原生模态外壳会阻止直接操作背景列表。
  if (selectedProjectId.value && !await projectDialog.value?.saveBeforeLeave()) return;
  projectAtOpen.value = workbenchData.value.items.find(item => item.id === id) ?? null;
  selectedProjectId.value = selectedProjectId.value === id ? null : id;
}

function openProjectCreate(source) {
  if (!canEditLocal.value || projectSource.value) return;
  projectSeed.value = source === 'quick'
    ? { title: title.value, tags: [...selectedQuickTags.value], priority: needProcessing.value }
    : null;
  projectSource.value = source;
}

function selectQuickType(type) {
  quickError.value = '';
  quickType.value = type;
  if (type === 'project') openProjectCreate('quick');
  else onQuickTypeChange();
}

function quickSnapshot() {
  return {
    title: title.value, todo: needProcessing.value, urgent: urgent.value,
    tags: [...quickTags.value], removed: [...removedQuickTags.value],
  };
}

function openQuick(withTags = false) {
  if (!canEditLocal.value || quickOpen.value) return;
  inlineDraft.value = quickSnapshot();
  quickError.value = '';
  tagPickerOpen.value = withTags;
  showMoreOptions.value = true;
}

function requestQuickClose() {
  const original = inlineDraft.value;
  if (localSaving.value || !original) return;
  if (tagManagerOpen.value) { tagManagerOpen.value = false; return; }
  const dirty = !equal(quickSnapshot(), original) || quickTargetDate.value ||
    quickReminderDate.value || quickType.value !== 'default';
  if (dirty && !window.confirm('放弃弹窗内的修改，保留打开前的快速记录？')) return;
  clearQuickDraft();
  title.value = original.title;
  needProcessing.value = original.todo;
  urgent.value = original.urgent;
  quickTags.value = original.tags;
  removedQuickTags.value = original.removed;
}

function clearQuickDraft() {
  inlineDraft.value = null;
  quickError.value = '';
  title.value = '';
  quickTags.value = []; removedQuickTags.value = []; tagPickerOpen.value = false;
  tagManagerOpen.value = false;
  needProcessing.value = false;
  urgent.value = false;
  quickType.value = 'default';
  quickTargetDate.value = '';
  quickReminderDate.value = '';
  showMoreOptions.value = false;
}

async function saveNewItem(item) {
  const saved = await saveTasks([...workbenchData.value.items, item]);
  if (saved && creationText[item.type]) notify(creationText[item.type]);
  return saved;
}

async function createFullProject(project) {
  const saved = await saveNewItem(project);
  if (saved && projectSource.value === 'quick') clearQuickDraft();
  return saved;
}

// 先确认保存成功，再更新页面，避免出现“看似保存但实际丢失”。
// 这个 saveTasks 仍负责浏览器保存和 Vue 状态；现在等待 IndexedDB 把事项与队列一起提交。
// 网络发送在保存成功之后自动安排，断网不影响本机事务成功。
async function saveTasks(nextTasks, localAction, routineUndo, tagSettings) {//nextTasks是这个函数接收的参数
  if (!canEditLocal.value) return false;
  localSaving.value = true;
  try {
    const previous = new Map(workbenchData.value.items.map(item => [item.id, item]));
    const expectedVersions = new Map();
    for (const item of nextTasks) {
      if (previous.has(item.id) && previous.get(item.id) !== item) {
        expectedVersions.set(item.id, syncSnapshot.value?.bindings?.[item.id]?.version);
      }
    }
    const items = nextTasks.map(item => !previous.has(item.id) && item.type !== 'routine' && item.rank === undefined
      ? {...item,rank:frontRank(nextTasks,item)} : item);
    const nextData = { ...workbenchData.value, items };
    const skipReminderIds = Object.keys(editingOrdinary.value).filter(id =>
      equal(nextTasks.find(item => item.id === id), previous.get(id)));
    // 仍保存完整 v2 内容，队列存放在独立元数据中。
    const saved = await sync.save(nextData, localRevision, {
      localAction, expectedVersions, routineUndo, tagSettings,
      reminderNow: tagSettings ? undefined : new Date().toISOString(), skipReminderIds,
    });
    workbenchData.value = saved.data; localRevision = saved.revision;//事务成功后再更新页面
    message.value = '';
    celebrationEffects.value?.accept(saved.localEffects);
    showReminders();
    return true;
  } catch (error) {
    message.value = error.message || '保存失败，请检查浏览器是否允许本地存储。';
    return false;
  } finally { localSaving.value = false; }
}

// 学习笔记（第一步的写法）：
//创建新任务task后，把新任务和旧任务（...tasks.value）一起丢给saveTasks保存到浏览器
// 2.0 现在把各种类型的事项放在同一个 items 数组中。
async function addTask() {
  if (!canEditLocal.value) return;
  quickError.value = '';
  // default 是路由模式而非事项类型；明确选择类型后，复选框只控制 priority，不把分类改成 todo。
  if (quickType.value === 'project') { openProjectCreate('quick'); return; }
  if (!title.value.trim()) { quickError.value = '请先填写记录内容。'; return; }//非空字符串在 JS 里算 true,trim()删掉了title.value两端的空格之后，再！判断是否ture
  if (quickType.value === 'importantDate' && !isCalendarDate(quickTargetDate.value)) {
    showMoreOptions.value = true;
    quickError.value = '请先选择有效的目标日期。'; return;
  }
  const now = new Date().toISOString();
  const item = quickType.value === 'default'
    ? (needProcessing.value ? createTodo(title.value.trim(), urgent.value, now) : createNote(title.value.trim(), now))
    : quickType.value === 'todo'
      ? { ...createTodo(title.value.trim(), false, now), priority: needProcessing.value }
    : quickType.value === 'importantDate'
      ? createImportantDate(title.value.trim(), quickTargetDate.value, now, needProcessing.value)
      : createSimpleItem(quickType.value, title.value.trim(), now, needProcessing.value);
  item.tags = normalizeUserTags(selectedQuickTags.value);
  if(item.type==='waiting' && quickReminderDate.value){
    try{Object.assign(item,setReminderDate(item,quickReminderDate.value,now));}catch(error){quickError.value=error.message;return;}
  }
  // 先生成新数组交给保存入口，只有返回 true 才清空草稿，失败时输入和标签保留。
  if (await saveNewItem(item)) clearQuickDraft();
  else quickError.value = message.value || '保存失败，输入已保留，请重试。';
}

function onQuickTypeChange() {
  needProcessing.value = false;
  urgent.value = false;
}

async function toggleInline(type) {
  if (!canEditLocal.value) return;
  const visible = type === 'routine' || (type === 'todo' ? showOpenTodos.value : expandedCategories.value[type]);
  if (visible && inlineOpen.value[type]) {
    inlineOpen.value[type] = false;
    return;
  }
  if (sorting.value === type) sorting.value = null;
  if (type === 'todo') showOpenTodos.value = true;
  else if (type !== 'routine') expandedCategories.value[type] = true;
  inlineOpen.value[type] = true;
  await nextTick();
  const input = document.getElementById('add-' + type);
  input?.focus({ preventScroll: true });
  input?.scrollIntoView({ block: 'nearest' });
}

function closeInline(type) {
  delete inlineOpen.value[type];
  document.getElementById('add-trigger-' + type)?.focus({ preventScroll: true });
}

function openCategoryForm(type) {
  if (canEditLocal.value) addingCategory.value = type;
}

function openNoteDetails(item) {
  selectedNoteId.value = selectedNoteId.value === item.id ? null : item.id;
  conversionType.value = 'todo';
  conversionDate.value = '';
}

async function saveNoteConversion(item) {
  if (selectedNoteId.value !== item.id || !currentItem(item)) return;
  try {
    const nextItems = moveNote(workbenchData.value.items, item.id, conversionType.value, conversionDate.value);
    const targetType = conversionType.value;
    if (await saveTasks(nextItems)) {
      selectedNoteId.value = null;
      if (targetType === 'todo') notify('已录入待办');
    }
  } catch (error) {
    message.value = error.message;
  }
}

//切换完成状态，id 是操作目标传进来的参数
async function toggleTask(expected) {
  const item = currentItem(expected);
  if (!item || !COMPLETABLE_TYPES.includes(item.type)) return;
  const { id } = item;
  const next = toggleTodo(item);
  if (await saveTasks(workbenchData.value.items.map(row => row.id === id ? next : row), {source:'ui',kind:'complete',id})) completedMessage(next, next.done);
}
// { ...task }展开task属性；完成状态与完成时间一起改变。

async function saveFavorite(expectedItem) {
  const current = workbenchData.value.items.find(item => item.id === expectedItem.id);
  if (!current || current.trashedAt || !equal(current, expectedItem)) {
    message.value = '事项已发生变化，收藏未保存，请核对后重试。'; return false;
  }
  try {
    const next = toggleFavorite(current);
    if (!await saveTasks(workbenchData.value.items.map(item => item.id === current.id ? next : item))) return false;
    // 取消收藏可能把当前行移到后续批次，保持其挂载，不影响其他编辑草稿。
    if (showCompleted.value) revealCompleted(current.id);
    return true;
  } catch (error) { message.value = error.message; return false; }
}

async function saveOrdinaryItem(nextItem, editingBase) {
  if (editingBase && !equal(workbenchData.value.items.find(item => item.id === nextItem.id), editingBase)) {
    message.value = '此事项在编辑期间发生变化，输入保留，请核对新内容。'; return false;
  }
  const previous = workbenchData.value.items.find(item => item.id === nextItem.id);
  if (!previous || previous.trashedAt) return false;
  if (equal(previous, nextItem)) return true;
  const saved = await saveTasks(workbenchData.value.items.map(item => item.id === nextItem.id ? nextItem : item));
  if (saved) notify('修改已保存到本机');
  return saved;
}

// 项目详情只负责生成新记录；沿用页面的“先写入、后更新”保存顺序。
async function saveProject(nextProject, expected) {
  // find 确认原项目仍存在；详情组件提出新值，由父组件统一负责实际持久化。
  const previous = currentItem(expected);
  if (!previous || previous.id !== nextProject.id || previous.type !== 'project') return false;
  if (equal(previous,nextProject)) return true;
  nextProject = {...nextProject,rank:frontRank(personalItems.value,nextProject)};
  if (!await saveTasks(workbenchData.value.items.map(item => item.id === nextProject.id ? nextProject : item), {source:'ui',kind:'complete',id:nextProject.id})) return false;
  if (previous.status !== nextProject.status && (previous.status === 'done' || nextProject.status === 'done')) completedMessage(nextProject, nextProject.status === 'done');
  else if (previous.status !== 'paused' && nextProject.status === 'paused') notify('项目已暂停');
  else if (previous.status === 'paused' && nextProject.status === 'active') notify('项目已恢复进行中');
  else notify('修改已保存到本机');
  return true;
}

async function saveRoutine(next, expected) {
  if (!expected) return saveNewItem(next);
  if (next.title === expected.title && equal(next.schedule,expected.schedule)) return true;
  if (!currentItem(expected)) return false;
  const saved = await saveTasks(workbenchData.value.items.map(item => item.id === expected.id ? next : item));
  if (saved && !managerOpen.value) notify('修改已保存到本机');
  return saved;
}

async function finishRoutine(expected) {
  const item = currentItem(expected);
  const next = item && completeRoutine(item,new Date(),crypto.randomUUID());
  if (!next) { refreshToday(); return false; }
  if (!await saveTasks(workbenchData.value.items.map(row => row.id === item.id ? next : row))) return false;
  notify('本次已完成「' + item.title + '」',null,{
    duration:8000, undoKey:next.routineCompletion.completionId, undo:() => undoCompletion(next), undoError:'提醒已变化或跨日，请在定时提醒中核对',
  });
  return true;
}

async function undoCompletion(expected) {
  const item = personalItems.value.find(row => row.id === expected.id);
  const next = undoRoutine(item,expected,new Date(),equal);
  if (!next) return false;
  const saved = await saveTasks(workbenchData.value.items.map(row => row.id === item.id ? next : row),undefined,expected);
  if (saved) successMessages.value?.dismissUndo(expected.routineCompletion.completionId);
  return saved;
}

async function deleteItem(expected) {
  const item = currentItem(expected);
  if (!item || !canEditLocal.value) return false;
  const { id } = item;
  const typeLabel = { todo: '待办', note: '随笔', routine: '日常持续', importantDate: '重要日', project: '项目', waiting: '等待中', creation: '娱乐/创作', shopping: '购物' }[item.type];
  if (!window.confirm(`将${typeLabel}“${item.title}”移入已删除？之后可以恢复。`)) return false;
  const trashedAt = new Date().toISOString();
  const items = workbenchData.value.items.map(row => row.id === id ? { ...row, trashedAt } : row);
  trashError.value = '';
  if (!await saveTasks(items, {source:'ui',kind:'delete',id})) return false;
  notify('已移入已删除', null, { duration: 8000, undo: () => restoreItem(id, trashedAt) });
  for (const selection of [selectedTodoId, selectedDetailId, selectedProjectId, selectedNoteId]) {
    if (selection.value === id) selection.value = null;
  }
  return true;
}

async function restoreItem(id, expectedTrashTime) {
  const item = trashItems.value.find(row => row.id === id);
  if (!item || expectedTrashTime && item.trashedAt !== expectedTrashTime) {
    trashError.value = '记录已变化，请在「已删除」查看最新状态。';
    return false;
  }
  const { trashedAt, ...restored } = item;
  trashError.value = '';
  if (!await saveTasks(workbenchData.value.items.map(row => row.id === id ? restored : row))) {
    trashError.value = message.value || '恢复失败，原记录仍在「已删除」。';
    return false;
  }
  notify(`已恢复「${item.title || '未命名项目'}」`);
  return true;
}

function openImportantEdit(item) {
  if (!canEditLocal.value) return;
  const { id, createdAt, title, targetDate } = item;
  importantEdit.value = { original: { id, createdAt, title, targetDate }, title, targetDate };
  importantEditError.value = '';
}

function closeImportantEdit() {
  if (!localSaving.value) importantEdit.value = null;
}

async function saveImportantEdit() {
  if (!canEditLocal.value || !importantEdit.value) return;
  const { original, title, targetDate } = importantEdit.value;
  importantEditError.value = '';
  try {
    const current = workbenchData.value.items.find(item => item.id === original.id);
    const next = updateImportantDate(current, original, title, targetDate);
    if (next !== current && !await saveTasks(workbenchData.value.items.map(item => item.id === original.id ? next : item))) {
      importantEditError.value = message.value || '保存失败，草稿仍在。';
      return;
    }
    closeImportantEdit();
  } catch (error) {
    importantEditError.value = error.message;
  }
}

//导出任务备份
function exportTasks() {
  if (!storageReadable.value) return;
  // JSON 文本装进 Blob，再用临时 URL 交给下载链接；它不是上传到服务器的地址。
  const url = URL.createObjectURL(new Blob([JSON.stringify(exportBackup(syncSnapshot.value.data, syncSnapshot.value.achievements), null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url; link.download = 'workbench-backup-v2.json'; link.click();
  // 触发下载后释放临时 URL，避免反复导出留下不必要的内存引用。
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// 只在解析与校验全部通过后，才给出替换确认；选文件本身不会改动记录。
async function chooseBackup(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  const readSequence = ++importReadSequence;
  pendingImport.value = null; pendingAchievements.value = undefined; pendingFileName.value = '';
  importError.value = '';
  if (!file) return;
  if (!storageReadable.value) return;
  try {
    // File.text 异步读取本地文件；JSON.parse 只还原数据，随后校验，尚未写入浏览器。
    readingImport.value = true;
    const data = JSON.parse(await file.text());
    if (readSequence !== importReadSequence || !importOpen.value) return;
    const backup = parseBackup(data);
    pendingImport.value = backup.data; pendingAchievements.value = backup.achievements;
    pendingFileName.value = file.name;
    message.value = '';
  } catch (error) {
    if (readSequence === importReadSequence && importOpen.value) importError.value = error instanceof SyntaxError ? '文件不是有效的 JSON 备份。' : error.message;
  } finally { if (readSequence === importReadSequence) readingImport.value = false; }
}

async function confirmImport() {
  if (!storageReadable.value || !pendingImport.value || importing.value || readingImport.value) return;
  importing.value = true; importError.value = '';
  try {
    // 用户确认也不等于成功：必须写入成功，才替换响应式数据并显示成功提示。
    const saved = await sync.save(pendingImport.value, localRevision, { importing: true, importedAchievements: pendingAchievements.value });
    workbenchData.value = saved.data; localRevision = saved.revision;
    pendingImport.value = null; importOpen.value = false; importReadSequence++;
    notify('备份导入成功，当前记录已替换。');
  } catch (error) {
    importError.value = error.message || '导入未完成：浏览器保存失败，原记录保留。请检查本地存储是否可用。';
  } finally { importing.value = false; }
}
</script>

<template>
  <LaunchSplash v-if="showSplash" @finished="showReminders" />
  <main>
    <ReminderBanner :item="reminderBanner" :today="today" :remaining="remainingReminders" :can-edit="canEditLocal"
      @acknowledge="acknowledgeReminder" @complete="finishRoutine" />
    <RoutineManager v-if="managerOpen" :items="scheduled" :today="today" :highlighted="highlighted"
      :can-edit="canEditLocal" :save-item="saveRoutine" :delete-item="deleteItem" :complete="finishRoutine"
      :undo="undoCompletion" @close="managerOpen=false" />
    <SuccessMessages ref="successMessages" @locate="locateCompleted" />
    <CelebrationEffects ref="celebrationEffects" @open="openAchievement" />
    <header>
      <div class="header-row">
        <span class="eyebrow">Personal Workbench · {{ PRODUCT.label }} {{ PRODUCT.version }}</span>
        <button type="button" class="settings-trigger" aria-label="设置" aria-haspopup="dialog" @click="settingsOpen = true"><span aria-hidden="true">⚙</span> 设置</button>
        <SyncSymbol :snapshot="syncSnapshot" :status="syncStatus" :auth="cloudState.auth" :local-fallback="localFallback" />
      </div>
      <h1>欢迎回来，从哪里开始干活？</h1>
    </header>
    <div v-if="needRefresh" class="notice">有新版本可用。<button @click="updateServiceWorker()">更新应用</button></div>
    <!-- 原首页继续使用同一个 v2 集合；所有者连接后八类事项由事务队列同步，未连接访客只保存本机。 -->
    <section class="routine-strip" aria-label="日常持续">
      <div class="routine-strip-head">
        <div class="routine-chips">
          <button v-for="(item, index) in routines" :key="item.id" :id="'item-' + item.id" :class="{located:highlighted === item.id}" type="button" class="routine-chip" :disabled="!canEditLocal" :aria-label="`编辑日常持续：${item.title}`"
            :aria-expanded="editingRoutine?.id === item.id" @click="toggleRoutine(item)">{{ item.title }}<span v-if="index < routines.length - 1" class="routine-separator" aria-hidden="true"> ·</span></button>
          <button v-if="!routines.length && scheduled.length" type="button" class="routine-empty" @click="managerOpen=true">定时提醒共 {{ scheduled.length }} 条</button>
          <span v-else-if="!routines.length" class="routine-empty">还没有日常提醒</span>
        </div>
        <button type="button" class="routine-scheduled" :class="{due:dueCount}" aria-haspopup="dialog" @click="managerOpen=true">定时{{ dueCount ? ' '+dueCount : '' }}</button>
        <button type="button" class="mini-add" :disabled="!canEditLocal" id="add-trigger-routine" aria-label="添加日常持续" :aria-expanded="!!inlineOpen.routine" @click="toggleInline('routine')">+</button>
      </div>
      <ItemCreate v-if="inlineOpen.routine !== undefined" v-show="inlineOpen.routine" inline type="routine" :can-edit="canEditLocal" :save-item="saveNewItem" @close="closeInline('routine')" />
      <RoutineEditor v-if="editingRoutine" ref="routineEditor" from-title :key="editingRoutine.id" :item="editingRoutine"
        :can-edit="canEditLocal" :save-item="saveRoutine" :delete-item="deleteItem" @close="editingRoutine=null" />
    </section>
    <form class="panel quick-entry" @submit.prevent="addTask">
      <div class="quick-heading">
        <label for="task-title">快速记录</label>
        <QuickHelp>默认存入随笔，勾选“录入待办”后存入待办。</QuickHelp>
        <TagBubbles v-if="selectedQuickTags.length" :tags="selectedQuickTags" :suggested="quickSelection.suggested"
          :manual="quickTags" :disabled="!canEditLocal" @remove="removeQuickTag" />
        <button type="button" role="switch" aria-label="快捷标签" :aria-checked="tagSettings.enabled" class="text-button quick-auto"
          :disabled="!canEditLocal" @click="toggleAutoTags">自动 {{ tagSettings.enabled ? '开' : '关' }}</button>
        <button type="button" class="text-button quick-tag-entry" aria-haspopup="dialog"
          :disabled="!canEditLocal" @click="openQuick(true)">标签</button>
      </div>
      <input id="task-title" v-model="title" maxlength="150" placeholder="记录一下..." :disabled="!canEditLocal">

      <div class="quick-entry-actions">
        <div class="quick-options">
          <label><input v-model="needProcessing" :disabled="!canEditLocal" type="checkbox">录入待办</label>
          <label v-if="needProcessing"><input v-model="urgent" :disabled="!canEditLocal" type="checkbox">急需处理</label>
        </div>
        <div class="quick-submit">
          <button type="button" class="text-button more-toggle" aria-haspopup="dialog"
            :disabled="!canEditLocal" @click="openQuick()">更多选项</button>
          <button type="submit" :disabled="!canEditLocal">记录</button>
        </div>
      </div>
      <p v-if="quickError && !quickOpen && quickError !== message" role="alert" class="error">{{ quickError }}</p>
    </form>
    <GlobalSearch :items="personalItems" :message="searchMessage" @locate="locateSearch" />
    <ProjectCard v-if="quickOpen && !projectSource" title="快速记录" focus-input :request-close="requestQuickClose">
      <template #hint>
        <QuickHelp below>{{ quickType === 'default' ? '默认存入随笔；勾选“录入待办”后存入待办。' : '勾选“优先处理”会为所选分类的事项添加优先处理标记。' }}</QuickHelp>
      </template>
      <!-- v-model 维护输入草稿；submit.prevent 阻止浏览器刷新页面，保存流程由 addTask 接管。 -->
      <TagManager v-if="tagManagerOpen" :catalog="catalog" :settings="tagSettings" :revision="syncSnapshot.revision"
        :disabled="!canEditLocal" :change-tag="changeTag" :save-rules="saveTagRules" @back="tagManagerOpen=false" />
      <form v-else class="quick-form" @submit.prevent="addTask">
        <div class="quick-heading">
          <label for="quick-dialog-title">记录内容<span v-if="quickTypeLabel"> · {{ quickTypeLabel }}</span></label>
          <TagBubbles v-if="selectedQuickTags.length" :tags="selectedQuickTags" :suggested="quickSelection.suggested"
            :manual="quickTags" :disabled="!canEditLocal" @remove="removeQuickTag" />
          <button type="button" class="text-button quick-tag-entry" :aria-expanded="tagPickerOpen" @click="tagPickerOpen = !tagPickerOpen">标签</button>
        </div>
        <input id="quick-dialog-title" v-model="title" maxlength="150" placeholder="记录一下..." :disabled="!canEditLocal">
        <QuickTagPicker v-if="tagPickerOpen" manage :available="catalog.sorted" :selected="selectedQuickTags"
          :disabled="!canEditLocal" @select="selectQuickTag" @manage="tagManagerOpen=true" />
        <div v-if="showMoreOptions" class="more-options">
          <div class="quick-type-options" role="group" aria-label="记录类型">
            <button v-for="option in quickTypes" :key="option.type" type="button" :aria-pressed="quickType === option.type" @click="selectQuickType(option.type)">{{ option.label }}</button>
            <button v-if="quickType !== 'default'" type="button" @click="selectQuickType('default')">清除选择</button>
          </div>
          <div v-if="quickType === 'waiting'" class="quick-reminder reminder-editor"><div class="reminder-field-head"><label for="quick-reminder-date">提醒</label><QuickHelp label="提醒说明">填写任务当天日期，提前一天转入待办并提醒。</QuickHelp></div><input id="quick-reminder-date" v-model="quickReminderDate" type="date" :disabled="!canEditLocal"></div>
          <label v-if="quickType === 'importantDate'" for="quick-target-date">目标日期</label>
          <input v-if="quickType === 'importantDate'" id="quick-target-date" v-model="quickTargetDate" type="date" :disabled="!canEditLocal">
        </div>
        <div class="quick-options">
          <label><input v-model="needProcessing" type="checkbox"> {{ quickType === 'default' ? '录入待办' : '优先处理' }}</label>
          <label v-if="quickType === 'default' && needProcessing"><input v-model="urgent" type="checkbox"> 急需处理</label>
        </div>
        <p v-if="quickError" role="alert" class="error">{{ quickError }}</p>
        <div class="form-buttons">
          <button type="button" class="text-button more-toggle"
            :aria-expanded="showMoreOptions" @click="showMoreOptions = !showMoreOptions">{{ showMoreOptions ? '收起选项' : '更多选项' }}</button>
          <button type="button" class="secondary" :disabled="localSaving" @click="requestQuickClose">取消</button>
          <button :disabled="!canEditLocal">记录</button>
        </div>
      </form>
    </ProjectCard>
    <p v-if="message && !quickOpen && !addingCategory" role="alert" class="error">{{ message }}</p>

    <section class="panel date-section" aria-label="重要日卡片">
      <div class="category-heading">
        <span class="date-heading-label"><strong>重要日</strong><QuickHelp v-if="importantDates.length >= 3 && sorting !== 'importantDate'" label="重要日滑动提示" beside>向左或右滑，均将前卡移到堆叠最上方。</QuickHelp></span>
        <small>{{importantDates.length}} 个</small>
        <SortToggle :active="sorting === 'importantDate'" @click="toggleSort('importantDate')" />
        <button type="button" class="mini-add" :disabled="!canEditLocal" aria-haspopup="dialog" aria-label="添加重要日" @click="openCategoryForm('importantDate')">+</button>
      </div>
      <SortList :can-edit="canEditLocal" v-if="sorting === 'importantDate'" :items="importantDates" @move="moveRow" @pin="pinRow" @exit="sorting=null" />
      <ImportantDateDeck ref="dateDeck" v-else :highlighted="highlighted" :items="importantDates" :today="today"
        :can-edit="canEditLocal" @delete="deleteItem" @edit="openImportantEdit" @pin="pinRow" />
      <ProjectCard v-if="importantEdit" title="编辑重要日" :request-close="closeImportantEdit">
        <ImportantDateForm prefix="important-edit" v-model:title="importantEdit.title" v-model:target-date="importantEdit.targetDate"
          :can-edit="canEditLocal" :error="importantEditError" @save="saveImportantEdit" @cancel="closeImportantEdit" />
      </ProjectCard>
    </section>



    <section class="panel">
      <div class="category-heading">
        <button type="button" class="category-expand" :aria-expanded="showOpenTodos" :aria-label="`${showOpenTodos ? '收起' : '展开'}待办`" @click="toggleCategory('todo')"><CategoryChevron :expanded="showOpenTodos" /><span>待办</span><small v-if="!showOpenTodos">{{ openTodos.length }}</small></button>
        <SortToggle :active="sorting === 'todo'" @click="toggleSort('todo')" />
        <button type="button" class="mini-add" :disabled="!canEditLocal" id="add-trigger-todo" aria-label="添加待办" :aria-expanded="!!inlineOpen.todo && showOpenTodos" @click="toggleInline('todo')">+</button>
      </div>
      <ItemCreate v-if="inlineOpen.todo !== undefined" v-show="inlineOpen.todo && showOpenTodos" inline type="todo" :can-edit="canEditLocal" :save-item="saveNewItem" @close="closeInline('todo')" />
      <p v-if="showOpenTodos && !openTodos.length" class="empty">这里暂时没有待办。</p>
      <SortList :can-edit="canEditLocal" v-if="sorting === 'todo'" :items="sortRows('todo')" @move="moveRow" @pin="pinRow" @exit="sorting=null" />
      <OrdinaryItem v-else :available-tags="catalog.sorted" :today="today" @pin="pinRow" v-for="(task, index) in visibleOpenTodos" :key="task.id" :id="'item-' + task.id" :class="{located:highlighted === task.id}" @return-note="sendBack(task)" :ref="el=>registerEditor(task.id,el)" :item="task" :can-edit="canEditLocal" :expanded="selectedTodoId === task.id" :ellipsis="!showOpenTodos && openTodos.length > 2 && index === 1" :save-item="saveOrdinaryItem" @editing="protectOrdinary" @expand="expandOrdinary(task)" @complete="toggleTask(task)" @delete="deleteItem(task)" />
    </section>

    <template v-for="category in [categories[0], {type: 'project'}, ...categories.slice(1)]" :key="category.type">
    <section v-if="category.type === 'project'" class="panel project-section">
      <div class="category-heading">
        <button type="button" class="category-expand" :aria-expanded="showProjects" :aria-label="`${showProjects ? '收起' : '展开'}项目`" @click="toggleCategory('project')"><CategoryChevron :expanded="showProjects" /><span>项目</span><small v-if="!showProjects">{{ projects.length }}</small></button>
        <SortToggle :active="sorting === 'project'" @click="toggleSort('project')" />
        <button type="button" class="mini-add" :disabled="!canEditLocal" aria-label="添加项目" aria-haspopup="dialog" @click="openProjectCreate('category')">+</button>
      </div>
      <p v-if="showProjects && !projects.length" class="empty">还没有项目</p>
      <SortList :can-edit="canEditLocal" v-if="sorting === 'project'" :items="sortRows('project')" @move="moveRow" @pin="pinRow" @exit="sorting=null" />
      <article v-else v-for="(item, index) in visibleProjects" :key="item.id" :id="'item-' + item.id" class="category-row" :class="{paused:item.status==='paused',located:highlighted === item.id}">
        <div class="project-heading-row">
          <div class="item-line"><button type="button" class="category-title project-list-trigger" :aria-label="item.title ? undefined : '打开空名称项目详情'" :aria-expanded="selectedProjectId === item.id" @click="toggleProjectDetails(item.id)">{{ item.title }}<span v-for="tag in item.tags" :key="tag" class="project-user-tag">#{{ tag.replace(/^#+/, '') }}</span><span v-if="!showProjects && projects.length > 2 && index === 1" class="more-ellipsis" aria-hidden="true">……</span></button><span v-if="item.priority === true" class="urgent-mark item-status">优先处理</span></div>
          <div class="project-marks"><span v-if="item.status === 'paused'" class="paused-label">暂停中</span><PinnedMark :item="item" /></div>
        </div>
        <ItemDate :item="item" :today="today" />
        <p class="project-next-step">{{ item.nextStep }}</p>
      </article>
    </section>
    <section v-else class="panel">
      <div class="category-heading">
        <button type="button" class="category-expand" :aria-expanded="expandedCategories[category.type]" :aria-label="`${expandedCategories[category.type] ? '收起' : '展开'}${category.label}`" @click="toggleCategory(category.type)">
          <CategoryChevron :expanded="expandedCategories[category.type]" /><span>{{ category.label }}</span><small v-if="!expandedCategories[category.type]">{{ categoryItems(category.type).length }}</small>
        </button>
        <SortToggle :active="sorting === category.type" @click="toggleSort(category.type)" />
        <button type="button" class="mini-add" :disabled="!canEditLocal" :id="'add-trigger-' + category.type" :aria-label="'添加' + category.label"
          :aria-haspopup="category.type === 'creation' ? 'dialog' : undefined"
          :aria-expanded="category.type === 'creation' ? undefined : !!inlineOpen[category.type] && expandedCategories[category.type]"
          @click="category.type === 'creation' ? openCategoryForm(category.type) : toggleInline(category.type)">+</button>
      </div>
      <ItemCreate v-if="inlineOpen[category.type] !== undefined" v-show="inlineOpen[category.type] && expandedCategories[category.type]" inline :type="category.type"
        :can-edit="canEditLocal" :save-item="saveNewItem" @close="closeInline(category.type)" />
      <p v-if="!categoryItems(category.type).length" class="empty">{{ category.type === 'note' ? '随手记下的内容会出现在这里。' : `还没有${category.label}记录。` }}</p>
      <SortList :can-edit="canEditLocal" v-if="sorting === category.type" :items="sortRows(category.type)" @move="moveRow" @pin="pinRow" @exit="sorting=null" />
      <OrdinaryItem v-else :available-tags="catalog.sorted" :today="today" @pin="pinRow" v-for="(item, index) in visibleCategoryItems(category.type)" :key="item.id" :id="'item-' + item.id" :class="{located:highlighted === item.id}" :ref="el=>registerEditor(item.id,el)" :item="item" :can-edit="canEditLocal" :expanded="item.type === 'note' ? selectedNoteId === item.id : selectedDetailId === item.id" :ellipsis="!expandedCategories[category.type] && categoryItems(category.type).length > 2 && index === 1" :save-item="saveOrdinaryItem" @editing="protectOrdinary" @expand="expandOrdinary(item)" @complete="toggleTask(item)" @delete="deleteItem(item)">
        <form v-if="selectedNoteId === item.id && !item.convertedToId" class="conversion-form" @submit.prevent="saveNoteConversion(item)">
          <label :for="`convert-${item.id}`">转成</label>
          <select :id="`convert-${item.id}`" v-model="conversionType">
            <option value="todo">待办</option><option value="project">项目</option>
            <option value="importantDate">重要日</option><option value="shopping">购物</option>
            <option value="waiting">等待中</option><option value="creation">娱乐/创作</option>
          </select>
          <label v-if="conversionType === 'importantDate'" :for="`convert-date-${item.id}`">目标日期</label>
          <input v-if="conversionType === 'importantDate'" :id="`convert-date-${item.id}`" v-model="conversionDate" type="date" :disabled="!canEditLocal">
          <div class="form-buttons"><button type="button" class="secondary" @click="selectedNoteId = null">取消</button><button :disabled="!canEditLocal">确认录入</button></div>
        </form>
      </OrdinaryItem>
    </section>

    </template>
    <!-- 父组件用稳定 id 作为 key，子组件发出事件后由父组件更新记录，不把数组序号当事项身份。 -->
    <section class="panel completed-section">
      <button id="completed-heading" type="button" class="category-expand" :aria-expanded="showCompleted" :aria-label="`${showCompleted ? '收起' : '展开'}已完成`" @click="toggleCategory('completed')"><CategoryChevron :expanded="showCompleted" /><span>已完成</span><small v-if="!showCompleted">{{ completedCount }}</small></button>
      <div v-if="showCompleted">
        <p v-if="!completedCount" class="empty">还没有已完成的事项。</p>
        <template v-for="item in visibleCompletedItems" :key="item.id">
        <OrdinaryItem v-if="item.type !== 'project'" :id="'completed-' + item.id" :class="{ located:highlighted === item.id }" :ref="el=>registerEditor(item.id,el)" :item="item" :can-edit="canEditLocal" :expanded="selectedTodoId === item.id" :save-item="saveOrdinaryItem" :save-favorite="saveFavorite" @editing="protectOrdinary" @expand="expandOrdinary(item)" @complete="toggleTask(item)" @delete="deleteItem(item)" />
        <article v-else :id="'completed-' + item.id" :class="{ located:highlighted === item.id }" class="category-row completed-project">
          <div class="project-heading-row">
            <div class="item-line"><button type="button" class="category-title project-list-trigger" :aria-label="item.title ? undefined : '打开已完成的空名称项目详情'" :aria-expanded="selectedProjectId === item.id" @click="toggleProjectDetails(item.id)">{{ item.title }}<span v-for="tag in item.tags" :key="tag" class="project-user-tag">#{{ tag.replace(/^#+/, '') }}</span></button><span v-if="item.priority === true" class="urgent-mark item-status">优先处理</span></div>
          </div>
          <p class="project-next-step">{{ item.nextStep }}</p>
          <FavoriteStar :item="item" :disabled="!canEditLocal" :save-favorite="saveFavorite" />
          <button type="button" class="danger delete-button compact-action" :disabled="!canEditLocal" @click="deleteItem(item)">删除</button>
        </article>
        </template>
        <div class="completed-actions">
          <button type="button" class="secondary" @click="collapseCompleted">收起已完成</button>
          <button v-if="completedLimit < completedCount" type="button" class="secondary" @click="completedLimit += 10">显示更多</button>
        </div>
      </div>
    </section>
    <TrashSection :items="trashItems" :can-edit="canEditLocal" :error="trashError" @restore="restoreItem" />
    <ItemCreate v-if="addingCategory" :type="addingCategory" :can-edit="canEditLocal"
      :save-item="saveNewItem" @close="addingCategory = null" />
    <ProjectCreate ref="projectCreate" v-if="projectSource" :seed="projectSeed" :can-edit="canEditLocal"
      :available-tags="availableProjectTags" :save-project="createFullProject" @close="projectSource = null" />
    <ProjectCard v-if="settingsOpen" title="设置" collapsible :request-close="() => settingsOpen = false">
      <div class="settings-list">
        <div class="footer-row">
          <div class="footer-label">备份<QuickHelp label="备份说明" below>导出包含当前完整事项。导入会替换本机记录，已有同步绑定时不可整份替换。清除网站数据会删除本机记录和未补传修改。</QuickHelp></div>
          <div class="footer-actions"><button type="button" :disabled="!canEditLocal" @click="exportTasks">导出备份</button><button type="button" :disabled="!canEditLocal" aria-haspopup="dialog" @click="openImport">导入备份</button></div>
        </div>
        <p v-if="importError && !importOpen" class="error" role="alert">{{ importError }}</p>
        <div class="footer-row">
          <div class="footer-label">启动动画<QuickHelp label="启动动画说明">开关在下次进入时生效，每次会话播放一次。</QuickHelp></div>
          <div class="footer-actions"><button type="button" role="switch" aria-label="启动动画" :aria-checked="splashEnabled" @click="toggleSplashPreference">{{ splashEnabled ? '开启' : '关闭' }}</button></div>
        </div>
        <div class="footer-row theme-row">
          <span class="footer-label" id="theme-label">夜间模式</span>
          <div class="footer-actions theme-options" role="group" aria-labelledby="theme-label">
            <button v-for="option in [{ value: 'system', label: '跟随系统' }, { value: 'light', label: '日间' }, { value: 'dark', label: '夜间' }]" :key="option.value" type="button" :aria-pressed="themeMode === option.value" @click="selectTheme(option.value)">{{ option.label }}</button>
          </div>
        </div>
        <p v-if="themeError" class="error" role="alert">{{ themeError }}</p>
        <p v-if="splashPreferenceError" class="error" role="alert">{{ splashPreferenceError }}</p>
        <div v-if="!OFFLINE" class="footer-row">
          <div class="footer-label">云端连接<QuickHelp label="云端连接说明">云端仅供所有者连接。连接后，支持的事项会自动同步，日常无需手动上传；本机功能无需登录。</QuickHelp></div>
          <div class="footer-actions"><button type="button" aria-haspopup="dialog" @click="cloudSettingsOpen = true">设置</button></div>
        </div>
        <div class="footer-row"><span class="footer-label">标签自动匹配</span><div class="footer-actions"><button type="button" aria-haspopup="dialog" @click="tagRulesOpen = true">设置</button></div></div>
        <div class="footer-row"><span class="footer-label">成就馆</span><div class="footer-actions"><button type="button" aria-haspopup="dialog" @click="openAchievement()">查看</button></div></div>
        <p v-if="tagRulesError" class="error" role="alert">{{ tagRulesError }}</p>
      </div>
    </ProjectCard>
    <ProjectCard v-if="!OFFLINE" title="云端连接" :open="cloudSettingsOpen" :request-close="() => cloudSettingsOpen = false">
      <CloudConnection v-if="!OFFLINE" :offline-summary="repeatedOffline" :state="cloudState" @login="cloud.login()" @enable-write="cloud.login({ write: true })" @resume="cloud.resumeConnection()" @logout="cloud.logout" />
      <SyncSettings v-if="!OFFLINE" :suppress-status-message="repeatedOffline" :snapshot="syncSnapshot" :status="syncStatus" :connection="cloudState" :owner-phone="sync.ownerPhone" @enabled="sync.enabled" @resolve="sync.resolve" />
    </ProjectCard>
    <footer class="workbench-footer">
      <div>Personal Workbench · {{ PRODUCT.label }} {{ PRODUCT.version }}</div>
      <nav class="workbench-links" aria-label="项目与反馈">
        Made by <a href="https://ningle.app" target="_blank" rel="noopener noreferrer">Ningle</a> ·
        <a href="https://github.com/ningle-42411164/personal-workbench" target="_blank" rel="noopener noreferrer">GitHub</a> ·
        <a href="https://github.com/ningle-42411164/personal-workbench/issues" target="_blank" rel="noopener noreferrer">问题反馈</a>
      </nav>
    </footer>
    <AchievementHall v-if="achievementHallOpen" :archive="achievementArchive" :selected="selectedAchievement" @close="achievementHallOpen = false" @replay="celebrationEffects?.replay($event)" />
    <TagRuleSettings v-if="tagRulesOpen" :rules="tagSettings.rules" :available="availableProjectTags" :save-rules="saveTagRules" @close="tagRulesOpen = false" />
    <ProjectCard v-if="importOpen" title="导入备份确认" :request-close="cancelImport">
      <p>导入会用备份内容覆盖本机全部记录，请先保留当前备份。</p>
      <label for="backup-file">选择 JSON 备份</label><input ref="backupInput" id="backup-file" type="file" accept=".json,application/json" :disabled="importing" @change="chooseBackup">
      <p v-if="readingImport" role="status">正在校验备份…</p>
      <template v-if="pendingImport"><p>文件：{{ pendingFileName }}</p><p>备份 {{ pendingImport.items.length }} 条，现有 {{ workbenchData.items.length }} 条。</p><p>{{ pendingAchievements === undefined ? '旧备份不含成就：保留本机已有成就与统计。' : '此备份包含成就：确认后同时覆盖本机成就与统计，不重播提醒。' }}</p></template>
      <p v-if="importBound">已有同步绑定。整份替换可能影响已同步记录，因此不能确认替换；原记录和待同步修改保持不变。</p>
      <p v-else>确认后将用备份替换本机全部记录，请先保留当前备份。</p>
      <p v-if="importError" class="error" role="alert">{{ importError }}</p>
      <div class="form-buttons"><button type="button" class="secondary" :disabled="importing" @click="cancelImport">取消</button><button type="button" :disabled="importBound || !canEditLocal || importing || readingImport || !pendingImport" @click="confirmImport">确认替换</button></div>
    </ProjectCard>
    <ProjectDialog v-if="selectedProject" @pin="pinRow" ref="projectDialog" :key="selectedProject.id" :project="selectedProject" :can-edit="canEditLocal" :available-tags="availableProjectTags" :save-project="saveProject" :save-favorite="saveFavorite" :delete-project="deleteItem" @close="selectedProjectId = null" />
  </main>
</template>

<style scoped>
.date-heading-label { display:inline-flex; align-items:center; gap:6px; }
</style>

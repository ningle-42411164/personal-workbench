import { createSchema, updateSchema, listSchema, getProjectSchema, makeItem, patchProject, fingerprint, itemPatchSchema, completionSchema, deleteSchema, changesSchema, patchItem, setCompletion, syncSchema, syncItem } from './domain.js';
import { ApiError } from './errors.js';
import { syncBatchSchema, convertSchema } from './domain.js';
import { convertNote, moveNote } from '../../../src/data/workbenchData.js';

export const READ_SCOPE = 'workbench:read';
export const WRITE_SCOPE = 'workbench:write';

const updateRequired = () => new ApiError(409, 'CLIENT_UPDATE_REQUIRED', '请更新工作台以同步已删除事项，本机变更仍保留。');
function requireScheduleSupport(supported, item) {
  if (!supported && item?.schedule) throw new ApiError(409, 'CLIENT_UPDATE_REQUIRED', '请更新工作台以同步定时提醒，本机变更仍保留。');
}
function checkTrashWrite(current, item, supportsTrash) {
  if (current?.trashedAt && !supportsTrash) throw new ApiError(409, 'VERSION_CONFLICT', '该事项已移入已删除，请更新后核对。');
  if (item?.trashedAt && !supportsTrash) throw updateRequired();
  if (current?.trashedAt && !item) throw new ApiError(409, 'RECOVERABLE_ITEM', '请先恢复事项再进行此操作。');
}

export class WorkbenchService {
  constructor(store, principal) { this.store = store; this.principal = principal; }
  require(scope) {
    if (!this.principal?.id || !this.principal.scopes.includes(scope)) {
      throw new ApiError(403, 'INSUFFICIENT_SCOPE', '未获得此操作所需的工作台权限。');
    }
  }
  async list(input) {
    this.require(READ_SCOPE);
    return this.store.list(listSchema.parse(input));
  }
  async getProject(input) {
    this.require(READ_SCOPE);
    const { id } = getProjectSchema.parse(input);
    const record = await this.store.get(id);
    if (!record || record.item.trashedAt || record.item.type !== 'project') throw new ApiError(404, 'NOT_FOUND', '项目不存在。');
    return record;
  }
  async getItem(input) {
    this.require(READ_SCOPE);
    const { id } = getProjectSchema.parse(input);
    const record = await this.store.get(id);
    if (!record) {
      if (await this.store.deleted(id)) throw new ApiError(410, 'ITEM_DELETED', '该事项已删除，旧设备不得重新创建。');
      throw new ApiError(404, 'NOT_FOUND', '事项不存在。');
    }
    if (record.item.trashedAt) throw new ApiError(410, 'ITEM_DELETED', '该事项已移入已删除。');
    return record;
  }
  async changes(input, supportsTrash = false, supportsSchedule = false) {
    this.require(READ_SCOPE);
    const page = await this.store.changes(changesSchema.parse(input));
    for (const change of page.changes) requireScheduleSupport(supportsSchedule,change.record?.item);
    // 旧版不认识回收态，不能把记录当活动事项，也不能把关联组当永久删除处理。
    if (!supportsTrash && page.changes.some(change => change.record?.item.trashedAt)) throw updateRequired();
    return page;
  }
  async syncState(input, supportsTrash = false, supportsSchedule = false) {
    this.require(READ_SCOPE);
    const { id } = getProjectSchema.parse(input);
    const record = await this.store.get(id);
    requireScheduleSupport(supportsSchedule,record?.item);
    if (record?.item.trashedAt && !supportsTrash) throw updateRequired();
    if (record) return record;
    const deleted = await this.store.deleted(id);
    if (deleted) return { id, version: deleted.version, deleted: true };
    throw new ApiError(404, 'NOT_FOUND', '事项不存在。');
  }
  async sync(input, supportsTrash = false, supportsSchedule = false) {
    this.require(READ_SCOPE); this.require(WRITE_SCOPE);
    const parsed = syncSchema.parse(input);
    requireScheduleSupport(supportsSchedule,parsed.item);
    if (!supportsSchedule && parsed.expectedVersion === 0) requireScheduleSupport(false,(await this.store.get(parsed.id))?.item);
    if (parsed.item.convertedToId) throw new ApiError(400, 'BATCH_REQUIRED', '转换关联必须一起同步，原内容保留。');
    const hash = await fingerprint('sync_item', parsed);
    const replay = await this.store.receipt(parsed.requestId, hash);
    if (replay) return parsed.moveFrom ? replay.records[0] : replay;
    if (parsed.moveFrom && parsed.expectedVersion === 0) throw new ApiError(400, 'INVALID_INPUT', '移动须提供已有随笔的版本。');
    if (parsed.expectedVersion === 0) {
      checkTrashWrite(null, parsed.item, supportsTrash);
      return this.store.create(parsed.requestId, hash, syncItem(parsed));
    }
    const current = await this.syncState({ id: parsed.id }, true, supportsSchedule);
    if (current.deleted) throw new ApiError(410, 'ITEM_DELETED', '该事项已永久删除。');
    checkTrashWrite(current.item, parsed.item, supportsTrash);
    if (current.version !== parsed.expectedVersion) throw new ApiError(409, 'VERSION_CONFLICT', '记录已变化，本机修改保留待比较。');
    if (parsed.moveFrom === 'waiting' && (await this.store.references(parsed.id)).length) throw new ApiError(400,'BATCH_REQUIRED','提醒转换与来源关联必须一起同步。');
    const item = syncItem(parsed, current.item);
    if (parsed.moveFrom) {
      if (current.item.type !== parsed.moveFrom || item.type === parsed.moveFrom) throw new ApiError(400, 'INVALID_INPUT', '移动来源或目标无效。');
      const response = await this.store.syncBatch(parsed.requestId, hash, [{ id: parsed.id, current, item }]);
      return response.records[0];
    }
    return this.store.update(parsed.requestId, hash, current, item);
  }
  async syncBatch(input, supportsTrash = false, supportsSchedule = false) {
    this.require(READ_SCOPE); this.require(WRITE_SCOPE);
    const parsed = syncBatchSchema.parse(input);
    if (new Set(parsed.entries.map(entry => entry.id)).size !== parsed.entries.length) throw new ApiError(400, 'INVALID_INPUT', '批次 ID 重复。');
    for (const entry of parsed.entries) requireScheduleSupport(supportsSchedule,entry.item);
    const hash = await fingerprint('sync_batch', parsed), replay = await this.store.receipt(parsed.requestId, hash);
    if (replay) return replay;
    const entries = [];
    const references = parsed.entries.flatMap(entry => entry.item ? [entry.item] : []);
    const states = await this.store.batchStates(parsed.entries.map(entry => entry.id));
    for (const entry of parsed.entries) requireScheduleSupport(supportsSchedule,states.current.get(entry.id)?.item);
    for (const entry of parsed.entries) {
      const current = states.current.get(entry.id), deleted = states.deleted.has(entry.id);
      if (deleted || !entry.item && !current) throw new ApiError(409, 'VERSION_CONFLICT', '关联记录已删除或不存在，双方内容保留。');
      if (entry.expectedVersion > 0 && entry.expectedVersion !== (current?.version ?? 0)) throw new ApiError(409,'VERSION_CONFLICT','关联记录版本已变化，整个批次未提交。');
      if (entry.moveFrom === 'waiting') {
        const linked=await this.store.references(entry.id);
        if (linked.some(record=>!parsed.entries.some(value=>value.id===record.item.id && value.item?.convertedToId===entry.id && value.item.convertedToType==='todo' && value.item.convertedAt===record.item.convertedAt))) throw new ApiError(400,'BATCH_REQUIRED','提醒转换必须保留来源关联与原录入时间。');
      }
      checkTrashWrite(current?.item, entry.item, supportsTrash);
      const item = entry.item ? syncItem(entry, current?.item, references) : null;
      // 手机首次纳入时允许接续完全相同的既有记录；不同内容仍产生冲突。
      const same = current && item === current.item;
      if (entry.expectedVersion !== (current?.version ?? 0) && !(entry.expectedVersion === 0 && same)) throw new ApiError(409, 'VERSION_CONFLICT', '关联记录版本已变化，整个批次未提交。');
      if (!item) {
        const linked = await this.store.references(entry.id);
        if (linked.some(record => !parsed.entries.some(value => value.id === record.item.id && (!value.item || value.item.convertedToId !== entry.id)))) throw new ApiError(409, 'VERSION_CONFLICT', '仍有关联随笔，请保留修改并重新读取。');
      }
      entries.push({ id: entry.id, current, item });
    }
    return this.store.syncBatch(parsed.requestId, hash, entries);
  }
  async convertNote(input) {
    this.require(READ_SCOPE); this.require(WRITE_SCOPE);
    const parsed = convertSchema.parse(input), hash = await fingerprint('convert_note', parsed);
    const replay = await this.store.receipt(parsed.requestId, hash);
    if (replay) return replay;
    const current = await this.getItem({ id: parsed.id });
    if (current.version !== parsed.expectedVersion) throw new ApiError(409, 'VERSION_CONFLICT', '随笔已变化，转换未执行。');
    if (current.item.type !== 'note' || current.item.convertedToId || parsed.mode === 'move' && current.item.done) throw new ApiError(400, 'INVALID_INPUT', '只有尚未转换的随笔可以转换。');
    if (parsed.targetDate && parsed.targetType !== 'importantDate') throw new ApiError(400, 'INVALID_INPUT', '只有重要日需要目标日期。');
    if (parsed.targetType === 'importantDate' && !parsed.targetDate) throw new ApiError(400, 'INVALID_INPUT', '重要日需要目标日期。');
    if (parsed.mode === 'move') {
      const [item] = moveNote([current.item], parsed.id, parsed.targetType, parsed.targetDate);
      item.rank = await this.store.frontRank(item);
      return this.store.syncBatch(parsed.requestId, hash, [{ id: parsed.id, current, item }]);
    }
    // 无 mode 的旧请求（含重试）仍采用双记录协议和原指纹。
    const items = convertNote([current.item], parsed.id, parsed.targetType, parsed.targetDate);
    return this.store.syncBatch(parsed.requestId, hash, items.map(item => ({ id: item.id, current: item.id === parsed.id ? current : null, item })));
  }
  async mutate(operation, parsed, change) {
    this.require(READ_SCOPE); this.require(WRITE_SCOPE);
    const hash = await fingerprint(operation, parsed);
    const replay = await this.store.receipt(parsed.requestId, hash);
    if (replay) return replay;
    const current = await this.getItem({ id: parsed.id });
    if (current.version !== parsed.expectedVersion) throw new ApiError(409, 'VERSION_CONFLICT', '记录已变化，请保留修改并重新读取比较。');
    return change(current, hash);
  }
  async patchItem(input) {
    const parsed = itemPatchSchema.parse(input);
    return this.mutate('patch_item', parsed, async (current, hash) => {
      // 校验转换随笔时取同一所有者的真实目标，不删关联字段来绕过 v2 规则。
      const target = current.item.convertedToId ? await this.store.get(current.item.convertedToId) : null;
      if (current.item.convertedToId && !target) throw new ApiError(409, 'VERSION_CONFLICT', '转换目标已变化，请保留修改并重新读取。');
      const next = patchItem(current.item, parsed.fields, target ? [target.item] : []);
      if (next.type === 'project' && next !== current.item) next.rank = await this.store.frontRank(next);
      return this.store.update(parsed.requestId, hash, current, next);
    });
  }
  async completeItem(input) {
    const parsed = completionSchema.parse(input);
    return this.mutate('set_completion', parsed, (current, hash) => this.store.update(parsed.requestId, hash, current, setCompletion(current.item, parsed.done)));
  }
  async deleteItem(input, supportsSchedule = true) {
    const parsed = deleteSchema.parse(input);
    return this.mutate('delete_item', parsed, (current, hash) => {
      requireScheduleSupport(supportsSchedule,current.item);
      return this.store.remove(parsed.requestId, hash, current);
    });
  }
  async create(input) {
    this.require(WRITE_SCOPE);
    const parsed = createSchema.parse(input);
    const hash = await fingerprint('create_item', parsed);
    const replay = await this.store.receipt(parsed.requestId, hash);
    if (replay) return replay;
    const item = makeItem(parsed);
    if (item.type !== 'routine') item.rank = await this.store.frontRank(item);
    return this.store.create(parsed.requestId, hash, item);
  }
  async updateProject(input) {
    this.require(READ_SCOPE);
    this.require(WRITE_SCOPE);
    const parsed = updateSchema.parse(input);
    const hash = await fingerprint('update_project', parsed);
    const replay = await this.store.receipt(parsed.requestId, hash);
    if (replay) return replay;
    const record = await this.getProject({ id: parsed.id });
    if (record.version !== parsed.expectedVersion) throw new ApiError(409, 'VERSION_CONFLICT', '记录已变化，请重新读取并与当前修改比较。');
    const next = patchProject(record.item, parsed.fields);
    if (next !== record.item) next.rank = await this.store.frontRank(next);
    return this.store.update(parsed.requestId, hash, record, next);
  }
}

// 每次网络发送使用已经落盘的不可变请求；响应丢失、刷新或另一个窗口重试均复用它。
// 定时器只负责页面打开时的同步，不承诺手机关闭应用后仍在后台联网。
import { equal } from './syncStore.js';
import { linkedIds } from './syncPolicy.js';

export function createSyncEngine({ store, api, beforeRun = () => store.read(), isOnline = () => globalThis.navigator?.onLine !== false, onStatus = () => {}, now = Date.now, schedule = setTimeout, cancel = clearTimeout, managed = false, onWake = () => {} } = {}) {
  let running, timer, stopped = false, failures = 0, generation = 0, request;
  const publish = (phase, message, extra = {}) => onStatus({ phase, message, ...extra });
  async function run() {
    if (stopped) return;
    if (running) return running;
    cancel(timer);
    const start = generation;
    request = new AbortController();
    const active = () => start === generation && !stopped;
    const signal = request.signal;
    const operation = (async () => {
      try {
        let state = await beforeRun();
        if (!active()) return;
        if (!state.enabled) { publish('paused', '自动同步未开启；本机仍可编辑。'); return; }
        // 以真实请求结果判断可达性，浏览器的 online 状态只是提示。
        // 已拒绝的旧请求不重放；只读取云端以恢复原版本选择入口。
        for (const [id, blocked] of Object.entries(state.blocked)) {
          if (blocked.code !== 'IMMUTABLE_FIELD' || blocked.remote || blocked.resolving || !state.outbox[id]) continue;
          const job = state.outbox[id];
          const records = [];
          for (const entry of job.entries ?? [job]) records.push(await api.get(entry.id, signal, true));
          if (!active()) return;
          await store.block(job, blocked, job.entries ? { records } : records[0], active);
        }
        const pending = Object.keys(state.dirty).length;
        publish('syncing', pending ? `待同步 ${pending} 项，正在连接云端…` : '正在获取云端变化…');
        for (let count = 0; count < 100 && active(); count++) {
          const job = await store.prepare();
          if (!job) break;
          try {
            const result = await api.send(job, signal);
            if (!active()) return;
            await store.acknowledge(job, result, active);
          } catch (error) {
            if (!active()) return;
            if (error.kind === 'conflict') {
              if (job.entries) {
                const records = [];
                for (const entry of job.entries) records.push(await api.get(entry.id, signal, true));
                if (active()) await store.block(job, error, { records }, active);
                continue;
              }
              const remote = await api.get(job.id, signal);
              if (active()) {
                // 同 ID 同内容已经在云端时仅接续绑定；不同内容/删除标记仍保留双方，绝不覆盖。
                if (error.code === 'ITEM_ID_EXISTS' && job.expectedVersion === 0 && !remote.deleted && equal(job.item, remote.item)) await store.acknowledge(job, remote, active);
                else {
                  const local = await store.read();
                  const ids = linkedIds(job.id, [...local.data.items, ...Object.values(local.bindings).map(value => value.base), remote.item]);
                  if (ids.length > 1) {
                    const records = [];
                    for (const id of ids) records.push(id === job.id ? remote : await api.get(id, signal, true));
                    await store.block(job, error, { records }, active);
                  } else await store.block(job, error, remote, active);
                }
              }
            } else if (error.kind === 'rejected') {
              await store.block(job, error, null, active);
              if (error.code === 'IMMUTABLE_FIELD') {
                const records = [];
                for (const entry of job.entries ?? [job]) records.push(await api.get(entry.id, signal, true));
                if (active()) await store.block(job, error, job.entries ? { records } : records[0], active);
              }
            }
            else throw error;
          }
        }
        state = await store.read();
        let from = state.cursor, until = state.pull?.until;
        for (let count = 0; count < 1000 && active(); count++) {
          const page = await api.changes(from, until, signal);
          if (!active()) return;
          if (!await store.applyChanges(page, from, active)) break;
          from = page.cursor; until = page.until;
          if (!page.hasMore) break;
        }
        if (!active()) return;
        failures = 0;
        state = await store.read();
        const conflicts = Object.keys(state.blocked).length;
        publish(conflicts ? 'conflict' : Object.keys(state.dirty).length ? 'pending' : 'ready', conflicts ? '部分事项待同步／需核对，其他记录继续同步。' : Object.keys(state.dirty).length ? '修改待同步，已保存在本机，等待下一轮补传。' : '已同步', { lastSuccess: now() });
      } catch (error) {
        if (!active()) return;
        failures++;
        // Worker 不可达或返回错误时，即使浏览器仍报告 online，也必须显示失败/待同步。
        if (error.code === 'CLIENT_UPDATE_REQUIRED') { publish('failed', '云端同步需要更新工作台，本机内容和待同步修改已保留。'); return; }
        publish(['login', 'permission'].includes(error.kind) ? error.kind : 'failed', ['login', 'permission'].includes(error.kind) ? `${error.message} 待同步修改保留在本机。` : '同步失败；待同步修改保留在本机，将自动重试。');
      }
    })();
    running = operation;
    try { await operation; }
    finally {
      if (running === operation) running = undefined;
      if (!stopped && !managed) timer = schedule(() => { void run(); }, failures ? Math.min(20000, 5000 * 2 ** Math.min(failures - 1, 2)) : 30000);
    }
  }
  return {
    run,
    wake() { if (stopped) return; if (managed) { onWake(); return; } cancel(timer); timer = schedule(() => { void run(); }, 250); },
    interrupt() { generation++; request?.abort(); },
    stop() { stopped = true; generation++; cancel(timer); request?.abort(); },
  };
}

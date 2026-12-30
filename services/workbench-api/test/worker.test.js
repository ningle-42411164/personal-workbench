import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { createTodo, createNote, convertNote } from '../../../src/data/workbenchData.js';
import { createOAuthClient } from '../../../src/cloud/oauthClient.js';

const base = 'https://workbench.test';
const botBase = 'https://api.ningle.app';
const botToken = 'test-only-workbench-bot-secret';
const webOrigin = 'https://workbench.ningle.app';
const pagesOrigin = 'https://ningle-gugugu.github.io';
const previewOrigin = 'https://preview.example.test';
const cookies = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');

test('本地 workerd：OAuth授权码+PKCE、未认证拦截及真实D1读写完整闭环', async t => {
  const { outputFiles } = await build({
    // fileURLToPath 同时处理 Windows 盘符和空格，避免 pathname 生成 /C:/... 无效路径。
    entryPoints: [fileURLToPath(new URL('../src/index.js', import.meta.url))], bundle: true, write: false,
    format: 'esm', platform: 'neutral', conditions: ['workerd', 'worker', 'browser'],
    mainFields: ['browser', 'module', 'main'], external: ['cloudflare:*', 'node:*'], target: 'es2022',
  });
  const exchanges = [];
  // 本地处理全部出站请求，记录 GitHub 表单供断言，不访问真实网络。
  const outboundService = async request => {
    if (request.url === 'https://github.com/login/oauth/access_token' && request.method === 'POST') {
      exchanges.push(Object.fromEntries(new URLSearchParams(await request.text())));
      return Response.json({ access_token: 'fake-github-token' });
    }
    if (request.url === 'https://api.github.com/user' && request.headers.get('Authorization') === 'Bearer fake-github-token') {
      return Response.json({ id: 275953771 });
    }
    return new Response('Unexpected outbound request', { status: 502 });
  };
  const runtimeOptions = {
    modules: true, script: outputFiles[0].text, compatibilityDate: '2026-04-30',
    compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
    d1Databases: ['DB'], kvNamespaces: ['OAUTH_KV'], outboundService,
    bindings: { PUBLIC_BASE_URL: base, FRONTEND_ORIGIN: pagesOrigin, FRONTEND_ORIGINS: ` https://other.example.test, ${previewOrigin} `,
      OWNER_GITHUB_ID: '275953771', GITHUB_CLIENT_ID: 'fake-client', GITHUB_CLIENT_SECRET: 'fake-secret' },
  };
  const mf = new Miniflare({ ...runtimeOptions, bindings: { ...runtimeOptions.bindings, BOT_API_TOKEN: botToken,
    WEB_GITHUB_CLIENT_ID: 'fake-web-client', WEB_GITHUB_CLIENT_SECRET: 'fake-web-secret' } });
  t.after(() => mf.dispose());
  const call = (path, init = {}) => mf.dispatchFetch(`${base}${path}`, { redirect: 'manual', ...init });
  const botCall = (path, init = {}) => mf.dispatchFetch(`${botBase}${path}`, { redirect: 'manual', ...init });
  const db = await mf.getD1Database('DB');
  for (const name of readdirSync(new URL('../migrations/', import.meta.url)).filter(name => name.endsWith('.sql')).sort()) {
    const sql = readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8');
    await db.batch(sql.split(';').filter(statement => statement.trim()).map(statement => db.prepare(statement)));
  }

  const unauthenticated = await call('/mcp', { method: 'POST', body: '{}' });
  assert.equal(unauthenticated.status, 401);
  assert.match(unauthenticated.headers.get('www-authenticate'), /oauth-protected-resource/);
  assert.equal((await call('/api/items')).status, 401);
  const botAuth = { Authorization: `Bearer ${botToken}`, 'Content-Type': 'application/json' };
  const botDisabled = new Miniflare(runtimeOptions);
  t.after(() => botDisabled.dispose());
  assert.equal((await botDisabled.dispatchFetch(`${botBase}/api/items`, { headers: botAuth })).status, 401);
  assert.equal((await botDisabled.dispatchFetch(`${base}/api/items`, { headers: botAuth })).status, 401);
  assert.equal((await botCall('/api/items')).status, 401);
  assert.equal((await botCall('/api/items', { headers: { Authorization: `Bearer ${botToken}x` } })).status, 401);
  assert.equal((await botCall('/api/items', { headers: { ...botAuth, Origin: base } })).status, 403);
  assert.equal((await botCall('/mcp', { headers: botAuth })).status, 403);
  assert.equal((await botCall('/oauth/token', { method: 'POST', headers: botAuth })).status, 403);
  assert.equal((await call('/mcp', { method: 'POST', headers: botAuth, body: '{}' })).status, 401);
  assert.equal((await call('/api/items', { headers: { Origin: 'https://evil.test' } })).status, 403);
  const preflight = await call('/api/items', { method: 'OPTIONS', headers: { Origin: 'https://ningle-gugugu.github.io' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://ningle-gugugu.github.io');
  const metadata = await (await call('/.well-known/oauth-protected-resource')).json();
  assert.equal(metadata.resource, base);

  const registeredResponse = await call('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    client_name: '<script>not-trusted</script>', redirect_uris: ['https://chatgpt.com/connector/oauth/test-only'],
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none',
  }) });
  assert.equal(registeredResponse.status, 201, await registeredResponse.clone().text());
  const registered = await registeredResponse.json();
  const verifier = 'a'.repeat(64);
  const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url');
  const authQuery = new URLSearchParams({ client_id: registered.client_id, response_type: 'code',
    redirect_uri: 'https://chatgpt.com/connector/oauth/test-only', scope: 'workbench:read workbench:write offline_access',
    resource: base, state: 'client-owned-state', code_challenge: challenge, code_challenge_method: 'S256' });
  for (const [change, category] of [[{ client_id: 'nonexistent-test-client' }, 'client_unknown'], [{ redirect_uri: 'https://wrong.test/' }, 'redirect_mismatch']]) {
    const invalidQuery = new URLSearchParams(authQuery);
    for (const [key, value] of Object.entries(change)) invalidQuery.set(key, value);
    const rejected = await call(`/authorize?${invalidQuery}`);
    const failure = await rejected.json();
    assert.equal(rejected.status, 400);
    assert.deepEqual({ stage: failure.diagnostic.stage, category: failure.diagnostic.category }, { stage: 'authorize_parse', category });
    assert.match(failure.diagnostic.correlationId, /^[0-9a-f-]{36}$/);
    assert.doesNotMatch(JSON.stringify(failure), /client-owned-state|fake-secret|code_challenge|redirect_uri/);
  }
  const consent = await call(`/authorize?${authQuery}`);
  assert.equal(consent.status, 200, await consent.clone().text());
  assert.equal(consent.headers.get('referrer-policy'), 'same-origin');
  assert.match(consent.headers.get('content-security-policy'), /form-action 'self' https:\/\/github\.com https:\/\/chatgpt\.com;/);
  assert.match(consent.headers.get('content-security-policy'), /default-src 'none'/);
  const html = await consent.text();
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  const handle = /name="handle" value="([^"]+)"/.exec(html)[1];
  const missingBinding = await call('/authorize/decision', { method: 'POST', headers: {
    Origin: base, 'Content-Type': 'application/x-www-form-urlencoded',
  }, body: new URLSearchParams({ handle, decision: 'allow' }).toString() });
  assert.equal((await missingBinding.json()).diagnostic.category, 'browser_binding_missing');
  const browserMissingBinding = await call('/authorize/decision', { method: 'POST', headers: {
    Origin: base, Accept: 'text/html', 'Content-Type': 'application/x-www-form-urlencoded',
  }, body: new URLSearchParams({ handle, decision: 'allow' }).toString() });
  assert.equal(browserMissingBinding.status, 400);
  const help = await browserMissingBinding.text();
  assert.match(help, /请在 Edge 普通浏览器完成连接/);
  assert.match(help, /https:\/\/ningle-gugugu.github.io\/personal-workbench\//);
  assert.doesNotMatch(help, new RegExp(handle));
  assert.doesNotMatch(help, /client-owned-state|fake-secret|code_challenge=/);
  // 修复浏览器表单策略不等于放宽来源白名单：opaque origin 依然必须被拒绝。
  const opaqueOrigin = await call('/authorize/decision', { method: 'POST', headers: {
    Origin: 'null', Cookie: cookies(consent), 'Content-Type': 'application/x-www-form-urlencoded',
  }, body: new URLSearchParams({ handle, decision: 'allow' }).toString() });
  assert.equal(opaqueOrigin.status, 403);
  const approval = await call('/authorize/decision', { method: 'POST', headers: {
    Origin: base, Cookie: cookies(consent), 'Content-Type': 'application/x-www-form-urlencoded',
  }, body: new URLSearchParams({ handle, decision: 'allow' }).toString() });
  assert.equal(approval.status, 302, await approval.clone().text());
  const githubUrl = new URL(approval.headers.get('location'));
  assert.equal(githubUrl.origin, 'https://github.com');
  assert.equal(githubUrl.searchParams.get('client_id'), 'fake-client');
  assert.equal(githubUrl.searchParams.get('redirect_uri'), `${base}/auth/github/callback`);
  assert.equal(githubUrl.searchParams.get('scope'), 'read:user');
  const callbackPath = `/auth/github/callback?${new URLSearchParams({ state: githubUrl.searchParams.get('state'), code: 'fake-github-code' })}`;
  const missingUpstreamBinding = await call(callbackPath);
  const upstreamFailure = await missingUpstreamBinding.json();
  assert.equal(upstreamFailure.diagnostic.stage, 'github_return');
  assert.equal(upstreamFailure.diagnostic.category, 'browser_binding_missing');
  const callback = await call(callbackPath, { headers: { Cookie: cookies(approval) } });
  assert.equal(callback.status, 302, await callback.clone().text());
  const location = new URL(callback.headers.get('location'));
  assert.equal(location.origin, 'https://chatgpt.com');
  assert.equal(location.searchParams.get('state'), 'client-owned-state');
  const tokenResponse = await call('/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: location.searchParams.get('code'),
      client_id: registered.client_id, redirect_uri: 'https://chatgpt.com/connector/oauth/test-only', code_verifier: verifier,
      resource: base }).toString() });
  assert.equal(tokenResponse.status, 200, await tokenResponse.clone().text());
  const tokens = await tokenResponse.json();
  assert.ok(tokens.access_token);
  const auth = { Authorization: `Bearer ${tokens.access_token}`, 'Content-Type': 'application/json' };
  const payload = { requestId: 'runtime-create-1', type: 'project', title: '虚构运行测试' };
  const createdResponse = await call('/api/items', { method: 'POST', headers: auth, body: JSON.stringify(payload) });
  assert.equal(createdResponse.status, 201, await createdResponse.clone().text());
  const created = await createdResponse.json();
  const replay = await (await call('/api/items', { method: 'POST', headers: auth, body: JSON.stringify(payload) })).json();
  assert.equal(replay.item.id, created.item.id);
  const list = await (await call('/api/items', { headers: auth })).json();
  assert.equal(list.items.length, 1);
  assert.equal((await botCall('/api/items', { headers: auth })).status, 401);
  const botList = await botCall('/api/items', { headers: botAuth });
  assert.equal(botList.status, 200);
  assert.equal(botList.headers.get('access-control-allow-origin'), null);
  assert.deepEqual(await botList.json(), list);
  const mcpHeaders = { ...auth, Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' };
  const mcpRead = await call('/mcp', { method: 'POST', headers: mcpHeaders, body: JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_items', arguments: {} },
  }) });
  assert.equal(mcpRead.status, 200, await mcpRead.clone().text());
  assert.equal((await mcpRead.json()).result.structuredContent.items[0].item.id, created.item.id);
  const botCreated = await botCall('/api/items', { method: 'POST', headers: botAuth, body: JSON.stringify({
    requestId: 'bot-runtime-create', type: 'todo', title: '机器人运行夹具', urgent: true,
  }) });
  assert.equal(botCreated.status, 201);
  const botRecord = await botCreated.json();
  assert.equal((await call(`/api/items/${botRecord.item.id}`, { headers: auth })).status, 200);
  const botDeleted = await botCall(`/api/items/${botRecord.item.id}`, { method: 'DELETE', headers: botAuth,
    body: JSON.stringify({ requestId: 'bot-runtime-delete', expectedVersion: botRecord.version }) });
  assert.equal(botDeleted.status, 200);
  const patch = await call(`/api/projects/${created.item.id}`, { method: 'PATCH', headers: auth, body: JSON.stringify({
    requestId: 'runtime-patch-1', expectedVersion: 1, fields: { currentSituation: '真实D1事务已验证' },
  }) });
  assert.equal(patch.status, 200, await patch.clone().text());
  assert.equal((await patch.json()).version, 2);
  const stale = await call(`/api/projects/${created.item.id}`, { method: 'PATCH', headers: auth, body: JSON.stringify({
    requestId: 'runtime-stale-1', expectedVersion: 1, fields: { currentSituation: '过期更新' },
  }) });
  assert.equal(stale.status, 409);
  const competing = await Promise.all(['A', 'B'].map(suffix => call(`/api/projects/${created.item.id}`, {
    method: 'PATCH', headers: auth, body: JSON.stringify({ requestId: `runtime-race-${suffix}`, expectedVersion: 2,
      fields: { currentSituation: suffix } }),
  })));
  assert.deepEqual(competing.map(response => response.status).sort(), [200, 409]);
  // 新同步接口在真实 workerd/D1 中验证；不只测试纯 JS 路由。
  const offlineTodo = createTodo('虚构自动同步运行测试', true, '2026-10-25T08:00:00.000Z');
  const syncPath = `/api/sync/items/${offlineTodo.id}`;
  const syncPreflight = await call(syncPath, { method: 'OPTIONS', headers: { Origin: 'https://ningle-gugugu.github.io', 'Access-Control-Request-Method': 'PUT' } });
  assert.equal(syncPreflight.status, 204); assert.match(syncPreflight.headers.get('Access-Control-Allow-Methods'), /PUT/);
  const snapshotBody = JSON.stringify({ requestId: 'runtime-offline-snapshot', expectedVersion: 0, item: offlineTodo });
  const snapshotResponse = await call(syncPath, { method: 'PUT', headers: auth, body: snapshotBody });
  assert.equal(snapshotResponse.status, 200, await snapshotResponse.clone().text());
  const synced = await snapshotResponse.json(); assert.deepEqual(synced.item, offlineTodo);
  assert.deepEqual(await (await call(syncPath, { method: 'PUT', headers: auth, body: snapshotBody })).json(), synced);
  const doneResponse = await call(`/api/items/${offlineTodo.id}/completion`, { method: 'POST', headers: auth, body: JSON.stringify({ requestId: 'runtime-explicit-complete', expectedVersion: 1, done: true }) });
  assert.equal(doneResponse.status, 200); assert.equal((await doneResponse.json()).item.done, true);
  const removal = await call(`/api/items/${offlineTodo.id}`, { method: 'DELETE', headers: auth, body: JSON.stringify({ requestId: 'runtime-sync-delete', expectedVersion: 2 }) });
  assert.equal(removal.status, 200);
  assert.deepEqual(await (await call(syncPath, { headers: auth })).json(), { id: offlineTodo.id, version: 3, deleted: true });
  const changes = await (await call('/api/changes?since=0', { headers: auth })).json();
  assert.equal(changes.changes.at(-1).deleted, true);
  const runtimeNote = createNote('关联事务运行夹具');
  const linked = convertNote([runtimeNote], runtimeNote.id, 'todo');
  const batchBody = JSON.stringify({ requestId: 'runtime-linked-batch', entries: linked.map(item => ({ id: item.id, expectedVersion: 0, item })) });
  const batchResponse = await call('/api/sync/batch', { method: 'POST', headers: auth, body: batchBody });
  assert.equal(batchResponse.status, 200, await batchResponse.clone().text());
  const batchResult = await batchResponse.json(); assert.equal(batchResult.records.length, 2);
  assert.deepEqual(await (await call('/api/sync/batch', { method: 'POST', headers: auth, body: batchBody })).json(), batchResult);
  const completionTool = await call('/mcp', { method: 'POST', headers: mcpHeaders, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'set_item_completion', arguments: { id: linked[1].id, expectedVersion: 1, requestId: 'runtime-mcp-complete', done: true } } }) });
  assert.equal(completionTool.status, 200);
  assert.equal((await completionTool.json()).result.structuredContent.item.done, true);
  const reusedCallback = await call(callbackPath, { headers: { Cookie: cookies(approval) } });
  assert.equal(reusedCallback.status, 400);
  assert.equal((await reusedCallback.json()).diagnostic.category, 'transaction_expired_or_used');

  await t.test('自定义域名：网页 PKCE 登录、续期、同步和退出与原 MCP、Bot 隔离', async () => {
    for (const origin of [webOrigin, pagesOrigin, previewOrigin, 'https://other.example.test']) {
      const preflight = await botCall('/api/sync/batch', { method: 'OPTIONS', headers: { Origin: origin } });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin);
      assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /Authorization/);
    }
    for (const origin of ['https://evil.test', 'null', 'https://chatgpt.com', 'https://ningle-42411164.github.io']) {
      const rejected = await botCall('/api/items', { headers: { Origin: origin } });
      assert.equal(rejected.status, 403);
      assert.equal(rejected.headers.get('Access-Control-Allow-Origin'), null);
    }
    assert.equal((await botCall('/api/items', { headers: { ...botAuth, Origin: webOrigin } })).status, 403);

    const scope = 'workbench:read workbench:write offline_access';
    const webConfig = { issuer: botBase, redirectUri: `${webOrigin}/`, scope };
    const unconfiguredClient = createOAuthClient(webConfig, (url, init) => botDisabled.dispatchFetch(url, init));
    const unconfiguredId = await unconfiguredClient.register();
    const unconfiguredUrl = await unconfiguredClient.authorize(unconfiguredId, 'unconfigured-state', verifier);
    const unconfigured = await botDisabled.dispatchFetch(unconfiguredUrl);
    assert.equal(unconfigured.status, 503);
    assert.equal((await unconfigured.json()).code, 'WEB_LOGIN_NOT_CONFIGURED');
    assert.equal((await botDisabled.dispatchFetch(`${base}/.well-known/oauth-authorization-server`)).status, 200);

    const webFetcher = (url, init) => {
      const headers = new Headers(init.headers);
      headers.set('Origin', webOrigin);
      return mf.dispatchFetch(url, { ...init, headers });
    };
    const webClient = createOAuthClient(webConfig, webFetcher);
    const webClientId = await webClient.register();
    const webAuthorizeUrl = await webClient.authorize(webClientId, 'web-state', verifier);
    const webConsent = await mf.dispatchFetch(webAuthorizeUrl);
    assert.equal(webConsent.status, 200, await webConsent.clone().text());
    const webHandle = /name="handle" value="([^"]+)"/.exec(await webConsent.text())[1];
    const webApproval = await botCall('/authorize/decision', { method: 'POST', headers: {
      Origin: botBase, Cookie: cookies(webConsent), 'Content-Type': 'application/x-www-form-urlencoded',
    }, body: new URLSearchParams({ handle: webHandle, decision: 'allow' }).toString() });
    assert.equal(webApproval.status, 302, await webApproval.clone().text());
    const github = new URL(webApproval.headers.get('Location'));
    assert.equal(github.searchParams.get('client_id'), 'fake-web-client');
    assert.equal(github.searchParams.get('redirect_uri'), `${botBase}/auth/github/callback`);
    const returned = await botCall(`/auth/github/callback?${new URLSearchParams({
      state: github.searchParams.get('state'), code: 'fake-web-github-code',
    })}`, { headers: { Cookie: cookies(webApproval) } });
    assert.equal(returned.status, 302, await returned.clone().text());
    const webLocation = new URL(returned.headers.get('Location'));
    assert.equal(webLocation.origin, webOrigin);
    assert.equal(webLocation.searchParams.get('iss'), botBase);
    const issued = await webClient.exchange(webClientId, webLocation.href, 'web-state', verifier);
    const refreshed = await webClient.refresh(webClientId, issued.refresh_token);
    const webHeaders = { Authorization: `Bearer ${refreshed.access_token}`, Origin: webOrigin, 'Content-Type': 'application/json' };

    const newItem = createTodo('自定义域名同步夹具', false);
    const write = await botCall(`/api/sync/items/${newItem.id}`, { method: 'PUT', headers: webHeaders,
      body: JSON.stringify({ requestId: 'web-runtime-sync', expectedVersion: 0, item: newItem }) });
    assert.equal(write.status, 200, await write.clone().text());
    assert.equal(write.headers.get('Access-Control-Allow-Origin'), webOrigin);
    const changes = await botCall('/api/changes?since=0', { headers: webHeaders });
    assert.equal(changes.status, 200);
    assert.equal((await changes.json()).changes.at(-1).record.item.id, newItem.id);
    assert.equal((await botCall(`/api/items/${newItem.id}`, { headers: botAuth })).status, 200);
    assert.equal((await call(`/api/items/${newItem.id}`, { headers: auth })).status, 200);
    assert.equal((await call('/api/items', { headers: webHeaders })).status, 401);
    assert.equal((await botCall('/mcp', { headers: webHeaders })).status, 403);
    await webClient.revoke(webClientId, refreshed.refresh_token);
    await assert.rejects(webClient.refresh(webClientId, refreshed.refresh_token), { error: 'invalid_grant' });

    const oldRenewal = await call('/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: registered.client_id,
        refresh_token: tokens.refresh_token, resource: base }).toString() });
    assert.equal(oldRenewal.status, 200, await oldRenewal.clone().text());
    const renewed = await oldRenewal.json();
    const oldPing = await call('/mcp', { method: 'POST', headers: { ...mcpHeaders, Authorization: `Bearer ${renewed.access_token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'ping', arguments: {} } }) });
    assert.equal(oldPing.status, 200);
    assert.match((await oldPing.json()).result.content[0].text, /ping OK/);

    const pagesClient = createOAuthClient({ ...webConfig, redirectUri: `${pagesOrigin}/personal-workbench/` }, (url, init) => {
      const headers = new Headers(init.headers);
      headers.set('Origin', pagesOrigin);
      return mf.dispatchFetch(url, { ...init, headers });
    });
    const pagesClientId = await pagesClient.register();
    const pagesAuthorize = await pagesClient.authorize(pagesClientId, 'pages-state', verifier);
    assert.equal((await mf.dispatchFetch(pagesAuthorize)).status, 200);
  });
  assert.deepEqual(exchanges, [
    { client_id: 'fake-client', client_secret: 'fake-secret', code: 'fake-github-code', redirect_uri: `${base}/auth/github/callback` },
    { client_id: 'fake-web-client', client_secret: 'fake-web-secret', code: 'fake-web-github-code', redirect_uri: `${botBase}/auth/github/callback` },
  ]);
});

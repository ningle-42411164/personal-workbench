import OAuthProvider from '@cloudflare/workers-oauth-provider';
import { createHash, timingSafeEqual } from 'node:crypto';
import { D1Store } from './store.js';
import { WorkbenchService, READ_SCOPE, WRITE_SCOPE } from './service.js';
import { handleApi, json } from './http.js';
import { handleAuthorization } from './authorization.js';
import { ApiError, publicError } from './errors.js';
import { diagnoseTokenResponse, browserBindingHelp } from './authorizationDiagnostics.js';

const WEB_API_ORIGIN = 'https://api.ningle.app';
const WEB_FRONTEND_ORIGIN = 'https://workbench.ningle.app';
const PAGES_ORIGIN = 'https://ningle-42411164.github.io';
const WEB_OAUTH_PATHS = new Set([
  '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource',
  '/authorize', '/authorize/decision', '/auth/github/callback', '/oauth/register', '/oauth/token',
]);

function webOAuthKv(kv) {
  // 复用物理 KV，隔离网页的客户端、授权事务和令牌，保留 MCP 现有的键和授权。
  const prefix = 'workbench-web:';
  return {
    get: (key, options) => kv.get(prefix + key, options),
    put: (key, value, options) => kv.put(prefix + key, value, options),
    delete: key => kv.delete(prefix + key),
    async list(options) {
      const page = await kv.list({ ...options, prefix: prefix + (options?.prefix ?? '') });
      return { ...page, keys: page.keys.map(key => ({ ...key, name: key.name.slice(prefix.length) })) };
    },
  };
}

function matchesBotToken(request, secret) {
  if (typeof secret !== 'string' || !secret) return false;
  const token = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (!token) return false;
  const digest = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(token), digest(secret));
}

export function validateConfig(env) {
  let base;
  try { base = new URL(env.PUBLIC_BASE_URL); } catch { return false; }
  return base.protocol === 'https:' && base.origin === env.PUBLIC_BASE_URL &&
    !base.hostname.endsWith('.invalid') && /^\d+$/.test(env.OWNER_GITHUB_ID ?? '') &&
    Boolean(env.DB && env.OAUTH_KV && env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
}

async function boundedRequest(request) {
  if (!request.body) return request;
  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > 65536) { await reader.cancel(); throw new ApiError(413, 'TOO_LARGE', '请求内容过大。'); }
    chunks.push(value);
  }
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
  return new Request(request, { body });
}

function withHeaders(response, origin, allowCors) {
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  // 授权表单需保留同源 Origin；尊重它的 same-origin 策略，其余响应仍不发送 referrer。
  if (!headers.has('Referrer-Policy')) headers.set('Referrer-Policy', 'no-referrer');
  if (allowCors && origin) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.append('Vary', 'Origin');
    headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, MCP-Protocol-Version, MCP-Session-Id');
    headers.set('Access-Control-Expose-Headers', 'WWW-Authenticate, MCP-Session-Id');
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/health' && request.method === 'GET') {
      const ready = validateConfig(env);
      return json({ service: 'personal-workbench', ready }, ready ? 200 : 503);
    }
    if (!validateConfig(env)) return json({ code: 'NOT_CONFIGURED', message: '服务尚未完成部署配置。' }, 503);
    const origin = request.headers.get('origin');
    const onWebOrigin = url.origin === WEB_API_ORIGIN && url.origin !== env.PUBLIC_BASE_URL;
    const isRest = url.pathname.startsWith('/api/');
    const frontendOrigins = new Set([
      WEB_FRONTEND_ORIGIN, PAGES_ORIGIN, env.FRONTEND_ORIGIN,
      ...(env.FRONTEND_ORIGINS ?? '').split(',').map(value => value.trim()),
    ].filter(Boolean));
    const allowed = new Set([url.origin, ...frontendOrigins]);
    if (!onWebOrigin) allowed.add('https://chatgpt.com');
    if ((onWebOrigin ? !isRest && !WEB_OAUTH_PATHS.has(url.pathname) : url.origin !== env.PUBLIC_BASE_URL) ||
        (origin !== null && !allowed.has(origin))) {
      return json({ code: 'ORIGIN_REJECTED', message: '请求来源不受支持。' }, 403);
    }
    if (request.method === 'OPTIONS') return withHeaders(new Response(null, { status: 204 }), origin, true);
    const issuer = onWebOrigin ? WEB_API_ORIGIN : env.PUBLIC_BASE_URL;
    try {
      const botAuthenticated = matchesBotToken(request, env.BOT_API_TOKEN);
      if (onWebOrigin && botAuthenticated && (!isRest || origin !== null)) {
        return json({ code: 'ORIGIN_REJECTED', message: '请求来源不受支持。' }, 403);
      }
      if (isRest && botAuthenticated) {
        const id = String(env.OWNER_GITHUB_ID);
        const service = new WorkbenchService(new D1Store(env.DB, id), { id, scopes: [READ_SCOPE, WRITE_SCOPE] });
        return withHeaders(await handleApi(await boundedRequest(request), service, issuer), origin, !onWebOrigin);
      }
      const provider = new OAuthProvider({
        apiRoute: onWebOrigin ? ['/api/'] : ['/mcp', '/api/'],
        apiHandler: {
          async fetch(protectedRequest, protectedEnv, protectedCtx) {
            const id = protectedCtx.props?.userId;
            if (id !== String(protectedEnv.OWNER_GITHUB_ID)) return json({ code: 'OWNER_ONLY', message: '此工作台仅允许所有者使用。' }, 403);
            const principal = { id, scopes: protectedCtx.auth?.scope ?? [] };
            const service = new WorkbenchService(new D1Store(protectedEnv.DB, id), principal);
            return handleApi(protectedRequest, service, issuer);
          },
        },
        defaultHandler: { fetch: (authRequest, authEnv) => handleAuthorization(authRequest, authEnv, {
          issuer, redirectOrigins: onWebOrigin ? frontendOrigins : undefined,
        }) },
        authorizeEndpoint: '/authorize', tokenEndpoint: '/oauth/token', clientRegistrationEndpoint: '/oauth/register',
        scopesSupported: [READ_SCOPE, WRITE_SCOPE, 'offline_access'], requiredScopes: [READ_SCOPE],
        accessTokenTTL: 3600, refreshTokenTTL: 2592000,
        // MCP 和网页 API 属于同一受保护服务，audience 覆盖整个服务而非仅 /mcp。
        resourceMetadata: { resource: issuer, authorization_servers: [issuer] },
        clientIdMetadataDocumentEnabled: !onWebOrigin,
      });
      const bounded = await boundedRequest(request);
      let stage;
      if (url.pathname === '/oauth/token' && request.method === 'POST') {
        const grant = new URLSearchParams(await bounded.clone().text()).get('grant_type');
        stage = grant === 'authorization_code' ? 'code_exchange' : grant === 'refresh_token' ? 'token_refresh' : 'token_request';
      }
      // 库会把 OAuth helpers 缓存在传入的 env，网页请求必须从自己的 provider 初始化。
      const oauthEnv = onWebOrigin ? { ...env, OAUTH_KV: webOAuthKv(env.OAUTH_KV), OAUTH_PROVIDER: undefined } : env;
      let response = await provider.fetch(bounded, oauthEnv, ctx);
      if (stage) response = await diagnoseTokenResponse(response, stage);
      return withHeaders(response, origin, true);
    } catch (error) {
      const failure = publicError(error);
      const frontendUrl = onWebOrigin ? `${WEB_FRONTEND_ORIGIN}/` :
        env.FRONTEND_ORIGIN && new URL('/personal-workbench/', env.FRONTEND_ORIGIN).href;
      const help = browserBindingHelp(request, failure, frontendUrl);
      if (help) return withHeaders(help, origin, true);
      return withHeaders(json({ code: failure.code, message: failure.message, ...(failure.diagnostic ? { diagnostic: failure.diagnostic } : {}) }, failure.status), origin, true);
    }
  },
};

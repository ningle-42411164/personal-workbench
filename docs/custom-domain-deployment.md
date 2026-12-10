# 网页自定义域名上线清单

`workbench.ningle.app` 和 GitHub Pages 备份版都用 `api.ningle.app` 登录、续期和访问 `/api/*`。网页 OAuth 与 ChatGPT MCP 各自使用 GitHub OAuth App，并在现有 KV 中分开保存授权。两边继续访问同一个 D1 和同一个所有者的数据。飞书继续以原来的 `WORKBENCH_API_URL` 和 `WORKBENCH_API_TOKEN` 调用 `/api/*`。

## 上线顺序

1. **GitHub OAuth Apps** → **New OAuth App**。Homepage URL 填 `https://workbench.ningle.app/`，Authorization callback URL 填 `https://api.ningle.app/auth/github/callback`。这一条回调同时服务自定义站点和新版 GitHub Pages。当前 GitHub 支持给 OAuth App 添加多条回调，本方案用独立 App 保留 ChatGPT 的现有授权配置。[GitHub 官方 OAuth App 文档](https://github.com/github/docs/blob/main/content/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app.md)
2. **Cloudflare Workers & Pages** → **personal-workbench-api-test** → **Settings → Variables and Secrets**。把新 App 的两项凭据分别加为 `WEB_GITHUB_CLIENT_ID`、`WEB_GITHUB_CLIENT_SECRET`，类型选 **Secret**。现有 `GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET`、`BOT_API_TOKEN`、`PUBLIC_BASE_URL`、D1、KV 和域名路由沿用原值。需要额外网页来源时，在 Worker 配置中设置 `FRONTEND_ORIGINS` 为逗号分隔的完整 origin，例如 `https://preview.example.com,https://another.example.com`。新站和 GitHub Pages 已在默认允许列表内。[Cloudflare Worker Secrets](https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/docs/workers/configuration/secrets.mdx)
3. 在仓库根目录的 **PowerShell** 执行以下命令，上传 Worker 新版本。随后在该 Worker 的 **Deployments** 记下当前版本 ID，再将刚上传的版本发布到 100%。上传和发布版本分别进行，沿用已绑定的 `api.ningle.app` 和 `workers.dev` 路由。部署后先用已连接的 ChatGPT 发起一次只读查询，并在飞书私聊发送 `/待办`。[Cloudflare Worker 版本部署](https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/docs/workers/versions-and-deployments/deployment-management.mdx)

   ```powershell
   cd services/workbench-api
   npm ci
   npm exec -- wrangler versions upload
   ```

4. **Cloudflare Workers & Pages** → **Pages** → **Connect to Git**，选择包含本次改动的 `personal-workbench` 发布分支。应用下表的构建设置。构建成功后在该 Pages 项目的 **Custom domains** 添加 `workbench.ningle.app`，等待状态为 **Active**。如果控制台提示 `workbench` 有旧 DNS 记录冲突，核对旧目标后，仅将 `workbench` 记录切换到这个 Pages 项目。[Pages Git 集成](https://developers.cloudflare.com/pages/configuration/git-integration/)、[Pages 自定义域名](https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/docs/pages/configuration/custom-domains.mdx)

   | Pages 设置 | 值 |
   |---|---|
   | Framework preset | `None` |
   | Root directory | 仓库根目录，留空 |
   | Build command | `npm run build:pages` |
   | Build output directory | `dist/pages` |
   | Node.js 环境变量 | `NODE_VERSION=24.21.0` |

Pages 构建只需要公开变量。`VITE_WORKBENCH_API_URL` 可覆盖浏览器使用的 API origin，默认是 `https://api.ningle.app`。如需更新 GitHub Pages 备份，用原有含云版发布流程，构建命令为 `npm run build:cloud`，产物 `dist` 挂载在 `/personal-workbench/`。[Pages 构建配置](https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/docs/pages/configuration/build-configuration.mdx)

## 验收与回退

- 在华为手机上关闭用于访问网页的代理，用 Edge 普通窗口打开新地址，通过「云端连接」完成 GitHub 读写授权。确认已有云端事项可见。在手机新建一条明确标为验收用的待办，确认同步成功，再从飞书 `/待办` 或原 ChatGPT 连接读取同一条。刷新网页检查会话恢复，并确认网页资源与同步请求分别走新站和自定义 API。首次 GitHub 登录仍需手机能访问 `github.com`。
- 旧站独有的未同步编辑留在原站的浏览器存储。切换前先在旧站完成同步并导出备份。新域名有独立浏览器存储，首次需重新授权。云端已有事项会从原 D1 拉回。若确有仅存本机的事项需要迁移，先保留旧站备份，再按网页的导入预览处理。导入会替换目标域名本机事项。
- 若 Worker 回归失败，在 **Deployments** 回滚到第 3 步记录的版本。若仅 Pages 发布失败，继续使用原 GitHub Pages 入口，或回滚 Pages 的上一成功部署。回滚 Worker 后，新网页 OAuth 暂时不可用。已有 D1 事项仍留在同一数据库。

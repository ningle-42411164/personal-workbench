# Personal Workbench 协作规则

## 网络与部署分工

- 本机开启全局代理时无法直连阿里云 `47.108.234.248`。开发与 Cloudflare 部署由开启代理的 Codex 负责，阿里云 SSH/SCP 部署交给关闭代理的 DSH 环境执行。
- 阿里云国内网络无法直连 `*.workers.dev`。飞书 Bot 必须使用 `https://api.ningle.app`。

## 三端隔离

- ChatGPT MCP 使用旧 `*.workers.dev/mcp`、原 `PUBLIC_BASE_URL` 和原 GitHub OAuth 凭据 `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`。严禁破坏原域名、OAuth 回调和现有授权。
- 阿里云飞书 Bot 使用 `https://api.ningle.app` 的 `/api/*` 和服务端 `BOT_API_TOKEN`。该令牌仅供 Bot 使用，严禁暴露给网页前端。
- 国内直连网页使用 `https://workbench.ningle.app`，通过 `https://api.ningle.app` 和独立的 `WEB_GITHUB_CLIENT_ID` / `WEB_GITHUB_CLIENT_SECRET` 登录、续期及同步。保留 GitHub Pages 备用入口。
- 三端共用同一个 D1。未经所有者确认，严禁执行破坏性表结构或数据变更。

## 飞书 Bot

- 固定使用 `deepseek-flash`，禁用旧 `deepseek-chat`。
- 严禁提交或打印密钥，严禁自动投递简历或自动回复邮件。

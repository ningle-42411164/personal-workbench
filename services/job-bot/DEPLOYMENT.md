# 飞书 Job Bot 接入工作台

现有阿里云服务目录为 `/opt/job-bot`。这批更新由操作者把本地 `bot.py` 传入云机，并用原来的 systemd 服务启动。

## 配置与路由

在云机原有 `/opt/job-bot/.env` 中追加或更新以下配置。保留现有飞书应用、DeepSeek 和 QQ 邮箱配置。示例文件只供对照。

| 变量 | 配置 |
| --- | --- |
| `WORKBENCH_API_URL` | `https://api.ningle.app` |
| `WORKBENCH_API_TOKEN` | 与 Cloudflare Worker Secret `BOT_API_TOKEN` 相同 |
| `FEISHU_OWNER_OPEN_ID` | 本应用收到的所有者私聊事件中的 `event.sender.sender_id.open_id`。从飞书开放平台的应用事件或应用自己的用户 ID 查询获取 |
| `DEEPSEEK_MODEL` | `deepseek-flash`，自然语言工具调用使用原有 `DEEPSEEK_API_KEY` |
| `NOTIFY_EMAIL` | 留空 |

`WORKBENCH_API_URL` 或 `WORKBENCH_API_TOKEN` 缺失时，`/待办` 使用原有 `todos.json`。已启用云端但请求失败时，飞书会提示错误。配置所有者后，工作台和邮件提醒在该所有者的私聊送达，首次请在飞书私聊发 `/待办` 建立推送会话。

Worker 的 Bot Bearer 访问范围为 `/api/*`，服务归属为原有所有者。自定义域名同时提供独立的网页 OAuth 与服务端 Bearer 接入。ChatGPT 使用原 `workers.dev` 地址上的 GitHub OAuth 和 MCP。网页域名上线时沿用飞书现有配置。

| 操作 | REST 契约 |
| --- | --- |
| 查询 | `GET /api/items?type=todo&includeCompleted=false&limit=100&offset=0`，返回 `{items:[{item,version}],nextOffset}`。也可查询 `importantDate` 和 `project` |
| 新建 | `POST /api/items`，传 `{requestId,type,title}`。重要日另传 `targetDate`，待办可传 `urgent`，两者均可传 `priority` |
| 修改 | `PATCH /api/items/:id`，传 `{requestId,expectedVersion,fields}`。重要日用 `targetDate` 改期 |
| 完成 | `POST /api/items/:id/completion`，传 `{requestId,expectedVersion,done:true}`，飞书入口用于待办 |
| 永久删除 | `DELETE /api/items/:id`，传 `{requestId,expectedVersion}`，飞书先展示记录并要求确认 |

日期使用 `YYYY-MM-DD`。08:30 早报的 48 小时窗口按当地日历日期覆盖明天和后天。21:00 复盘的当日紧急待办包含当天新建或原有提醒日期在当天、仍未完成的紧急待办。完成状态仅适用于待办，重要日可以修改或删除。

## 长期找岗条件

飞书所有者可在私聊中说「长期加上杭州」「移除成都」「岗位关键词加产品经理」「排除销售和地推」「改成 2028 届，至少实习 3 个月，每周至少 4 天」。自然语言由配置好的 DeepSeek 解析。机器人会显示修改前后的条件，回复确认码才保存。

- `/找岗条件` 查看，`/找岗条件 重置` 经确认恢复云机部署默认值。
- `/找岗` 使用已保存的条件，`/找岗 上海 校招 2027 届 算法` 只覆盖本次查询中明确指定的条件。定时早报也使用最新的长期条件。群聊继续使用部署默认条件。
- 已确认的条件保存在原有 `state.json` 的 `job_search` 字段中，兼容未保存过找岗条件的状态文件。每次查询先读取一份条件，多城市和关键词取并集，排除词匹配岗位标题与可取得的招聘原文。
- 早报和手动找岗都单列「明确符合」和「待核实」。明确他届、已截止或命中排除词的岗位会筛掉。每周出勤与连续实习月数分别核对，缺少原文或条件有冲突归入待核实。链接使用 jobradar 返回的原始地址。

## 同步、核验与回滚

1. 将本地 `services/job-bot/bot.py` 上传为云机 `/tmp/job-bot-next.py`。
2. 在阿里云控制台终端或能连接阿里云的终端执行以下 Linux 命令。保留输出中的备份目录名。

   ```bash
   cd /opt/job-bot
   backup=$(mktemp -d /opt/job-bot/backup.XXXXXX)
   cp -p bot.py .env "$backup/"
   printf 'Backup: %s\n' "$backup"
   ./venv/bin/python -m py_compile /tmp/job-bot-next.py
   ```

3. 编辑现有 `.env`，填入上表的配置。执行只读检查成功后替换并重启。

   ```bash
   cd /opt/job-bot
   chmod 600 .env
   JOB_BOT_ENV_FILE=/opt/job-bot/.env ./venv/bin/python /tmp/job-bot-next.py --check-workbench &&
     install -m 644 /tmp/job-bot-next.py /opt/job-bot/bot.py &&
     systemctl restart job-bot &&
     systemctl is-active job-bot
   ```

4. 飞书用所有者私聊发 `/待办`、`/找岗条件`、`/找岗`，确认工作台连通、条件显示和岗位分栏。再尝试修改一项长期条件，核对预览，通过确认码保存后用 `/找岗条件` 复查。收到实际笔面试提醒时，可按通知中的「记到工作台 编号」显式保存。
5. 到 08:30、21:00 查看私聊消息，并核对 `state.json` 下的 `workbench.last_morning` 和 `workbench.last_evening`。运行日志入口是 `journalctl -u job-bot -n 40 --no-pager`。

回滚时从备份目录恢复 `bot.py` 和 `.env`，然后执行 `chmod 600 /opt/job-bot/.env`、`systemctl restart job-bot`。保留当前状态文件可延续邮件 UID 记录。Worker 如需回滚，应先确认目标版本和其 Secret 绑定，再在 Cloudflare 版本历史中操作。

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
| `JOB_PROFILE_FILE` | 可选，默认与现有 `.env` 同目录的 `profile.json`。参考 `profile.example.json`，文件中的脱敏画像会参与 DeepSeek 匹配 |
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
- 推荐以岗位原始发布日期为准。缺发布日期、未来日期、超过时效或明确低于日薪门槛的岗位不进推荐，只有薪资缺失或区间跨线时会注明缺项并归入「高匹配待核实」。已有长期条件照常生效，新增维度默认从脱敏画像或内置值补齐。
- `state.json` 下的 `job_recommendations` 保存所有者最近成功投递的批次、待投清单、90 天剔除时间和曾展示的岗位 ID。超过 90 天会清理剔除时间，同一岗位 ID 仍由展示历史避免重复推荐。

## 同步、核验与回滚

1. 将本地 `services/job-bot/bot.py` 上传为云机 `/tmp/job-bot-next.py`。
2. 在阿里云控制台终端或能连接阿里云的终端执行以下 Linux 命令。保留输出中的备份目录名。

   ```bash
   cd /opt/job-bot
   backup=$(mktemp -d /opt/job-bot/backup.XXXXXX)
   cp -p bot.py .env "$backup/"
   for f in state.json profile.json; do
     if [ -f "$f" ]; then cp -p "$f" "$backup/"; fi
   done
   printf 'Backup: %s\n' "$backup"
   ./venv/bin/python -m py_compile /tmp/job-bot-next.py
   ```

3. 已上线的 `.env` 可直接沿用。需要自定义画像时，再从模板保存可选的 `profile.json`。执行只读检查成功后替换并重启。

   ```bash
   cd /opt/job-bot
   chmod 600 .env
   JOB_BOT_ENV_FILE=/opt/job-bot/.env ./venv/bin/python /tmp/job-bot-next.py --check-workbench &&
     install -m 644 /tmp/job-bot-next.py /opt/job-bot/bot.py &&
     systemctl restart job-bot &&
     systemctl is-active job-bot
   ```

4. 飞书所有者私聊发 `/待办`、`/查邮件`、`/找岗条件`，确认既有功能。用 `/找岗 成都 产品` 检查即时搜索、匹配度和原始链接。再发 `/找岗` 获取新推荐，如有候选，用真实意向反馈并核对 `/待投`；未反馈的批次也会记入展示历史。
5. 到 08:30、21:00 查看私聊消息，并核对 `state.json` 下的 `workbench.last_morning` 和 `workbench.last_evening`。运行日志入口是 `journalctl -u job-bot -n 40 --no-pager`。

回滚时从备份目录恢复 `bot.py`，再执行 `systemctl restart job-bot`。保留当前 `state.json` 可延续邮件 UID 和待投记录。若部署时修改了画像或环境配置，再按需从备份恢复对应文件。

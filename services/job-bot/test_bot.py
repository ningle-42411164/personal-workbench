import json
import tempfile
import unittest
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import requests

from bot import Config, JobBot, MailAlert, Workbench, WorkbenchError, mail_target_date


def record(kind, title, **fields):
    return {
        "item": {"id": str(uuid.uuid4()), "type": kind, "title": title, **fields},
        "version": 1,
    }


def tool(**arguments):
    return [SimpleNamespace(function=SimpleNamespace(name="workbench", arguments=json.dumps(arguments)))]


class WorkbenchTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.cfg = Config.load()
        self.cfg.state_file = Path(scratch.name) / "state.json"
        self.cfg.todos_file = Path(scratch.name) / "todos.json"
        self.cfg.workbench_api_url = "https://api.ningle.app"
        self.cfg.workbench_api_token = "fixture-token"
        self.cfg.feishu_owner_open_id = "fixture-owner"
        self.cfg.deepseek_api_key = ""
        self.bot = JobBot(self.cfg)
        self.addCleanup(self.bot.executor.shutdown)
        self.bot.api = Mock()
        self.bot.api.send_text.return_value = True

    def test_number_uses_displayed_id_and_version_without_refetch(self):
        shown = record("todo", "已展示")
        self.bot.workbench._request = Mock(side_effect=[{"items": [shown]}, {}])
        self.bot._handle_text("dm", "p2p", "/待办", True, "list")
        self.bot._handle_text("dm", "p2p", "/待办 完成 1", True, "done")
        expected = f"/api/items/{shown['item']['id']}/completion"
        method, path, body = self.bot.workbench._request.call_args.args
        self.assertEqual((method, path), ("POST", expected))
        self.assertEqual((body["expectedVersion"], body["done"]), (1, True))
        self.assertEqual(self.bot.workbench._request.call_count, 2)

    def test_cloud_error_does_not_write_local(self):
        self.bot.workbench._request = Mock(side_effect=WorkbenchError("工作台超时"))
        self.bot._handle_text("dm", "p2p", "/待办 添加 云端", True, "create")
        self.assertFalse(self.cfg.todos_file.exists())
        self.assertIn("超时", self.bot.api.send_text.call_args.args[1])

    def test_local_only_when_unconfigured(self):
        self.cfg.workbench_api_token = ""
        client = Workbench(self.cfg)
        self.assertTrue(client.add_todo("本地待办")[0])
        self.assertEqual(client.list_todos()[0][0]["title"], "本地待办")

    def test_group_cannot_list_or_confirm(self):
        self.bot.workbench._request = Mock()
        self.bot._handle_text("group", "group", "/待办", False, "group-list")
        self.bot._handle_text("group", "group", "确认 00000000", False, "group-confirm")
        self.bot.workbench._request.assert_not_called()

    def test_natural_language_create_and_edit_confirm_with_rest_fields(self):
        existing = record("importantDate", "面试", targetDate="2026-12-10")
        self.bot.workbench._request = Mock(return_value=existing)
        self.bot._apply_workbench_tool("dm", tool(action="create", kind="importantDate", title="面试", target_date="2026-12-10"))
        self.bot.workbench._request.assert_not_called()
        key = self.bot._workbench_proposals["dm"][0]
        self.bot._confirm_workbench("dm", key[:8])
        self.bot.workbench._request.assert_called_once_with("POST", "/api/items", {
            "requestId": key, "type": "importantDate", "title": "面试", "targetDate": "2026-12-10",
        })
        self.bot.workbench._request.reset_mock()
        self.bot.workbench._request.side_effect = [{"items": [existing]}, {}]
        self.bot._apply_workbench_tool("dm", tool(action="edit", kind="importantDate", title="面试", target_date="2026-12-11"))
        key = self.bot._workbench_proposals["dm"][0]
        self.bot._confirm_workbench("dm", key[:8])
        self.bot.workbench._request.assert_called_with("PATCH", f"/api/items/{existing['item']['id']}", {
            "requestId": key, "expectedVersion": 1, "fields": {"targetDate": "2026-12-11"},
        })

    def test_permanent_delete_keeps_original_record_when_list_changes(self):
        shown = record("todo", "要删除")
        self.bot.workbench._request = Mock(side_effect=[{"items": [shown]}, {}])
        self.bot._handle_text("dm", "p2p", "/待办", True, "list")
        self.bot._handle_text("dm", "p2p", "/待办 删除 1", True, "remove")
        self.assertEqual(self.bot.workbench._request.call_count, 1)
        self.assertIn("永久删除", self.bot.api.send_text.call_args.args[1])
        key = self.bot._workbench_proposals["dm"][0]
        self.bot._confirm_workbench("dm", key[:8])
        self.bot.workbench._request.assert_called_with("DELETE", f"/api/items/{shown['item']['id']}", {
            "requestId": key, "expectedVersion": 1,
        })

    def test_pagination_and_retry_preserve_request_id(self):
        first, second = record("todo", "第一"), record("todo", "第二")
        http_response = Mock(status_code=200)
        http_response.json.side_effect = [
            {"items": [first], "nextOffset": 100}, {"items": [second], "nextOffset": None}, {},
        ]
        with patch("bot.requests.request", side_effect=[http_response, http_response, requests.Timeout, http_response]) as request:
            self.assertEqual([item["title"] for item in self.bot.workbench.read_items("todo")], ["第一", "第二"])
            self.assertIn("offset=100", request.call_args.args[1])
            self.bot.workbench.create_item("todo", "测试重试", "test-replay-1")
            self.assertEqual(request.call_args_list[-2], request.call_args_list[-1])
            self.assertFalse(request.call_args.kwargs["allow_redirects"])
            self.assertEqual(request.call_args.kwargs["headers"]["Authorization"], "Bearer fixture-token")

    def test_morning_and_evening_windows_include_selected_todos_and_dates(self):
        now = datetime.now(self.bot.tz)
        today = now.date()
        records = {
            "todo": [
                record("todo", "今日紧急", urgent=True, createdAt=now.isoformat()),
                record("todo", "普通高优", priority=True),
                record("todo", "旧紧急", urgent=True, createdAt=(now - timedelta(days=2)).isoformat()),
            ],
            "importantDate": [
                record("importantDate", "过期", targetDate=(today - timedelta(days=1)).isoformat()),
                record("importantDate", "当天", targetDate=today.isoformat()),
                record("importantDate", "后天", targetDate=(today + timedelta(days=2)).isoformat()),
                record("importantDate", "当天后第三天", targetDate=(today + timedelta(days=3)).isoformat()),
            ],
            "project": [record("project", "明天项目", dueDate=(today + timedelta(days=1)).isoformat())],
        }
        self.bot.workbench._request = Mock(side_effect=lambda method, path: {
            "items": records[path.split("type=")[1].split("&")[0]],
        })
        morning = self.bot._workbench_report("morning", today)
        for title in ("今日紧急", "普通高优", "旧紧急", "过期", "当天", "后天", "明天项目"):
            self.assertIn(title, morning)
        self.assertNotIn("当天后第三天", morning)
        evening = self.bot._workbench_report("evening", today)
        self.assertIn("今日紧急", evening)
        self.assertIn("明天项目", evening)
        self.assertNotIn("旧紧急", evening)

    def test_reminder_deduplicates_after_restart_but_retries_failed_delivery(self):
        self.bot.workbench._request = Mock(return_value={"items": []})
        self.bot.api.send_text.side_effect = [False, True]
        self.bot._send_workbench_schedule("dm", "evening")
        self.bot._send_workbench_schedule("dm", "evening")
        self.assertEqual(self.bot.api.send_text.call_count, 2)
        restarted = JobBot(self.cfg)
        self.addCleanup(restarted.executor.shutdown)
        restarted.api = Mock()
        restarted._send_workbench_schedule("dm", "evening")
        restarted.api.send_text.assert_not_called()

    def test_interview_alert_writes_only_after_owner_confirmation(self):
        self.bot.workbench._request = Mock(return_value={})
        mail = MailAlert("通知", "面试日期", "mail-" + "f" * 64, True, "2026-12-10")
        self.bot._send_mail_alert("dm", mail, True)
        self.bot.workbench._request.assert_not_called()
        self.bot._handle_text("group", "group", "记到工作台 ffffffffff", False, "group")
        self.bot.workbench._request.assert_not_called()
        self.bot._handle_text("dm", "p2p", "记到工作台 ffffffffff", True, "dm")
        self.bot._handle_text("dm", "p2p", "记到工作台 ffffffffff", True, "dm-duplicate")
        self.bot.workbench._request.assert_called_once_with("POST", "/api/items", {
            "requestId": mail.request_id, "type": "importantDate", "title": "面试日期", "targetDate": "2026-12-10",
        })
        self.assertEqual(mail_target_date("2026年12月10日 13:00", "请在 2026年12月10日 13:00 参加"), "2026-12-10")
        self.assertIsNone(mail_target_date("2026年12月10日", "邮件未给日期"))


if __name__ == "__main__":
    unittest.main()

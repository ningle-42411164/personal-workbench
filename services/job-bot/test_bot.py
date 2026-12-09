import json
import tempfile
import unittest
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import requests

from bot import Config, JobBot, JobRadarError, JobSearchProfile, MailAlert, Workbench, WorkbenchError, check_internship, mail_target_date


def record(kind, title, **fields):
    return {
        "item": {"id": str(uuid.uuid4()), "type": kind, "title": title, **fields},
        "version": 1,
    }


def tool(**arguments):
    return [SimpleNamespace(function=SimpleNamespace(name="workbench", arguments=json.dumps(arguments)))]


def job(identifier, **fields):
    return {
        "id": identifier, "title": f"产品岗位-{identifier}", "grad_year": 2028, "cities": ["成都"],
        "url": f"https://jobs.example.test/{identifier}", **fields,
    }


def detail(text):
    return {"found": True, "results": [{"requirements": text}]}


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
        self.cfg.job_city = "成都"
        self.cfg.job_type = "intern"
        self.cfg.job_grad_year = "2028"
        self.cfg.job_include_unknown = True
        self.cfg.job_observed_only = True
        self.cfg.timezone = "Asia/Shanghai"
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

    def test_candidate_record_does_not_bind_owner_or_repeat_on_same_chat(self):
        self.cfg.feishu_owner_open_id = ""
        self.bot.executor = Mock()
        self.bot.executor.submit = Mock()
        event = SimpleNamespace(
            header=SimpleNamespace(event_id="one"),
            event=SimpleNamespace(
                sender=SimpleNamespace(sender_type="user", sender_id=SimpleNamespace(open_id="fixture-candidate")),
                message=SimpleNamespace(chat_id="dm", chat_type="p2p", message_id="one", message_type="text", content='{"text":"/待办"}'),
            ),
        )
        self.bot._on_feishu_message(event)
        candidate = self.bot.state.get_workbench_state("owner_candidate")
        self.assertEqual(candidate["open_id"], "fixture-candidate")
        self.assertEqual(self.bot._owner_chat(), "")
        self.assertFalse(self.bot.executor.submit.call_args.args[-2])
        event.header.event_id = "two"
        with patch.object(self.bot.state, "set_workbench_state", wraps=self.bot.state.set_workbench_state) as save:
            self.bot._on_feishu_message(event)
            save.assert_not_called()

    def test_natural_profile_requires_owner_and_confirmation_and_survives_restart(self):
        request = [SimpleNamespace(function=SimpleNamespace(
            name="job_search_profile",
            arguments=json.dumps({"action": "change", "add_cities": ["杭州"], "add_keywords": ["产品"],
                                  "add_exclude_words": ["销售"], "grad_year": 2028, "min_months": 3}),
        ))]
        self.bot.deepseek.enabled = True
        self.bot.deepseek.chat = Mock(return_value=request)
        self.bot._handle_text("group", "group", "长期加上杭州", False, "group")
        self.assertEqual(self.bot.deepseek.chat.call_args.kwargs["tools"], [])
        self.assertFalse(self.bot._workbench_proposals)
        self.bot._handle_text("dm", "p2p", "长期加上杭州", True, "dm")
        self.assertIsNone(self.bot.state.get_job_search())
        self.assertIn("改前", self.bot.api.send_text.call_args.args[1])
        self.assertIn("杭州", self.bot.api.send_text.call_args.args[1])
        key = self.bot._workbench_proposals["dm"][0][:8]
        self.bot._handle_text("group", "group", f"确认 {key}", False, "group-confirm")
        self.assertIsNone(self.bot.state.get_job_search())
        self.bot._handle_text("dm", "p2p", f"确认 {key}", True, "dm-confirm")
        restarted = JobBot(self.cfg)
        self.addCleanup(restarted.executor.shutdown)
        saved = restarted.state.get_job_search()
        self.assertEqual(saved["cities"], ["成都", "杭州"])
        self.assertEqual(saved["keywords"], ["产品"])
        self.assertEqual(saved["exclude_words"], ["销售"])
        self.assertEqual((saved["grad_year"], saved["min_months"]), (2028, 3))

    def test_profile_remove_reset_and_unrelated_state_preserved(self):
        self.bot.state.set_workbench_state("owner_candidate", {"chat_id": "kept"})
        self.bot._propose_job_profile("dm", {"action": "change", "add_cities": ["杭州"], "add_keywords": ["产品", "运营"],
                                             "add_exclude_words": ["销售", "地推"], "min_days_per_week": 4})
        self.bot._confirm_workbench("dm", self.bot._workbench_proposals["dm"][0][:8])
        self.bot._propose_job_profile("dm", {"action": "change", "remove_cities": ["成都"], "remove_keywords": ["运营"],
                                             "remove_exclude_words": ["地推"], "grad_year": None, "min_days_per_week": 0})
        self.bot._confirm_workbench("dm", self.bot._workbench_proposals["dm"][0][:8])
        saved = self.bot.state.get_job_search()
        self.assertEqual(saved["cities"], ["杭州"])
        self.assertEqual(saved["keywords"], ["产品"])
        self.assertEqual(saved["exclude_words"], ["销售"])
        self.assertIsNone(saved["grad_year"])
        self.bot._handle_text("dm", "p2p", "/找岗条件", True, "view")
        self.assertIn("杭州", self.bot.api.send_text.call_args.args[1])
        self.bot._handle_text("dm", "p2p", "/找岗条件 重置", True, "reset")
        self.assertEqual(self.bot.state.get_job_search(), saved)
        self.bot._confirm_workbench("dm", self.bot._workbench_proposals["dm"][0][:8])
        self.assertIsNone(self.bot.state.get_job_search())
        self.assertEqual(self.bot.state.get_workbench_state("owner_candidate"), {"chat_id": "kept"})

    def test_profile_rejects_invalid_change_and_stale_confirmation(self):
        with self.assertRaises(WorkbenchError):
            self.bot._propose_job_profile("dm", {"action": "change", "min_days_per_week": 100})
        self.assertFalse(self.bot._workbench_proposals)
        self.bot._propose_job_profile("dm", {"action": "change", "add_cities": ["杭州"]})
        self.bot._propose_job_profile("dm2", {"action": "change", "add_cities": ["上海"]})
        self.bot._confirm_workbench("dm2", self.bot._workbench_proposals["dm2"][0][:8])
        with self.assertRaisesRegex(WorkbenchError, "已变化"):
            self.bot._confirm_workbench("dm", self.bot._workbench_proposals["dm"][0][:8])
        self.assertEqual(self.bot.state.get_job_search()["cities"], ["成都", "上海"])

    def test_temporary_find_uses_profile_and_never_changes_saved_conditions(self):
        profile = JobSearchProfile(cities=("成都", "杭州"), keywords=("产品",), exclude_words=("销售",),
                                   grad_year=2028, min_months=3)
        self.bot.state.set_job_search(None, profile.stored())
        self.bot.jobradar.search = Mock(return_value={"results": []})
        self.bot.jobradar.show_many = Mock(return_value={})
        self.bot._manual_find("dm", "上海 校招 2027 届 算法", True)
        args = self.bot.jobradar.search.call_args.args[0]
        for option, expected in (("--city", "上海"), ("--type", "campus"), ("--grad-year", "2027"), ("--keyword", "算法")):
            self.assertEqual(args[args.index(option) + 1], expected)
        self.bot._manual_find("dm", "北京 社招 数据", True)
        self.assertNotIn("--grad-year", self.bot.jobradar.search.call_args.args[0])
        self.bot._manual_find("dm", "", True)
        last_queries = [call.args[0] for call in self.bot.jobradar.search.call_args_list[-2:]]
        self.assertEqual({args[args.index("--city") + 1] for args in last_queries}, {"成都", "杭州"})
        self.assertTrue(all("产品" in args and "2028" in args for args in last_queries))
        self.assertEqual(self.bot.state.get_job_search(), profile.stored())
        self.assertEqual(self.bot._temporary_search(profile, "2027年12月").grad_year, 2028)

    def test_manual_and_digest_conservatively_classify_same_jobradar_rows(self):
        profile = JobSearchProfile(cities=("成都",), keywords=("产品",), exclude_words=("地推",),
                                   grad_year=2028, min_months=3, min_days_per_week=4)
        self.bot.state.set_job_search(None, profile.stored())
        entries = [
            job("qualified"),
            job("wrong-year", grad_year=2027, grad_year_match="explicit"),
            job("missing-year", grad_year=None, grad_year_match="known"),
            job("missing-detail"),
            job("months-only"),
            job("days-only"),
            job("wrong-length"),
            job("conflicting"),
            job("excluded"),
            job("no-url", url=""),
            job("closed", closed_at="2026-12-01"),
        ]
        proof = "实习时长至少三个月；每周到岗４－５天"
        self.bot.jobradar.search = Mock(return_value={"results": entries})
        self.bot.jobradar.update = Mock()
        self.bot.jobradar.show_many = Mock(return_value={
            "qualified": detail(proof), "missing-year": detail(proof),
            "months-only": detail("实习至少3个月"), "days-only": detail("每周至少5天，全职实习"),
            "wrong-length": detail("实习最多2个月；每周5天"), "conflicting": detail("仅限2027届；" + proof),
            "excluded": detail("完成线下地推；" + proof),
        })
        digest = self.bot.build_digest()
        self.bot._manual_find("dm", "", True)
        manual = self.bot.api.send_text.call_args.args[1]
        for report in (digest, manual):
            confirmed_section, pending_section = report.split("🟡 待核实")
            self.assertIn("明确符合（1）", confirmed_section)
            self.assertIn("实习时长至少三个月", confirmed_section)
            self.assertIn("每周到岗4-5天", confirmed_section)
            self.assertTrue(pending_section.startswith("（5）"))
            for identifier in ("missing-year", "missing-detail", "months-only", "days-only", "conflicting"):
                self.assertIn(f"https://jobs.example.test/{identifier}", pending_section)
            for identifier in ("wrong-year", "wrong-length", "excluded", "closed", "no-url"):
                self.assertNotIn(f"产品岗位-{identifier}", report)

    def test_duration_ranges_negation_and_preferences_are_not_enough_evidence(self):
        profile = JobSearchProfile(min_months=3, min_days_per_week=4)
        for jd in ("实习至少3个月；每周最多5天", "实习至少3个月；每周3到5天",
                   "实习至少3个月；115天/周", "实习至少3个月；每周4天优先",
                   "全职实习；不要求每周4天", "寒假不安排实习；实习至少3个月",
                   "负责持续3个月的活动，实习每周4天"):
            with self.subTest(jd=jd):
                _, unknown, _ = check_internship(jd, profile)
                self.assertTrue(unknown)
        evidence, unknown, mismatch = check_internship("实习不少于三个月；4天/周", profile)
        self.assertEqual(len(evidence), 2)
        self.assertEqual(unknown, [])
        self.assertFalse(mismatch)
        self.assertTrue(check_internship("实习期为两个月；每周5天", profile)[2])
        winter = JobSearchProfile(winter_break=True)
        self.assertTrue(check_internship("寒假后可到岗实习", winter)[1])

    def test_partial_search_reports_failure_without_inventing_links(self):
        profile = JobSearchProfile(cities=("成都", "杭州"), job_type="campus")
        def search(args):
            if "杭州" in args:
                raise JobRadarError("fixture unavailable")
            return {"results": [job("source")]}
        self.bot.jobradar.search = Mock(side_effect=search)
        self.bot.jobradar.show_many = Mock(return_value={})
        report = self.bot._job_report("fixture", profile, datetime.now(self.bot.tz).date(), 5, 5, (5, 5))
        self.assertIn("1 组查询失败", report)
        self.assertIn("https://jobs.example.test/source", report)


if __name__ == "__main__":
    unittest.main()

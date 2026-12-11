import json
import re
import tempfile
import unittest
import uuid
from datetime import date, datetime, timedelta
from email.message import EmailMessage
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
from zoneinfo import ZoneInfo

import requests

from bot import (
    Config, DeepSeek, JobBot, JobRadarError, JobSearchProfile, MailAlert, MailMonitor,
    StateStore, Workbench, WorkbenchError, atomic_write_json, check_internship, daily_pay_evidence,
    explicit_remote, mail_backfill_day, mail_target_date, qualification_evidence,
)


def record(kind, title, **fields):
    return {
        "item": {"id": str(uuid.uuid4()), "type": kind, "title": title, **fields},
        "version": 1,
    }


def tool(tool_name="workbench", **arguments):
    return [SimpleNamespace(function=SimpleNamespace(name=tool_name, arguments=json.dumps(arguments)))]


def job(identifier, **fields):
    return {
        "id": identifier, "title": f"产品岗位-{identifier}", "grad_year": 2028, "cities": ["成都"],
        "publish_at": datetime.now(ZoneInfo("Asia/Shanghai")).date().isoformat(), "degree_min": "本科",
        "url": f"https://jobs.example.test/{identifier}", **fields,
    }


def detail(text, *, add_requirements=True):
    suffix = "；计算机科学与技术专业；日薪200元/天" if add_requirements else ""
    return {"found": True, "results": [{"requirements": text + suffix}]}


class WorkbenchTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.cfg = Config.load()
        self.cfg.state_file = Path(scratch.name) / "state.json"
        self.cfg.todos_file = Path(scratch.name) / "todos.json"
        self.cfg.job_profile_file = Path(scratch.name) / "profile.json"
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
                                   grad_year=2028, min_months=3, include_remote=False)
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
            confirmed_section, pending_section = report.split("🟡 高匹配待核实")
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

    def _job_feed(self, entries, details):
        self.bot.jobradar.search = Mock(return_value={"results": entries})
        self.bot.jobradar.update = Mock()
        self.bot.jobradar.show_many = Mock(side_effect=lambda ids: {job_id: details[job_id] for job_id in ids if job_id in details})

    def test_freshness_salary_unknown_and_commute_ranking(self):
        today = datetime.now(self.bot.tz).date()
        entries = [
            job("over-30", publish_at=(today - timedelta(days=31)).isoformat(), last_seen=today.isoformat()),
            job("boundary", publish_at=(today - timedelta(days=30)).isoformat()),
            job("unknown-date", publish_at=None, first_seen=today.isoformat()),
            job("future", publish_at=(today + timedelta(days=1)).isoformat()),
            job("low-pay"), job("no-pay"), job("ordinary"), job("wenjiang"),
            job("frontline", title="一线门店销售实习生"), job("only-masters", degree_min="硕士"),
        ]
        jd = "本科在读，计算机专业；实习至少3个月"
        details = {
            row["id"]: detail(jd + ("；工作地点温江" if row["id"] == "wenjiang" else ""), add_requirements=False)
            for row in entries
        }
        for identifier in ("ordinary", "wenjiang", "boundary", "frontline", "only-masters"):
            details[identifier] = detail(jd + ("；工作地点温江" if identifier == "wenjiang" else ""))
        details["low-pay"] = detail(jd + "；实习日薪160–179元/天", add_requirements=False)
        self._job_feed(entries, details)
        self.bot._manual_find("dm", "", True)
        report = self.bot.api.send_text.call_args.args[1]
        clear, pending = report.split("🟡 高匹配待核实")
        self.assertIn("boundary", clear)
        self.assertLess(clear.index("wenjiang"), clear.index("ordinary"))
        self.assertLess(clear.index("ordinary"), clear.index("boundary"))
        self.assertIn("no-pay", pending)
        self.assertIn("日薪未标注", pending)
        for identifier in ("low-pay", "over-30", "future", "unknown-date", "frontline", "only-masters"):
            self.assertNotIn(f"https://jobs.example.test/{identifier}", report)
        attempted = self.bot.jobradar.show_many.call_args.args[0]
        self.assertNotIn("over-30", attempted)
        self.assertNotIn("unknown-date", attempted)

    def test_salary_needs_daily_rmb_internship_evidence(self):
        for text, expected in (
            ("实习日薪 160-179 元/天", "mismatch"), ("180–230元／天", "match"),
            ("160-220元/天", "unknown"), ("日薪至少180元", "match"), ("最高180元/天", "unknown"),
            ("餐补200元/天", "unknown"), ("转正后180元/天", "unknown"), ("硕士 250元/天", "unknown"),
            ("月薪 4000 元；时薪 60 元", "unknown"), ("日薪：-200元/天", "unknown"),
            ("本科 150元/天；硕士 250元/天", "mismatch"),
            ("日薪低于180元", "mismatch"), ("150元/天起", "unknown"),
        ):
            with self.subTest(text=text):
                self.assertEqual(daily_pay_evidence(text, "本科", 180)[0], expected)
        self.assertEqual(daily_pay_evidence("薪资：180-200/天", "本科", 180, "shixiseng-fixture")[0], "match")
        self.assertEqual(daily_pay_evidence("薪资：180-200/天", "本科", 180)[0], "unknown")

    def test_remote_recall_rejects_remote_interviews_and_offsite_restrictions(self):
        remote = job("remote", cities=["北京"])
        for jd in ("远程面试，随后北京线下办公", "Remote (US only)", "支持远程办公；每周3天到岗", "not remote"):
            self.assertFalse(explicit_remote(remote, jd))
        self.assertFalse(explicit_remote(job("monitor", title="远程监控工具开发"), ""))
        self.assertTrue(explicit_remote(remote, "全国可远程工作"))
        self.assertTrue(explicit_remote(remote, "全程居家，无需线下到岗"))
        self._job_feed([remote, job("onsite", cities=["北京"])], {
            "remote": detail("全程居家；可全职实习"), "onsite": detail("远程面试；可全职实习"),
        })
        self.bot._manual_find("dm", "", True)
        self.assertTrue(any("--text" in call.args[0] and "远程" in call.args[0] for call in self.bot.jobradar.search.call_args_list))
        report = self.bot.api.send_text.call_args.args[1]
        self.assertIn("https://jobs.example.test/remote", report)
        self.assertNotIn("https://jobs.example.test/onsite", report)

    def test_ai_only_selects_grounded_reason_and_falls_back(self):
        self._job_feed([job("model"), job("fallback")], {
            "model": detail("实习至少3个月；Python 开发"), "fallback": detail("实习至少3个月；Python 开发"),
        })
        self.bot.deepseek.enabled = True
        self.bot.deepseek.score_jobs = Mock(return_value={
            "1": {"score": 1000, "reason": "凭空薪资 2000元/天"},
            "2": {"score": 91, "reason": 0},
        })
        self.bot._manual_find("dm", "成都 产品", True)
        answer = self.bot.api.send_text.call_args.args[1]
        self.assertIn("97%", answer)
        self.assertNotIn("1000%", answer)
        self.assertNotIn("2000元/天", answer)
        self.assertLess(answer.index("产品岗位-model"), answer.index("产品岗位-fallback"))
        self.bot.deepseek.score_jobs.side_effect = RuntimeError("fixture")
        self.bot._manual_find("dm", "成都 产品", True)
        self.assertIn("产品岗位-fallback", self.bot.api.send_text.call_args.args[1])

    def test_owner_selection_and_swap_only_pull_unshown_jobs(self):
        entries = [job(f"job-{number:02}") for number in range(10)]
        self._job_feed(entries, {row["id"]: detail("实习至少3个月") for row in entries})
        self.bot._manual_find("dm", "", True)
        owner = self.cfg.feishu_owner_open_id
        first = self.bot.state.job_recommendations(owner)
        self.assertEqual(len(first["last_batch"]["jobs"]), 8)
        self.assertEqual(first["last_batch"]["mode"], "recommend")
        self.bot._handle_text("group", "group", "选 1 3", False, "group")
        self.assertFalse(self.bot.state.job_recommendations(owner)["saved"])
        self.bot._handle_text("dm", "p2p", "我保留第 1 号和第 3 号", True, "keep")
        picked = self.bot.state.job_recommendations(owner)
        expected = {first["last_batch"]["jobs"][i]["id"] for i in ("1", "3")}
        self.assertEqual(set(picked["saved"]), expected)
        self.assertEqual(set(picked["dismissed"]), set(first["shown_history"]) - expected)
        self.bot._change_job_batch("dm", "swap")
        second = self.bot.state.job_recommendations(owner)
        self.assertEqual(set(job["id"] for job in second["last_batch"]["jobs"].values()), {"job-08", "job-09"})
        self.bot._change_job_batch("dm", "swap-again")
        self.assertIn("今日无新增匹配岗位", self.bot.api.send_text.call_args.args[1])
        completed = self.bot.state.job_recommendations(owner)
        self.assertEqual(len(completed["dismissed"]), 8)
        self.assertEqual(len(completed["shown_history"]), 10)
        self.bot._manual_find("dm", "成都 产品", True)
        self.assertIn("https://jobs.example.test/job-00", self.bot.api.send_text.call_args.args[1])
        searched = self.bot.state.job_recommendations(owner)
        self.assertEqual(searched.pop("last_batch")["mode"], "search")
        completed.pop("last_batch")
        self.assertEqual(searched, completed)

    def test_due_dismissal_details_expire_without_recommending_same_id(self):
        self._job_feed([job("old-id"), job("new-id")], {name: detail("实习至少3个月") for name in ("old-id", "new-id")})
        owner = self.cfg.feishu_owner_open_id
        state = self.bot.state.job_recommendations(owner)
        state["dismissed"]["old-id"] = 1.0
        state["shown_history"].append("old-id")
        self.bot.state.save_job_recommendations(state)
        self.bot._manual_find("dm", "", True)
        state = self.bot.state.job_recommendations(owner)
        self.assertFalse(state["dismissed"])
        self.assertEqual([item["id"] for item in state["last_batch"]["jobs"].values()], ["new-id"])

    def test_saved_transfer_needs_confirmation_and_keeps_source_link(self):
        self._job_feed([job("saved")], {"saved": detail("实习至少3个月")})
        self.bot._manual_find("dm", "", True)
        self.bot._handle_text("dm", "p2p", "保留 1", True, "keep")
        self.bot._handle_text("dm", "p2p", "/待投", True, "view")
        self.assertIn("https://jobs.example.test/saved", self.bot.api.send_text.call_args.args[1])
        self.bot.workbench._request = Mock(return_value={})
        self.bot._handle_text("dm", "p2p", "/待投 转入 1", True, "prepare")
        self.bot.workbench._request.assert_not_called()
        code = self.bot._workbench_proposals["dm"][0][:8]
        self.bot._handle_text("dm", "p2p", f"确认 {code}", True, "confirm")
        self.bot.workbench._request.assert_called_once()
        self.assertEqual(self.bot.workbench._request.call_args.args[2]["type"], "todo")
        self.bot._handle_text("dm", "p2p", "/待投 移除 1", True, "remove")
        self.assertFalse(self.bot.state.job_recommendations(self.cfg.feishu_owner_open_id)["saved"])

    def test_profile_file_and_confirmed_search_overrides(self):
        self.cfg.job_profile_file.write_text(json.dumps({"min_daily_pay": 220, "preferred_areas": ["温江"],
                                                        "skills": ["数据分析"]}), encoding="utf-8")
        self.assertEqual(self.bot._job_search_profile(None).min_daily_pay, 220)
        self.bot._propose_job_profile("dm", {"action": "change", "min_daily_pay": 190, "max_age_days": 7,
                                             "include_remote": False, "add_preferred_areas": ["青羊"]})
        code = self.bot._workbench_proposals["dm"][0][:8]
        self.bot._confirm_workbench("dm", code)
        saved = self.bot._job_search_profile(self.bot.state.get_job_search())
        self.assertEqual((saved.min_daily_pay, saved.max_age_days, saved.include_remote), (190, 7, False))
        self.assertEqual(saved.preferred_areas, ("温江", "青羊"))
        self.bot._handle_text("dm", "p2p", "/找岗条件 日薪 210", True, "shortcut")
        code = self.bot._workbench_proposals["dm"][0][:8]
        self.bot._confirm_workbench("dm", code)
        self.assertEqual(self.bot.state.get_job_search()["min_daily_pay"], 210)

    def test_failed_recommendation_delivery_cannot_leave_old_number_mapping(self):
        entries = [job("previous")]
        self._job_feed(entries, {"previous": detail("全职实习"), "next": detail("全职实习")})
        self.bot._manual_find("dm", "", True)
        entries.append(job("next"))
        self.bot.api.send_text.return_value = False
        self.bot._manual_find("dm", "", True)
        state = self.bot.state.job_recommendations(self.cfg.feishu_owner_open_id)
        self.assertEqual(state["shown_history"], ["previous"])
        self.assertFalse(state["last_batch"])
        with self.assertRaisesRegex(WorkbenchError, "当前没有"):
            self.bot._review_job_batch("dm", ["1"], "stale")

    def _mock_natural_reply(self, value):
        self.bot.deepseek.enabled = True
        self.bot.deepseek.chat = Mock(return_value=value)

    def _recommendation_state(self, companies=("字节跳动", "联想", "美团", "腾讯")):
        owner = self.cfg.feishu_owner_open_id
        state = self.bot.state.job_recommendations(owner)
        jobs = {
            str(index): {"id": f"job-{index}", "company": company, "title": f"岗位-{index}",
                         "url": f"https://jobs.example.test/{index}"}
            for index, company in enumerate(companies, 1)
        }
        state["last_batch"] = {"chat_id": "dm", "jobs": jobs}
        state["shown_history"] = [job["id"] for job in jobs.values()]
        self.bot.state.save_job_recommendations(state)
        return owner, state

    def test_natural_find_temporarily_overrides_filters_and_keeps_saved_profile(self):
        saved = JobSearchProfile(cities=("成都",), keywords=("产品",), grad_year=2028, min_daily_pay=180).stored()
        self.bot.state.set_job_search(None, saved)
        self._job_feed([], {})
        self._mock_natural_reply(tool("job_action", action="find", cities=["杭州"], keywords=["测试"],
                                      exclude_words=["销售"], grad_year=2027, job_type="intern",
                                      min_daily_pay=220, max_age_days=7, include_remote=False))
        with patch.object(self.bot.executor, "submit", side_effect=lambda fn, *a, **k: fn(*a, **k)) as submit:
            self.bot._handle_text("dm", "p2p", "这次想找杭州近七天的测试实习，2027届，日薪220以上", True, "find")
            self.assertEqual(submit.call_args.args[0], self.bot._manual_find)
        args = self.bot.jobradar.search.call_args.args[0]
        for flag, expected in (("--city", "杭州"), ("--keyword", "测试"), ("--grad-year", "2027")):
            self.assertEqual(args[args.index(flag) + 1], expected)
        messages = [call.args[1] for call in self.bot.api.send_text.call_args_list]
        self.assertEqual(messages[0], "正在处理…")
        self.assertIn("近 7 天｜日薪门槛：220", messages[-1])
        self.assertIn("排除词：销售", messages[-1])
        self.assertEqual(self.bot.state.get_job_search(), saved)
        self.assertFalse(self.bot.state.job_recommendations(self.cfg.feishu_owner_open_id)["last_batch"])

    def test_natural_find_without_filters_pushes_recommendation_batch(self):
        self._job_feed([job("match")], {"match": detail("全职实习")})
        self._mock_natural_reply(tool("job_action", action="find"))
        with patch.object(self.bot.executor, "submit", side_effect=lambda fn, *a, **k: fn(*a, **k)):
            self.bot._handle_text("dm", "p2p", "帮我看看有啥岗位", True, "find")
        state = self.bot.state.job_recommendations(self.cfg.feishu_owner_open_id)
        self.assertEqual(state["last_batch"]["jobs"]["1"]["id"], "match")

    def test_natural_digest_mail_and_status_reuse_existing_handlers(self):
        self._mock_natural_reply(tool("job_action", action="digest"))
        with patch.object(self.bot.executor, "submit") as submit:
            self.bot._handle_text("dm", "p2p", "更新一下今天的求职早报", True, "digest")
            submit.assert_called_once_with(self.bot._manual_digest, "dm", True)
            self.assertEqual(self.bot.api.send_text.call_args.args[1], "正在处理…")
            submit.reset_mock()
            self.bot.deepseek.chat.return_value = tool("assistant_action", action="check_mail")
            self.bot._handle_text("dm", "p2p", "现在到收件箱扫描一遍看看", True, "scan")
            submit.assert_called_once_with(self.bot._manual_mail, "dm", True)
            for phrase, value, expected in (("补查昨天的邮件", "昨天", (datetime.now(self.bot.tz).date() - timedelta(days=1)).isoformat()),
                                            ("补查12月10号的邮件", "12月10号", mail_backfill_day("12月10号", datetime.now(self.bot.tz).date()).isoformat())):
                submit.reset_mock()
                self.bot.deepseek.chat.return_value = tool("assistant_action", action="backfill_mail", date=value)
                self.bot._handle_text("dm", "p2p", phrase, True, "backfill")
                submit.assert_called_once_with(self.bot._manual_mail, "dm", True, f"补查 {expected}")
            submit.reset_mock()
            self.bot.deepseek.chat.return_value = tool("assistant_action", action="status")
            self.bot._handle_text("dm", "p2p", "看看现在机器人运行得怎样", True, "status")
            submit.assert_not_called()
            self.assertIn("job-bot 状态", self.bot.api.send_text.call_args.args[1])
        self.assertEqual(mail_backfill_day("12月10号", date(2027, 1, 1)), date(2026, 12, 10))
        with self.assertRaises(WorkbenchError):
            mail_backfill_day("2月30日", date(2026, 12, 11))

    def test_natural_keep_by_company_and_ordinal_uses_private_context(self):
        owner, state = self._recommendation_state()
        state["last_batch"]["jobs"]["1"]["title"] = "后端实习 https://source.example/path demo@example.test"
        self.bot.state.save_job_recommendations(state)
        self._mock_natural_reply(tool("job_action", action="feedback_keep", names=["字节", "美团"], numbers=[1, 3]))
        self.bot._handle_text("dm", "p2p", "字节和美团那两个我要了", True, "pick")
        state = self.bot.state.job_recommendations(owner)
        self.assertEqual(set(state["saved"]), {"job-1", "job-3"})
        self.assertEqual(set(state["dismissed"]), {"job-2", "job-4"})
        prompt = self.bot.deepseek.chat.call_args.args[0][0]["content"]
        self.assertIn('"number": 1, "company": "字节跳动"', prompt)
        self.assertNotIn("source.example", prompt)
        self.assertNotIn("demo@example.test", prompt)
        self.assertNotIn("job-1", prompt)

    def test_natural_keep_by_numbers_and_swap_fetches_new_batch(self):
        owner, state = self._recommendation_state()
        self._mock_natural_reply(tool("job_action", action="feedback_keep", numbers=[1, 3]))
        self.bot._handle_text("dm", "p2p", "第1个和第3个留着，其余pass", True, "keep")
        self.assertEqual(set(self.bot.state.job_recommendations(owner)["saved"]), {"job-1", "job-3"})
        self.bot.state.save_job_recommendations(state)
        self._job_feed([job("fresh")], {"fresh": detail("全职实习")})
        self.bot.deepseek.chat.return_value = tool("job_action", action="feedback_swap")
        with patch.object(self.bot.executor, "submit", side_effect=lambda fn, *a, **k: fn(*a, **k)) as submit:
            self.bot._handle_text("dm", "p2p", "这批有点不合适，能帮我再找一批吗", True, "swap")
            self.assertEqual(submit.call_args.args[0], self.bot._change_job_batch)
        current = self.bot.state.job_recommendations(owner)
        self.assertEqual(set(current["dismissed"]), {"job-1", "job-2", "job-3", "job-4"})
        self.assertEqual(current["last_batch"]["jobs"]["1"]["id"], "fresh")

    def test_model_can_resolve_unique_company_names_to_numbers(self):
        owner, _ = self._recommendation_state()
        self._mock_natural_reply(tool("job_action", action="feedback_keep", numbers=[1, 3]))
        self.bot._handle_text("dm", "p2p", "字节和美团那两个我要了", True, "companies")
        self.assertEqual(set(self.bot.state.job_recommendations(owner)["saved"]), {"job-1", "job-3"})

    def test_concatenated_feedback_is_deterministic_in_legacy_batches(self):
        companies = tuple(f"公司{number}" for number in range(1, 7))
        for command in ("选235", "235待投", "2 3 5 待投", "选2235"):
            with self.subTest(command=command):
                self.bot.state.save_job_recommendations({})
                owner, _ = self._recommendation_state(companies)
                self._mock_natural_reply(tool("job_action", action="feedback_keep", numbers=[2]))
                self.bot._handle_text("dm", "p2p", command, True, "keep")
                final = self.bot.state.job_recommendations(owner)
                self.assertEqual(set(final["saved"]), {"job-2", "job-3", "job-5"})
                self.assertEqual(set(final["dismissed"]), {"job-1", "job-4", "job-6"})
                self.bot.deepseek.chat.assert_not_called()
        self.bot.state.save_job_recommendations({})
        owner, initial = self._recommendation_state(companies)
        self.bot._handle_text("dm", "p2p", "选230", True, "invalid")
        self.assertEqual(self.bot.state.job_recommendations(owner), initial)

    def test_existing_two_digit_number_takes_priority_in_both_paths(self):
        companies = tuple(f"公司{number}" for number in range(1, 11))
        for command, tool_reply in (("选10", None), ("麻烦把第10号留在待投里", [10])):
            with self.subTest(command=command):
                self.bot.state.save_job_recommendations({})
                owner, _ = self._recommendation_state(companies)
                self._mock_natural_reply(tool("job_action", action="feedback_keep", numbers=tool_reply))
                self.bot._handle_text("dm", "p2p", command, True, "keep")
                self.assertEqual(set(self.bot.state.job_recommendations(owner)["saved"]), {"job-10"})

    def test_saved_name_can_complete_unique_company_alias_but_cannot_guess(self):
        for companies, returned_name, remaining, reply_text in (
            (("字节跳动", "美团"), "字节跳动", {"job-2"}, "已移除"),
            (("字节跳动", "字节跳动"), "字节跳动", {"job-1", "job-2"}, "多个岗位"),
            (("字节跳动", "美团"), "美团", {"job-1", "job-2"}, "请明确"),
        ):
            with self.subTest(companies=companies, returned_name=returned_name):
                self.bot.state.save_job_recommendations({})
                owner, _ = self._recommendation_state(companies)
                self.bot._review_job_batch("dm", ["1", "2"], "seed")
                self._mock_natural_reply(tool("job_action", action="saved_remove", name=returned_name))
                self.bot._handle_text("dm", "p2p", "把字节那个从待投里去掉", True, "erase")
                self.assertEqual(set(self.bot.state.job_recommendations(owner)["saved"]), remaining)
                self.assertIn(reply_text, self.bot.api.send_text.call_args.args[1])

    def test_search_results_accept_direct_and_natural_feedback_without_dismissal(self):
        entries = [job(f"search-{number}") for number in range(1, 8)]
        self._job_feed(entries, {item["id"]: detail("全职实习") for item in entries})
        owner = self.cfg.feishu_owner_open_id
        for command, tool_reply in (("235待投", None), ("选 2 3 5", None),
                                    ("请把235这几个都放进待投，其他先别动", [2, 3, 5])):
            with self.subTest(command=command):
                initial = {
                    "owner": owner, "last_batch": {}, "saved": {}, "dismissed": {"previous": 1.0},
                    "shown_history": ["previous"],
                }
                self.bot.state.save_job_recommendations(initial)
                self._mock_natural_reply(tool("job_action", action="feedback_keep", numbers=tool_reply))
                self.bot._manual_find("dm", "成都 产品", True)
                published = self.bot.state.job_recommendations(owner)
                self.assertEqual(published["last_batch"]["mode"], "search")
                self.assertEqual(published["shown_history"], initial["shown_history"])
                self.assertEqual(published["dismissed"], initial["dismissed"])
                self.assertFalse(published["saved"])
                self.assertIn("私聊反馈：选 1 3 加入待投｜/待投", self.bot.api.send_text.call_args.args[1])
                expected = {published["last_batch"]["jobs"][index]["id"] for index in ("2", "3", "5")}
                self.bot._handle_text("dm", "p2p", command, True, "keep")
                final = self.bot.state.job_recommendations(owner)
                self.assertEqual(set(final["saved"]), expected)
                self.assertEqual(final["dismissed"], initial["dismissed"])
                self.assertEqual(final["shown_history"], initial["shown_history"])
                self.assertIn("已将 3 个岗位加入 /待投（本次为临时搜索结果，未剔除其余岗位）",
                              self.bot.api.send_text.call_args.args[1])

    def test_swap_from_search_batch_does_not_dismiss_temporary_jobs(self):
        self._job_feed([job("search-1")], {"search-1": detail("全职实习")})
        owner = self.cfg.feishu_owner_open_id
        self.bot._manual_find("dm", "成都 产品", True)
        self.assertEqual(self.bot.state.job_recommendations(owner)["last_batch"]["mode"], "search")
        self._job_feed([job("recommend-1")], {"recommend-1": detail("全职实习")})
        with patch.object(self.bot.executor, "submit", side_effect=lambda fn, *a, **k: fn(*a, **k)):
            self.bot._handle_text("dm", "p2p", "换一批", True, "swap")
        final = self.bot.state.job_recommendations(owner)
        self.assertEqual(final["last_batch"]["mode"], "recommend")
        self.assertFalse(final["dismissed"])
        self.assertEqual(final["shown_history"], ["recommend-1"])

    def test_failed_or_non_owner_temporary_search_does_not_register_results(self):
        self._job_feed([job("search")], {"search": detail("全职实习")})
        owner, before = self._recommendation_state()
        self.bot._manual_find("group", "成都 产品", False)
        self.assertEqual(self.bot.state.job_recommendations(owner), before)
        self.assertNotIn("私聊反馈", self.bot.api.send_text.call_args.args[1])
        self.bot.api.send_text.return_value = False
        self.bot._manual_find("dm", "成都 产品", True)
        after = self.bot.state.job_recommendations(owner)
        self.assertFalse(after["last_batch"])
        self.assertEqual(after["shown_history"], before["shown_history"])

    def test_natural_local_only_request_uses_temporary_remote_fallback(self):
        saved = JobSearchProfile(cities=("杭州",), include_remote=True).stored()
        self.bot.state.set_job_search(None, saved)
        self._job_feed([job("local")], {"local": detail("全职实习")})
        with patch.object(self.bot.executor, "submit", side_effect=lambda fn, *a, **k: fn(*a, **k)) as submit:
            for phrase in ("base 锁死成都，半月内新岗位", "这次找成都岗，只要线下", "找成都岗，不要远程"):
                with self.subTest(phrase=phrase):
                    self.bot.jobradar.search.reset_mock()
                    self._mock_natural_reply(tool("job_action", action="find", cities=["成都"], max_age_days=15))
                    self.bot._handle_text("dm", "p2p", phrase, True, "local")
                    self.assertFalse(submit.call_args.kwargs["overrides"]["include_remote"])
                    self.assertEqual(self.bot.jobradar.search.call_count, 1)
                    self.assertNotIn("--text", self.bot.jobradar.search.call_args.args[0])
                    self.assertIn("兼容远程：否", self.bot.api.send_text.call_args.args[1])
                    self.assertEqual(self.bot.state.get_job_search(), saved)
            self._mock_natural_reply(tool("job_action", action="find", cities=["成都"], include_remote=True))
            self.bot._handle_text("dm", "p2p", "只看成都，不过远程也可以", True, "explicit")
            self.assertTrue(submit.call_args.kwargs["overrides"]["include_remote"])

    def test_ambiguous_company_and_changed_batch_are_rejected(self):
        owner, state = self._recommendation_state(("字节跳动", "字节跳动"))
        self._mock_natural_reply(tool("job_action", action="feedback_keep", names=["字节"]))
        self.bot._handle_text("dm", "p2p", "字节那个我要了", True, "ambiguous")
        self.assertEqual(self.bot.state.job_recommendations(owner), state)
        self.assertIn("多个岗位", self.bot.api.send_text.call_args.args[1])
        self.bot.deepseek.chat.return_value = tool("job_action", action="feedback_keep", numbers=[1])
        self.bot._handle_text("dm", "p2p", "字节那个我要了", True, "guessed")
        self.assertEqual(self.bot.state.job_recommendations(owner), state)
        self.assertIn("没有明确对应的岗位编号", self.bot.api.send_text.call_args.args[1])
        self.bot._handle_text("dm", "p2p", "第一个留着先别管剩下的", True, "keep-other")
        self.assertEqual(self.bot.state.job_recommendations(owner), state)
        self.assertIn("请先确认是否也要剔除", self.bot.api.send_text.call_args.args[1])
        def replace_batch(*args, **kwargs):
            state["last_batch"]["jobs"]["1"]["id"] = "unrelated"
            self.bot.state.save_job_recommendations(state)
            return tool("job_action", action="feedback_keep", numbers=[1])
        self.bot.deepseek.chat.side_effect = replace_batch
        self.bot._handle_text("dm", "p2p", "第一个留着，其余都不要", True, "stale")
        self.assertIn("批次已更新", self.bot.api.send_text.call_args.args[1])
        self.assertFalse(self.bot.state.job_recommendations(owner)["saved"])

    def test_natural_saved_list_remove_and_transfer_with_confirmation(self):
        owner, _ = self._recommendation_state()
        self.bot._review_job_batch("dm", ["1", "3"], "keep")
        self._mock_natural_reply(tool("job_action", action="saved_list"))
        self.bot._handle_text("dm", "p2p", "我的心仪岗位有哪些", True, "list")
        self.assertIn("https://jobs.example.test/1", self.bot.api.send_text.call_args.args[1])
        self.bot.workbench._request = Mock(return_value={})
        self.bot.deepseek.chat.return_value = tool("job_action", action="saved_transfer", name="最后一个")
        self.bot._handle_text("dm", "p2p", "把待投最后一个加进工作台", True, "transfer")
        self.bot.workbench._request.assert_not_called()
        code = self.bot._workbench_proposals["dm"][0][:8]
        self.bot._handle_text("dm", "p2p", f"确认 {code}", True, "confirm")
        self.bot.workbench._request.assert_called_once()
        self.assertIn("美团", self.bot.workbench._request.call_args.args[2]["title"])
        self.bot.deepseek.chat.return_value = tool("job_action", action="saved_remove", name="字节")
        self.bot._handle_text("dm", "p2p", "把字节那个从待投里去掉", True, "remove")
        self.assertEqual(set(self.bot.state.job_recommendations(owner)["saved"]), {"job-3"})

    def test_chat_tools_unavailable_to_non_owner_and_small_talk_remains_chat(self):
        owner, state = self._recommendation_state()
        self._mock_natural_reply(tool("assistant_action", action="check_mail"))
        with patch.object(self.bot.executor, "submit") as submit:
            self.bot._handle_text("group", "group", "看看有没有面试邮件", True, "group")
            self.bot._handle_text("guest", "p2p", "把待投最后一个加进工作台", False, "guest")
            self.assertTrue(all(call.kwargs["tools"] == [] for call in self.bot.deepseek.chat.call_args_list))
            self.assertTrue(all("脱敏岗位摘要" not in call.args[0][0]["content"] for call in self.bot.deepseek.chat.call_args_list))
            self.bot.deepseek.chat.return_value = "可以先突出项目成果和技术取舍。"
            self.bot._handle_text("dm", "p2p", "我该怎么写简历上的项目经历", True, "resume")
            submit.assert_not_called()
        self.assertEqual(self.bot.api.send_text.call_args.args[1], "可以先突出项目成果和技术取舍。")
        self.assertEqual(self.bot.state.job_recommendations(owner), state)
        self.assertFalse(self.bot._workbench_proposals)

    def test_invalid_tool_inputs_do_not_enqueue_or_apply(self):
        self._mock_natural_reply(tool("assistant_action", action="backfill_mail"))
        with patch.object(self.bot.executor, "submit") as submit:
            self.bot._handle_text("dm", "p2p", "帮我补查漏掉的邮件", True, "date-missing")
            self.assertIn("哪一天", self.bot.api.send_text.call_args.args[1])
            self.bot.deepseek.chat.return_value = tool("job_action", action="find", max_age_days=-1)
            self.bot._handle_text("dm", "p2p", "帮我筛一筛", True, "invalid")
            submit.assert_not_called()

    def test_direct_commands_bypass_tools_and_denied_user_cannot_scan_or_write(self):
        self._mock_natural_reply(tool("assistant_action", action="check_mail"))
        self.bot.workbench.enabled = False
        with (patch.object(self.bot.executor, "submit") as submit,
              patch.object(self.bot, "_confirm_workbench") as confirm,
              patch.object(self.bot, "_confirm_mail") as confirm_mail):
            self.bot._handle_text("guest", "p2p", "/查邮件", False, "no-mail")
            self.bot._handle_text("group", "group", "/待办 添加 越权", False, "no-write")
            submit.assert_not_called()
            self.assertFalse(self.cfg.todos_file.exists())
            self.bot._handle_text("dm", "p2p", "确认 abcdef12", True, "direct-confirm")
            self.bot._handle_text("dm", "p2p", "记到工作台 abcdef1234", True, "direct-mail")
            self.bot._handle_text("dm", "p2p", "/早报", True, "direct-digest")
            confirm.assert_called_once_with("dm", "abcdef12")
            confirm_mail.assert_called_once_with("dm", ["abcdef1234"])
            submit.assert_called_once_with(self.bot._manual_digest, "dm", True)
        self.bot.deepseek.chat.assert_not_called()

    def test_top_n_groups_and_feedback_numbering_stay_aligned(self):
        entries = [job("pending"), job("good"), job("lower")]
        qualifying = detail("全职实习")
        pending = detail("全职实习；计算机专业", add_requirements=False)
        self._job_feed(entries, {"pending": pending, "good": qualifying, "lower": qualifying})
        self.bot.deepseek.enabled = True
        self.bot.deepseek.score_jobs = Mock(side_effect=lambda persona, options: {
            item["number"]: {"score": {"pending": 99, "good": 72, "lower": 50}[item["title"].split("-")[-1]], "reason": 0}
            for item in options
        })
        batch = []
        profile = self.bot._default_job_search()
        report = self.bot._job_report("测试", profile, datetime.now(self.bot.tz).date(), 10, 10, (1, 1),
                                      batch=batch, personalize=True)
        displayed = re.findall(r"^(\d+)\. .*产品岗位-(\w+)", report, re.MULTILINE)
        self.assertEqual(displayed, [("1", "good"), ("2", "pending")])
        self.assertEqual([row["id"] for row in batch], ["good", "pending"])

    def test_degree_requirements_allow_explicit_undergraduate_alternatives(self):
        profile = JobSearchProfile(education="本科", major="")
        for jd in ("仅限研究生或本科在读", "学历要求：研究生/本科在读", "仅限硕士或者本科在读", "本科及以上"):
            with self.subTest(jd=jd):
                self.assertEqual(qualification_evidence({}, jd, profile), ([], False))
        self.assertTrue(qualification_evidence({}, "仅限硕士或博士", profile)[1])
        pending, excluded = qualification_evidence({"degree_min": "硕士"}, "仅限研究生或本科在读", profile)
        self.assertFalse(excluded)
        self.assertIn("学历字段与 JD 要求有冲突", pending)


def fixture_mail(subject, plain, html=None):
    mail = EmailMessage()
    mail["Subject"] = subject
    mail["From"] = "Recruiting <talent@example.test>"
    mail["Date"] = "Thu, 10 Dec 2026 14:00:00 +0800"
    mail.set_content(plain)
    if html:
        mail.add_alternative(html, subtype="html")
    return mail.as_bytes()


class FakeInbox:
    def __init__(self, messages):
        self.messages = messages
        self.select_status = "OK"
        self.search_status = "OK"
        self.validity = 7
        self.bad_fetch = None
        self.searches = []
        self.fetched = []

    def login(self, user, credential):
        return "OK", [b"signed in"]

    def select(self, folder, readonly):
        assert (folder, readonly) == ("INBOX", True)
        return self.select_status, [str(len(self.messages)).encode()]

    def response(self, name):
        assert name == "UIDVALIDITY"
        return name, [str(self.validity).encode() if self.validity else None]

    def status(self, folder, items):
        return "NO", [b"unavailable"]

    def uid(self, command, *args):
        if command == "search":
            assert args[0:2] == (None, "UID")
            self.searches.append(args[1:])
            # 包含已读邮件、乱序 UID 以及 IMAP 的反向 * 范围边界。
            return self.search_status, [" ".join(map(str, reversed(self.messages))).encode()]
        uid = int(args[0])
        self.fetched.append(uid)
        assert args[1] == "(UID BODY.PEEK[])"
        returned = uid + 1 if uid == self.bad_fetch else uid
        return "OK", [(f"1 (UID {returned} BODY[]".encode(), self.messages[uid]), b")"]

    def logout(self):
        return "BYE", []


class MailMonitorTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.cfg = Config.load()
        self.cfg.state_file = Path(scratch.name) / "state.json"
        self.cfg.todos_file = Path(scratch.name) / "todos.json"
        self.cfg.qq_mail_user = "mail-fixture@example.test"
        self.cfg.qq_mail_auth_code = "fixture"
        self.cfg.deepseek_api_key = ""
        self.cfg.timezone = "Asia/Shanghai"
        self.cfg.feishu_owner_open_id = "owner-fixture"
        self.cfg.mail_max_per_poll = 2
        self.state = StateStore(self.cfg.state_file)
        self.model = Mock()
        self.model.classify_email.side_effect = ValueError("fixture invalid JSON")
        self.monitor = MailMonitor(self.cfg, self.state, self.model)
        self.notify = Mock(return_value=True)

    def seed(self, last_uid):
        self.state.save_mail({"uidvalidity": 7, "last_uid": last_uid, "processed_uids": [21, 22, 23, 24, 25]})

    def test_five_reported_mail_scenarios_read_uid_batches_model_guards_and_logs(self):
        self.seed(20)
        inbox = FakeInbox({
            20: fixture_mail("旧邮件边界", "已处理"),
            21: fixture_mail("毕马威｜在线测评邀请", "详细操作请查看 HTML 版本。", """
                <html><head><style>ignore styles</style></head><body>
                <p>请于 2026年12月13日 18:00 前完成在线测评</p>
                <a href="https://example.test/assessment/start?candidate=link-fixture">进入测评</a>
                <a href="https://example.test/unsubscribe">退订</a>
                <img src="https://example.test/pixel/open" width="1" height="1">
                <script>https://example.test/script-hidden</script></body></html>
            """),
            22: fixture_mail("KPMG | Online Assessment Invitation", "Complete the assessment by December 14, 2026 at 5:00 PM.\nStart: https://example.test/test/start Unsubscribe: https://example.test/user-settings\nFooter: other webinar offers."),
            23: fixture_mail("KPMG | Complete your online application", "Please submit your online application within 48 hours.\nhttps://example.test/apply"),
            24: fixture_mail("蔚来｜感谢投递", "我们已收到您的简历，后续如安排面试将另行通知。"),
            25: fixture_mail("实习僧｜竞争力提升名额即将过期", "购买付费课程可获面试测评指导，今晚截至。\nhttps://example.test/promo"),
        })
        def classify(subject, sender, mail_date, body, links):
            if "毕马威" in subject:
                self.assertIn("详细操作请查看 HTML", body)
                self.assertIn("前完成在线测评", body)
                self.assertNotIn("ignore styles", body)
                self.assertNotIn("link-fixture", body)
                self.assertTrue(links)
                return {"priority": "P2", "reason": "模型误判为无关。"}
            if "蔚来" in subject:
                return {"priority": "P1", "reason": "已确认收到申请。"}
            if "实习僧" in subject:
                return {"priority": "P0", "reason": "模型被过期措辞误导。"}
            raise ValueError("fixture invalid JSON")
        self.model.classify_email.side_effect = classify

        with self.assertLogs("job-bot", "WARNING") as logs, patch("bot.imaplib.IMAP4_SSL", return_value=inbox):
            parts = [self.monitor.poll(["dm"], self.notify) for _ in range(3)]

        self.assertEqual([part["checked"] for part in parts], [2, 2, 1])
        self.assertEqual([part["remaining"] for part in parts], [3, 1, 0])
        self.assertEqual(inbox.searches, [("UID", "21:*"), ("UID", "23:*"), ("UID", "25:*")])
        self.assertEqual(inbox.fetched, [21, 22, 23, 24, 25])
        self.assertEqual(self.model.classify_email.call_count, 5)
        self.assertEqual(len(logs.output), 2)
        audit = StateStore(self.cfg.state_file).mail_state()
        self.assertEqual(audit["last_uid"], 25)
        self.assertEqual([entry["priority"] for entry in audit["recent"]], ["P0", "P0", "P0", "P1", "P2"])
        self.assertEqual(audit["recent"][0]["ai_priority"], "P2")
        self.assertEqual(audit["recent"][-1]["ai_reason"], "模型被过期措辞误导。")
        self.assertNotIn("link-fixture", self.cfg.state_file.read_text(encoding="utf-8"))
        self.assertEqual(self.notify.call_count, 4)
        strong = self.notify.call_args_list[0].args[1].text
        self.assertIn("2026年12月13日 18:00", strong.splitlines()[1])
        self.assertEqual(strong.splitlines()[2], "直达链接：https://example.test/assessment/start?candidate=link-fixture")
        self.assertNotRegex(strong, r"unsubscribe|/pixel/|script-hidden")
        self.assertIn("December 14, 2026", self.notify.call_args_list[1].args[1].text.splitlines()[1])
        self.assertIn("https://example.test/test/start", self.notify.call_args_list[1].args[1].text.splitlines()[2])
        self.assertNotIn("user-settings", self.notify.call_args_list[1].args[1].text)
        self.assertIn("within 48 hours", self.notify.call_args_list[2].args[1].text.splitlines()[1])
        self.assertIn("📬 P1", self.notify.call_args_list[3].args[1].text)

    def test_partial_delivery_and_restart_do_not_advance_or_reclassify_failed_uid(self):
        self.seed(20)
        inbox = FakeInbox({21: fixture_mail("面试邀请", "请回复确认"), 22: fixture_mail("感谢投递", "已收到简历")})
        self.notify.side_effect = [True, False, True, True, True]
        with patch("bot.imaplib.IMAP4_SSL", return_value=inbox):
            first = self.monitor.poll(["dm-a", "dm-b"], self.notify)
            self.assertIn("UID 21 飞书投递失败", first["error"])
            self.assertEqual(first["remaining"], 2)
            persisted = StateStore(self.cfg.state_file)
            self.assertEqual(persisted.mail_state()["last_uid"], 20)
            restarted = MailMonitor(self.cfg, persisted, self.model)
            second = restarted.poll(["dm-a", "dm-b"], self.notify)
        self.assertEqual(second["checked"], 2)
        self.assertEqual(inbox.fetched, [21, 21, 22])
        self.assertEqual(self.model.classify_email.call_count, 2)
        first_attempt, second_attempt = self.notify.call_args_list[1:3]
        self.assertEqual(first_attempt, second_attempt)
        self.assertEqual(self.notify.call_args_list[0].args[0], "dm-a")
        self.assertEqual(StateStore(self.cfg.state_file).mail_state()["last_uid"], 22)

    def test_failed_cursor_write_preserves_memory_and_reuses_confirmed_delivery(self):
        self.seed(20)
        inbox = FakeInbox({21: fixture_mail("面试邀请", "请回复确认")})
        def refuse_cursor_commit(path, state):
            if state["mail"]["last_uid"] == 21:
                raise OSError("fixture disk failure")
            atomic_write_json(path, state)

        with patch("bot.imaplib.IMAP4_SSL", return_value=inbox):
            with patch("bot.atomic_write_json", side_effect=refuse_cursor_commit):
                failed = self.monitor.poll(["dm"], self.notify)
            self.assertIn("持久化判级和 UID 游标失败", failed["error"])
            self.assertEqual(self.state.mail_state()["last_uid"], 20)
            self.assertEqual(StateStore(self.cfg.state_file).mail_state()["last_uid"], 20)
            self.assertEqual(self.monitor.poll(["dm"], self.notify)["checked"], 1)
        self.notify.assert_called_once()
        self.model.classify_email.assert_called_once()

    def test_imap_failures_keep_cursor_and_validity_change_handles_empty_folder(self):
        self.seed(20)
        inbox = FakeInbox({21: fixture_mail("面试邀请", "请参加面试")})
        with patch("bot.imaplib.IMAP4_SSL", return_value=inbox):
            for field, failure, normal, stage in [
                ("select_status", "NO", "OK", "连接或选择 INBOX"),
                ("validity", None, 7, "读取 UIDVALIDITY"),
                ("search_status", "NO", "OK", "UID SEARCH"),
                ("bad_fetch", 21, None, "UID 21 FETCH"),
            ]:
                with self.subTest(stage=stage):
                    setattr(inbox, field, failure)
                    self.assertIn(stage, self.monitor.poll(["dm"], self.notify)["error"])
                    self.assertEqual(self.state.mail_state()["last_uid"], 20)
                    setattr(inbox, field, normal)
            self.notify.assert_not_called()
            inbox.validity = 8
            inbox.messages.clear()
            self.assertIsNone(self.monitor.poll(["dm"], self.notify)["error"])
            self.assertEqual(self.state.mail_state()["last_uid"], 0)
            self.assertEqual(self.state.mail_state()["uidvalidity"], 8)

    def test_owner_can_backfill_legacy_skips_and_scan_immediately_in_feishu(self):
        self.seed(25)
        bot = JobBot(self.cfg)
        self.addCleanup(bot.executor.shutdown)
        bot.state.set_workbench_state("owner", {"open_id": self.cfg.feishu_owner_open_id, "chat_id": "dm"})
        bot.mail.deepseek = self.model
        bot.api = Mock()
        bot.api.send_text.return_value = True
        inbox = FakeInbox({
            21: fixture_mail("毕马威｜在线测评", "请在 12月13日 18:00 前完成测评"),
            22: fixture_mail("蔚来｜感谢投递", "已收到您的简历"),
            26: fixture_mail("实习僧｜竞争力提升名额即将过期", "营销广告"),
        })
        with patch("bot.imaplib.IMAP4_SSL", return_value=inbox):
            bot._manual_mail("group", False, "补查 2026-12-10")
            self.assertFalse(inbox.searches)
            bot._manual_mail("dm", True, "补查 2026-12-10")
            self.assertEqual(inbox.searches[-1], ("UID", "1:25", "ON", "10-Dec-2026"))
            self.assertEqual(bot.state.mail_state()["last_uid"], 25)
            self.assertEqual(bot.state.mail_state()["recovery"]["last_uid"], 22)
            bot._manual_mail("dm", True)
            bot._manual_mail("dm", True, "补查 2026-12-10")
        self.assertEqual(inbox.fetched, [21, 22, 26])
        self.assertEqual(bot.state.mail_state()["last_uid"], 26)
        summary = bot.api.send_text.call_args.args[1]
        self.assertIn("最近 5 封判级（含静默项）", summary)
        self.assertIn("P2 · 实习僧", summary)
        self.assertIn("P1 · 蔚来", summary)
        self.assertIn("P0 · 毕马威", summary)
        self.assertIn("规则兜底", summary)

    def test_scheduled_mail_without_bound_owner_keeps_uid_cursor(self):
        self.seed(20)
        bot = JobBot(self.cfg)
        self.addCleanup(bot.executor.shutdown)
        bot.state.remember_chat("group-fixture", "group")
        with self.assertLogs("job-bot", "WARNING") as logs, patch("bot.imaplib.IMAP4_SSL") as connect:
            bot._scheduled_mail()
        connect.assert_not_called()
        self.assertEqual(bot.state.mail_state()["last_uid"], 20)
        self.assertIn("没有已绑定的私聊接收者", logs.output[0])

    def test_classification_uses_fixed_model_json_and_no_network(self):
        with patch.dict("os.environ", {"DEEPSEEK_MODEL": "deepseek-chat"}):
            self.assertEqual(Config.load().deepseek_model, "deepseek-flash")
        deepseek = DeepSeek(self.cfg)
        deepseek.client = Mock()
        create = deepseek.client.chat.completions.create
        create.return_value = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(
            content='{"priority":"P1","reason":"收到申请"}'
        ))])
        result = deepseek.classify_email("申请回执", "fixture", "2026-12-10", "已收到", False)
        self.assertEqual(result["priority"], "P1")
        self.assertEqual(create.call_args.kwargs["model"], "deepseek-flash")
        self.assertEqual(create.call_args.kwargs["response_format"], {"type": "json_object"})


if __name__ == "__main__":
    unittest.main()

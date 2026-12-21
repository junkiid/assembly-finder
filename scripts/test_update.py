"""변동 비교 로직 테스트: python -m unittest scripts/test_update.py"""
import copy
import json
import os
import sys
import tempfile
import unittest
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import update_members as u  # noqa: E402


def member(code, name, party="정당A", staff=None, sec=None, sec2=None, cm="교육위원회", office="의원회관 1호"):
    return {"HG_NM": name, "MONA_CD": code, "POLY_NM": party, "ASSEM_ADDR": office, "ORIG_NM": "서울 " + name,
            "JOB_RES_NM": "위원", "CMIT_NM": cm, "STAFF": staff or "", "SECRETARY": sec or "", "SECRETARY2": sec2 or ""}


def types(events):
    return sorted(e["type"] for e in events)


class DiffTests(unittest.TestCase):
    def base(self):
        return u.normalize([
            member("A1", "가나", staff="김홍, 이철수", sec="박영희", sec2="최민수, 김한올"),
            member("A2", "나다", staff="오세훈", cm="법제사법위원회"),
            member("A3", "다라"),
        ])

    def test_no_change(self):
        b = self.base()
        self.assertEqual(u.diff(b, copy.deepcopy(b)), [])

    def test_staff_added_and_removed(self):
        prev, cur = self.base(), self.base()
        cur[0]["staff"]["비서"].append("새사람")
        cur[0]["staff"]["보좌관"].remove("이철수")
        ev = u.diff(prev, cur)
        self.assertEqual(types(ev), ["staff_added", "staff_removed"])
        self.assertEqual([e["person"] for e in ev if e["type"] == "staff_added"], ["새사람"])
        self.assertEqual([e["person"] for e in ev if e["type"] == "staff_removed"], ["이철수"])

    def test_staff_moved_between_offices(self):
        prev, cur = self.base(), self.base()
        cur[0]["staff"]["보좌관"].remove("김홍")
        cur[1]["staff"]["비서관"].append("김홍")
        ev = u.diff(prev, cur)
        self.assertEqual(types(ev), ["staff_moved"])
        e = ev[0]
        self.assertEqual((e["person"], e["from"]["code"], e["to"]["code"], e["to"]["role"]), ("김홍", "A1", "A2", "비서관"))

    def test_role_change_same_office(self):
        prev, cur = self.base(), self.base()
        cur[0]["staff"]["비서"].remove("최민수")
        cur[0]["staff"]["비서관"].append("최민수")
        ev = u.diff(prev, cur)
        self.assertEqual(types(ev), ["staff_role_changed"])
        self.assertEqual((ev[0]["from_role"], ev[0]["to_role"]), ("비서", "비서관"))

    def test_field_and_committee_changes(self):
        prev, cur = self.base(), self.base()
        cur[1]["party"] = "정당B"
        cur[1]["office"] = "의원회관 9호"
        cur[1]["committees"] = ["법제사법위원회", "정보위원회"]
        ev = u.diff(prev, cur)
        self.assertEqual(types(ev), ["committee_added", "field_changed", "field_changed"])
        self.assertEqual(sorted(e["field"] for e in ev if e["type"] == "field_changed"), ["사무실", "정당"])

    def test_member_replaced_keeps_staff_move_only(self):
        # 의원 A3 퇴직 → 신규 의원 A9, 보좌진 일부는 새 의원실로 이동
        prev = u.normalize([member("A1", "가나", staff="김홍"), member("A3", "다라", staff="이동인, 남은이")])
        cur = u.normalize([member("A1", "가나", staff="김홍"), member("A9", "신규", staff="이동인, 새얼굴")])
        ev = u.diff(prev, cur)
        self.assertEqual(types(ev), ["member_added", "member_removed", "staff_moved"])  # 남은이·새얼굴은 의원 이벤트로 갈음

    def test_same_name_not_confused_when_both_stay(self):
        prev = u.normalize([member("A1", "가나", staff="김홍"), member("A2", "나다", staff="김홍")])
        cur = copy.deepcopy(prev)
        self.assertEqual(u.diff(prev, cur), [])


class RunTests(unittest.TestCase):
    def rows(self, n=120):
        return [member(f"C{i:03d}", f"의원{i}", staff=f"보좌{i}") for i in range(n)]

    def test_baseline_then_change_then_rerun(self):
        with tempfile.TemporaryDirectory() as d:
            n, baseline = u.run(self.rows(), d, datetime(2026, 11, 27, 9, 0, tzinfo=u.KST))
            self.assertTrue(baseline)
            self.assertEqual(n, 0)

            rows = self.rows()
            rows[5]["STAFF"] = "신입"
            n, baseline = u.run(rows, d, datetime(2026, 11, 28, 9, 0, tzinfo=u.KST))
            self.assertFalse(baseline)
            self.assertEqual(n, 2)  # 보좌5 제외 + 신입 추가
            ch = json.load(open(os.path.join(d, "changes.json"), encoding="utf-8"))
            self.assertEqual(ch["entries"][0]["date"], "2026-11-28")
            self.assertEqual(len(ch["entries"][0]["events"]), 2)

            # 같은 날 재실행: 변동 없음 → 기록이 그대로여야 함
            u.run(rows, d, datetime(2026, 11, 28, 10, 0, tzinfo=u.KST))
            ch = json.load(open(os.path.join(d, "changes.json"), encoding="utf-8"))
            self.assertEqual(len(ch["entries"][0]["events"]), 2)

            meta = json.load(open(os.path.join(d, "meta.json"), encoding="utf-8"))
            self.assertEqual(meta["baselineDate"], "2026-11-27")
            self.assertEqual(meta["lastChangeDate"], "2026-11-28")
            # 직책이 바뀌면 대표 위원회 이름도 함께 기록
            rows2 = [dict(r) for r in rows]; rows2[7]["JOB_RES_NM"] = "간사"
            prev_m = u.normalize(rows); cur_m = u.normalize(rows2)
            evs = [e for e in u.diff(prev_m, cur_m) if e["type"] == "field_changed"]
            self.assertEqual(len(evs), 1); self.assertEqual(evs[0]["to"], "간사"); self.assertTrue(evs[0].get("committee"))
            # 영문 이름·선수도 저장 (API에 값이 없으면 빈 칸)
            mem = json.load(open(os.path.join(d, "members.json"), encoding="utf-8"))
            self.assertTrue(all("eng" in x and "terms" in x and "units" in x for x in mem))
            # 퇴직자 명단: 빠진 보좌진이 날짜와 함께 남고, 같은 날 재실행해도 중복되지 않는다
            dep = json.load(open(os.path.join(d, "departed.json"), encoding="utf-8"))["entries"]
            self.assertTrue(dep and all({"person", "code", "name", "role", "date"} <= set(x) for x in dep))
            self.assertEqual(len(dep), len({(x["person"], x["code"], x["date"]) for x in dep}))
            # 기준 데이터 = 어제까지의 마지막 갱신 (같은 날 재실행해도 유지)
            self.assertTrue(meta["compareTo"].startswith("2026-11-27"))
            u.run(rows, d, datetime(2026, 11, 29, 9, 30, tzinfo=u.KST))
            meta = json.load(open(os.path.join(d, "meta.json"), encoding="utf-8"))
            self.assertEqual(meta["compareTo"], "2026-11-28T10:00:00+09:00")
            self.assertEqual(meta["memberCount"], 120)

    def test_sudden_drop_is_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            u.run(self.rows(120), d)
            with self.assertRaises(u.ApiError):
                u.run(self.rows(60), d)

    def test_old_entries_kept_forever(self):
        # 변동 기록은 무기한 보관 (경력 조회용). 보관 기간을 정하면 그보다 오래된 것만 지운다
        entries = [{"date": "2025-01-01", "events": [{"type": "x"}]}, {"date": "2026-11-20", "events": []}]
        out = u.merge_changes(entries, [], "2026-11-28")
        self.assertEqual([e["date"] for e in out], ["2026-11-20", "2025-01-01"])
        old, u.KEEP_DAYS = u.KEEP_DAYS, 365
        try:
            out = u.merge_changes(entries, [], "2026-11-28")
            self.assertEqual([e["date"] for e in out], ["2026-11-20"])
        finally:
            u.KEEP_DAYS = old

    def test_parse_api_error_and_pages(self):
        with self.assertRaises(u.ApiError):
            u.parse_api_json({"RESULT": {"CODE": "ERROR-290", "MESSAGE": "인증키가 유효하지 않습니다."}})
        rows, total = u.parse_api_json({u.SERVICE: [{"head": [{"list_total_count": 1}, {"RESULT": {}}]}, {"row": [member("A", "가")]}]})
        self.assertEqual((len(rows), total), (1, 1))


class PhotoTests(unittest.TestCase):
    def test_sync_and_attach(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("Pillow 없음")
        import io as _io
        buf = _io.BytesIO(); Image.new("RGB", (1400, 1785), (120, 130, 140)).save(buf, "JPEG"); raw = buf.getvalue()
        calls = []
        def getter(url):
            calls.append(url); return raw
        with tempfile.TemporaryDirectory() as d:
            data = os.path.join(d, "data"); os.makedirs(data)
            pics = {"A1": "https://x/a.jpg", "B2": "https://x/b.jpg", "OLD": "https://x/old.jpg"}
            self.assertEqual(u.sync_photos({"A1", "B2"}, pics, data, getter), (2, 0))
            self.assertEqual(len(calls), 2)
            with Image.open(os.path.join(d, "photos", "A1.jpg")) as im:
                self.assertEqual(im.width, 240)
            # 같은 주소면 다시 받지 않는다, 주소가 바뀌면 다시 받는다
            self.assertEqual(u.sync_photos({"A1", "B2"}, pics, data, getter), (0, 0))
            pics["B2"] = "https://x/b2.jpg"
            self.assertEqual(u.sync_photos({"A1", "B2"}, pics, data, getter), (1, 0))
            # 실패해도 멈추지 않는다
            def bad(url): raise OSError("down")
            pics["A1"] = "https://x/a2.jpg"
            self.assertEqual(u.sync_photos({"A1"}, pics, data, bad), (0, 1))
            ms = [{"code": "A1"}, {"code": "B2"}, {"code": "C3"}]
            u.attach_photos(ms, data)
            self.assertTrue(ms[0]["photo"].startswith("photos/A1.jpg?v="))
            self.assertNotIn("photo", ms[2])


class HiddenOfficeTests(unittest.TestCase):
    def mem(self, code, name, b=(), c=(), d=()):
        m = member(code, name)
        m = u.normalize(m) if "HG_NM" in m else m
        return m

    def office(self, code, name, staff):
        return {"code": code, "name": name, "party": "", "district": "", "office": "", "role": "", "eng": "", "terms": "", "units": "",
                "committees": [], "staff": {r: list(staff.get(r, [])) for r in u.ROLES}}

    def test_hide_keep_and_reopen(self):
        R = u.ROLES
        prev = [self.office("A", "가", {R[0]: ["갑", "을"], R[2]: ["병"]}), self.office("B", "나", {R[2]: ["정"]})]
        cur = [self.office("A", "가", {}), self.office("B", "나", {})]
        out = {}
        ev = u.diff(prev, cur, out, "2026-12-22")
        types = [e["type"] for e in ev]
        # A(3명 → 0명): 비공개 전환. 퇴직으로 기록하지 않는다
        self.assertIn("office_hidden", types)
        self.assertFalse([e for e in ev if e["type"] == "staff_removed" and e["code"] == "A"])
        self.assertEqual(cur[0]["hidden"]["since"], "2026-12-22")
        self.assertEqual(cur[0]["hidden"]["staff"][R[0]], ["갑", "을"])
        # B(1명 → 0명): 1명뿐이던 의원실도 비공개 전환, 퇴직 보관함에 넣지 않는다
        self.assertEqual([e["code"] for e in ev if e["type"] == "office_hidden"], ["A", "B"])
        self.assertFalse([e for e in ev if e["type"] == "staff_removed"])
        self.assertEqual(out.get("departed", []), [])
        self.assertEqual(cur[1]["hidden"]["staff"][R[2]], ["정"])
        # 다음 날에도 비공개: 이벤트 없음, 마지막 명단 유지
        cur2 = [self.office("A", "가", {}), self.office("B", "나", {})]
        ev2 = u.diff(cur, cur2, {}, "2026-12-23")
        self.assertEqual(ev2, [])
        self.assertEqual(cur2[0]["hidden"]["since"], "2026-12-22")
        # 다시 공개: 마지막 명단과 비교 (을은 그대로, 갑은 비공개 중 빠짐, 무가 새로 들어옴)
        cur3 = [self.office("A", "가", {R[0]: ["을"], R[1]: ["무"], R[2]: ["병"]}), self.office("B", "나", {})]
        out3 = {}
        ev3 = u.diff(cur2, cur3, out3, "2027-01-05")
        a3 = [e for e in ev3 if e.get("code") == "A"]
        self.assertIn("office_visible", [e["type"] for e in a3])
        rm = [e for e in a3 if e["type"] == "staff_removed"]
        self.assertEqual([(e["person"], e.get("while_hidden")) for e in rm], [("갑", True)])
        self.assertEqual([e["person"] for e in a3 if e["type"] == "staff_added"], ["무"])
        self.assertNotIn("hidden", cur3[0])

    def test_hidden_person_moves_elsewhere(self):
        R = u.ROLES
        prev = [self.office("A", "가", {}), self.office("C", "다", {R[2]: ["기"]})]
        prev[0]["hidden"] = {"since": "2026-12-22", "staff": {R[0]: ["갑"], R[1]: [], R[2]: ["을"]}}
        cur = [self.office("A", "가", {}), self.office("C", "다", {R[2]: ["기", "갑"]})]
        out = {}
        ev = u.diff(prev, cur, out, "2026-12-24")
        mv = [e for e in ev if e["type"] == "staff_moved"]
        self.assertEqual([(e["person"], e["from"]["code"], e["to"]["code"]) for e in mv], [("갑", "A", "C")])
        self.assertEqual(cur[0]["hidden"]["staff"][R[0]], [])
        self.assertEqual(out["departed"], [])


if __name__ == "__main__":
    unittest.main()

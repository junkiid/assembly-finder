#!/usr/bin/env python3
"""국회의원 인적사항 Open API → docs/data 갱신 + 전날 대비 변동 기록.

매일 GitHub Actions가 실행합니다. 직접 실행할 수도 있습니다.

    # 인증키로 API 호출
    ASSEMBLY_KEY=발급받은키 python scripts/update_members.py

    # API 호출이 막힐 때: 브라우저에서 저장한 JSON 파일로 갱신
    python scripts/update_members.py --input page1.json page2.json page3.json

만드는 파일 (docs/data/):
    members.json  현재 명단 (의원별 정당·사무실·선거구·직책·위원회·보좌진)
    changes.json  날짜별 변동 내역 (무기한 보관, 최신순) — 이름별 경력 조회에 쓴다
    meta.json     마지막 갱신 시각, 인원 수
    photos.json   의원 사진 목록 (원본 주소·버전). 사진 파일은 docs/photos/<의원코드>.jpg (가로 240px로 줄여 저장)
"""
import argparse
import hashlib
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from datetime import datetime, timedelta, timezone

SERVICE = "nwvrqwxyaytdsfvhu"
ENDPOINT = f"https://open.assembly.go.kr/portal/openapi/{SERVICE}"
KST = timezone(timedelta(hours=9))
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "docs", "data")
KEEP_DAYS = None   # 변동 기록 보관 기간(일). None = 무기한 (2026-12-20부터, 경력 조회용)
ROLES = ("보좌관", "비서관", "비서")
SCALAR_FIELDS = (("party", "정당"), ("role", "직책"), ("office", "사무실"), ("district", "선거구"))
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)


class ApiError(Exception):
    pass


# ---------------------------------------------------------------- 수집
def split_names(text):
    """'김홍, 서용선' → ['김홍', '서용선']"""
    if not text:
        return []
    return [n.strip() for n in re.split(r"[,、·/\n]+", str(text)) if n.strip()]


def parse_api_json(data, service=None):
    """API 응답 JSON → (row 목록, 전체 건수)."""
    service = service or SERVICE
    if service not in data:
        result = data.get("RESULT", {})
        raise ApiError(f"{result.get('CODE')} {result.get('MESSAGE')}")
    parts = data[service]
    total = parts[0]["head"][0]["list_total_count"]
    rows = []
    for part in parts[1:]:
        rows.extend(part.get("row", []))
    return rows, total


def http_get_json(url, retries=3):
    last = None
    for attempt in range(retries):
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": USER_AGENT,
                "Accept": "application/json, text/plain, */*",
                "Accept-Language": "ko-KR,ko;q=0.9",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return json.load(resp)
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", errors="replace")[:300]
            last = ApiError(f"HTTP {e.code}: {body}")
            if e.code < 500:  # 4xx는 재시도해도 소용없음
                raise last
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as e:
            last = ApiError(f"접속 실패: {e}")
        time.sleep(2 * (attempt + 1))
    raise last


def fetch_all(key):
    """모든 페이지를 순회해 row를 모은다. 400이 나면 더 작은 pSize로 다시 시도."""
    errors = []
    for psize in (100, 50, 20):
        rows, page, total = [], 1, None
        try:
            while page <= 60:
                qs = urllib.parse.urlencode({"KEY": key, "Type": "json", "pIndex": page, "pSize": psize})
                got, total = parse_api_json(http_get_json(f"{ENDPOINT}?{qs}"))
                if not got:
                    break
                rows.extend(got)
                if len(rows) >= total:
                    break
                page += 1
            if rows and total and len(rows) >= total:
                return rows
            errors.append(f"pSize={psize}: {len(rows)}/{total}건만 수집")
        except ApiError as e:
            errors.append(f"pSize={psize}: {e}")
    raise ApiError("API 수집 실패 — " + " | ".join(errors))


def normalize(rows):
    members = {}
    for r in rows:
        name = (r.get("HG_NM") or "").strip()
        code = (r.get("MONA_CD") or "").strip()
        if not name or not code:
            continue
        members[code] = {
            "code": code,
            "name": name,
            "party": (r.get("POLY_NM") or "").strip(),
            "office": (r.get("ASSEM_ADDR") or "").strip(),
            "district": (r.get("ORIG_NM") or "").strip(),
            "role": (r.get("JOB_RES_NM") or "").strip(),
            "eng": (r.get("ENG_NM") or "").strip(),   # 영문 이름: 국회 홈페이지 의원 주소에 쓴다
            "terms": (r.get("REELE_GBN_NM") or "").strip(),   # 선수: 초선·재선·3선 …
            "units": (r.get("UNITS") or "").strip(),   # 당선 대수: "제21대, 제22대"
            "committees": split_names(r.get("CMIT_NM") or r.get("CMITS")),
            "staff": {
                "보좌관": split_names(r.get("STAFF")),
                "비서관": split_names(r.get("SECRETARY")),
                "비서": split_names(r.get("SECRETARY2")),
            },
        }
    return [members[c] for c in sorted(members)]


# ---------------------------------------------------------------- 변동 비교
# 보좌진 정보 비공개 전환: 어제 HIDE_MIN명 이상이던 의원실이 오늘 0명이 되면 (1~2명만 보이던 의원실 포함)
# 전원 퇴직이 아니라 '정보 비공개'로 본다. 마지막으로 공개된 명단은 members 의 hidden.staff 에 보관하고,
# 다시 공개되면 그 명단과 비교한다.
HIDE_MIN = 1


def staff_total(m):
    return sum(len(m["staff"].get(r, [])) for r in ROLES)


def diff(prev, cur, out=None, today=None):
    """어제(prev)와 오늘(cur) 명단을 비교해 변동 이벤트 목록을 돌려준다.

    비공개 상태는 cur 의 의원 항목에 hidden = {since, staff} 로 이어 붙인다 (cur 를 직접 고침)."""
    pb = {m["code"]: m for m in prev}
    cb = {m["code"]: m for m in cur}
    member_events, change_events = [], []

    for code in sorted(cb.keys() - pb.keys()):
        m = cb[code]
        member_events.append({"type": "member_added", "code": code, "name": m["name"], "party": m["party"]})
    for code in sorted(pb.keys() - cb.keys()):
        m = pb[code]
        member_events.append({"type": "member_removed", "code": code, "name": m["name"], "party": m["party"]})

    removed, added = [], []  # (code, 의원이름, 직급, 보좌진이름, 의원 신규·제외 여부)

    hide_events, hidden_now = [], {}
    for code in sorted(pb.keys() & cb.keys()):
        a, b = pb[code], cb[code]
        ah = a.get("hidden")
        if staff_total(b) == 0 and (ah or staff_total(a) >= HIDE_MIN):
            # 비공개로 바뀜(또는 계속 비공개): 보좌진 비교를 건너뛰고 마지막 공개 명단을 이어 둔다
            last = ah["staff"] if ah else {r: list(a["staff"][r]) for r in ROLES}
            b["hidden"] = {"since": ah["since"] if ah else (today or ""), "staff": last}
            hidden_now[code] = b
            if not ah:
                hide_events.append({"type": "office_hidden", "code": code, "name": b["name"], "count": staff_total(a)})
        elif ah:
            # 다시 공개: 마지막 공개 명단과 비교한다 (비공개 동안 빠진 사람은 '비공개 기간 중'으로 표시)
            a = dict(a); a["staff"] = ah["staff"]
            hide_events.append({"type": "office_visible", "code": code, "name": b["name"], "since": ah.get("since", ""),
                                "count": staff_total(b)})
        for field, label in SCALAR_FIELDS:
            if a.get(field, "") != b.get(field, ""):
                ev = {
                    "type": "field_changed", "code": code, "name": b["name"],
                    "field": label, "from": a.get(field, ""), "to": b.get(field, ""),
                }
                # 직책(위원장·간사 등)은 대표 위원회(목록 첫 번째)의 직책이다. 어느 위원회인지 함께 남긴다.
                if field == "role" and b.get("committees"):
                    ev["committee"] = b["committees"][0]
                change_events.append(ev)
        sa, sb_ = set(a["committees"]), set(b["committees"])
        for c in sorted(sb_ - sa):
            change_events.append({"type": "committee_added", "code": code, "name": b["name"], "committee": c})
        for c in sorted(sa - sb_):
            change_events.append({"type": "committee_removed", "code": code, "name": b["name"], "committee": c})
        if code in hidden_now:
            # 비공개 의원실의 마지막 공개 명단: 다른 의원실에 나타나면 '이동'으로만 짝을 맞춘다 (단독으로는 기록하지 않음)
            for role in ROLES:
                for p in b["hidden"]["staff"][role]:
                    removed.append((code, b["name"], role, p, "H"))
            continue
        for role in ROLES:
            pa, pb_ = set(a["staff"][role]), set(b["staff"][role])
            for p in sorted(pb_ - pa):
                added.append((code, b["name"], role, p, False))
            for p in sorted(pa - pb_):
                removed.append((code, a["name"], role, p, "V" if pb[code].get("hidden") else False))

    # 신규·제외 의원실의 보좌진도 '이동' 짝 맞추기에는 쓴다 (단독으로는 기록하지 않음)
    for code in sorted(cb.keys() - pb.keys()):
        for role in ROLES:
            for p in cb[code]["staff"][role]:
                added.append((code, cb[code]["name"], role, p, True))
    for code in sorted(pb.keys() - cb.keys()):
        for role in ROLES:
            for p in pb[code]["staff"][role]:
                removed.append((code, pb[code]["name"], role, p, True))

    staff_events = []

    # 1) 같은 의원실 안에서 직급만 바뀐 경우
    rem_idx = {(c, p): (c, n, r, p, v) for c, n, r, p, v in removed}
    add_idx = {(c, p): (c, n, r, p, v) for c, n, r, p, v in added}
    role_changed = rem_idx.keys() & add_idx.keys()
    for key in sorted(role_changed):
        c, n, r_from, p, _ = rem_idx[key]
        r_to = add_idx[key][2]
        staff_events.append({"type": "staff_role_changed", "code": c, "name": n, "person": p,
                             "from_role": r_from, "to_role": r_to})
    removed = [x for x in removed if (x[0], x[3]) not in role_changed]
    added = [x for x in added if (x[0], x[3]) not in role_changed]

    # 2) 다른 의원실로 옮긴 경우 (같은 이름이 한쪽에서 빠지고 다른 쪽에 생김)
    rem_by, add_by = defaultdict(list), defaultdict(list)
    for x in removed:
        rem_by[x[3]].append(x)
    for x in added:
        add_by[x[3]].append(x)
    moved_rem, moved_add = set(), set()
    for person in sorted(rem_by.keys() & add_by.keys()):
        for r, a in zip(rem_by[person], add_by[person]):
            staff_events.append({
                "type": "staff_moved", "person": person,
                "from": {"code": r[0], "name": r[1], "role": r[2]},
                "to": {"code": a[0], "name": a[1], "role": a[2]},
            })
            moved_rem.add(r)
            moved_add.add(a)
            if r[4] == "H":
                # 비공개 의원실에서 다른 의원실로 옮긴 사람은 마지막 공개 명단에서 뺀다
                lst = hidden_now[r[0]]["hidden"]["staff"][r[2]]
                if r[3] in lst:
                    lst.remove(r[3])

    # 3) 나머지는 단순 추가/제외 (신규·제외 의원의 보좌진은 의원 이벤트로 갈음)
    for x in sorted(added):
        if x in moved_add or x[4]:
            continue
        staff_events.append({"type": "staff_added", "code": x[0], "name": x[1], "role": x[2], "person": x[3]})
    for x in sorted(removed, key=lambda t: t[:4]):
        if x in moved_rem or x[4] in (True, "H"):
            continue
        ev = {"type": "staff_removed", "code": x[0], "name": x[1], "role": x[2], "person": x[3]}
        if x[4] == "V":
            ev["while_hidden"] = True   # 비공개 기간 중에 빠짐 (정확한 날짜는 알 수 없음)
        staff_events.append(ev)

    # 퇴직자 명단용: 다른 의원실로 옮기지 않고 명단에서 빠진 보좌진 (의원이 빠진 의원실의 보좌진 포함)
    if out is not None:
        out["departed"] = [{"person": x[3], "code": x[0], "name": x[1], "role": x[2]}
                           for x in sorted(removed, key=lambda t: t[:4]) if x not in moved_rem and x[4] != "H"]

    return member_events + hide_events + change_events + staff_events


# ---------------------------------------------------------------- 파일 입출력
def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def dump_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1, sort_keys=True)
        f.write("\n")


def merge_changes(entries, events, today):
    """오늘 날짜 항목에 변동을 기록한다. 같은 날 다시 실행해도 중복되지 않는다."""
    entries = [e for e in entries if isinstance(e, dict) and e.get("date")]
    if events:
        today_entry = next((e for e in entries if e["date"] == today), None)
        if today_entry is None:
            entries.append({"date": today, "events": list(events)})
        else:
            seen = {json.dumps(e, sort_keys=True, ensure_ascii=False) for e in today_entry["events"]}
            for e in events:
                k = json.dumps(e, sort_keys=True, ensure_ascii=False)
                if k not in seen:
                    today_entry["events"].append(e)
                    seen.add(k)
    if KEEP_DAYS:
        cutoff = (datetime.strptime(today, "%Y-%m-%d") - timedelta(days=KEEP_DAYS)).strftime("%Y-%m-%d")
        entries = [e for e in entries if e["date"] >= cutoff]
    entries.sort(key=lambda e: e["date"], reverse=True)
    return entries


def merge_departed(entries, departed, today):
    """퇴직자 명단(무기한 보관): 이름·의원실·직급·빠진 날짜. 같은 날 다시 돌아도 중복되지 않는다."""
    seen = {(e["person"], e["code"], e["date"]) for e in entries}
    for d in departed:
        k = (d["person"], d["code"], today)
        if k not in seen:
            seen.add(k)
            entries.append(dict(d, date=today))
    entries.sort(key=lambda e: (e["date"], e["code"], e["person"]))
    return entries


def staff_count(members):
    return sum(len(m["staff"][r]) for m in members for r in ROLES)


# ---------------------------------------------------------------- 사진
# 통합 API(전체 국회의원 ALLNAMEMBER)의 NAAS_PIC = 국회 공식 사진 주소 (원본 약 1MB).
# 새 사진·바뀐 사진만 받아 가로 240px JPEG(약 12KB)로 줄여 docs/photos/<코드>.jpg 에 저장한다.
PHOTO_SERVICE = "ALLNAMEMBER"
PHOTO_ENDPOINT = f"https://open.assembly.go.kr/portal/openapi/{PHOTO_SERVICE}"
PHOTO_WIDTH = 240


def photo_dir_for(data_dir):
    return os.path.join(os.path.dirname(data_dir), "photos")


def fetch_photo_urls(key):
    """{의원코드: 사진 주소} (역대 의원 전체 약 3,300명)."""
    pics, page, total = {}, 1, None
    while page <= 20:
        qs = urllib.parse.urlencode({"KEY": key, "Type": "json", "pIndex": page, "pSize": 1000})
        got, total = parse_api_json(http_get_json(f"{PHOTO_ENDPOINT}?{qs}"), PHOTO_SERVICE)
        if not got:
            break
        for r in got:
            code, pic = (r.get("NAAS_CD") or "").strip(), (r.get("NAAS_PIC") or "").strip()
            if code and pic.startswith("http"):
                pics[code] = pic
        if page * 1000 >= total:
            break
        page += 1
    return pics


def http_get_bytes(url, retries=3):
    last = None
    for attempt in range(retries):
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "image/*"})
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return resp.read()
        except (urllib.error.URLError, TimeoutError) as e:
            last = e
        time.sleep(2 * (attempt + 1))
    raise ApiError(f"사진 받기 실패: {last}")


def shrink_photo(raw):
    from PIL import Image  # 사진 처리할 때만 필요
    im = Image.open(io.BytesIO(raw))
    im = im.convert("RGB")
    if im.width > PHOTO_WIDTH:
        im = im.resize((PHOTO_WIDTH, round(im.height * PHOTO_WIDTH / im.width)), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=82, optimize=True, progressive=True)
    return buf.getvalue()


def sync_photos(codes, pics, data_dir=DATA_DIR, getter=None):
    """현직 의원(codes)의 사진을 맞춘다. 돌려주는 값: (새로 받은 수, 실패 수)."""
    getter = getter or http_get_bytes
    pdir = photo_dir_for(data_dir)
    os.makedirs(pdir, exist_ok=True)
    idx_path = os.path.join(data_dir, "photos.json")
    idx = load_json(idx_path, {})
    new, failed = 0, 0
    for code in sorted(codes):
        src = pics.get(code)
        if not src:
            continue
        path = os.path.join(pdir, f"{code}.jpg")
        if idx.get(code, {}).get("src") == src and os.path.exists(path):
            continue
        try:
            out = shrink_photo(getter(src))
        except Exception as e:  # 사진 한 장이 실패해도 명단 갱신은 계속
            print(f"  사진 실패 {code}: {e}")
            failed += 1
            continue
        with open(path, "wb") as f:
            f.write(out)
        idx[code] = {"src": src, "v": hashlib.sha1(out).hexdigest()[:8]}
        new += 1
    dump_json(idx_path, idx)
    return new, failed


def attach_photos(members, data_dir=DATA_DIR):
    """members.json 의 photo 필드: 저장된 사진이 있는 의원만 'photos/<코드>.jpg?v=<버전>'."""
    idx = load_json(os.path.join(data_dir, "photos.json"), {})
    pdir = photo_dir_for(data_dir)
    for m in members:
        ent = idx.get(m["code"])
        if ent and os.path.exists(os.path.join(pdir, f"{m['code']}.jpg")):
            m["photo"] = f"photos/{m['code']}.jpg?v={ent.get('v', '')}"


def run(rows, data_dir=DATA_DIR, now=None):
    """수집한 rows로 파일을 갱신하고 (이벤트 수, 신규 기준 여부)를 돌려준다."""
    now = now or datetime.now(KST)
    today = now.strftime("%Y-%m-%d")
    cur = normalize(rows)
    if not cur:
        raise ApiError("의원 데이터가 비어 있습니다.")

    prev = load_json(os.path.join(data_dir, "members.json"), [])
    if len(prev) >= 100 and len(cur) < len(prev) * 0.8:
        raise ApiError(f"수집 인원이 갑자기 줄었습니다({len(prev)}명 → {len(cur)}명). 갱신을 중단합니다.")

    prev_meta = load_json(os.path.join(data_dir, "meta.json"), {})
    prev_changes = load_json(os.path.join(data_dir, "changes.json"), {}).get("entries", [])

    baseline = not prev
    out = {}
    events = [] if baseline else diff(prev, cur, out, today)
    entries = merge_changes(prev_changes, events, today)

    # 기준 데이터: 오늘 변동 기록이 비교한 '어제까지의 마지막 갱신' 시각.
    # 같은 날 여러 번 돌면 오늘 기록은 계속 그 시각 대비 누적이므로 값을 유지한다.
    prev_up = prev_meta.get("updatedAt")
    if prev_up and prev_up[:10] < today:
        compare_to = prev_up
    else:
        compare_to = prev_meta.get("compareTo") or prev_up
    meta = {
        "updatedAt": now.strftime("%Y-%m-%dT%H:%M:%S+09:00"),
        "compareTo": None if baseline else compare_to,
        "memberCount": len(cur),
        "staffCount": staff_count(cur),
        "baselineDate": prev_meta.get("baselineDate") or today,
        "lastChangeDate": entries[0]["date"] if entries else None,
    }
    attach_photos(cur, data_dir)
    dump_json(os.path.join(data_dir, "members.json"), cur)
    dump_json(os.path.join(data_dir, "changes.json"), {"entries": entries})
    # 퇴직자 명단 (무기한): 처음 만들 때는 지금까지의 변동 기록에서 '제외'를 옮겨 담는다
    dep_path = os.path.join(data_dir, "departed.json")
    dep = load_json(dep_path, None)
    if dep is None:
        dep = {"entries": [dict(person=e["person"], code=e["code"], name=e["name"], role=e["role"], date=d["date"])
                           for d in entries for e in d["events"] if e["type"] == "staff_removed"]}
    dep["entries"] = merge_departed(dep.get("entries", []), out.get("departed", []), today)
    dump_json(dep_path, dep)
    dump_json(os.path.join(data_dir, "meta.json"), meta)
    return len(events), baseline


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--input", nargs="+", metavar="JSON", help="API 대신 브라우저에서 저장한 JSON 파일로 갱신")
    args = ap.parse_args()

    try:
        if args.input:
            rows, seen = [], set()
            for path in args.input:
                with open(path, encoding="utf-8") as f:
                    part, _ = parse_api_json(json.load(f))
                for r in part:
                    if r.get("MONA_CD") not in seen:
                        seen.add(r.get("MONA_CD"))
                        rows.append(r)
        else:
            key = (os.environ.get("ASSEMBLY_KEY") or "").strip().strip("\"'").strip()
            if not key:
                sys.exit("환경변수 ASSEMBLY_KEY(국회 Open API 인증키)가 없습니다.")
            rows = fetch_all(key)
            try:
                pics = fetch_photo_urls(key)
                codes = {(r.get("MONA_CD") or "").strip() for r in rows} - {""}
                n_new, n_fail = sync_photos(codes, pics)
                print(f"사진: 주소 {len(pics)}건 중 현직 {len(codes & set(pics))}명, 새로 받음 {n_new}장, 실패 {n_fail}장")
            except Exception as e:
                print(f"사진 갱신 건너뜀: {e}")
        n_events, baseline = run(rows)
    except ApiError as e:
        sys.exit(f"오류: {e}")

    if baseline:
        print("첫 수집이라 기준 데이터만 저장했습니다. 변동은 내일부터 기록됩니다.")
    else:
        print(f"갱신 완료. 오늘 감지된 변동 {n_events}건.")


if __name__ == "__main__":
    main()

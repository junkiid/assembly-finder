#!/usr/bin/env python3
"""보좌진 명단(members·changes·departed)을 Supabase 의 roster_files 표와 주고받는다.

보좌진 자료는 공개 사이트(docs/)에 두지 않고, 로그인한 팀원만 읽을 수 있는 Supabase 에 둔다.
매일 갱신 작업이:
    1) pull  — Supabase 의 어제 자료를 docs/data/ 에 내려받는다 (작업용, 저장소에는 올리지 않음)
    2) update_members.py 로 오늘 자료와 비교·갱신
    3) push  — 갱신된 자료를 Supabase 에 올린다

필요한 환경변수
    SUPABASE_SERVICE_ROLE_KEY   서비스 키 (GitHub Secrets). 표를 쓸 수 있는 유일한 키.
    SUPABASE_URL                (없으면 docs/config.js 에서 읽음)

Supabase 에 아직 자료가 없으면(첫 실행) pull 은 저장소에 있던 파일을 그대로 쓰고,
그 파일도 없으면 멈춘다 — 빈 자료와 비교해 '전원 새로 들어옴' 같은 엉터리 변동이 생기지 않게.
"""
import datetime
import json
import os
import re
import sys
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "docs", "data")
NAMES = ("members", "changes", "departed")


def supabase_url():
    url = os.environ.get("SUPABASE_URL", "").strip()
    if not url:
        try:
            with open(os.path.join(ROOT, "docs", "config.js"), encoding="utf-8") as f:
                m = re.search(r"SUPABASE_URL\s*:\s*['\"]([^'\"]+)['\"]", f.read())
            url = m.group(1) if m else ""
        except OSError:
            url = ""
    url = re.sub(r"/(auth|rest)/v1.*$", "", url).rstrip("/")
    if not re.match(r"^https://[a-z0-9-]+\.supabase\.(co|com)$", url):
        sys.exit("SUPABASE_URL 을 찾지 못했습니다.")
    return url


def request(method, path, body=None, extra=None):
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    if not key:
        sys.exit("SUPABASE_SERVICE_ROLE_KEY 가 없습니다 (GitHub Secrets 에 넣어 주세요).")
    headers = {"apikey": key, "Authorization": "Bearer " + key, "Content-Type": "application/json"}
    headers.update(extra or {})
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    req = urllib.request.Request(supabase_url() + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            raw = resp.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        sys.exit(f"Supabase 오류 {e.code}: {e.read().decode('utf-8', 'replace')[:300]}")


def dump(path, obj):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1, sort_keys=True)
        f.write("\n")


def pull():
    rows = request("GET", "/rest/v1/roster_files?select=name,data") or []
    got = {r["name"]: r["data"] for r in rows}
    os.makedirs(DATA_DIR, exist_ok=True)
    for n in NAMES:
        path = os.path.join(DATA_DIR, n + ".json")
        if n in got:
            dump(path, got[n])
            print(f"받음: {n}")
        elif os.path.exists(path):
            print(f"Supabase 에 {n} 없음 → 저장소 파일로 시작 (첫 실행)")
        elif n == "members":
            sys.exit("members 자료가 Supabase 에도 저장소에도 없습니다. 멈춥니다.")
        else:
            print(f"{n} 없음 → 새로 시작")


def push():
    body, now = [], datetime.datetime.now(datetime.timezone.utc).isoformat()
    for n in NAMES:
        path = os.path.join(DATA_DIR, n + ".json")
        if not os.path.exists(path):
            continue
        with open(path, encoding="utf-8") as f:
            body.append({"name": n, "data": json.load(f), "updated_at": now})
    if not any(b["name"] == "members" for b in body):
        sys.exit("members.json 이 없어 올리지 않습니다.")
    request("POST", "/rest/v1/roster_files?on_conflict=name", body,
            {"Prefer": "resolution=merge-duplicates,return=minimal"})
    # 올라갔는지 확인
    rows = request("GET", "/rest/v1/roster_files?select=name,updated_at") or []
    names = {r["name"] for r in rows}
    missing = [b["name"] for b in body if b["name"] not in names]
    if missing:
        sys.exit(f"올렸는데 보이지 않습니다: {missing}")
    print("올림: " + ", ".join(b["name"] for b in body))


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "pull":
        pull()
    elif cmd == "push":
        push()
    else:
        sys.exit("사용법: roster_store.py pull | push")

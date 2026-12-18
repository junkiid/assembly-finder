#!/usr/bin/env python3
"""공휴일 갱신: 한국천문연구원 특일 정보 Open API(공공데이터포털) → docs/data/holidays.json

매일 새벽 명단 갱신 때 GitHub Actions가 같이 실행합니다. 올해와 내년을 받아 옵니다.
임시공휴일·선거일처럼 새로 정해진 휴일, 다음 해 공휴일(보통 6월 말 월력요항 발표 뒤)이
자동으로 일정표(calendar.html)에 들어갑니다.

    HOLIDAY_KEY=공공데이터포털_일반인증키 python scripts/update_holidays.py

안전장치
- 키가 없거나 API가 실패하면 그해 자료는 기존 파일 그대로 둡니다 (지우지 않음).
- 한 해에 공휴일이 10일 미만으로 오면 이상한 응답으로 보고 저장하지 않습니다.
- 어떤 경우에도 종료 코드 0 (명단 갱신·배포를 막지 않음).

holidays.json 형식
    {"updatedAt": "...", "source": "...",
     "years": {"2027": [["2027-01-01", "신정"], ["2027-02-09", "대체공휴일", "설날"], ...]}}
    세 번째 값은 대체공휴일의 원래 휴일 이름.
"""
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'docs', 'data', 'holidays.json')
URL = 'https://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo'
KST = timezone(timedelta(hours=9))
# API 이름 → 달력에 보일 이름
RENAME = {'1월1일': '신정', '기독탄신일': '성탄절', '근로자의 날': '노동절', '대체휴무일': '대체공휴일', '대체휴일': '대체공휴일'}
SUB = '대체공휴일'
SUB_RE = re.compile(r'^대체(?:공휴일|휴일|휴무일)\s*\((.+)\)$')


def log(*a):
    print('[공휴일]', *a, flush=True)


def fetch(key, year, month=None):
    q = {'serviceKey': key, 'solYear': str(year), 'numOfRows': '100', 'pageNo': '1', '_type': 'json'}
    if month:
        q['solMonth'] = '%02d' % month
    req = urllib.request.Request(URL + '?' + urllib.parse.urlencode(q), headers={'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=20) as r:
        raw = r.read().decode('utf-8', 'replace')
    try:
        data = json.loads(raw)
    except ValueError:
        raise RuntimeError('JSON이 아닌 응답: ' + raw[:200].replace('\n', ' '))
    head = (data.get('response') or {}).get('header') or {}
    if str(head.get('resultCode', '00')) not in ('00', '0'):
        raise RuntimeError('API 오류 %s %s' % (head.get('resultCode'), head.get('resultMsg')))
    return items_of(data)


def items_of(data):
    body = (data.get('response') or {}).get('body') or {}
    items = body.get('items') or {}
    if not isinstance(items, dict):   # 결과가 없으면 "" 로 온다
        return []
    it = items.get('item') or []
    return it if isinstance(it, list) else [it]


def to_rows(items):
    """API item 목록 → [[YYYY-MM-DD, 이름(, 원래 휴일)]] (날짜순, 휴일만)"""
    days = {}
    for it in items:
        if str(it.get('isHoliday', 'Y')).upper() != 'Y':
            continue
        d = str(it.get('locdate', ''))
        if len(d) != 8 or not d.isdigit():
            continue
        k = '%s-%s-%s' % (d[:4], d[4:6], d[6:])
        name = str(it.get('dateName', '')).strip()
        name = RENAME.get(name, name)
        m = SUB_RE.match(name)   # API는 '대체공휴일(설날)'처럼 원래 휴일을 괄호에 넣어 준다
        if m:
            orig = m.group(1).strip()
            name = SUB + '\t' + RENAME.get(orig, orig)
        if k in days and not days[k].startswith(SUB):   # 같은 날 두 휴일이면 이름을 합친다
            if name not in days[k].split(' · '):
                days[k] = days[k] + ' · ' + name
        else:
            days[k] = name
    rows = []
    keys = sorted(days)
    for i, k in enumerate(keys):
        name = days[k]
        if name.startswith(SUB + '\t'):
            rows.append([k, SUB, name.split('\t', 1)[1]])
        elif name == SUB:
            # 대체공휴일의 원래 휴일: 바로 앞(7일 안)의 대체공휴일이 아닌 휴일
            orig = ''
            kd = date.fromisoformat(k)
            for j in range(i - 1, -1, -1):
                pd = date.fromisoformat(keys[j])
                if (kd - pd).days > 7:
                    break
                if not days[keys[j]].startswith(SUB):
                    orig = days[keys[j]].split(' · ')[0]
                    break
            rows.append([k, SUB, orig] if orig else [k, SUB])
        else:
            rows.append([k, name])
    # 설·추석 3일 중 앞뒤 날은 '연휴'로 표시 (가운데 날이 당일)
    for name in ('설날', '추석'):
        idx = [i for i, r in enumerate(rows) if r[1] == name]
        for a in range(0, len(idx) - 2):
            i0, i1, i2 = idx[a:a + 3]
            d0, d1, d2 = (date.fromisoformat(rows[i][0]) for i in (i0, i1, i2))
            if (d1 - d0).days == 1 and (d2 - d1).days == 1:
                rows[i0][1] = name + ' 연휴'
                rows[i2][1] = name + ' 연휴'
    return rows


def year_rows(key, year):
    try:
        items = fetch(key, year)
    except Exception as e:   # 연 단위 조회가 안 되면 월별로 다시
        log(year, '연 단위 조회 실패, 월별로 다시 시도:', e)
        items = []
        for m in range(1, 13):
            items += fetch(key, year, m)
    return to_rows(items)


def main():
    key = (os.environ.get('HOLIDAY_KEY') or '').strip()
    try:
        with open(OUT, encoding='utf-8') as f:
            cur = json.load(f)
    except Exception:
        cur = {'years': {}}
    if not key:
        log('HOLIDAY_KEY 가 없어 건너뜁니다 (기존 파일 유지).')
        return 0
    now = datetime.now(KST)
    years = dict(cur.get('years') or {})
    changed = []
    for y in (now.year, now.year + 1):
        try:
            rows = year_rows(key, y)
        except Exception as e:
            log(y, '받지 못함, 기존 자료 유지:', e)
            continue
        if len(rows) < 10:
            log(y, '공휴일이 %d일뿐이라 아직 발표 전이거나 이상한 응답으로 보고 저장하지 않습니다.' % len(rows))
            continue
        if years.get(str(y)) != rows:
            changed.append('%d년 %d일' % (y, len(rows)))
            years[str(y)] = rows
    if not changed:
        log('변경 없음')
        return 0
    out = {'updatedAt': now.isoformat(timespec='seconds'), 'source': '한국천문연구원 특일 정보 (공공데이터포털)',
           'years': {k: years[k] for k in sorted(years)}}
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
        f.write('\n')
    log('저장:', ', '.join(changed))
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as e:   # 명단 갱신·배포를 막지 않는다
        log('예상하지 못한 오류, 건너뜁니다:', e)
        sys.exit(0)

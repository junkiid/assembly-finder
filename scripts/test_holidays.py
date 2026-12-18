"""공휴일 변환 테스트: python -m unittest scripts/test_holidays.py"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import update_holidays as uh  # noqa: E402

API_2027 = [('20270101', '1월1일'), ('20270206', '설날'), ('20270207', '설날'), ('20270208', '설날'), ('20270209', '대체공휴일'),
            ('20270301', '삼일절'), ('20270501', '노동절'), ('20270503', '대체공휴일'), ('20270505', '어린이날'), ('20270513', '부처님오신날'),
            ('20270606', '현충일'), ('20270717', '제헌절'), ('20270719', '대체공휴일'), ('20270815', '광복절'), ('20270816', '대체공휴일'),
            ('20270914', '추석'), ('20270915', '추석'), ('20270916', '추석'), ('20271003', '개천절'), ('20271004', '대체공휴일'),
            ('20271009', '한글날'), ('20271011', '대체공휴일'), ('20271225', '기독탄신일'), ('20271227', '대체공휴일')]


def items(pairs, extra=()):
    return [{'locdate': int(d), 'dateName': n, 'isHoliday': 'Y', 'dateKind': '01'} for d, n in pairs] + list(extra)


class T(unittest.TestCase):
    def test_2027(self):
        rows = uh.to_rows(items(API_2027))
        self.assertEqual(len(rows), 24)
        self.assertEqual(rows[0], ['2027-01-01', '신정'])
        self.assertEqual(rows[1], ['2027-02-06', '설날 연휴'])
        self.assertEqual(rows[2], ['2027-02-07', '설날'])
        self.assertEqual(rows[4], ['2027-02-09', '대체공휴일', '설날'])
        self.assertIn(['2027-05-03', '대체공휴일', '노동절'], rows)
        self.assertIn(['2027-10-11', '대체공휴일', '한글날'], rows)
        self.assertIn(['2027-12-25', '성탄절'], rows)
        self.assertIn(['2027-09-15', '추석'], rows)

    def test_api_paren_format(self):
        api = [('20270207', '설날'), ('20270209', '대체공휴일(설날)'), ('20271225', '기독탄신일'), ('20271227', '대체공휴일(기독탄신일)')]
        rows = uh.to_rows(items(api))
        self.assertEqual(rows[1], ['2027-02-09', '대체공휴일', '설날'])
        self.assertEqual(rows[3], ['2027-12-27', '대체공휴일', '성탄절'])

    def test_skip_non_holiday_and_temp(self):
        rows = uh.to_rows(items([('20270601', '임시공휴일')], [{'locdate': 20270102, 'dateName': '기념일', 'isHoliday': 'N'}]))
        self.assertEqual(rows, [['2027-06-01', '임시공휴일']])

    def test_single_item_and_empty(self):
        one = {'response': {'header': {'resultCode': '00'}, 'body': {'items': {'item': {'locdate': 20270101, 'dateName': '1월1일', 'isHoliday': 'Y'}}}}}
        self.assertEqual(len(uh.items_of(one)), 1)
        empty = {'response': {'header': {'resultCode': '00'}, 'body': {'items': '', 'totalCount': 0}}}
        self.assertEqual(uh.items_of(empty), [])


if __name__ == '__main__':
    unittest.main()

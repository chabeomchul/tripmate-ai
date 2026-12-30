// 공식 자료 문장 해석: 앞의 것은 실제 응답에서 본 문장, 나머지는 있을 법한 변형이다.
import test from "node:test";
import assert from "node:assert/strict";
import { clean, closedDays, monthsIn, parseHours, parseMinutes, parsePrice, weekdays } from "../scripts/tour/text";

const hours = (text: string, stay = 60) => {
  const h = parseHours(text, stay);
  return h && `${h.open}~${h.close}${h.estimated ? " 추정" : ""}${h.seasonal ? " 계절" : ""}${h.closed.length ? " 휴무" + h.closed.join("") : ""}`;
};

test("이용 시간: 실제 응답 문장", () => {
  assert.equal(hours("상시 개방"), "00:00~23:59");
  assert.equal(hours("09:00~18:00 (입장 마감 17:30)"), "09:00~18:00");
  assert.equal(hours("09:00~18:00 (입장 마감 17:00)", 90), "09:00~18:00");
  assert.equal(
    hours("[하절기(3~10월)]- 09:00~18:00 (입장 마감 17:00)[동절기(11~2월)]- 09:00~17:00 (입장 마감 16:00)"),
    "09:00~17:00",
  );
  assert.equal(
    hours("- 2월~5월 09:00~17:00- 6월~8월 09:00~17:30- 9월~10월 09:00~17:00- 11월~1월 09:00~16:30"),
    "09:00~16:30",
  );
  assert.equal(hours("- 09:30~17:30- 마지막 주문 17:00"), "09:30~17:30");
  assert.equal(hours("매일 00:00~24:00"), "00:00~23:59");
  assert.equal(hours("수~월 12:00~22:00"), "12:00~22:00 휴무2");
  assert.equal(hours("공연 별로 상이함"), null);
  assert.equal(hours("※ 자세한 사항은 전화문의 요망"), null);
  assert.equal(hours("- 입실 15:00- 퇴실 11:00"), null);
});

test("이용 시간: 입장 마감, 쉬는 시간, 요일별, 자정 넘김", () => {
  // 30분만 머무는 곳은 마지막 입장 17:00에 맞춰 17:30까지만 쓴다.
  assert.equal(hours("09:00~18:00(입장마감 17:00)", 30), "09:00~17:30");
  assert.equal(hours("09:00~18:00 (17:00 입장마감)", 30), "09:00~17:30");
  assert.equal(hours("09:00~18:00 (폐장 1시간 전 입장 마감)", 30), "09:00~17:30");
  assert.equal(hours("10:00~21:00 (브레이크타임 15:00~17:00)"), "10:00~15:00");
  assert.equal(hours("11:00~15:00, 17:00~22:00"), "17:00~22:00");
  assert.equal(hours("평일 10:00~20:00 / 주말 09:00~18:00"), "10:00~18:00");
  assert.equal(hours("월~금 09:00~18:00"), "09:00~18:00 휴무06");
  assert.equal(hours("10:00~18:00 (매주 월요일 휴무)"), "10:00~18:00 휴무1");
  assert.equal(hours("18:00~02:00"), "18:00~02:00");
  assert.equal(hours("17:00~24:00"), "17:00~00:00");
  assert.equal(hours("오전 9시~오후 6시"), "09:00~18:00");
  assert.equal(hours("9시 30분 ~ 18시"), "09:30~18:00");
  assert.equal(hours("9~18시"), "09:00~18:00");
  assert.equal(hours("일출~일몰"), "08:00~17:00 추정");
  assert.equal(hours("7~8월 10:00~19:00"), "10:00~19:00 계절");
  assert.equal(hours("18:00~09:00"), null, "말이 안 되는 시간은 쓰지 않는다");
  assert.equal(hours("25:00~26:00"), null);
  assert.equal(hours(""), null);
});

test("휴무: 요일로 바꿀 수 있는 것만", () => {
  assert.deepEqual(closedDays("매주 월요일"), [1]);
  assert.deepEqual(closedDays("매주 월요일 / 1월 1일 / 설·추석 당일"), [1]);
  assert.deepEqual(closedDays("매주 월요일 휴무"), [1]);
  assert.deepEqual(closedDays("연중무휴"), []);
  assert.deepEqual(closedDays("명절, 정기휴무일"), []);
  assert.deepEqual(closedDays("월 1회 비정기 휴무"), []);
  assert.deepEqual(closedDays("매주 월·화요일"), [1, 2]);
  assert.deepEqual(closedDays("토, 일, 공휴일"), [0, 6]);
  assert.deepEqual(closedDays("매주 월요일 (월요일이 공휴일인 경우 다음날 화요일 휴관)"), [1]);
  assert.deepEqual(closedDays("매월 둘째, 넷째 주 화요일"), [2]);
  assert.deepEqual(weekdays("월-일요일"), [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(weekdays("2월~5월 1일"), null);
  assert.deepEqual(monthsIn("(11~2월)"), [1, 2, 11, 12]);
});

test("요금: 실제 응답 문장과 변형", () => {
  const price = (text: string) => {
    const p = parsePrice(text);
    return p && [p.adult, p.child, p.estimated];
  };
  assert.deepEqual(price("무료"), [0, 0, false]);
  assert.deepEqual(price("- 대인 9,900원- 소인 6,000원※ 무료 유아"), [9900, 6000, false]);
  assert.deepEqual(price("- 성인 20,000원- 청소년 12,000원- 어린이 8,000원"), [20000, 8000, false]);
  assert.deepEqual(
    price("[개인]\n- 어른 15,000원\n- 청소년 10,000원\n- 어린이 9,000원\n- 만 65세 이상 12,000원\n\n[단체(20인 이상)]\n- 어른 12,000원\n- 어린이 7,000원\n[도민]\n- 어른 11,000원\n- 어린이 6,000원"),
    [15000, 9000, false],
  );
  assert.deepEqual(
    price("[개별입장권]\n- 성인 9,000원\n- 소인/청소년 8,000원\n[통합입장권]\n- 성인 12,000원\n- 소인/청소년 11,000원"),
    [9000, 8000, false],
  );
  assert.equal(price("공연 별로 상이함"), null);
  assert.deepEqual(price("성인 3,000원 / 어린이 1,500원"), [3000, 1500, false]);
  assert.deepEqual(price("성인 3,000원 / 어린이 무료"), [3000, 0, false]);
  assert.deepEqual(price("3,000원"), [3000, 3000, true], "어린이 요금을 모르면 추정");
  assert.deepEqual(price("성인 1만 5천원, 어린이 1만원"), [15000, 10000, false]);
  assert.deepEqual(price("A코스 성인 10,000원 어린이 8,000원 B코스 성인 20,000원 어린이 15,000원"), [10000, 8000, true]);
  assert.equal(price("1대당 50,000원"), null);
  assert.equal(price("6세 이하 무료"), null, "일부만 무료인 곳을 무료로 보지 않는다");
  assert.equal(price("유료"), null);
});

test("문장 정리: 태그, 특수 문자, 보이지 않는 문자", () => {
  assert.equal(clean("가능<br>요금 <b>(무료)</b>&nbsp;&amp; 쉼터"), "가능\n요금 (무료) & 쉼터");
  assert.equal(clean("&lt;script&gt;alert(1)&lt;/script&gt;숲"), "alert(1)숲");
  assert.equal(clean("오\u200b름\u202e &#54620;&#xB77C;"), "오름 한라");
  assert.equal(clean(undefined), "");
  assert.equal(parseMinutes("약 1시간 30분"), 90);
  assert.equal(parseMinutes("1시간 ~ 2시간"), 120);
  assert.equal(parseMinutes("코스마다 다름"), null);
});

test("요금·시간 회귀: 검증에서 틀렸던 원문", () => {
  // 쇠소깍: 입장은 무료이고 뒤는 배삯이다.
  assert.deepEqual(
    parsePrice("- 쇠소깍: 무료\n- 조각배: 성인 2인 20,000원, 성인 2인+소인 1인 25,000원\n- 테우: 성인 1인 10,000원, 소인 1인 5,000원"),
    { adult: 0, child: 0, estimated: false },
  );
  assert.equal(parsePrice("조각배: 성인 2인 20,000원, 성인 2인+소인 1인 25,000원"), null);
  assert.deepEqual(parsePrice("무료\n[템플스테이]\n- 성인 40,000원"), { adult: 0, child: 0, estimated: false });
  // 탐나라공화국: 1년권 묶음은 건너뛴다.
  assert.deepEqual(
    parsePrice("[국민여권]\n- 일반(1년) 20,000원\n- 5세~초등학생 10,000원\n[당일비자]\n- 일반 10,000원\n- 5세~초등학생 5,000원"),
    { adult: 10000, child: 5000, estimated: false },
  );
  // 성산일출봉: 군인과 함께 적힌 어린이 요금.
  assert.equal(parsePrice("- 어른 5,000원\n- 청소년/군인/어린이 2,500원")?.child, 2500);
  // 글라글라하와이: "준비기간"은 쉬는 시간이다.
  const bar = parseHours("11:30~23:00 (준비기간 15:00~17:00)", 60)!;
  assert.deepEqual([bar.open, bar.close], ["17:00", "23:00"]);
  // 방주교회: 바깥은 상시 개방이라 내부 시간을 방문 시간으로 쓰지 않는다.
  assert.equal(
    parseHours("[외부] 상시 개방\n[내부]\n- 화요일, 목요일 09:00~17:00\n- 수요일 13:00~17:00\n- 금요일 09:00~14:00", 60),
    null,
  );
});

export function fmtDate(s) {
  if (!s) return ''
  const [y, m, d] = s.split('-')
  return `${y.slice(2)}.${m}.${d}`
}

export function fmtPeriod(p) {
  return p ? `${fmtDate(p.start)} ~ ${fmtDate(p.end)}` : ''
}

export function diffDays(a, b) {
  return Math.round((new Date(a + 'T00:00:00') - new Date(b + 'T00:00:00')) / 86400000)
}

export function memoStatus(m) {
  if (m.status === 'done') return 'done'
  if (m.keep) return 'keep'
  // stage = 보드에서 직접 정한 상태. 자동 판정은 체크 기준 —
  // 줄만 적어둔 건(계획) 할일, 체크가 하나라도 되면(착수) 진행중.
  if (m.stage === 'todo' || m.stage === 'active') return m.stage
  return (m.history || []).some((h) => h.done) ? 'active' : 'todo'
}

// 칸·카드에 보이는 짧은 이름 (2026-12-04, 사용자 승인 — UI 개선 1번). 개발노트 `칸·카드의 짧은 이름`.
// "[전표]전기요금 늘푸른집 502호 (15 3200 6256) — 11월분"이 달력 칸에서 "[전표]전기요금 보디가..."로
// 잘려 어느 방인지 안 보였다. 맨 앞 말머리([전표]·[정기점검]·[보고])와 숫자만 든 괄호(고객번호)를 뗀다.
// 상세·검색·표·루틴 격자는 전체 이름 그대로.
export function shortName(title) {
  const t = title || ''
  const s = t.replace(/^(\s*\[[^\]]*\]\s*)+/, '').replace(/\s*\(\s*[\d\s-]+\)/g, '').trim()
  return s || t
}

// 루틴 회차만 줄인다 — 일반 메모의 [회의]·[요청] 말머리는 뜻이 있어 그대로 둔다.
// at(그 칸의 날짜나 보고 있는 달)을 주면 그 달분 꼬리("— 12월분")도 뗀다 — 12월 칸에선 당연한 말이다.
// 다른 달분(익월 발행·밀린 회차)은 꼬리가 남아 "11월분"임이 그대로 보인다.
export function shortTitle(m, at) {
  if (!m) return ''
  if (!m.routineId) return m.title || ''
  let s = shortName(m.title)
  const k = s.match(/\s*—\s*(\d{1,2})월분$/)
  if (k && at && Number(k[1]) === Number(at.slice(5, 7))) s = s.slice(0, k.index).trim() || s
  return s
}

export const STATUS_LABEL = { done: '완료', active: '진행중', todo: '할일', keep: '보관' }

// 완료 결과 한 줄 + 금액 (2026-12-07) — 주간·연간보고의 재료. 메모의 result(글)·amount(원, 정수).
// 금액 칸은 "180,000" · "18만" · "18.5만" · "1만2000"을 받는다. 못 읽으면 null.
export function parseWon(s) {
  const t = String(s ?? '').replace(/[\s,원]/g, '')
  if (!t) return null
  const k = t.match(/^(\d+(?:\.\d+)?)만(\d*)$/)
  const n = k ? Math.round(Number(k[1]) * 10000) + Number(k[2] || 0) : /^\d+$/.test(t) ? Number(t) : null
  return n && Number.isSafeInteger(n) ? n : null
}
export const fmtWon = (n) => (Number.isFinite(n) && n > 0 ? n.toLocaleString('ko-KR') + '원' : '')
// 목록에 붙이는 한 줄: "히터 부품 교체 · 180,000원"
export const resultLine = (m) => (m ? [(m.result || '').trim(), fmtWon(m.amount)].filter(Boolean).join(' · ') : '')

// 기한 배지: 며칠 밀림(빨강) / 오늘(주황) / D-n(은은한 파랑 하나).
// 날짜별 색 그라데이션은 2026-07-30 제거 — 보드가 알록달록해지는 주범이었다 (스티치 시안 톤).
// (마감형 "7.30까지" 배지는 마감 기능과 함께 2026-09-15 없앴다)
// 며칠 남았나를 셀 때 기준이 되는 날. 아직 시작 안 한 기간은 **시작하는 날**까지 센다 —
// "기간의 시작은 예정에 흡수"라는 앱의 날짜 규칙(2026-08-03) 그대로다. 예전엔 늘 끝나는
// 날만 세서, 내일 시작하는 3일짜리 교육이 보드에서 D-3으로 뜨고 D-3 무리 사이에 파묻혔다.
// (2026-08-22 사용자: "내일 시작이고 3일뒤 마감인데 보드에서는 D-3으로 나오네")
export const dueAnchor = (m, today) => {
  if (m.due) return m.due
  if (!m.period) return null
  return today < m.period.start ? m.period.start : m.period.end
}

// 이미 시작해서 지금 굴러가는 기간인가 — 이때는 배지가 끝나는 날을 세므로 "마감"을 붙여
// 구분한다. 안 그러면 오늘 D-1(시작)이던 게 내일 D-2(마감)로 늘어나 보여 헷갈린다.
const inPeriod = (m, today) =>
  !m.due && !!m.period && today >= m.period.start

export function dueBadge(m, today) {
  if (m.status === 'done' || m.keep) return null
  const at = dueAnchor(m, today)
  if (!at) return null
  const dd = diffDays(at, today)
  const rp = m.repeat ? '↻ ' : '' // 반복 메모 표시 — 완료하면 다음 주기로 굴러감 (2026-07-31)
  const run = inPeriod(m, today)
  if (dd < 0) return ['b-red', rp + `${-dd}일째`]
  if (dd === 0) return ['b-amber', rp + (run ? '마감 오늘' : '오늘')]
  return ['b-blue', rp + (run ? `마감 D-${dd}` : `D-${dd}`)]
}

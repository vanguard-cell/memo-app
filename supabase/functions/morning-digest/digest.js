// 아침 알림 내용 (2026-12-05, 사용자: "아침에 일어났을때 오늘 주요일정 뭐 이런식으로 오게",
// "알림내용 일단 생성해봐 한눈에 파악하기 좋게끔"). 메모·루틴과 오늘 날짜만 받아 알림 제목·본문을 만든다.
// 서버(Supabase 함수)와 앱(미리보기) 양쪽에서 쓰려고 바깥 것을 아무것도 가져오지 않는다.
// 날짜 규칙은 앱과 같게 — src/derive.js(dueAnchor·shortName·shortTitle), src/schedule.js(alarmStart·alarmDays).
//
// 모양 (iOS 알림은 제목 한 줄 + 본문 몇 줄):
//   12/6 (일) 오늘 3건 · 밀린 일 12건
//   오늘 · 11:00 주간보고, 승강기 점검 외 1
//   알림 · ○○업체 계약 만기 2개월 전
//   밀린 일 · 식당 a/s 전화하기 (19일째) 외 11

const pad = (n) => String(n).padStart(2, '0')
const dayNum = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 864e5
const diffDays = (a, b) => Math.round(dayNum(a) - dayNum(b))
const DOW = '일월화수목금토'

function addDays(s, n) {
  return new Date(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10) + n)).toISOString().slice(0, 10)
}

// 달을 빼면 그 날이 없는 달(31일 → 2월)은 말일로 당긴다 (schedule.js와 같음)
function shiftMonths(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1 + n, 1))
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate()
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(Math.min(d, last))}`
}

function alarmStart(base, alarm) {
  const n = Math.max(1, Number(alarm.n) || 1)
  if (alarm.unit === 'm') return shiftMonths(base, -n)
  return addDays(base, -(alarm.unit === 'w' ? 7 * n : n))
}

// ---- 루틴 규칙 (store.js의 shiftYm·routineDue·cycleDue·labelYm·routineHasMonth와 같음) ----
function shiftYm(ym, n) {
  const t = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + (Number(n) || 0), 1))
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}`
}
function cycleDue(r, ym) {
  const target = r.dueShift ? shiftYm(ym, r.dueShift) : ym
  const [y, m] = target.split('-').map(Number)
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return `${target}-${pad(Math.min(Math.max(1, r.dueDay || 1), last))}`
}
function routineHasMonth(r, ym) {
  const m = Number(ym.slice(5, 7))
  if (r.startYm && ym < r.startYm) return false
  if (r.endYm && ym >= r.endYm) return false
  if (r.months && r.months.length > 0 && !r.months.includes(m)) return false
  const n = Number(r.everyYears) || 1
  if (n > 1) {
    const y0 = Number((r.startYm || ym).slice(0, 4))
    if ((Number(ym.slice(0, 4)) - y0) % n !== 0) return false
  }
  return true
}
function alarmSpanMonths(alarm) {
  const n = Math.max(1, Number(alarm.n) || 1)
  if (alarm.unit === 'm') return n
  return Math.ceil((alarm.unit === 'w' ? 7 * n : n) / 28)
}

// 루틴 회차는 짧게 — 말머리([전표])·고객번호 괄호를 떼고, 이번 달분이면 "— 12월분"도 뗀다
function nameOf(m, today) {
  const t = (m.title || '').trim()
  if (!m.routineId) return t
  let s = t.replace(/^(\s*\[[^\]]*\]\s*)+/, '').replace(/\s*\(\s*[\d\s-]+\)/g, '').trim() || t
  const k = s.match(/\s*—\s*(\d{1,2})월분$/)
  if (k && Number(k[1]) === Number(today.slice(5, 7))) s = s.slice(0, k.index).trim() || s
  return s
}

// 이름 여러 개를 한 줄로: "가, 나, 다 외 4" — 줄이 너무 길어지면 이름 수를 줄인다
function joinNames(names, max = 3, width = 34) {
  const shown = []
  for (const n of names) {
    if (shown.length >= max) break
    if (shown.length && [...shown, n].join(', ').length > width) break
    shown.push(n)
  }
  const rest = names.length - shown.length
  return shown.join(', ') + (rest > 0 ? ` 외 ${rest}` : '')
}

// 서버엔 옛 모양 그대로인 줄이 조금 남아 있다(앱은 열 때 store.js migrate()로 바꿔 쓴다) — 알림에 필요한 것만 같게
function normalize(m) {
  if (!m || typeof m !== 'object') return m
  let x = m
  if (x.deadline && x.period && x.period.end) x = { ...x, due: x.period.end, period: null } // 마감(2026-09-15 없앰) → 그날 일정
  if (x.hold) x = { ...x, keep: true } // 보류(2026-10-29 없앰) → 보관
  return x
}

export function buildDigest(memos, routines, today) {
  const live = (memos || []).map(normalize).filter(
    (m) =>
      m &&
      !m.deleted &&
      !m.purged &&
      !m.type && // works·routines는 type이 있다 — 메모만
      m.status !== 'done' &&
      !m.keep &&
      (m.title || '').trim()
  )
  const rById = new Map((routines || []).filter((r) => r && !r.deleted).map((r) => [r.id, r]))

  // 오늘: 예정일이 오늘이거나, 기간이 오늘 시작·끝나는 것. 시간 있는 것 먼저(시간순), 루틴 회차는 뒤로.
  const todays = []
  for (const m of live) {
    if (m.due === today) todays.push({ m, time: m.time || '' })
    else if (!m.due && m.period && m.period.start === today) todays.push({ m, time: m.time || '', tag: '시작' })
    else if (!m.due && m.period && m.period.end === today) todays.push({ m, time: '', tag: '마감' })
  }
  todays.sort((a, b) => {
    if (!!a.time !== !!b.time) return a.time ? -1 : 1
    if (a.time !== b.time) return a.time < b.time ? -1 : 1
    return (a.m.routineId ? 1 : 0) - (b.m.routineId ? 1 : 0)
  })
  const todayNames = todays.map(
    ({ m, time, tag }) => (time ? time + ' ' : '') + nameOf(m, today) + (tag ? ` ${tag}` : '')
  )

  // 미리 알림 (계약 만기 D-60 같은 것) — 알림 시작일이 지났고 아직 체크 안 했으면 오늘도 뜬다 (store.js alarmItems와 같은 규칙)
  // 글은 "무엇: 알림 내용 (D-n)" — 루틴 셋이 같은 "전표 작성"을 띄우면 어느 건지 모르니까 이름을 앞에 붙인다
  const hits = []
  const addAlarm = (name, alarm, base) => {
    if (alarmStart(base, alarm) > today) return
    hits.push({ name, text: alarm.text.trim(), dd: diffDays(base, today) })
  }
  for (const m of live) {
    const alarm = m.routineId ? (rById.get(m.routineId) || {}).alarm : m.alarm
    const base = m.due || (m.period && m.period.start)
    if (!alarm || !alarm.text || !base || m.alarmCheckedAt) continue
    addAlarm(nameOf(m, today), alarm, base)
  }
  // 아직 회차가 없는 달의 루틴 알림 — 회차는 이번 달 것만 만들어서, 다음 달 5일 일의 "1주 전" 알림은
  // 규칙으로 계산해야 이번 달 말에 뜬다. 만든 적 있는 회차(지운 것 포함)는 위에서 본다.
  const made = new Set((memos || []).filter((m) => m && m.routineId && m.ym).map((m) => m.routineId + '|' + m.ym))
  const thisYm = today.slice(0, 7)
  for (const r of rById.values()) {
    const a = r.alarm
    if (!a || !a.text || !String(r.title || '').trim()) continue
    const first = shiftYm(thisYm, -(r.dueShift || 0)) // 이번 달에 처리하는 건 몇 월분인가 (labelYm)
    for (let k = -1; k <= alarmSpanMonths(a) + 2; k++) {
      const ym = shiftYm(first, k)
      if (!routineHasMonth(r, ym) || made.has(r.id + '|' + ym)) continue
      const base = cycleDue(r, ym)
      if (base < today) continue
      addAlarm(nameOf({ title: `${r.title} — ${Number(ym.slice(5, 7))}월분`, routineId: r.id }, today), a, base)
    }
  }
  // 같은 날 같은 알림 글(월세 셋의 "전표 작성")은 한 줄로: "전표 작성 3건 (D-7)"
  const groups = new Map()
  for (const h of hits) {
    const k = h.text + '|' + h.dd
    groups.set(k, [...(groups.get(k) || []), h])
  }
  const when = (dd) => (dd > 0 ? ` (D-${dd})` : dd === 0 ? ' (오늘)' : ` (${-dd}일 지남)`)
  const alarms = [...groups.values()].map((g) => {
    const h = g[0]
    const text = g.length > 1 ? `${h.text} ${g.length}건` : h.text === h.name ? h.name : `${h.name}: ${h.text}`
    return { text: text + when(h.dd), dd: h.dd, n: g.length }
  })
  alarms.sort((a, b) => a.dd - b.dd)

  // 밀린 일: 기한(기간이면 시작 전엔 시작일, 시작했으면 끝나는 날)이 지난 것. 오래된 것부터, 같으면 일반 메모 먼저.
  const late = []
  for (const m of live) {
    const at = m.due || (m.period ? (today < m.period.start ? m.period.start : m.period.end) : null)
    if (at && at < today) late.push({ m, days: diffDays(today, at) })
  }
  late.sort((a, b) => b.days - a.days || (a.m.routineId ? 1 : 0) - (b.m.routineId ? 1 : 0))

  const md = `${Number(today.slice(5, 7))}/${Number(today.slice(8, 10))}`
  const dow = DOW[new Date(dayNum(today) * 864e5).getUTCDay()]
  const head = `${md} (${dow})`
  const title =
    head +
    (todays.length ? ` 오늘 ${todays.length}건` : ' 오늘 일정 없음') +
    (late.length ? ` · 밀린 일 ${late.length}건` : '')

  const lines = []
  if (todays.length) lines.push('오늘 · ' + joinNames(todayNames))
  if (alarms.length) lines.push('알림 · ' + joinNames(alarms.map((a) => a.text), 2, 46))
  if (late.length) {
    const top = late[0]
    lines.push(
      `밀린 일 · ${nameOf(top.m, today)} (${top.days}일째)` + (late.length > 1 ? ` 외 ${late.length - 1}` : '')
    )
  }
  if (!lines.length) lines.push('할 일도 밀린 일도 없습니다')

  return { title, body: lines.join('\n'), counts: { today: todays.length, alarms: hits.length, late: late.length } }
}

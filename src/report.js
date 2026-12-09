// 주간보고 초안 (2026-12-07, 보고서 3단계의 첫 화면) — 개발노트 `주간보고 초안`.
// 메모를 분야별로 "이번 주 한 일 / 다음 주 할 일"로 나눈다. 화면(ReportView)과 "글로 복사"가 같이 쓴다.
// 주 = 목요일 ~ 수요일 (사용자 확정 — 회사 주간보고의 한 주).
import { addDays, todayStr } from './parser'
import { AREAS, AREA_LABEL, guessArea, areaSample } from './areas'
import { shortTitle } from './derive'

const dow = (s) => new Date(s + 'T00:00:00').getDay()
// 그 날이 든 주의 목요일
export const weekStartOf = (day) => addDays(day, -((dow(day) - 4 + 7) % 7))

const DOW = ['일', '월', '화', '수', '목', '금', '토']
export const md = (s) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`
export const mdw = (s) => `${md(s)} (${DOW[dow(s)]})`

// 완료 시각(UTC ISO)을 이 기기의 날짜로 — 아침 9시 전 완료가 전날로 잡히지 않게 (서버 시각은 UTC)
const localDay = (iso) => (iso ? todayStr(new Date(iso)) : null)

// 추정의 본보기 — 사용자가 정한 분야만 (store의 areaSamples와 같은 규칙)
export function reportSamples(memos, routines) {
  const out = []
  for (const m of memos) if (!m.routineId && m.area && !m.areaAuto) out.push(areaSample(m.title, m.area))
  for (const r of routines) if (!r.deleted && r.area) out.push(areaSample(r.title, r.area))
  return out
}

const inRange = (d, a, b) => !!d && d >= a && d <= b
const ORDER = [...AREAS.map(([a]) => a).filter((a) => a !== 'personal'), null]

// isDone(m) — 상세를 연 채 완료한 줄이 닫을 때까지 제자리에 있게 화면이 넘겨준다 (useHeldStatus)
export function buildWeekly({ memos, routines, samples, start, today, isDone = (m) => m.status === 'done' }) {
  const end = addDays(start, 6)
  const ns = addDays(start, 7)
  const ne = addDays(start, 13)
  const ruleById = new Map(routines.map((r) => [r.id, r]))

  // 분야: 정한 것 → 저장된 추정 → 지금 추정. set = 사용자가 정했나
  const areaCache = new Map()
  function areaOf(m) {
    if (areaCache.has(m.id)) return areaCache.get(m.id)
    let v
    if (m.routineId) {
      const r = ruleById.get(m.routineId)
      v = r && (r.area || r.areaNone)
        ? { area: r.area || null, set: true }
        : { area: guessArea(`${(r && r.group) || ''} ${(r && r.title) || m.title}`, samples), set: false }
    } else if (m.areaNone) v = { area: null, set: true } // 사용자가 미분류로 둔 것 — 다시 추정하지 않는다
    else if (m.area) v = { area: m.area, set: !m.areaAuto }
    else v = { area: guessArea(m.title, samples), set: false }
    areaCache.set(m.id, v)
    return v
  }

  const sec = new Map(ORDER.map((a) => [a, { area: a, done: [], next: [] }]))
  const put = (m, col, line) => {
    const { area } = areaOf(m)
    if (area === 'personal') return
    sec.get(sec.has(area) ? area : null)[col].push(line)
  }
  // 루틴 회차는 묶음(공과금·구미 …)별로 한 줄 — 한 주에 열몇 건이라 낱낱이 쓰면 보고서가 묻힌다
  const groups = new Map()
  const putCycle = (m, col, date, tag) => {
    const r = ruleById.get(m.routineId)
    const name = (r && (r.group || r.title)) || '루틴'
    const { area } = areaOf(m)
    if (area === 'personal') return
    const k = `${col}|${area}|${name}|${tag || ''}`
    if (!groups.has(k)) groups.set(k, { m, col, name, tag, items: [] })
    groups.get(k).items.push({ m, date })
  }

  let doneCount = 0
  let activeCount = 0
  for (const m of memos) {
    if (m.deleted) continue
    const done = isDone(m)
    // 한 일 ① 완료
    const cd = done ? localDay(m.completedAt) : null
    if (inRange(cd, start, end)) {
      doneCount++
      if (m.routineId) putCycle(m, 'done', cd)
      else put(m, 'done', { m, date: cd, amount: m.amount || 0 })
      continue
    }
    // 한 일 ② 매주 반복을 한 날 (repeatDone — 완료하면 다음 주로 굴러가서 완료로 안 남는다)
    const reps = (m.repeatDone || []).filter((x) => inRange(x.at, start, end))
    if (reps.length) {
      doneCount += reps.length
      put(m, 'done', { m, date: reps[reps.length - 1].at, repeat: reps.length })
    }
    // 한 일 ③ 진행 중 — 이 주에 적거나 체크한 진행 기록이 있는 열린 메모
    if (!done && !m.keep && !reps.length) {
      let last = null
      for (const h of m.history || []) {
        if (h.alarm || !h.text) continue
        const d = inRange(h.doneAt, start, end) ? h.doneAt : inRange(h.date, start, end) ? h.date : null
        if (d && (!last || d > last.d || (d === last.d && (h.ts || 0) >= (last.h.ts || 0)))) last = { d, h }
      }
      if (last) {
        activeCount++
        put(m, 'done', { m, date: last.d, sub: last.h.text, tag: 'active' })
      }
    }
    // 다음 주 할 일 — 다음 주(목~수)에 날짜가 걸린 것 + 지금 보는 주가 오늘 근처면 아직 안 끝난 앞의 일까지
    if (m.keep) continue
    const lastDay = m.due || (m.period && m.period.end)
    if (!lastDay) continue
    const firstDay = m.due || m.period.start
    const date = firstDay >= ns ? firstDay : lastDay
    let tag = null
    if (firstDay <= ne && lastDay >= ns) tag = done ? 'done' : ''
    else if (!done && lastDay < ns && ne >= today) tag = lastDay < today ? 'late' : ''
    if (tag === null) continue
    if (m.routineId) putCycle(m, 'next', date, tag)
    else put(m, 'next', { m, date, tag })
  }

  for (const g of groups.values()) {
    const items = g.items.sort((a, b) => (a.date < b.date ? -1 : 1))
    const first = items[0]
    if (items.length === 1) {
      put(first.m, g.col, { m: first.m, date: first.date, tag: g.tag || undefined, amount: first.m.amount || 0 })
      continue
    }
    const yms = [...new Set(items.map((x) => x.m.ym).filter(Boolean))]
    put(g.m, g.col, {
      group: g.name,
      key: `${g.col}|${g.name}|${g.tag || ''}`,
      items,
      date: first.date,
      tag: g.tag || undefined,
      month: yms.length === 1 ? `${Number(yms[0].slice(5, 7))}월분` : '',
      names: items.map((x) => shortTitle(x.m, x.m.ym)),
      amount: items.reduce((n, x) => n + (x.m.amount || 0), 0),
      routineIds: [...new Set(items.map((x) => x.m.routineId))],
    })
  }

  let amount = 0
  const sections = []
  for (const s of sec.values()) {
    if (!s.done.length && !s.next.length) continue
    s.done.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    s.next.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    s.amount = s.done.reduce((n, l) => n + (l.amount || 0), 0)
    amount += s.amount
    s.label = s.area ? AREA_LABEL[s.area] : '미분류'
    sections.push(s)
  }
  return { start, end, ns, ne, sections, doneCount, activeCount, amount, areaOf }
}

// ---------- 양식 칸에 붙여 넣을 글 (2026-12-09) ----------
// 회사 주간 업무 양식(표: 구분 | 금주 실적 | 계획 | 담당자)의 내 Part 칸 두 개에 그대로 붙여 넣는 모양.
// 사용자가 낸 보고서의 줄 모양을 따랐다 — 실적: "[분야]" 머리 + "할 일 – 결과 (12/1)", 진행 중인 건 맨 끝
// "[진행중]"에 모아서. 계획: 머리 없이 "할 일 – 12/7". 줄머리 기호("- ")는 안 붙인다(양식에 없다).
// 회사 양식 파일은 공개 저장소라 커밋하지 않는다 — 여기엔 칸 모양만. 개발노트 `주간보고 초안` ⑩
const won = (n) => (n > 0 ? n.toLocaleString('ko-KR') + '원' : '')
const firstLine = (s) => String(s || '').split('\n')[0].trim()
// 줄 제목 — 말머리는 뒤로("[전표]○○ 월세" → "○○ 월세 전표"), 루틴 회차의 "— 11월분"은 앞으로("11월 ○○").
// 양식에선 [ ]가 분야 머리라 줄 안의 [ ]는 헷갈린다
function formTitle(m) {
  let t = (m.title || '').trim()
  let month = ''
  const k = t.match(/\s*—\s*(\d{1,2})월분$/)
  if (k) {
    month = `${Number(k[1])}월 `
    t = t.slice(0, k.index).trim()
  }
  const tags = []
  t = t
    .replace(/^(\s*\[[^\]]*\]\s*)+/, (all) => {
      all.replace(/\[([^\]]*)\]/g, (_, x) => tags.push(x.trim()))
      return ''
    })
    .trim()
  const tail = tags.filter(Boolean).join('·')
  if (!t) return month + (tail || '제목 없음')
  return month + t + (tail ? ` ${tail}` : '')
}
const groupHead = (l) => `${l.group} ${l.items.length}건${l.month ? ` (${l.month})` : ''}: ${l.names.join(', ')}`

function doneLine(l) {
  if (l.group) return groupHead(l) + (l.amount ? ` – ${won(l.amount)}` : '')
  const t = formTitle(l.m)
  if (l.tag === 'active') return l.sub ? `${t} – ${firstLine(l.sub)}` : t
  const tail = [firstLine(l.m.result), won(l.amount || 0)].filter(Boolean).join(', ')
  return (tail ? `${t} – ${tail}` : t) + (l.repeat > 1 ? ` (${l.repeat}회)` : ` (${md(l.date)})`)
}

function planLine(l) {
  const when = l.tag === 'late' ? `지연(${md(l.date)})` : l.tag === 'done' ? `${md(l.date)} 완료` : md(l.date)
  return `${l.group ? groupHead(l) : formTitle(l.m)} – ${when}`
}

// col: 'done' = 금주 실적 칸, 'next' = 계획 칸
export function formText(r, col) {
  if (col === 'next') {
    // 날짜순, 밀린 것은 맨 끝
    const all = r.sections.flatMap((s) => s.next)
    const key = (l) => (l.tag === 'late' ? '1' : '0') + l.date
    return all
      .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
      .map(planLine)
      .join('\n')
  }
  const out = []
  const active = []
  for (const s of r.sections) {
    const lines = s.done.filter((l) => l.tag !== 'active')
    active.push(...s.done.filter((l) => l.tag === 'active'))
    if (lines.length) out.push(`[${s.area ? s.label : '기타'}]`, ...lines.map(doneLine))
  }
  if (active.length) out.push('[진행중]', ...active.map(doneLine))
  return out.join('\n')
}

import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { isWakeClick } from '../wakeClick'
import { fmtDate, fmtPeriod, memoStatus, STATUS_LABEL, diffDays, shortName, shortTitle, resultLine } from '../derive'
import { todayStr, addDays } from '../parser'
import {
  addMemo, updateMemo, setDayOrder, getMemos, purgeMemos,
  completeMemo, reopenMemo,
  routineHasMonth, ensureCycle, thisYm, blankTitle, labelYm, cycleDue,
  alarmItems, checkAlarm, uncheckAlarm, checkRoutineAlarm,
} from '../store'
import { holiday, holidayLabel } from '../holidays'
import MemoDetail, { ResultBlock } from '../components/MemoDetail'
import useIsNarrow from '../useIsNarrow'
import { subscribeMacro, getMacro, macroByDate } from '../macro'
import { weeklyAhead } from '../schedule'
import { takeCalJump } from '../calJump'
import useHeldStatus from '../useHeldStatus'

// 메모 조각을 다른 날짜로 — 드래그와 "이동" 버튼이 같이 쓴다.
// 기한→기한 이동 / 시작·만기 조각→그쪽 끝만 / 중간(기간) 조각→기간 전체 평행이동
function moveEvent(m, type, fromDate, targetDate) {
  if (!m || targetDate === fromDate) return
  if (type === 'due') {
    updateMemo(m.id, { due: targetDate })
  } else if (type === 'start' && m.period) {
    const [start, end] = targetDate <= m.period.end ? [targetDate, m.period.end] : [m.period.end, targetDate]
    updateMemo(m.id, { period: { start, end } })
  } else if (type === 'end' && m.period) {
    const [start, end] = targetDate >= m.period.start ? [m.period.start, targetDate] : [targetDate, m.period.start]
    updateMemo(m.id, { period: { start, end } })
  } else if (type === 'span' && m.period) {
    const delta = diffDays(targetDate, fromDate)
    updateMemo(m.id, { period: { start: addDays(m.period.start, delta), end: addDays(m.period.end, delta) } })
  }
}

const pad = (n) => String(n).padStart(2, '0')

// 날짜 조각 어휘는 딱 셋 (2026-08-03 2차 정리, 사용자: 시작·종료·마감이 계속 거슬림):
// 예정 = 단일 날짜 + 기간의 시작(시작은 예정에 흡수), 마감 = 기간의 끝, 기간 = 기간 중간.
// "시작·종료·만기" 표기와 깃발(⚑)은 전부 은퇴 — 마감은 어디서 왔든 같은 얼굴.
const TYPE = {
  due: ['예정', 'ev-due'],
  start: ['예정', 'ev-due'],
  end: ['마감', 'ev-end'],
  span: ['기간', 'ev-span'],
}

// 시간 정한 일정의 시각 — 하루짜리·시작 조각은 시작 시각, 끝 조각은 끝 시각 (2026-09-15).
// (마감 기능은 2026-09-15 없앴다 — "마감"은 이제 기간이 끝나는 날을 부르는 말로만 남는다)
const timeOf = (e) =>
  e.type === 'due' || e.type === 'start' ? e.m.time || '' : e.type === 'end' ? e.m.endTime || '' : ''

// 그 날짜의 진행기록 줄 — 있으면 제목 대신 보여준다 (예: 주간 식단 — 월요일 칸엔 월요일 메뉴)
const dayLine = (m, date) => {
  const h = (m.history || []).find((x) => x.date === date && x.text)
  return h ? h.text : null
}

// 메모탭의 "달력" 보기. memos = 검색이 적용된 목록(달력에도 필터가 먹는다).
export default function CalendarView({ memos, routines = [], dayOrder, onOpen, renderDetail, filtered, onDay, newRef, headExtra }) {
  const narrow = useIsNarrow()
  const t = new Date()
  const [y, setY] = useState(t.getFullYear())
  const [mo, setMo] = useState(t.getMonth())
  // 폰: 칸이 좁아 제목이 안 읽히므로, 처음부터 오늘이 선택돼 아래 목록으로 읽게 한다
  const [sel, setSel] = useState(() =>
    window.matchMedia('(max-width: 899px)').matches ? todayStr() : null
  )
  // 년월 고르기 — 제목을 누르면 그 아래에 펼쳐진다 (몇 달·몇 년 떨어진 달로 한 번에)
  const [pick, setPick] = useState(null) // 열려 있으면 { y } (고르는 중인 연도)
  const [dropTarget, setDropTarget] = useState(null)
  const [rowDrop, setRowDrop] = useState(null)
  // PC: 상세를 우측 목록 위에 자체 인라인으로 띄운다 (App 우측 패널 대신) —
  // 폰은 화면이 좁아 기존대로 누른 줄이 그 자리에서 펼쳐진다(onOpen/renderDetail)
  const [localOpenId, setLocalOpenId] = useState(null)
  const today = todayStr()
  // 방금 등록된 메모 — 상세에서 빈 제목에 이름이 붙으면, 제목 칸에서 그 날짜 칸으로 칩이
  // 날아가 앉고 한 번 번쩍한다. "등록됐다"의 증거는 확인 문구가 아니라 그게 제자리를 찾는 걸
  // 보는 것. 보드에서 카드를 끌어 옮길 때의 감각을 입력에도 준다. (2026-08-06)
  const [justReg, setJustReg] = useState(null)
  const [flyingId, setFlyingId] = useState(null)
  const regTimer = useRef(null)
  const flyRef = useRef(null)

  useEffect(() => {
    const on = (ev) => {
      const { id, from } = ev.detail || {}
      if (!id) return
      // 제목이 방금 바뀐 참이라 DOM에 아직 안 붙었을 수 있다 — 한 프레임 뒤에 찾는다
      requestAnimationFrame(() => {
        // 옛 데이터의 id가 어떤 모양이든 선택자가 깨져 화면이 죽지는 않게
        let chip = null
        try {
          chip = document.querySelector(`.cal-ev[data-mid="${id}"]`)
        } catch {
          /* 선택자로 못 쓰는 id */
        }
        // 칸 스크롤 아래에 숨어 있으면 연출이 안 보인다 — 보이는 데까지 끌어올리고 나서 잰다
        if (chip) chip.scrollIntoView({ block: 'nearest' })
        const flash = () => {
          clearTimeout(regTimer.current)
          setJustReg(id)
          regTimer.current = setTimeout(() => setJustReg(null), 1200)
        }
        // 날려 보내는 건 PC에서 칩이 실제로 보일 때만 — 폰 칩은 6px 색막대라 담을 게 없고,
        // 다른 달을 보고 있으면 앉을 자리가 아예 없다. 그럴 땐 번쩍임만.
        if (!chip || !from || narrow || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          flash()
          return
        }
        setFlyingId(id)
        requestAnimationFrame(() =>
          flyToChip(from, chip, () => {
            setFlyingId(null)
            flash()
          })
        )
      })
    }
    window.addEventListener('memo-registered', on)
    return () => {
      window.removeEventListener('memo-registered', on)
      clearTimeout(regTimer.current)
      if (flyRef.current) {
        flyRef.current.getAnimations().forEach((a) => {
          a.onfinish = null
          a.cancel()
        })
        flyRef.current.remove()
        flyRef.current = null
      }
    }
  }, [narrow])

  // 제목 칸 자리에서 출발해 달력 칸의 칩 자리로 날아가 앉는 유령 칩.
  // 칩 자리에 미리 놓고 출발점까지 밀어낸 뒤 제자리로 되돌리는 식(FLIP)이라 transform만 움직인다.
  // ⚠️ body에 zoom이 걸려 있어(--zoom) getBoundingClientRect 값은 배율이 섞인 좌표다.
  //    유령도 body 안에 놓으므로 좌표를 배율로 나눠 같은 공간으로 맞춘다.
  function flyToChip(from, chip, done) {
    const t = chip.getBoundingClientRect()
    if (!t.width || !t.height) return done()
    const z = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--zoom')) || 1
    const g = document.createElement('div')
    const tone = (chip.className.match(/ev-(due|end|span|start)\b/) || ['ev-due'])[0]
    g.className = 'cal-fly ' + tone
    g.textContent = chip.textContent || ''
    g.style.left = t.left / z + 'px'
    g.style.top = t.top / z + 'px'
    g.style.width = t.width / z + 'px'
    document.body.appendChild(g)
    flyRef.current = g

    const dx = (from.x - t.left) / z
    const dy = (from.y - t.top) / z
    const a = g.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(1.28)`, opacity: 0.55 },
        // 가운데를 살짝 띄워 곧게 긋지 않고 던지는 궤적으로
        {
          transform: `translate(${dx * 0.42}px, ${dy * 0.42 - 26}px) scale(1.12)`,
          opacity: 1,
          offset: 0.55,
        },
        { transform: 'translate(0, 0) scale(1)', opacity: 1 },
      ],
      { duration: 520, easing: 'cubic-bezier(.35,.02,.2,1)' }
    )
    const cleanup = () => {
      g.remove()
      if (flyRef.current === g) flyRef.current = null
    }
    a.onfinish = () => {
      cleanup()
      done()
    }
    a.oncancel = cleanup
  }

  // PC 진입 시 App 우측 패널은 닫아둔다 — 달력 우측 목록과 이중으로 뜨지 않게
  useEffect(() => {
    if (!narrow) onOpen(null)
  }, [narrow]) // eslint-disable-line react-hooks/exhaustive-deps

  // 제목·기록·설명이 모두 빈 "초안"(칸 + 로 만들었다가 안 쓴 것)은 완전히 지운다 (휴지통 안 남김)
  const discardIfEmptyDraft = (id) => {
    const m = getMemos().find((x) => x.id === id)
    if (m && !(m.title || '').trim() && (!m.history || m.history.length === 0) && !(m.desc || '').trim() && (!m.files || m.files.length === 0) && !m.keep) {
      purgeMemos([m.id])
    }
  }
  const closeLocal = () => {
    const id = localOpenId
    setLocalOpenId(null)
    if (id) discardIfEmptyDraft(id)
  }

  // 항목 열기: PC는 우측 목록 위 인라인(로컬), 폰은 기존 App 인라인
  const openDetail = (id) => {
    if (narrow) return onOpen(id)
    if (localOpenId === id) return closeLocal()
    if (localOpenId) discardIfEmptyDraft(localOpenId)
    setLocalOpenId(id)
  }
  const localOpen = !narrow && localOpenId ? memos.find((m) => m.id === localOpenId) : null
  // 줄 끝 ✓로 막 완료한 메모 — 그 줄 바로 아래에 결과 한 줄 칸만 띄운다(PC는 커서까지). Enter·Esc·바깥을
  // 누르면 닫힌다. 그동안 줄은 제자리. 2026-12-07엔 상세를 통째로 열었는데(사용자: "목록 끝 체크로 할 때는
  // 결과 칸이 잘 안 보인다") 상세가 목록을 덮어 불편하다고 해서(2026-12-09) 결과 칸만 남겼다. 예전 ✓는 아무것도
  // 안 열었다(2026-10-19). 개발노트 `완료 결과 한 줄` ⑥
  const [quickId, setQuickId] = useState(null)
  const quickRef = useRef(null)
  useEffect(() => {
    if (!quickId) return
    const off = (ev) => {
      if (isWakeClick()) return
      if (!quickRef.current || !quickRef.current.contains(ev.target)) setQuickId(null)
    }
    document.addEventListener('pointerdown', off)
    return () => document.removeEventListener('pointerdown', off)
  }, [quickId])
  const quickLine = (m) =>
    quickId === m.id && memoStatus(m) === 'done' ? (
      <div className="row-quick" ref={quickRef}>
        <ResultBlock memo={m} autoFocus={!narrow} onDone={() => setQuickId(null)} bare />
      </div>
    ) : null
  // 열려 있는 메모는 연 순간의 상태 자리에 — 완료해도 목록 맨 아래로 내려가지 않게 (useHeldStatus.js)
  const statusOf = useHeldStatus(
    (id) => quickId === id || localOpenId === id || (renderDetail ? renderDetail(id) : null)
  )

  // 밀린 일 (2026-12-08, 사용자: "날짜가 지났는데 못한 일을 오늘 날짜로 자동으로 옮기는 게 맞나" → 검토 후
  // "날짜는 그대로, 오늘 목록에만 같이 보여주기"로 결정). 날짜를 실제로 오늘로 바꾸면 "n일째"가 사라지고,
  // 매주 반복이 그 요일로 밀리고(다음 회차 = 지금 날짜 + 7일), 루틴 회차·보고서의 밀림·미룬 횟수가 틀어지고,
  // 기기마다 아침에 한꺼번에 고쳐 올려 동기화가 위험하다 — 재도입 금지. 개발노트 `밀린 일`.
  // 오늘을 고르면 목록 맨 위에 "밀린 일 n"(접힘 — 펼침은 이 기기에 기억). 줄을 달력 칸에 끌어 놓으면 그 날로 옮긴다.
  const lastDayOf = (m) => m.due || (m.period && m.period.end) || null
  const [lateOpen, setLateOpen] = useState(() => {
    try {
      return localStorage.getItem('cal-late-open') === '1'
    } catch {
      return false
    }
  })
  const toggleLate = () => {
    const v = !lateOpen
    setLateOpen(v)
    try {
      localStorage.setItem('cal-late-open', v ? '1' : '0')
    } catch {
      /* 저장 못 해도 지금 화면은 그대로 */
    }
  }

  function checkRow(m) {
    if (memoStatus(m) === 'done') return reopenMemo(m.id)
    // 매주 반복은 완료하면 다음 주로 넘어가기만 한다 — 결과 칸이 없으니 띄우지 않는다
    // 그 메모 상세가 이미 열려 있으면 상세의 결과 칸이 보이니 줄 아래 칸은 안 띄운다
    if ((m.repeat && m.due) || localOpenId === m.id) return completeMemo(m.id)
    statusOf.hold(m)
    setQuickId(m.id)
    completeMemo(m.id)
  }

  // 칸의 + — 그 날짜로 새 초안 메모를 만들고 상세를 연다 (보드 +와 같은 흐름)
  const newMemoOn = (date) => {
    if (localOpenId) discardIfEmptyDraft(localOpenId)
    const m = addMemo({ title: '', due: date })
    setSel(date)
    if (narrow) onOpen(m.id)
    else setLocalOpenId(m.id)
  }

  // 맨 위 검색칸과 잇기 (2026-11-17, 사용자: "18일을 고르고 위에 쓰면 18일에 등록돼야 하는데 17일에 됨").
  // 고른 날짜를 MemosView에 알려 주고(글에 날짜가 없으면 그 날로), 만든 메모는 칸의 +처럼
  // 이 달력 안에서 연다 — PC는 오른쪽 목록 위, 폰은 아래 목록의 그 줄. 그날로 선택도 옮긴다.
  useEffect(() => {
    if (onDay) onDay(sel)
  }, [sel]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onDay && onDay(null), []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!newRef) return
    newRef.current = (m) => {
      if (localOpenId) discardIfEmptyDraft(localOpenId)
      const date = m.due || (m.period && m.period.start)
      if (date) setSel(date)
      if (narrow) onOpen(m.id)
      else setLocalOpenId(m.id)
    }
    return () => {
      newRef.current = null
    }
  })

  // 날짜를 고르면 그날 목록을 보여주고, 열려있던 상세는 닫는다 (다른 날 상세가 위에 남지 않게)
  const selectDay = (date) => {
    if (localOpenId) discardIfEmptyDraft(localOpenId)
    setSel(date)
    setLocalOpenId(null)
  }

  // 왼쪽 메뉴의 작은 달력에서 누른 날로 — 그 달로 넘기고 그 날을 고른다 (2026-12-05, A안).
  // 달력이 막 뜬 참이면(다른 보기·화면에서 왔으면) 뜨자마자 맡겨 둔 날을 가져간다.
  const selectRef = useRef(selectDay)
  selectRef.current = selectDay
  useEffect(() => {
    const go = () => {
      const d = takeCalJump()
      if (!d) return
      setY(Number(d.slice(0, 4)))
      setMo(Number(d.slice(5, 7)) - 1)
      setPick(null)
      selectRef.current(d)
    }
    go()
    window.addEventListener('cal-jump', go)
    return () => window.removeEventListener('cal-jump', go)
  }, [])

  // PC: 우측 칸은 [닫힘 → 목록 → 상세] 3단계. 빈 곳 클릭·Esc는 한 단계씩 물러난다
  // (상세 → 목록 → 닫힘). 달력 칸·항목·우측 칸 안쪽을 누른 건 후퇴가 아니다.
  useEffect(() => {
    if (narrow || (!sel && !localOpenId)) return
    const KEEP =
      '.cal-cell, .cal-ev, .cal-period-chip, .cal-right, .cal-head, .cal-pick, .cal-periods, .cal-filter-note, .mv-head, .mv-new, .sidenav, .topbar, .update-bar, .undo-bar'
    const stepBack = () => {
      if (localOpenId) {
        discardIfEmptyDraft(localOpenId)
        setLocalOpenId(null)
      } else setSel(null)
    }
    const onDown = (e) => {
      if (isWakeClick()) return // 다른 창에서 돌아오며 누른 첫 클릭 — src/wakeClick.js
      if (e.target.closest && e.target.closest(KEEP)) return
      stepBack()
    }
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      const t = e.target
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return
      stepBack()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [narrow, sel, localOpenId])

  // 년월 고르기는 빈 곳을 누르거나 Esc로 닫힌다 (오른쪽 패널 후퇴와 별개로 이것부터 닫는다)
  useEffect(() => {
    if (!pick) return
    const onDown = (e) => {
      if (isWakeClick() || (e.target.closest && e.target.closest('.cal-pick, .cal-title'))) return
      setPick(null)
    }
    const onKey = (e) => e.key === 'Escape' && setPick(null)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [pick])

  // 상태 우선 정렬: 진행중 → 할일 → 완료는 맨 아래 (달력 칸·아래 날짜 목록 공통).
  // 드래그로 정한 순서는 같은 상태끼리 안에서만 갈린다 (2026-07-22)
  const ST_RANK = { active: 0, todo: 1, keep: 3, done: 4 }
  // 모르는 상태가 섞여도 정렬이 무너지지 않게 (빼기가 NaN이 되면 순서가 뒤죽박죽 된다)
  // 루틴이 자동으로 잡은 날(흐린 회차)은 확정된 할일 아래로 — 내가 정한 일·새로 쓴 일·진행중이
  // 위에 먼저 보이게 (2026-10-20 사용자: "확정 안 된 루틴 업무는 항상 하단으로")
  const stRank = (m) => {
    const st = statusOf(m)
    if (st === 'todo' && m.tentative) return 1.5
    return ST_RANK[st] ?? ST_RANK.todo
  }

  // 같은 상태 안에서는 시간 정한 일정이 먼저(시각 순), 하루 종일은 그 아래 드래그 순서 (2026-09-15)
  function orderedEvents(date, evs) {
    const order = (dayOrder && dayOrder[date]) || []
    const idx = (e) => {
      const i = order.indexOf(e.m.id)
      return i === -1 ? Number.MAX_SAFE_INTEGER : i
    }
    return [...evs].sort((a, b) => {
      const r = stRank(a.m) - stRank(b.m)
      if (r !== 0) return r
      const ta = timeOf(a)
      const tb = timeOf(b)
      if (ta || tb) {
        if (!ta) return 1
        if (!tb) return -1
        if (ta !== tb) return ta < tb ? -1 : 1
      }
      return idx(a) - idx(b)
    })
  }

  function reorder(date, evs, draggedId, targetId, after) {
    const ids = [...new Set(orderedEvents(date, evs).map((e) => e.m.id))].filter((id) => id !== draggedId)
    let pos = ids.indexOf(targetId)
    if (pos === -1) pos = ids.length
    else if (after) pos += 1
    ids.splice(pos, 0, draggedId)
    setDayOrder(date, ids)
  }

  // 폰의 ▲▼(한 칸씩 옮기기, 2026-08-26)는 2026-11-09 없앴다 — 사용자: "눌러서 드래그로 순서 바꾸면 되니까 필요없어".
  // 폰도 줄을 길게 눌러 끄는 위 reorder를 쓴다. 재도입 금지.

  function onDrop(targetDate, e) {
    e.preventDefault()
    setDropTarget(null)
    let data
    try {
      data = JSON.parse(e.dataTransfer.getData('text/plain'))
    } catch {
      return
    }
    const m = memos.find((x) => x.id === data.id)
    moveEvent(m, data.type, data.date, targetDate)
  }

  const events = useMemo(() => {
    const map = {}
    const push = (date, e) => {
      if (!date) return
      ;(map[date] = map[date] || []).push(e)
    }
    // 칸·목록엔 짧은 이름(루틴 회차 — derive의 shortTitle), 마우스를 올리면 전체 이름(full)
    const label = (m, d, withDay) => {
      const dl = withDay ? dayLine(m, d) : null
      return dl ? { text: dl, full: dl } : { text: shortTitle(m, d), full: m.title }
    }
    for (const m of memos) {
      if (m.due) push(m.due, { m, type: 'due', ...label(m, m.due, false) })
      if (m.period && m.period.start && m.period.end) {
        push(m.period.start, { m, type: 'start', ...label(m, m.period.start, true) })
        if (m.period.end !== m.period.start)
          push(m.period.end, { m, type: 'end', ...label(m, m.period.end, true) })
        const len = diffDays(m.period.end, m.period.start)
        if (len > 1 && len <= 31) {
          let d = addDays(m.period.start, 1)
          while (d < m.period.end) {
            push(d, { m, type: 'span', ...label(m, d, true) })
            d = addDays(d, 1)
          }
        }
      }
    }
    return map
  }, [memos])

  // 앞으로 올 달의 루틴 — 회차 메모를 미리 만들지 않고 달력에만 "예정 자리"로 그린다.
  // 회차를 미리 만들면 안 한 달이 오늘 화면·보드에 쌓여 화면을 덮는다(그래서 이번 달만 만든다).
  // 그래도 "루틴은 매월 보여야 한다"는 건 맞으므로, 달력이 규칙을 읽어 자리만 보여주고
  // 누르는 순간 진짜 회차가 생긴다. 검색 중일 땐 안 그린다 — 검색은 있는 것만 보는 자리다.
  // (2026-08-13)
  // 익월 발행(dueShift)이면 이 달에 그려야 할 것은 지난 달분이다 — 보고 있는 달에
  // "하는" 회차를 그린다 (2026-09-07)
  const ghostYm = (r) => labelYm(r, `${y}-${pad(mo + 1)}`)
  const ghosts = useMemo(() => {
    const vm = `${y}-${pad(mo + 1)}`
    if (filtered || vm <= thisYm()) return {}
    const made = new Set(memos.filter((m) => m.routineId && m.ym).map((m) => m.routineId + '|' + m.ym))
    const map = {}
    for (const r of routines) {
      const ym = labelYm(r, vm)
      if (blankTitle(r.title) || made.has(r.id + '|' + ym) || !routineHasMonth(r, ym)) continue
      const date = cycleDue(r, ym)
      ;(map[date] = map[date] || []).push(r)
    }
    return map
  }, [routines, memos, y, mo, filtered])

  // 매주 반복의 앞 회차 — 지금 예정일 뒤로 7일마다 "예정 자리"를 그린다 (2026-10-29, 사용자:
  // "매주로 만들었는데 다음 달에 표시가 안 된다"). 매주는 메모 하나가 완료할 때마다 다음 주로
  // 굴러가는 방식이라 앞 회차는 메모로 만들지 않는다 — 누르면 그 메모(지금 회차) 상세가 열린다.
  // 검색 중엔 안 그린다 (루틴 예정 자리와 같은 규칙).
  const weekly = useMemo(() => {
    if (filtered) return {}
    const from = `${y}-${pad(mo + 1)}-01`
    const to = `${y}-${pad(mo + 1)}-${pad(new Date(y, mo + 1, 0).getDate())}`
    const map = {}
    for (const m of memos) for (const d of weeklyAhead(m, from, to)) (map[d] = map[d] || []).push(m)
    return map
  }, [memos, y, mo, filtered])

  // 미리 알림 칩 — 보고 있는 달 안에서 날짜별로 (2026-09-15). 아직 회차가 없는 달의 루틴
  // 알림도 규칙에서 계산해 그린다. 검색 중엔 걸러진 메모에 붙은 것만(규칙 계산은 뺀다).
  const alarms = useMemo(() => {
    const from = `${y}-${pad(mo + 1)}-01`
    const to = `${y}-${pad(mo + 1)}-${pad(new Date(y, mo + 1, 0).getDate())}`
    const map = {}
    for (const it of alarmItems(memos, routines, from, to, { rules: !filtered })) {
      ;(map[it.date] = map[it.date] || []).push(it)
    }
    return map
  }, [memos, routines, y, mo, filtered])

  // 거시경제 일정 — 읽기 전용 참고 일정(메모가 아니다). 보고 있는 달만 꺼내 쓴다.
  // 검색 중엔 안 그린다 — 검색은 있는 것만 보는 자리다(루틴 예정 자리와 같은 규칙).
  const macroData = useSyncExternalStore(subscribeMacro, getMacro)
  const macro = useMemo(() => {
    if (filtered) return {}
    const from = `${y}-${pad(mo + 1)}-01`
    const to = `${y}-${pad(mo + 1)}-${pad(new Date(y, mo + 1, 0).getDate())}`
    return macroByDate(from, to)
  }, [macroData, y, mo, filtered])

  // 체크 — 아직 회차가 없는 달의 루틴 알림이면 그 달 회차를 만들면서 체크한다.
  // 매주 반복의 앞 회차 알림(ahead)은 미리보기라 체크하지 않는다 — 그 회차가 지금 회차가 되면 체크된다
  function toggleAlarm(it) {
    if (it.ahead) return
    if (it.memo) return it.done ? uncheckAlarm(it.memo.id) : checkAlarm(it.memo.id)
    checkRoutineAlarm(it.routine.id, it.ym)
  }

  // 알림 칩·줄을 누르면 그 일정의 상세가 열린다
  function openAlarm(it, date) {
    const m = it.memo || ensureCycle(it.routine.id, it.ym)
    if (!m) return
    setSel(date)
    openDetail(m.id)
  }

  // 미리 알림 칩 — 체크박스는 체크, 글자는 그 일정 상세 (폰은 색 막대만, 체크는 아래 목록에서).
  // 매주 반복의 앞 회차 알림(ahead)은 앞 회차 칩처럼 점선·흐리게, 체크박스는 잠근다
  function alarmChip(it, date) {
    return (
      <span
        key={'a' + it.key}
        className={'cal-ev ev-alarm' + (it.done ? ' ev-done' : '') + (it.ahead ? ' ev-tent' : '')}
        title={
          `미리 알림 — ${it.text} (${it.memo ? it.memo.title : it.routine.title} · ${fmtDate(it.base)})` +
          (it.ahead ? ' — 매주 반복 (지금 회차를 완료하면 체크할 수 있습니다)' : '')
        }
        onClick={(ev) => {
          ev.stopPropagation()
          openAlarm(it, date)
        }}
      >
        <input
          type="checkbox"
          checked={it.done}
          disabled={!!it.ahead}
          aria-label="미리 알림 체크"
          onClick={(ev) => ev.stopPropagation()}
          onChange={() => toggleAlarm(it)}
        />
        <span>{it.text}</span>
      </span>
    )
  }

  // 예정 자리를 누르면 그때 회차가 만들어지고 상세가 열린다
  function openGhost(r) {
    const ym = ghostYm(r)
    const m = ensureCycle(r.id, ym)
    if (m) {
      setSel(cycleDue(r, ym))
      openDetail(m.id)
    }
  }

  // 기간 띠 — 마감형이 아닌 기간 메모(31일 이하)는 칸마다 조각을 찍는 대신 칸 경계를
  // 넘어 쭉 이어진 밴드로 그린다 (구글 캘린더식, 2026-07-31 사용자 요청: 서류접수 기간 등).
  // 겹치는 기간은 레인을 나눠 같은 메모가 항상 같은 줄 높이에 오게 한다.
  // 레인은 상태 묶음별로 따로 채운다 (2026-08-11): 진행중 → 시작전은 칸 위(top),
  // 완료는 칸 맨 아래(done). 묶음끼리 레인을 섞어 쓰지 않으므로 끝난 띠가 남은 일 위로 안 올라온다.
  const bands = useMemo(() => {
    const byStart = (a, b) =>
      a.period.start < b.period.start ? -1 : a.period.start > b.period.start ? 1 :
      (a.createdAt || '').localeCompare(b.createdAt || '')
    const all = memos.filter(
      (m) =>
        m.period && m.period.start && m.period.end &&
        diffDays(m.period.end, m.period.start) <= 31
    )
    // 묶음을 순서대로 받아 앞 묶음이 위 레인을 차지하게 채운다.
    // 레인 재사용(겹치지 않으면 같은 줄)은 같은 묶음 안에서만.
    const pack = (groups) => {
      const laneEnd = [] // 레인별 마지막 만기 — 빈 레인부터 채운다
      const lanes = new Map()
      for (const g of groups) {
        const base = laneEnd.length
        for (const m of [...g].sort(byStart)) {
          let lane = -1
          for (let i = base; i < laneEnd.length; i++) {
            if (laneEnd[i] < m.period.start) {
              lane = i
              break
            }
          }
          if (lane === -1) {
            lane = laneEnd.length
            laneEnd.push(m.period.end)
          } else laneEnd[lane] = m.period.end
          lanes.set(m.id, lane)
        }
      }
      return { list: groups.flat(), lanes }
    }
    const done = all.filter((m) => memoStatus(m) === 'done')
    const doing = all.filter((m) => memoStatus(m) === 'active')
    const rest = all.filter((m) => !done.includes(m) && !doing.includes(m))
    return { top: pack([doing, rest]), done: pack([done]) }
  }, [memos])
  const isBanded = (id) => bands.top.lanes.has(id) || bands.done.lanes.has(id)

  // 그 날짜를 지나는 띠를 레인 순서대로 그린다. 빈 레인은 투명 칸으로 높이를 맞춰
  // 같은 메모가 옆 칸에서도 같은 줄에 오게 한다. laneN을 주면 그만큼 줄을 채운다
  // (칸 아래에 붙는 완료 묶음은 한 주 안에서 줄 수가 같아야 띠가 이어져 보인다).
  function bandLanes(grp, date, laneN) {
    const here = grp.list.filter((m) => m.period.start <= date && date <= m.period.end)
    const n =
      laneN != null
        ? laneN
        : here.length
          ? Math.max(...here.map((m) => grp.lanes.get(m.id))) + 1
          : 0
    const els = []
    for (let li = 0; li < n; li++) {
      const bm = here.find((x) => grp.lanes.get(x.id) === li)
      if (!bm) {
        els.push(<span key={'g' + li} className="cal-band cal-band-ghost" />)
        continue
      }
      const bst = memoStatus(bm)
      const isS = date === bm.period.start
      const isE = date === bm.period.end
      // 제목은 시작날과 매주 첫 칸(일요일)에만 — 띠가 길어도 어느 주에서든 이름이 보인다
      const btext = dayLine(bm, date) || (isS || new Date(date + 'T00:00').getDay() === 0 ? shortTitle(bm, date) : '')
      els.push(
        <span
          key={bm.id}
          className={
            'cal-band' + (isS ? ' b-s' : '') + (isE ? ' b-e' : '') +
            (bst === 'done' ? ' bd-done' : bst === 'active' ? ' bd-doing' : '')
          }
          title={bm.title}
          draggable
          onDragStart={(ev) => {
            // 시작·만기 칸을 끌면 그쪽 끝만, 중간을 끌면 기간 전체 평행이동 (조각 때와 동일)
            ev.dataTransfer.setData(
              'text/plain',
              JSON.stringify({ id: bm.id, type: isS ? 'start' : isE ? 'end' : 'span', date })
            )
            ev.dataTransfer.effectAllowed = 'move'
          }}
          onClick={(ev) => {
            ev.stopPropagation()
            setSel(date)
            openDetail(bm.id)
          }}
        >
          {btext}
        </span>
      )
    }
    return els
  }

  const startDow = new Date(y, mo, 1).getDay()
  const dim = new Date(y, mo + 1, 0).getDate()
  const cells = []
  for (let i = 0; i < startDow; i++) cells.push(null)
  for (let d = 1; d <= dim; d++) cells.push(d)

  // 완료 띠 묶음의 줄 수는 주(가로 한 줄) 단위로 정한다 — 그 주에 완료 띠가 없으면
  // 아예 안 그려 칸을 안 잡아먹고, 있으면 그 주의 모든 칸이 같은 줄 수를 가진다
  const doneLaneN = []
  for (let r = 0; r * 7 < cells.length; r++) {
    const ds = cells.slice(r * 7, r * 7 + 7).filter(Boolean).map((d) => `${y}-${pad(mo + 1)}-${pad(d)}`)
    let n = 0
    if (ds.length)
      for (const m of bands.done.list)
        if (m.period.start <= ds[ds.length - 1] && ds[0] <= m.period.end)
          n = Math.max(n, bands.done.lanes.get(m.id) + 1)
    doneLaneN.push(n)
  }

  const first = `${y}-${pad(mo + 1)}-01`
  const last = `${y}-${pad(mo + 1)}-${pad(dim)}`
  // 그 날짜에 걸쳐 있지만 칸에 조각이 없는 장기 기간 — 날짜 목록에 "기간 중"으로 끼워준다
  // ("이 달에 걸친 기간" 칩 줄은 2026-07-24 제거 — 검색이 그 자리를 대체)
  const longSpanning = (date) =>
    memos.filter(
      (m) =>
        m.period && m.period.start && m.period.end && m.status !== 'done' &&
        diffDays(m.period.end, m.period.start) > 31 &&
        m.period.start < date && date < m.period.end
    )
  // 날짜 목록의 "기간 중" 줄 (PC 날짜 목록·폰 월 목록 공용)
  const spanningRows = (date) =>
    longSpanning(date).map((m) => {
      // 폰: 누른 줄이 그 자리에서 상세로 바뀐다 (제목 중복 방지)
      const d = renderDetail ? renderDetail(m.id) : null
      return (
        <Fragment key={'ls' + m.id}>
          {d || (
            <div
              className={'row' + (memoStatus(m) === 'active' ? ' doing' : '') + (localOpenId === m.id ? ' row-sel' : '')}
              onClick={() => openDetail(m.id)}
            >
              <span className="badge ev-span">기간 중</span>
              <span className="row-title">
                {m.title} <span className="muted-inline">{diffDays(date, m.period.start) + 1}일차</span>
              </span>
            </div>
          )}
        </Fragment>
      )
    })

  // 달 이동은 전부 여기로 — 열려 있던 빈 초안·선택·고르기 창을 같이 정리한다
  function jumpTo(ny, nmo) {
    if (localOpenId) discardIfEmptyDraft(localOpenId)
    setY(ny)
    setMo(nmo)
    setSel(null)
    setLocalOpenId(null)
    setPick(null)
  }

  function move(n) {
    const nd = new Date(y, mo + n, 1)
    jumpTo(nd.getFullYear(), nd.getMonth())
  }

  // 밀린 일 — 오늘을 골랐을 때만. 날짜(하루짜리는 그날, 기간은 끝나는 날)가 지났고 안 끝난 것, 오래된 순.
  // 상세를 연 채 완료한 줄은 닫을 때까지 그대로(statusOf). 보관(날짜 없음)은 안 걸린다.
  const late =
    sel === today
      ? memos
          .filter((m) => {
            if (m.keep) return false
            const d = lastDayOf(m)
            return !!d && d < today && statusOf(m) !== 'done'
          })
          .sort((a, b) => (lastDayOf(a) < lastDayOf(b) ? -1 : lastDayOf(a) > lastDayOf(b) ? 1 : 0))
      : []

  // cal-open = 오른쪽에 목록·상세가 떠 있는 상태. 그때만 달력이 왼쪽으로 줄어든다
  // (평소엔 화면을 다 써서 칸 글자가 덜 잘린다 — 2026-08-11 사용자 지시)
  return (
    <div className={'view' + (!narrow ? ' cal-split' : '') + (!narrow && (sel || localOpen) ? ' cal-open' : '')}>
      <div className="cal-left">
      {filtered && (
        <div className="cal-filter-note">검색·필터 적용 중 — 걸러진 메모만 달력에 보입니다</div>
      )}
      <div className="cal-head">
        <button onClick={() => move(-1)}>‹</button>
        {/* 제목을 누르면 년월 고르기 — 몇 달 전·후로 한 번에 간다 (2026-08-13 사용자 요청) */}
        <button
          className={'cal-title' + (pick ? ' on' : '')}
          title="누르면 년·월을 고를 수 있습니다"
          onClick={() => setPick(pick ? null : { y })}
        >
          {y}년 {mo + 1}월
        </button>
        <button onClick={() => move(1)}>›</button>
        <button
          className="cal-today-btn"
          onClick={() => {
            // 이번 달로 이동 + 오늘 날짜 선택 — 이미 이번 달이어도 반응이 보이게
            setY(t.getFullYear())
            setMo(t.getMonth())
            selectDay(today)
          }}
        >
          오늘
        </button>
        {/* PC: 칸의 점 색 풀이 + 보기 고르기 아이콘 (검색칸이 왼쪽 메뉴로 가서 위쪽 줄이 없다, 2026-12-05 A안) */}
        {!narrow && (
          <span className="cal-legend" aria-hidden="true">
            <span className="lg lg-due">예정</span>
            <span className="lg lg-doing">진행중</span>
            <span className="lg lg-tent">루틴 자리</span>
          </span>
        )}
        {!narrow && headExtra}
      </div>
      {pick && (
        <div className="cal-pick">
          <div className="cal-pick-yr">
            <button onClick={() => setPick({ y: pick.y - 1 })} aria-label="이전 해">‹</button>
            <b>{pick.y}년</b>
            <button onClick={() => setPick({ y: pick.y + 1 })} aria-label="다음 해">›</button>
          </div>
          <div className="cal-pick-mo">
            {Array.from({ length: 12 }, (_, i) => (
              <button
                key={i}
                className={pick.y === y && i === mo ? 'on' : ''}
                onClick={() => jumpTo(pick.y, i)}
              >
                {i + 1}월
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="cal-grid">
        {['일', '월', '화', '수', '목', '금', '토'].map((d, i) => (
          <div key={d} className={'cal-dow' + (i === 0 ? ' sun' : i === 6 ? ' sat' : '')}>
            {d}
          </div>
        ))}
        {cells.map((d, i) => {
          if (d === null) return <div key={'e' + i} className="cal-cell blank" />
          const date = `${y}-${pad(mo + 1)}-${pad(d)}`
          // 공휴일·대체공휴일: 날짜를 빨갛게 + 이름표. 일요일 빨강·토요일 파랑은 요일 머리와 같은 규칙
          const hol = holiday(date)
          const dw = i % 7 // 칸 index = 열 = 요일 (0=일)
          // 띠로 그리는 기간 메모는 칸 조각(시작·중간·만기 칩)에서 뺀다 — 날짜 목록엔 그대로 남는다
          const evs = orderedEvents(date, events[date] || []).filter((e) => !isBanded(e.m.id))
          // 이 날짜를 지나는 띠들 — 남은 것(진행중·시작전)은 칸 위, 완료된 것은 칸 맨 아래
          const laneEls = bandLanes(bands.top, date)
          const doneLaneEls = bandLanes(bands.done, date, doneLaneN[Math.floor(i / 7)])
          // 칸에 들어가는 칩 수 어림 — 칩은 이제 전부 그리고 넘치면 스크롤이라,
          // 이 값은 "몇 개가 안 보이는지"(+N 표시)를 가늠하는 데만 쓴다.
          // 띠 한 줄은 칩 한 줄과 같은 20px, 완료 띠는 8px(≈0.4줄)이라 그만큼만 뺀다.
          // 폰은 칸이 66px 고정이라 예전대로 4줄 기준 (여기서 실제로 잘라 그린다).
          // 맨 위에 그리는 체크 안 한 미리 알림도 칩 한 줄씩 차지한다.
          const topAlarms = (alarms[date] || []).filter((it) => !it.done)
          const chipLimit = Math.max(
            1,
            (narrow ? 4 : 5) - laneEls.length - Math.ceil(doneLaneEls.length * 0.4) - topAlarms.length
          )
          return (
            <div
              key={date}
              className={
                'cal-cell' +
                (date === today ? ' cal-now' : '') +
                (sel === date ? ' cal-sel' : '') +
                (dropTarget === date ? ' cal-drop' : '') +
                (hol ? ' cal-hol' : '')
              }
              onClick={() => selectDay(date)}
              onDragOver={(e) => {
                e.preventDefault()
                setDropTarget(date)
              }}
              onDragLeave={() => setDropTarget((cur) => (cur === date ? null : cur))}
              onDrop={(e) => onDrop(date, e)}
              onWheel={(ev) => {
                // 날짜 숫자·띠 위에 마우스를 둬도 그 칸 목록이 굴러가게 — 칩 영역 위라면
                // 브라우저가 알아서 굴리므로 두 번 움직이지 않게 넘긴다
                const list = ev.currentTarget.querySelector('.cal-chips')
                if (!list || list.contains(ev.target)) return
                list.scrollTop += ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY
              }}
            >
              <div className="cal-cell-head">
                <span className={'cal-day' + (hol || dw === 0 ? ' d-red' : dw === 6 ? ' d-blue' : '')}>{d}</span>
                {hol && (
                  <span className="cal-holname" title={holidayLabel(date)}>
                    {hol.name}
                  </span>
                )}
              </div>
              {/* 칸 우측 상단 + — 그 날짜로 새 메모. PC에서 칸에 마우스를 올리면 나타난다 */}
              {!narrow && (
                <button
                  className="cal-cell-add"
                  title="이 날짜에 새 메모"
                  onClick={(ev) => {
                    ev.stopPropagation()
                    newMemoOn(date)
                  }}
                >
                  +
                </button>
              )}
              {laneEls}
              {/* 칩은 전부 그리고 넘치면 이 안에서만 스크롤된다 (칸에 마우스 올리고 휠).
                  띠(laneEls)는 칸 경계를 넘어 이어져야 해서 밖에 고정 — 같이 굴리면 옆 칸과 어긋난다 */}
              <div className="cal-chips-wrap">
              <div className="cal-chips">
              {/* 폰은 칸 높이가 내용에 따라 늘어나는 구조라 전부 그리면 주 줄이 통째로 커진다 —
                  폰은 예전처럼 자르고, 넘치는 건 날짜를 탭해 아래 목록에서 본다 */}
              {/* 체크 안 한 미리 알림은 칸 맨 위 — 일정이 많은 날 맨 아래에 묻혀 안 보였다
                  (2026-11-05, 주간보고 전날 알림). 보드에서 알림 뜬 일을 위로 올리는 것과 같은 뜻 */}
              {topAlarms.map((it) => alarmChip(it, date))}
              {(narrow ? evs.slice(0, chipLimit) : evs).map((e, j) => {
                const st = memoStatus(e.m)
                return (
                <span
                  key={j}
                  data-mid={e.m.id}
                  // 칸이 좁아 제목이 잘리는 건 어쩔 수 없다 — 마우스를 올리면 전체가 보이게
                  title={e.full || e.text}
                  className={
                    'cal-ev ' +
                    TYPE[e.type][1] +
                    (justReg === e.m.id ? ' ev-reg' : '') +
                    // 날아오는 동안엔 자리를 비워둔다 — 유령이 그대로 이 자리에 앉는다
                    (flyingId === e.m.id ? ' ev-incoming' : '') +
                    // 진행중인 메모는 보드 진행중과 같은 초록으로 — 굴러가는 중임이 달력에서도 보인다.
                    (st === 'done' ? ' ev-done' : st === 'active' ? ' ev-doing' : '') +
                    // 루틴이 자동으로 찍어둔 날 — 내가 잡은 약속과 구분되게 점선·흐리게 (2026-08-13)
                    (e.m.tentative ? ' ev-tent' : '')
                  }
                  draggable
                  onDragStart={(ev) => {
                    ev.dataTransfer.setData('text/plain', JSON.stringify({ id: e.m.id, type: e.type, date }))
                    ev.dataTransfer.effectAllowed = 'move'
                  }}
                  onClick={(ev) => {
                    ev.stopPropagation()
                    // 칩을 누르면 그 날짜를 선택하면서 우측에 상세를 연다
                    setSel(date)
                    openDetail(e.m.id)
                  }}
                >
                  {/* "예정 ·마감 " 글머리는 2026-08-11 뺐다 — 칸에서 세 글자를 잡아먹는데
                      종류는 이미 칩 색이 말한다(빨강=마감·파랑=예정·연보라=기간). 글자로 된
                      종류 표시는 오른쪽 날짜 목록의 배지와 상세에 그대로 있다. 깃발(⚑)을 뺀
                      것과 같은 정리 — 칸에는 제목이 한 글자라도 더. */}
                  {timeOf(e) && <b className="ev-time">{timeOf(e)}</b>}
                  {e.text}
                </span>
                )
              })}
              {/* 매주 반복의 앞 회차 — 흐린 "예정 자리". 누르면 그 메모 상세 (회차를 새로 만들지 않는다) */}
              {(weekly[date] || []).map((m) => (
                <span
                  key={'w' + m.id}
                  className="cal-ev ev-due cal-ghost ev-tent"
                  title={`${m.time ? m.time + ' ' : ''}${m.title} — 매주 반복 (지금 회차를 완료하면 이 날로 넘어옵니다)`}
                  onClick={(ev) => {
                    ev.stopPropagation()
                    setSel(date)
                    openDetail(m.id)
                  }}
                >
                  {m.time && <b className="ev-time">{m.time}</b>}
                  {m.title}
                </span>
              ))}
              {/* 앞으로 올 달의 루틴 — 아직 회차가 없는 "예정 자리". 누르면 그때 만들어진다 */}
              {(ghosts[date] || []).map((r) => (
                <span
                  key={'g' + r.id}
                  className="cal-ev ev-due cal-ghost ev-tent"
                  title={`${r.title} — 아직 만들지 않은 ${Number(ghostYm(r).slice(5, 7))}월분 (누르면 만들어집니다)`}
                  onClick={(ev) => {
                    ev.stopPropagation()
                    openGhost(r)
                  }}
                >
                  {shortName(r.title)}
                </span>
              ))}
              {/* 체크한 미리 알림은 맨 아래 (체크 안 한 것은 맨 위에 그렸다) */}
              {(alarms[date] || []).filter((it) => it.done).map((it) => alarmChip(it, date))}
              {/* 거시경제 일정 — 누를 것이 없는 참고 칩. 색은 하나로 조용하게 (2026-10-12) */}
              {(macro[date] || []).map((e) => (
                <span
                  key={'m' + e.id}
                  className="cal-ev ev-macro"
                  title={`${e.title}${e.time ? ` · ${e.time}` : ''}${e.note ? ` (${e.note})` : ''} — ${e.src}`}
                  onClick={(ev) => {
                    ev.stopPropagation()
                    setSel(date)
                  }}
                >
                  {e.time && <b className="ev-time">{e.time}</b>}
                  {e.title}
                </span>
              ))}
              </div>
              {/* 안 보이는 칩이 있다는 표시 — 마우스를 올리면(=굴릴 수 있으면) 비켜준다 */}
              {evs.length > chipLimit && <span className="cal-more">+{evs.length - chipLimit}</span>}
              </div>
              {/* 완료된 기간 띠는 칸 맨 아래 — 끝난 일이 남은 일 위에 앉지 않게 (2026-08-11).
                  한 주 안에서 칸 높이가 같으므로 아래에 붙여도 옆 칸과 줄이 이어진다 */}
              {doneLaneEls.length > 0 && <div className="cal-bands-done">{doneLaneEls}</div>}
            </div>
          )
        })}
      </div>
      </div>{/* cal-left */}
      {/* 우측 절반: 날짜를 고르면 그날 목록, 항목을 누르면 보드·표와 똑같은 도킹 패널이
          우측 절반을 덮는다 (2026-07-31 "셋 다 보드 기준" 통일). ×·빈 곳 클릭·Esc로
          상세→목록→닫힘 순으로 물러나고, 패널이 닫히면 밑의 목록이 그대로 드러난다. */}
      {(sel || localOpen) && (
        <div className="cal-right">
          {sel && (
        <div className="cal-detail">
          <div className="cal-detail-title">
            {fmtDate(sel)} ({['일', '월', '화', '수', '목', '금', '토'][new Date(sel + 'T00:00').getDay()]})
            {holiday(sel) && <span className="cal-hol-tag">{holidayLabel(sel)}</span>}
            {sel === today && <span className="ag-now">오늘</span>}
          </div>
          {/* 날짜 목록 위의 "바로 추가" 칸은 2026-11-09 없앴다 — 메모 화면 맨 위 검색칸이 새 메모 칸이다
              ("11/20 우미린 잔금" Enter). PC 칸의 + 는 그대로. 재도입 금지 */}
          {late.length > 0 && (
            <button
              type="button"
              className={'cal-late-head' + (lateOpen ? ' open' : '')}
              aria-expanded={lateOpen}
              onClick={toggleLate}
            >
              <span className="cal-late-caret" aria-hidden="true">{lateOpen ? '▾' : '▸'}</span>
              밀린 일 <b>{late.length}</b>
            </button>
          )}
          {lateOpen &&
            late.map((m) => {
              const d = renderDetail ? renderDetail(m.id) : null
              if (d) return <Fragment key={'late' + m.id}>{d}</Fragment>
              const day = lastDayOf(m)
              const done = memoStatus(m) === 'done'
              return (
                <Fragment key={'late' + m.id}>
                <div
                  className={
                    'row row-late' +
                    (done ? ' done' : '') +
                    (localOpenId === m.id ? ' row-sel' : '') +
                    (m.tentative ? ' row-tent' : '')
                  }
                  draggable
                  onDragStart={(ev) => {
                    // 달력 칸에 놓으면 그 날로 (칸의 onDrop → moveEvent). 목록 줄 순서 바꾸기(reorder)엔 안 걸린다
                    ev.dataTransfer.setData(
                      'text/plain',
                      JSON.stringify({ kind: 'late', id: m.id, date: day, type: m.due ? 'due' : 'end' })
                    )
                    ev.dataTransfer.effectAllowed = 'move'
                  }}
                  onClick={() => openDetail(m.id)}
                >
                  {done ? (
                    <span className="badge st-done">{STATUS_LABEL.done}</span>
                  ) : (
                    <span className="badge ev-end">{diffDays(today, day)}일째</span>
                  )}
                  <span className="row-title">
                    {m.time && <b className="ev-time">{m.time}</b>}
                    {shortTitle(m, today)}
                    {done && resultLine(m) && <span className="res-line">— {resultLine(m)}</span>}
                  </span>
                  <span className="row-date">
                    {Number(day.slice(5, 7))}/{Number(day.slice(8, 10))}
                  </span>
                  <span className="row-move" onClick={(ev) => ev.stopPropagation()}>
                    <button
                      className={'row-done' + (done ? ' on' : '')}
                      aria-label={done ? '완료 취소' : '완료'}
                      title={done ? '완료 취소' : '완료'}
                      onClick={() => checkRow(m)}
                    >
                      ✓
                    </button>
                  </span>
                </div>
                {quickLine(m)}
                </Fragment>
              )
            })}
          {(events[sel] || []).length === 0 && longSpanning(sel).length === 0 && !(alarms[sel] || []).length &&
            !(weekly[sel] || []).length && !(ghosts[sel] || []).length && (
            <div className="empty small">이 날짜에 걸린 기록이 없습니다</div>
          )}
          {orderedEvents(sel, events[sel] || []).map((e) => {
            // 폰: 누른 줄이 그 자리에서 상세로 바뀐다 (제목 중복 방지)
            const d = renderDetail ? renderDetail(e.m.id) : null
            if (d) return <Fragment key={e.m.id + e.type}>{d}</Fragment>
            return (
            <Fragment key={e.m.id + e.type}>
            <div
              className={
                'row' +
                (memoStatus(e.m) === 'done' ? ' done' : '') +
                (memoStatus(e.m) === 'active' ? ' doing' : '') +
                (localOpenId === e.m.id ? ' row-sel' : '') +
                (e.m.tentative ? ' row-tent' : '') +
                (rowDrop && rowDrop.id === e.m.id ? (rowDrop.after ? ' drop-below' : ' drop-above') : '')
              }
              draggable
              onDragStart={(ev) => {
                // type을 같이 담아서, 달력 칸에 떨어뜨리면 날짜 이동으로도 동작하게 한다
                ev.dataTransfer.setData(
                  'text/plain',
                  JSON.stringify({ kind: 'reorder', id: e.m.id, date: sel, type: e.type })
                )
                ev.dataTransfer.effectAllowed = 'move'
              }}
              onDragOver={(ev) => {
                ev.preventDefault()
                const r = ev.currentTarget.getBoundingClientRect()
                setRowDrop({ id: e.m.id, after: ev.clientY > r.top + r.height / 2 })
              }}
              onDragLeave={() => setRowDrop((cur) => (cur && cur.id === e.m.id ? null : cur))}
              onDrop={(ev) => {
                ev.preventDefault()
                const cur = rowDrop
                setRowDrop(null)
                let data
                try {
                  data = JSON.parse(ev.dataTransfer.getData('text/plain'))
                } catch {
                  return
                }
                if (data.kind !== 'reorder' || data.date !== sel || data.id === e.m.id) return
                reorder(sel, events[sel] || [], data.id, e.m.id, cur ? cur.after : false)
              }}
              onClick={() => openDetail(e.m.id)}
            >
              {/* 왼쪽 배지 하나로 통일: 완료된 줄은 종류 대신 회색 "완료", 아니면 예정·마감·기간.
                  진행중은 줄의 은은한 초록 바탕으로만 (2026-08-03) */}
              {memoStatus(e.m) === 'done' ? (
                <span className="badge st-done">{STATUS_LABEL.done}</span>
              ) : (
                <span className={'badge ' + TYPE[e.type][1]}>{TYPE[e.type][0]}</span>
              )}
              <span className="row-title">
                {timeOf(e) && <b className="ev-time">{timeOf(e)}</b>}
                {e.text}
                {memoStatus(e.m) === 'done' && resultLine(e.m) && <span className="res-line">— {resultLine(e.m)}</span>}
              </span>
              <span className="row-move" onClick={(ev) => ev.stopPropagation()}>
                {/* 바로 완료 — 상세는 안 열고 줄 아래에 결과 칸만(quickLine). 완료된 줄은 다시 누르면 되돌린다 */}
                <button
                  className={'row-done' + (memoStatus(e.m) === 'done' ? ' on' : '')}
                  aria-label={memoStatus(e.m) === 'done' ? '완료 취소' : '완료'}
                  title={memoStatus(e.m) === 'done' ? '완료 취소' : '완료'}
                  onClick={() => checkRow(e.m)}
                >
                  ✓
                </button>
              </span>
            </div>
            {quickLine(e.m)}
            </Fragment>
            )
          })}
          {spanningRows(sel)}
          {/* 매주 반복의 앞 회차 줄 — 폰: 누르면 이 자리에서 그 메모 상세가 펼쳐진다 */}
          {(weekly[sel] || []).map((m) => {
            const d = renderDetail ? renderDetail(m.id) : null
            if (d) return <Fragment key={'w' + m.id}>{d}</Fragment>
            return (
              <div
                key={'w' + m.id}
                className={'row row-ghost row-tent' + (localOpenId === m.id ? ' row-sel' : '')}
                title="매주 반복 — 지금 회차를 완료하면 이 날로 넘어옵니다"
                onClick={() => openDetail(m.id)}
              >
                <span className="badge ev-due">예정</span>
                <span className="row-title">
                  {m.time && <b className="ev-time">{m.time}</b>}
                  {m.title}
                </span>
                <span className="row-date">매주</span>
              </div>
            )
          })}
          {(ghosts[sel] || []).map((r) => (
            <div
              key={'g' + r.id}
              className="row row-ghost row-tent"
              title="아직 만들지 않은 회차 — 누르면 만들어집니다"
              onClick={() => openGhost(r)}
            >
              <span className="badge ev-due">예정</span>
              <span className="row-title">{shortName(r.title)}</span>
              <span className="row-date">루틴</span>
            </div>
          ))}
          {/* 미리 알림 줄 — 폰은 칸에 색 막대만 있으니 체크는 여기서 한다 */}
          {(alarms[sel] || []).map((it) => {
            const owner = it.memo || null
            // 폰: 그 일정이 이 날짜 목록에 줄로 없으면(알림 날 ≠ 일정 날) 여기서 상세를 펼친다
            const hasRow =
              owner &&
              ((events[sel] || []).some((e) => e.m.id === owner.id) || (lateOpen && late.some((x) => x.id === owner.id)))
            const d = owner && !hasRow && renderDetail ? renderDetail(owner.id) : null
            if (d) return <Fragment key={'a' + it.key}>{d}</Fragment>
            const dd = diffDays(it.base, sel)
            return (
              <div
                key={'a' + it.key}
                className={'row row-alarm' + (it.done ? ' done' : '') + (it.ahead ? ' row-tent' : '')}
                title={it.ahead ? '매주 반복 — 지금 회차를 완료하면 체크할 수 있습니다' : undefined}
                onClick={() => openAlarm(it, sel)}
              >
                <input
                  type="checkbox"
                  className="tl-check"
                  checked={it.done}
                  disabled={!!it.ahead}
                  aria-label="미리 알림 체크"
                  onClick={(ev) => ev.stopPropagation()}
                  onChange={() => toggleAlarm(it)}
                />
                <span className="badge ev-alarm">알림</span>
                <span className="row-title">
                  {it.text}{' '}
                  <span className="muted-inline">
                    {owner ? shortTitle(owner, sel) : shortName(it.routine.title)} · {dd > 0 ? `D-${dd}` : dd === 0 ? '당일' : `${-dd}일 지남`}
                  </span>
                </span>
              </div>
            )
          })}
          {/* 거시경제 일정 줄 — 시각(한국시간)과 출처를 같이 보여준다 */}
          {(macro[sel] || []).map((e) => (
            <div key={'m' + e.id} className="row row-macro">
              <span className="badge ev-macro">지표</span>
              <span className="row-title">
                {e.title}
                {e.note && <span className="muted-inline"> · {e.note}</span>}
              </span>
              <span className="row-date">{e.time ? `${e.time} · ${e.src}` : e.src}</span>
            </div>
          ))}
        </div>
          )}
          {localOpen && (
            <MemoDetail key={localOpen.id} memo={localOpen} onOpen={openDetail} onClose={closeLocal} />
          )}
        </div>
      )}
    </div>
  )
}

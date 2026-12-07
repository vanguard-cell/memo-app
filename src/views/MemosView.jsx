import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import CalendarView from './CalendarView'
import { peekCalJump } from '../calJump'
import { memoStatus, fmtDate, fmtPeriod, diffDays, STATUS_LABEL, dueAnchor, dueBadge, shortTitle, resultLine } from '../derive'
import { completeMemo, reopenMemo, updateMemo, setDayOrder, alarmItems, addMemo } from '../store'
import { todayStr, parse } from '../parser'
import useIsNarrow from '../useIsNarrow'
import { AREA_LABEL } from '../areas'
import { ICONS } from '../icons'

const pad = (n) => String(n).padStart(2, '0')

// 기한 배지(dueBadge)·기준일(dueAnchor)은 derive.js로 옮겼다 — 메모 상세의 일정 칸도 같은 배지를 쓴다 (2026-11-09)

function checkInfo(m) {
  const items = (m.history || []).filter((h) => h.type !== 'log')
  if (!items.length) return null
  const done = items.filter((h) => h.done).length
  return { label: `체크 ${done}/${items.length}`, complete: done === items.length, done, total: items.length }
}

// 체크 배지 색: 진행 중엔 초록, 완료된 메모는 회색 — 단 체크가 남은 채 완료된 건 노랑(놓친 건지 확인용)
const checkCls = (st, chk) => (st === 'done' ? (chk.complete ? 'b-gray' : 'b-amber') : 'b-teal')

// 오늘/마감·만기 요약 타일(시간 필터)은 2026-07-24 제거 — 급한 순서는 보드 정렬·D-n 배지 색으로 본다.

const byUpdated = (a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)

// 완료 목록은 "최근 완료한 순" — 나중에 체크를 만져도 순서가 안 튄다
const byCompleted = (a, b) =>
  ((a.completedAt || a.updatedAt) < (b.completedAt || b.updatedAt) ? 1 : -1)

// 공통 우선순위 정렬: 급한 순(밀림→오늘→D-n)이 항상 먼저 — 새로 던진 오늘 메모가 바로 위로 온다.
// 드래그로 정한 순서는 같은 D-day 안에서만 순서를 가른다. 보드·표·타임라인 공통.
const boardIdx = (dayOrder, col, id) => {
  const order = (dayOrder && dayOrder['board-' + col]) || []
  const i = order.indexOf(id)
  return i === -1 ? Number.MAX_SAFE_INTEGER : i
}

// 급한 순서도 배지와 같은 기준으로 센다 — 내일 시작하는 일이 D-3 무리에 파묻히지 않게
// 오늘 미리 알림이 뜬 일은 오늘 할 일처럼 위로 올린다 (alarmIds — 보드만 넘긴다, 2026-09-15)
const urgency = (m, today, alarmIds) => {
  const at = dueAnchor(m, today)
  const u = at ? diffDays(at, today) : Number.MAX_SAFE_INTEGER
  return alarmIds && alarmIds.has(m.id) ? Math.min(u, 0) : u
}

const prioSort = (dayOrder, col, today, alarmIds) => (a, b) =>
  urgency(a, today, alarmIds) - urgency(b, today, alarmIds) ||
  boardIdx(dayOrder, col, a.id) - boardIdx(dayOrder, col, b.id) ||
  byUpdated(a, b)

// ---------- 보드 ----------

const COLS = [
  ['todo', '할일'],
  ['active', '진행중'],
  ['done', '완료'],
]
const DONE_SHOWN = 8

// 폰: 펼친 상세에서 완료하면 그 메모가 접힌 '완료' 목록으로 빨려 들어가 상세가 사라졌다 —
// 결과 한 줄을 쓸 틈이 없었다 (2026-12-07). 상세가 열려 있는 동안은 연 순간의 칸에 붙잡아 두고,
// 닫으면 제자리(완료)로 간다. renderDetail(id)가 무언가를 돌려주면 = 그 메모가 지금 펼쳐져 있다.
// 정렬(urgency)은 상태를 안 보므로 칸 안의 자리도 그대로다.
function useHeldStatus(renderDetail) {
  const held = useRef(null) // { id, st }
  return (m) => {
    const st = memoStatus(m)
    if (!renderDetail || !renderDetail(m.id)) {
      if (held.current && held.current.id === m.id) held.current = null
      return st
    }
    if (!held.current || held.current.id !== m.id) held.current = { id: m.id, st }
    return held.current.st
  }
}

function Card({ m, col, today, onOpen, dropCls, onCardOver, onCardLeave, onCardDrop, alarm }) {
  const st = memoStatus(m)
  const badge = dueBadge(m, today)
  const chk = checkInfo(m)
  // 이번 달 회차는 "— 12월분" 꼬리까지 떼고, 지난달에 밀린 회차는 "— 11월분"이 남는다
  const short = shortTitle(m, today)
  const doneDate =
    st === 'done' && m.completedAt
      ? `${Number(m.completedAt.slice(5, 7))}.${Number(m.completedAt.slice(8, 10))}`
      : null
  // 기간 메모에 오늘 날짜 진행기록이 있으면 카드에 그 줄을 보여준다 (예: 오늘의 식단).
  // 오늘이 기간 안일 때만 — 오늘 추가한 일반 기록까지 걸려서
  // 아래 힌트 줄과 같은 내용이 두 번 보이던 버그 (2026-07-31)
  const dayLine =
    m.period && m.period.start <= today && today <= m.period.end
      ? (m.history || []).find((h) => h.date === today && h.text)
      : null
  // "다음 할 일" 흐린 힌트 줄은 2026-07-31 제거 — 실제로 안 읽게 되어 자리만 차지 (사용자 결정)
  return (
    <div
      className={'kb-card' + (st === 'done' ? ' kb-done' : '') + (m.tentative ? ' kb-tent' : '') + dropCls}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', JSON.stringify({ kind: 'board', id: m.id, st: col }))
        e.dataTransfer.effectAllowed = 'move'
      }}
      onDragOver={onCardOver}
      onDragLeave={onCardLeave}
      onDrop={onCardDrop}
      onClick={() => onOpen(m.id)}
      // 카드엔 짧은 이름(루틴 회차) — 전체 이름은 마우스를 올리면·상세에서
      title={short !== m.title ? m.title : undefined}
    >
      {/* D-배지(완료 카드는 완료 날짜)는 카드 우상단 고정(float) — 제목이 옆을 감아 흐른다.
          짧은 제목은 같은 줄, 긴 제목은 배지 아래로 자연스럽게 감겨서 배지가 혼자
          떨어지는 줄이 안 생긴다 (2026-07-31 flex 줄바꿈의 어색함 수정) */}
      <div className="kb-trow">
        {badge && <span className={'kb-badge ' + badge[0]}>{badge[1]}</span>}
        {doneDate && <span className="kb-done-date">완료 {doneDate}</span>}
        <span className={'kb-title' + (m.title ? '' : ' kb-untitled')}>{short || '제목 없음'}</span>
      </div>
      {dayLine && <div className="kb-dayline">{dayLine.text}</div>}
      {/* 완료 결과 한 줄 + 금액 (2026-12-07) */}
      {st === 'done' && resultLine(m) && <span className="res-line">{resultLine(m)}</span>}
      {/* 오늘 떠 있는 미리 알림 — 체크는 상세의 일정 칸이나 달력에서 (2026-09-15) */}
      {alarm && <div className="kb-alarm">알림 · {alarm.text}</div>}
      {chk && (
        <div className={'kb-prog-row' + (st === 'done' ? ' done' : '')}>
          <div className="kb-prog">
            <span style={{ width: `${Math.round((chk.done / chk.total) * 100)}%` }} />
          </div>
          <span className={'kb-chk' + (st === 'done' && !chk.complete ? ' warn' : '')}>
            {chk.done}/{chk.total}
          </span>
        </div>
      )}
    </div>
  )
}

function BoardView({ memos, routines = [], dayOrder, onOpen, onCompose, renderDetail }) {
  const today = todayStr()
  const narrow = useIsNarrow()
  const [over, setOver] = useState(null)
  const [rowDrop, setRowDrop] = useState(null)
  const [showDone, setShowDone] = useState(false)
  const [undo, setUndo] = useState(null)
  const undoTimer = useRef(null)

  // 완료 직후 몇 초간 하단에 "되돌리기"를 보여준다 — 실수로 눌러도 복구 가능
  function showUndo(label, fn) {
    clearTimeout(undoTimer.current)
    setUndo({ label, fn })
    undoTimer.current = setTimeout(() => setUndo(null), 6000)
  }

  // 열 이동: 완료 열이면 완료 처리(+되돌리기), 아니면 stage 지정 (완료였던 건 다시 연다)
  function moveTo(m, col) {
    if (!m || memoStatus(m) === col) return
    if (col === 'done') {
      if (m.repeat && m.due) {
        // 반복 메모: 완료 = 다음 주기로 — 되돌리기는 이전 예정일 복원
        // 끝낸 기록(repeatDone)·미룬 기록도 함께 되돌린다 — firstDue가 들어 있어 미룬 걸로 안 센다
        const prev = {
          due: m.due,
          stage: m.stage ?? null,
          repeatDone: m.repeatDone || [],
          firstDue: m.firstDue ?? null,
          dueMoves: m.dueMoves || 0,
        }
        completeMemo(m.id)
        showUndo(`'${m.title}' 다음 주기로`, () => updateMemo(m.id, prev))
      } else {
        completeMemo(m.id)
        showUndo(`'${m.title}' 완료`, () => reopenMemo(m.id))
      }
      return
    }
    if (m.status === 'done') reopenMemo(m.id)
    updateMemo(m.id, { stage: col })
  }

  const statusOf = useHeldStatus(narrow ? renderDetail : null)
  const by = { todo: [], active: [], done: [] }
  for (const m of memos) {
    const st = statusOf(m)
    if (by[st]) by[st].push(m)
  }

  // 오늘 떠 있는(아직 체크 안 한) 미리 알림 — 카드에 한 줄, 급한 순서에서 오늘 일처럼 위로
  const alarmBy = new Map()
  for (const it of alarmItems(memos, routines, today, today, { rules: false })) {
    if (!it.done && it.memo) alarmBy.set(it.memo.id, it)
  }

  by.todo.sort(prioSort(dayOrder, 'todo', today, alarmBy))
  by.active.sort(prioSort(dayOrder, 'active', today, alarmBy))
  by.done.sort(byCompleted)

  function reorderIn(col, draggedId, targetId, after) {
    const ids = by[col].map((x) => x.id).filter((id) => id !== draggedId)
    let pos = ids.indexOf(targetId)
    if (pos === -1) pos = ids.length
    else if (after) pos += 1
    ids.splice(pos, 0, draggedId)
    setDayOrder('board-' + col, ids)
  }

  function parseDrag(e) {
    try {
      const d = JSON.parse(e.dataTransfer.getData('text/plain'))
      return d.kind === 'board' ? d : null
    } catch {
      return null
    }
  }

  function dropOnCol(col, e) {
    e.preventDefault()
    setOver(null)
    setRowDrop(null)
    const data = parseDrag(e)
    if (!data) return
    moveTo(memos.find((m) => m.id === data.id), col)
  }

  // 카드 위에 놓으면: 같은 열이면 순서 바꾸기, 다른 열이면 그 자리로 이동
  function dropOnCard(col, target, e) {
    e.preventDefault()
    e.stopPropagation()
    const cur = rowDrop
    setOver(null)
    setRowDrop(null)
    const data = parseDrag(e)
    if (!data || data.id === target.id) return
    if (data.st !== col) moveTo(memos.find((m) => m.id === data.id), col)
    reorderIn(col, data.id, target.id, cur ? cur.after : false)
  }

  // 폰: 한 줄로 — 진행중 → 할일 순서로 쌓고, 완료는 아래 접힌 목록 (2026-12-04, 사용자 승인 — UI 개선 3번).
  // 예전 두 열(할일|진행중)은 반쪽 폭이라 제목이 서너 줄로 꺾였다. 2026-07-19에 세로로 쌓았다가
  // 진행중이 할일 밑으로 밀려 안 보인다는 지적을 받은 적이 있어 **진행중을 맨 위에** 둔다.
  // 열 이동은 체크(저절로 진행중)와 상세의 완료 동그라미로. 상세는 누른 카드 자리에서 펼쳐진다.
  if (narrow) {
    const section = (col, label) => (
      <>
        <div className="kb-head">
          <span className={'badge st-' + col}>{label}</span>
          <span className="kb-count">{by[col].length}</span>
          {onCompose && <button className="kb-add" title="이 칸에 새 메모" onClick={() => onCompose(col)}>+</button>}
        </div>
        {by[col].map((m) => {
          // 카드를 누르면 새 창이 아래 붙는 게 아니라, 카드 자리가 상세로 바뀐다 (제목 중복 방지)
          const d = renderDetail ? renderDetail(m.id) : null
          return (
            <Fragment key={m.id}>
              {d || <Card m={m} col={col} today={today} onOpen={onOpen} dropCls="" alarm={alarmBy.get(m.id)} />}
            </Fragment>
          )
        })}
      </>
    )
    return (
      <div>
        <div className="kb-flat">
          {section('active', '진행중')}
          {section('todo', '할일')}
          {by.todo.length + by.active.length === 0 && <div className="empty small">할일·진행중 메모가 없습니다</div>}
        </div>
        <button className="tlv-fold" onClick={() => setShowDone((v) => !v)}>
          완료 {by.done.length}건 {showDone ? '접기 ▴' : '펼치기 ▾'}
        </button>
        {showDone && (
          <div className="kbf-done">
            {by.done.slice(0, DONE_SHOWN).map((m) => {
              const d = renderDetail ? renderDetail(m.id) : null
              return (
                <Fragment key={m.id}>
                  {d || <Card m={m} col="done" today={today} onOpen={onOpen} dropCls="" />}
                </Fragment>
              )
            })}
            {by.done.length > DONE_SHOWN && (
              <div className="kb-more">외 {by.done.length - DONE_SHOWN}건 — 표에서 전체 보기</div>
            )}
          </div>
        )}
        {undo && (
          <div className="undo-bar">
            <span>{undo.label}</span>
            <button
              onClick={() => {
                undo.fn()
                clearTimeout(undoTimer.current)
                setUndo(null)
              }}
            >
              되돌리기
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="kb-grid-wrap">
      <div className="kb-grid">
        {COLS.map(([id, label]) => {
          const shown = id === 'done' ? by.done.slice(0, DONE_SHOWN) : by[id]
          return (
            <div
              key={id}
              className={'kb-col' + (over === id ? ' kb-over' : '')}
              onDragOver={(e) => {
                e.preventDefault()
                setOver(id)
              }}
              onDragLeave={() => setOver((cur) => (cur === id ? null : cur))}
              onDrop={(e) => dropOnCol(id, e)}
            >
              <div className="kb-head">
                <span className={'badge st-' + id}>{label}</span>
                <span className="kb-count">{by[id].length}</span>
                {onCompose && <button className="kb-add" title="이 칸에 새 메모" onClick={() => onCompose(id)}>+</button>}
              </div>
              {shown.map((m) => (
                <Fragment key={m.id}>
                  <Card
                    m={m}
                    col={id}
                    alarm={alarmBy.get(m.id)}
                    today={today}
                    onOpen={onOpen}
                    dropCls={rowDrop && rowDrop.id === m.id ? (rowDrop.after ? ' drop-below' : ' drop-above') : ''}
                    onCardOver={(e) => {
                      e.preventDefault()
                      const r = e.currentTarget.getBoundingClientRect()
                      setRowDrop({ id: m.id, after: e.clientY > r.top + r.height / 2 })
                    }}
                    onCardLeave={() => setRowDrop((cur) => (cur && cur.id === m.id ? null : cur))}
                    onCardDrop={(e) => dropOnCard(id, m, e)}
                  />
                  {/* 폰: 누른 카드 바로 아래에 상세 — 보드 맨 밑에 열리면 안 보인다 */}
                  {renderDetail && renderDetail(m.id)}
                </Fragment>
              ))}
              {id === 'done' && by.done.length > DONE_SHOWN && (
                <div className="kb-more">외 {by.done.length - DONE_SHOWN}건 — 표에서 전체 보기</div>
              )}
              {/* 칸 맨 아래 고스트 줄 — 그 칸 상태의 새 메모 (2026-07-30 시안, "여기로 끌어오기" 대체) */}
              {id !== 'done' && onCompose && (
                <button className="kb-ghost" onClick={() => onCompose(id)}>+ 항목 추가</button>
              )}
              {by[id].length === 0 && !onCompose && <div className="kb-empty">여기로 끌어오기</div>}
            </div>
          )
        })}
      </div>
      {undo && (
        <div className="undo-bar">
          <span>{undo.label}</span>
          <button
            onClick={() => {
              undo.fn()
              clearTimeout(undoTimer.current)
              setUndo(null)
            }}
          >
            되돌리기
          </button>
        </div>
      )}
    </div>
  )
}

// ---------- 표 ----------

// 컬럼 헤더가 곧 정렬·필터 (2026-07-30 시안): 제목·날짜·체크·작성일 클릭 = ▲→▼→해제,
// 상태 클릭 = 상태별 걸러 보기(전체→진행중→할일→보관→완료 순환). 별도 버튼 줄 없음.
const SORT_VAL = {
  title: (m) => (m.title || '').toLowerCase(),
  date: (m) => m.due || (m.period && m.period.end) || '9999-99-99',
  check: (m) => {
    const c = checkInfo(m)
    return c ? c.done / c.total : -1
  },
  created: (m) => m.createdAt || '',
}
const ST_ORDER = ['active', 'todo', 'keep', 'done']
const FILTER_CYCLE = [null, ...ST_ORDER]

function TableView({ memos, dayOrder, words, flat, onOpen, onCompose, renderDetail }) {
  const today = todayStr()
  const [sort, setSort] = useState(null) // { key, dir: 1(▲)|-1(▼) } — 정렬 중엔 그룹 대신 통짜
  const [stFilter, setStFilter] = useState(null)
  const [folded, setFolded] = useState(() => new Set())

  const statusOf = useHeldStatus(renderDetail)
  const shown = stFilter ? memos.filter((m) => memoStatus(m) === stFilter) : memos

  function clickSort(key) {
    setSort((s) => (!s || s.key !== key ? { key, dir: 1 } : s.dir === 1 ? { key, dir: -1 } : null))
  }

  function toggleFold(st) {
    setFolded((prev) => {
      const next = new Set(prev)
      if (next.has(st)) next.delete(st)
      else next.add(st)
      return next
    })
  }

  // 표시는 [그룹 머리줄 + 줄들] 묶음의 나열 — 정렬·flat이면 머리줄 없는 묶음 하나
  let sections
  if (sort) {
    const val = SORT_VAL[sort.key]
    const rows = [...shown].sort((a, b) => {
      const av = val(a)
      const bv = val(b)
      return (av < bv ? -1 : av > bv ? 1 : 0) * sort.dir || byUpdated(a, b)
    })
    sections = [{ st: null, items: rows }]
  } else if (flat) {
    // 만기 타일 등에서: 상태 구분 없이 가까운 날짜부터 촤르륵
    sections = [
      { st: null, items: [...shown].sort((a, b) => urgency(a, today) - urgency(b, today) || byUpdated(a, b)) },
    ]
  } else {
    // 진행중 → 할일 → 보관 → 완료 그룹. 진행중·할일 안에서는 보드와 같은 우선순위.
    const groups = { active: [], todo: [], keep: [], done: [] }
    for (const m of shown) groups[statusOf(m)].push(m)
    groups.active.sort(prioSort(dayOrder, 'active', today))
    groups.todo.sort(prioSort(dayOrder, 'todo', today))
    groups.keep.sort(byUpdated)
    groups.done.sort(byCompleted)
    sections = ST_ORDER.filter((st) => groups[st].length > 0).map((st) => ({ st, items: groups[st] }))
  }
  const total = sections.reduce((n, s) => n + s.items.length, 0)
  const arrow = (key) => (sort && sort.key === key ? (sort.dir === 1 ? ' ▲' : ' ▼') : '')

  const renderRow = (m) => {
    const st = memoStatus(m)
    const badge = dueBadge(m, today)
    const chk = checkInfo(m)
    const matched = words.length
      ? m.history.filter((h) => words.some((w) => h.text.toLowerCase().includes(w))).slice(0, 3)
      : []
    // 폰: 누른 줄이 그 자리에서 상세로 바뀐다 (제목 중복 방지)
    const d = renderDetail ? renderDetail(m.id) : null
    if (d) {
      return (
        <tr className="mv-detail-row" key={m.id}>
          <td colSpan={5}>{d}</td>
        </tr>
      )
    }
    return (
      <Fragment key={m.id}>
        <tr className={st === 'done' ? 'mv-done' : ''} onClick={() => onOpen(m.id)}>
          <td><span className={'badge st-' + st}>{STATUS_LABEL[st]}</span></td>
          <td className="mv-title">
            {m.title}
            {st === 'done' && resultLine(m) && <span className="res-line"> — {resultLine(m)}</span>}
          </td>
          <td className="mv-date">
            {m.period ? fmtPeriod(m.period) : m.due ? fmtDate(m.due) : ''}
            {m.time && <span className="ev-time"> {m.time}</span>}
            {badge && <span className={'kb-badge ' + badge[0]}> {badge[1]}</span>}
          </td>
          <td className="mv-date">
            {chk && <span className={'kb-badge ' + checkCls(st, chk)}>{chk.label}</span>}
          </td>
          <td className="mv-date">{fmtDate(m.createdAt.slice(0, 10))}</td>
        </tr>
        {matched.length > 0 && (
          <tr className="mv-hit">
            <td colSpan={5}>
              <div className="hit-lines">
                {matched.map((h, i) => (
                  <div key={i} className="hit-line">
                    <span>{fmtDate(h.date)}</span> {h.text}
                  </div>
                ))}
              </div>
            </td>
          </tr>
        )}
      </Fragment>
    )
  }

  return (
    <div className="mv-table-wrap">
      <table className="mv-table">
        <thead>
          <tr>
            <th
              className="mv-th"
              title="누르면 상태별로 걸러 봅니다 — 한 번씩 눌러 순환, 전체로 돌아옵니다"
              onClick={() =>
                setStFilter((cur) => FILTER_CYCLE[(FILTER_CYCLE.indexOf(cur) + 1) % FILTER_CYCLE.length])
              }
            >
              {stFilter ? `상태: ${STATUS_LABEL[stFilter]}` : '상태'} <span className="mv-filter-ic">▽</span>
            </th>
            <th className="mv-th" title="누르면 정렬 (다시 누르면 역순→해제)" onClick={() => clickSort('title')}>
              제목{arrow('title')}
            </th>
            <th className="mv-th" title="누르면 정렬 (다시 누르면 역순→해제)" onClick={() => clickSort('date')}>
              날짜·기간{arrow('date')}
            </th>
            <th className="mv-th" title="누르면 정렬 (다시 누르면 역순→해제)" onClick={() => clickSort('check')}>
              체크{arrow('check')}
            </th>
            <th className="mv-th" title="누르면 정렬 (다시 누르면 역순→해제)" onClick={() => clickSort('created')}>
              작성일{arrow('created')}
            </th>
          </tr>
        </thead>
        <tbody>
          {sections.map((sec) => (
            <Fragment key={sec.st || 'all'}>
              {sec.st && (
                <tr className="mv-group" onClick={() => toggleFold(sec.st)}>
                  <td colSpan={5}>
                    <span className="mv-group-chev">{folded.has(sec.st) ? '▸' : '▾'}</span>
                    {STATUS_LABEL[sec.st]}
                    <span className="mv-group-n">{sec.items.length}</span>
                  </td>
                </tr>
              )}
              {!(sec.st && folded.has(sec.st)) && sec.items.map(renderRow)}
            </Fragment>
          ))}
          {onCompose && (
            <tr className="mv-ghost" onClick={() => onCompose('todo')}>
              <td colSpan={5}>+ 항목 추가</td>
            </tr>
          )}
        </tbody>
      </table>
      {total === 0 && <div className="empty small">해당하는 메모가 없습니다.</div>}
    </div>
  )
}

// ---------- 타임라인 ----------

const TLV_GROUPS = [
  ['active', '진행중'],
  ['todo', '할일'],
  ['done', '완료'],
]

function TimelineView({ memos, dayOrder, onOpen, renderDetail }) {
  const t = new Date()
  const [y, setY] = useState(t.getFullYear())
  const [mo, setMo] = useState(t.getMonth())
  const [showDone, setShowDone] = useState(false)
  const statusOf = useHeldStatus(renderDetail)
  // 막대에 마우스를 올리면 진행기록이 작은 카드로 붙는다 (PC 전용)
  const [hover, setHover] = useState(null)
  const today = todayStr()
  const dim = new Date(y, mo + 1, 0).getDate()
  const first = `${y}-${pad(mo + 1)}-01`
  const last = `${y}-${pad(mo + 1)}-${pad(dim)}`
  const dayOf = (s) => Number(s.slice(8, 10))
  const todayDay = today >= first && today <= last ? dayOf(today) : null

  // 막대 구간: 기간 메모는 기간, 기록이 쌓인 메모는 실제 활동 구간
  // (첫 기록 ~ 마지막 기록·완료일, 진행중이면 오늘까지), 기록 없으면 기한 자리에 점
  const spanOf = (m) => {
    if (m.period && m.period.start && m.period.end) return [m.period.start, m.period.end]
    const dates = (m.history || []).map((h) => h.date).filter(Boolean)
    let s = dates.length ? dates.reduce((a, b) => (a < b ? a : b)) : null
    let e = dates.length ? dates.reduce((a, b) => (a > b ? a : b)) : null
    if (m.status === 'done') {
      const c = m.completedAt ? m.completedAt.slice(0, 10) : null
      if (c && (!e || c > e)) e = c
      if (!s) s = m.due || e
      if (!e) e = s
      return s ? [s, e] : null
    }
    // 할일(착수 전): 줄이 있어도 등록 시점으로 소급하지 않는다 — 현재 기한 자리에 점만.
    // 내일로/날짜로로 기한을 옮기면 점이 따라간다.
    if (memoStatus(m) !== 'active') return m.due ? [m.due, m.due] : null
    // 진행중(착수 후): 첫 기록부터 기한·오늘 중 늦은 쪽까지
    if (!s) return m.due ? [m.due, m.due] : null
    if (m.due && m.due > e) e = m.due
    if (today > e) e = today
    return [s, e]
  }

  // 라벨 밑 요약 줄: "7.8 ~ 진행중 · 체크 4/7" — 같은 제목이 여럿이어도 구분된다
  const md = (d) => `${Number(d.slice(5, 7))}.${Number(d.slice(8, 10))}`
  const subOf = (m, s, e) => {
    const chk = checkInfo(m)
    let range
    if (m.period) range = s === e ? md(s) : `${md(s)} ~ ${md(e)}`
    else if (m.status === 'done') range = s === e ? md(e) : `${md(s)} ~ ${md(e)}`
    else {
      // 미완료는 잡힌 날짜를 표기 — 시작점(첫 기록)이 앞서면 "7.10 ~ 예정 7.17"
      const due = m.due || e
      range = `예정 ${md(due)}`
      if (s < due) range = `${md(s)} ~ ${range}`
    }
    return range + (chk ? ` · ${chk.label}` : '')
  }

  const items = memos
    .filter((m) => !m.keep)
    .map((m) => {
      const sp = spanOf(m)
      return sp && { m, s: sp[0], e: sp[1] }
    })
    .filter((x) => x && x.s <= last && x.e >= first)
    .sort((a, b) => a.s.localeCompare(b.s))

  function move(n) {
    const d = new Date(y, mo + n, 1)
    setY(d.getFullYear())
    setMo(d.getMonth())
  }

  const cols = { display: 'grid', gridTemplateColumns: `repeat(${dim}, 1fr)` }

  return (
    <div>
      <div className="cal-head">
        <button onClick={() => move(-1)}>‹</button>
        <span className="cal-title">{y}년 {mo + 1}월</span>
        <button onClick={() => move(1)}>›</button>
        <button
          className="cal-today-btn"
          onClick={() => {
            setY(t.getFullYear())
            setMo(t.getMonth())
          }}
        >
          오늘
        </button>
      </div>
      <div className="tlv-wrap">
        <div className="tlv">
          <div className="tlv-row">
            <div className="tlv-label" />
            <div className="tlv-hd" style={cols}>
              {Array.from({ length: dim }, (_, i) => i + 1).map((d) => (
                <span key={d} className={'tlv-d' + (d === todayDay ? ' tlv-today' : '')}>
                  {d === 1 || d % 5 === 0 || d === todayDay ? d : ''}
                </span>
              ))}
            </div>
          </div>
          {TLV_GROUPS.map(([gid, glabel]) => {
            const rows = items.filter((x) => statusOf(x.m) === gid)
            if (!rows.length) return null
            // 진행중·할일은 보드와 같은 우선순위, 완료는 최근 완료순
            const cmp =
              gid === 'done'
                ? (a, b) => byCompleted(a.m, b.m)
                : (a, b) => prioSort(dayOrder, gid, today)(a.m, b.m)
            rows.sort(cmp)
            const folded = gid === 'done' && !showDone
            return (
              <Fragment key={gid}>
                {gid === 'done' ? (
                  <button className="tlv-fold" onClick={() => setShowDone((v) => !v)}>
                    완료 {rows.length}건 {showDone ? '접기 ▴' : '펼치기 ▾'}
                  </button>
                ) : (
                  <div className="tlv-grp">
                    <span className={'badge st-' + gid}>{glabel}</span>
                    <span className="kb-count">{rows.length}</span>
                  </div>
                )}
                {!folded &&
                  rows.map(({ m, s, e }) => {
                    const st = memoStatus(m)
                    const sd = s < first ? 1 : dayOf(s)
                    const ed = e > last ? dim : dayOf(e)
                    // 폰: 누른 줄이 그 자리에서 상세로 바뀐다
                    const d = renderDetail ? renderDetail(m.id) : null
                    if (d) return <Fragment key={m.id}>{d}</Fragment>
                    return (
                      <Fragment key={m.id}>
                        <div className="tlv-row">
                          <div className="tlv-label" onClick={() => onOpen(m.id)} title={m.title}>
                            <span className={'tlv-dot tlv-' + st} />
                            <span className="tlv-lwrap">
                              <span className="tlv-title">{m.title}</span>
                              <span className="tlv-sub">{subOf(m, s, e)}</span>
                            </span>
                          </div>
                          <div className="tlv-days" style={cols}>
                            {todayDay && <span className="tlv-guide" style={{ gridColumn: `${todayDay} / ${todayDay + 1}` }} />}
                            <span
                              className={'tlv-bar tlv-' + st}
                              style={{ gridColumn: `${sd} / ${ed + 1}` }}
                              onClick={() => onOpen(m.id)}
                              onMouseEnter={(ev) => setHover({ m, s, e, x: ev.clientX, y: ev.clientY })}
                              onMouseLeave={() => setHover(null)}
                            />
                          </div>
                        </div>
                      </Fragment>
                    )
                  })}
              </Fragment>
            )
          })}
          {items.length === 0 && <div className="empty small">이 달에 걸린 메모가 없습니다.</div>}
        </div>
      </div>
      {hover && (() => {
        const lines = hover.m.history || []
        const shown = lines.slice(-8)
        const chk = checkInfo(hover.m)
        const below = hover.y < window.innerHeight * 0.55
        return (
          <div
            className="tlv-tip"
            style={{
              left: Math.min(hover.x + 14, window.innerWidth - 350),
              top: below ? hover.y + 16 : hover.y - 12,
              transform: below ? 'none' : 'translateY(-100%)',
            }}
          >
            <div className="tlv-tip-title">{hover.m.title}</div>
            <div className="tlv-tip-sub">
              {fmtDate(hover.s)}
              {hover.s !== hover.e && ` ~ ${fmtDate(hover.e)}`}
              {chk && ` · ${chk.label}`}
            </div>
            {shown.map((h, i) => (
              <div key={i} className={'tlv-tip-line' + (h.done ? ' done' : '')}>
                <span className="d">{fmtDate(h.date)}</span>
                <span>{h.text}</span>
              </div>
            ))}
            {lines.length > 8 && <div className="tlv-tip-more">위 {lines.length - 8}줄 생략 — 누르면 전체</div>}
            {lines.length === 0 && <div className="tlv-tip-more">진행 기록 없음</div>}
          </div>
        )
      })()}
    </div>
  )
}

// ---------- 메모탭 ----------

// 분야 거르기 칸("전체 분야")은 2026-11-09 사용자 요청으로 없앴다 — 분야로 보고 싶으면 검색칸에
// 분야 이름("소방")을 치면 된다(검색이 분야 이름도 본다). 재도입 금지.

const VIEWS = [
  ['board', '보드', ICONS.board],
  ['calendar', '달력', ICONS.calendar],
  ['table', '표', ICONS.table],
  ['timeline', '타임라인', ICONS.timeline],
]

// 보기 고르기 (2026-11-09, 사용자: "보드/달력/표/타임라인을 아이콘 하나로 줄인 다음에 클릭하면
// 고르는 화면이 나오게"). 아이콘은 **지금 보기의 그림**이라 어느 보기인지 바로 보인다. 누르면 그 밑에
// 작은 목록이 붙는다(화면을 덮는 창이 아니다). 바깥을 누르거나 Esc면 닫힌다.
function ViewPicker({ view, onPick }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false)
    }
    // Esc는 목록만 닫는다 — 열린 상세까지 같이 닫히지 않게 먼저 받아서 멈춘다
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open])
  const cur = VIEWS.find(([id]) => id === view) || VIEWS[0]
  return (
    <div className="mv-view" ref={ref}>
      <button
        type="button"
        className={'mv-view-btn' + (open ? ' on' : '')}
        title={`보기 바꾸기 — 지금: ${cur[1]}`}
        aria-label={`보기 바꾸기 (지금: ${cur[1]})`}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {cur[2]}
      </button>
      {open && (
        <div className="mv-view-menu" role="menu">
          {VIEWS.map(([id, label, icon]) => (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={view === id}
              className={'mv-view-item' + (view === id ? ' on' : '')}
              onClick={() => {
                onPick(id)
                setOpen(false)
              }}
            >
              <span className="mv-view-ic">{icon}</span>
              {label}
              {view === id && <span className="mv-view-check">{ICONS.check}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// 검색칸에 친 글로 새 메모를 만들 때의 제목·날짜 (2026-11-05).
// 날짜는 제목에서 뗀다(핵심 컨셉 1 — migrate()와 같은 규칙): "11/20 우미린 잔금" → 11/20 · "우미린 잔금",
// "11/20~11/22 교육" → 기간, "11/30까지" → 그날 하루. 날짜가 없으면 today(달력에서 날짜를 골랐으면
// 그 날 — 2026-11-17). 시각은 addMemo가 뗀다.
function draftFromSearch(text, today) {
  const p = parse(text)
  const title = p.cleaned || text
  if (p.period && p.deadline) return { title, due: p.period.end }
  if (p.period) return { title, period: p.period }
  return { title, due: p.due || today }
}

const md = (s) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`
function draftWhen(d, today) {
  if (d.period) return `${md(d.period.start)}~${md(d.period.end)}`
  return d.due === today ? '오늘' : md(d.due)
}

export default function MemosView({ memos, routines = [], dayOrder, onOpen, onCompose, renderDetail }) {
  const [q, setQ] = useState('')
  const searchRef = useRef(null)
  // 폰은 들어올 때 항상 달력부터 (2026-11-09, 그전엔 보드부터 — 2026-07-19) — 마지막 보기 기억은 PC만
  const [view, setView] = useState(() =>
    window.matchMedia('(max-width: 899px)').matches
      ? 'calendar'
      : localStorage.getItem('memo-view') || 'board'
  )
  const today = todayStr()
  // 달력 보기에서 고른 날짜 — 글에 날짜가 없으면 새 메모가 이 날로 간다 (2026-11-17).
  // 만든 메모를 여는 것도 달력에 맡긴다(calNew — PC는 달력 오른쪽, 폰은 아래 목록의 그 줄)
  const [calDay, setCalDay] = useState(null)
  const calNew = useRef(null)
  const baseDay = (view === 'calendar' && calDay) || today
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  // 루틴 회차는 루틴의 분야를 따른다 (store의 areaOf와 같은 규칙 — 여기선 받은 routines로 본다)
  const areaByRule = new Map(routines.map((r) => [r.id, r.area || null]))
  const aOf = (m) => (m.routineId ? areaByRule.get(m.routineId) || null : m.area || null)

  // 검색만 적용된 목록 — 달력 보기는 타일(시간) 필터를 무시한다 (달력 자체가 시간 화면이라 겹치면 텅 비어 보임)
  const searchList = memos.filter((m) => {
    if (!words.length) return true
    // 시각도 검색에 걸리게 — 제목 앞의 "11:00"을 시간 칸으로 옮긴 뒤에도 "11:00"으로 찾아진다.
    // 분야 이름도 걸리게 — "소방"으로 치면 제목에 소방이 없어도 소방 분야 메모가 나온다 (2026-11-06)
    // 완료 결과·금액도 — "히터"·"180,000"으로 찾아진다 (2026-12-07)
    const hay = [m.title, m.time, m.endTime, m.desc, m.result, m.amount && m.amount.toLocaleString('ko-KR'), m.amount, AREA_LABEL[aOf(m)], ...m.history.map((h) => h.text)]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
    return words.every((w) => hay.includes(w))
  })
  const list = searchList

  // 검색칸 = 새 메모 칸 (2026-11-05, 사용자: "앱을 켜면 메모 입력이 아니라 검색이 먼저 뜬다").
  // 칸을 늘리지 않고 검색칸 하나로 — 치면 비슷한 메모가 아래에 걸러져 보이고(같은 건이면 거기에 이어 쓰기),
  // 아니면 Enter로 새 메모. 만든 뒤 칸을 비우고 상세를 연다. 예전 "던지기 입력"(별도 칸, 7/24 제거)과 다르다.
  const typed = q.trim()
  const draft = typed ? draftFromSearch(typed, baseDay) : null
  // 글자는 칸에서 직접 읽는다 — 한글 마지막 글자가 막 완성된 순간엔 q가 아직 한 박자 늦을 수 있다
  function addFromSearch() {
    const text = (searchRef.current ? searchRef.current.value : q).trim()
    if (!text) return
    const m = addMemo(draftFromSearch(text, baseDay))
    setQ('')
    if (view === 'calendar' && calNew.current) calNew.current(m)
    else onOpen(m.id)
  }

  function pick(v) {
    setView(v)
    localStorage.setItem('memo-view', v)
  }

  // PC: 검색칸(= 새 메모 칸)은 왼쪽 메뉴 맨 위에 산다 (2026-12-05, A안 — 사용자: "A가 깔끔하네").
  // 상태·Enter 처리는 여기 그대로 두고 그리는 자리만 메뉴의 #side-search로 옮긴다(portal).
  // 폰은 지금처럼 화면 위쪽 줄.
  const narrow = useIsNarrow()
  const [sideSlot, setSideSlot] = useState(null)
  // layout effect — 화면에 그리기 전에 자리를 찾아서, 위쪽 줄에 검색칸이 한 번 번쩍 뜨지 않게
  useLayoutEffect(() => {
    setSideSlot(narrow ? null : document.getElementById('side-search'))
  }, [narrow])

  // 메뉴의 작은 달력에서 날짜를 누르면 달력 보기로 (그 날로 가는 건 CalendarView가 한다)
  useEffect(() => {
    const on = () => {
      if (peekCalJump()) pick('calendar')
    }
    on()
    window.addEventListener('cal-jump', on)
    return () => window.removeEventListener('cal-jump', on)
  }, [])

  // 보드에는 보관 메모가 안 나오므로, 검색 중이면 걸린 것들을 아래에 따로 보여준다
  const keepHits = view === 'board' && words.length ? list.filter((m) => memoStatus(m) === 'keep') : []

  /* 검색칸 오른쪽 × — 한 번에 지운다. 폰은 한 글자씩 지우기가 특히 번거롭다 (2026-08-07).
     지운 뒤에도 커서를 칸에 남겨둬서 키보드가 닫히지 않고 바로 다시 칠 수 있다.
     Enter = 새 메모는 form 제출로 받는다 (2026-11-09, 사용자: "엔터치면 바로 저장되게").
     keydown의 Enter는 한글을 치던 중이면 첫 번째가 글자 맺기로 먹혀서(특히 폰) 두 번 눌러야 했다 —
     form 제출은 브라우저가 글자를 맺은 뒤 한 번만 보내준다(검색 사이트들이 쓰는 길). */
  const searchForm = (
        <form
          className="mv-searchwrap"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault()
            addFromSearch()
          }}
        >
          <input
            ref={searchRef}
            className="search-input mv-search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            // PC는 앱을 열면 바로 칠 수 있게 커서를 둔다. 폰은 키보드가 화면을 덮으니 한 번 눌러서
            autoFocus={!window.matchMedia('(max-width: 899px)').matches}
            autoComplete="off"
            onKeyDown={(e) => {
              if (e.key === 'Escape' && q) {
                e.stopPropagation()
                setQ('')
              }
            }}
            placeholder="검색 · 새 메모"
          />
          {q && (
            <button
              type="button"
              className="mv-search-x"
              title="검색어 지우기 (Esc)"
              aria-label="검색어 지우기"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setQ('')
                if (searchRef.current) searchRef.current.focus()
              }}
            >
              ×
            </button>
          )}
        </form>
  )
  const newLine = draft && (
    <button className="mv-new" onClick={addFromSearch}>
      <span className="mv-new-plus">＋</span>
      <span className="mv-new-t">‘{draft.title}’ 새 메모로 추가</span>
      <span className="mv-new-k">
        {draftWhen(draft, today)} · {list.length ? `비슷한 메모 ${list.length}건 ↓` : '같은 메모 없음'}
        <span className="mv-new-enter"> · Enter</span>
      </span>
    </button>
  )
  const picker = <ViewPicker view={view} onPick={pick} />
  const viewLabel = (VIEWS.find(([id]) => id === view) || VIEWS[0])[1]

  return (
    <div className="view">
      {sideSlot ? (
        <>
          {createPortal(
            <div className="side-search-in">
              {searchForm}
              {newLine}
            </div>,
            sideSlot
          )}
          {/* PC 위쪽 줄 — 검색칸이 메뉴로 갔으니 보기 이름 + 보기 고르기 아이콘만.
              달력은 이 줄 없이 달력 머리줄(‹ 12월 › 오늘) 끝에 아이콘을 붙인다 */}
          {view !== 'calendar' && (
            <div className="mv-head mv-head-pc">
              <span className="mv-title">{viewLabel}</span>
              {picker}
            </div>
          )}
        </>
      ) : (
        <>
          {/* 위쪽 한 줄: 검색칸(= 새 메모 칸) + 보기 고르기 아이콘 (2026-11-09 — 그전엔 왼쪽에 밑줄 탭 넷과
              분야 거르기 칸이 있었다). 폰과, PC에서 메뉴 자리를 찾기 전 첫 순간 */}
          <div className="mv-head">
            {searchForm}
            {picker}
          </div>
          {newLine}
        </>
      )}
      {view === 'board' && <BoardView memos={list} routines={routines} dayOrder={dayOrder} onOpen={onOpen} onCompose={onCompose} renderDetail={renderDetail} />}
      {view === 'calendar' && (
        <CalendarView
          memos={searchList}
          routines={routines}
          dayOrder={dayOrder}
          onOpen={onOpen}
          renderDetail={renderDetail}
          filtered={words.length > 0}
          onDay={setCalDay}
          newRef={calNew}
          headExtra={sideSlot ? picker : null}
        />
      )}
      {view === 'table' && (
        <TableView memos={list} dayOrder={dayOrder} words={words} flat={false} onOpen={onOpen} onCompose={onCompose} renderDetail={renderDetail} />
      )}
      {view === 'timeline' && <TimelineView memos={list} dayOrder={dayOrder} onOpen={onOpen} renderDetail={renderDetail} />}
      {keepHits.length > 0 && (
        <div className="kb-keep">
          <div className="done-divider">검색에 걸린 보관 메모 · {keepHits.length}건</div>
          {keepHits.map((m) => {
            const d = renderDetail ? renderDetail(m.id) : null
            const st = memoStatus(m)
            return (
              <Fragment key={m.id}>
                {d || (
                  <div className="kb-card" onClick={() => onOpen(m.id)}>
                    <div className="kb-meta" style={{ marginTop: 0 }}>
                      <span className={'badge st-' + st}>{STATUS_LABEL[st]}</span>
                      <span className="kb-title">{m.title}</span>
                    </div>
                  </div>
                )}
              </Fragment>
            )
          })}
        </div>
      )}
    </div>
  )
}

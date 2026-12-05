import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import {
  addRoutine,
  updateRoutine,
  removeRoutine,
  stopRoutine,
  ensureCycle,
  toggleCycle,
  routineHasMonth,
  importRoutineRows,
  importRoutineCycles,
  setGroupDueDay,
  renameGroup,
  removeGroup,
  reorderRoutines,
  thisYm,
  shiftYm,
  blankTitle,
  cycleYm,
  routineStopped,
} from '../store'
import { readRoutinePaste } from '../importXlsx'
import useIsNarrow from '../useIsNarrow'
import { AlarmField } from '../components/ScheduleFields'
import { REPEAT_OPTIONS, routineKind, monthsFor, isWeeklyLive, weeklyAhead } from '../schedule'

const pad2 = (n) => String(n).padStart(2, '0')
const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
const DOW = ['일', '월', '화', '수', '목', '금', '토']
const dowOf = (ymd) => new Date(ymd + 'T00:00').getDay()
// 중단한 항목을 담는 가짜 묶음 이름 — 격자 맨 아래에 접힌 채로 붙는다
const STOPPED = '__stopped__'

// 루틴 반복 주기 — 상세 패널의 [반복]과 같은 이름. 주기는 결국 "몇 월에 해당하나" 목록이라
// 분기·반기는 기준 달(지금 목록의 첫 달)에서부터 편다. (2026-09-15 상세 패널과 통일)
const SPAN_STEP = { quarter: 3, half: 6, yearly: 12, years: 12 }
const ROUTINE_REPEAT = REPEAT_OPTIONS.filter(([k]) => k !== 'none' && k !== 'weekly')

// 「루틴」 — 매달·분기·해마다 도는 일을 1년 격자로 (2026-08-11).
// 행 = 반복 규칙(정의), 칸 = 그 달의 회차 메모.
// 칸을 누르면 완료 ↔ 되돌리기, 이름을 누르면 고른 달의 회차가 상세로 열린다
// (그 달만의 특이사항·파일은 거기 쌓인다 — 정의에 적는 설명은 매달 같은 것만).
export default function RoutineView({ routines, memos, onOpen, renderDetail }) {
  const narrow = useIsNarrow()
  const now = new Date()
  const [year, setYear] = useState(now.getFullYear())
  // 이름을 눌렀을 때 어느 달의 회차를 열지 — 기본은 이번 달, 월 머리를 눌러 바꾼다
  const [selMonth, setSelMonth] = useState(now.getMonth() + 1)
  const [editId, setEditId] = useState(null)
  const [form, setForm] = useState(null)
  // 엑셀에서 복사해 붙여넣기 — 회사 보안 프로그램이 브라우저의 파일 읽기를 막을 때의 길.
  // 파일을 안 거치므로 업로드 차단과 무관하다. (2026-08-11)
  const [paste, setPaste] = useState(null) // { text, parsed, error, result }
  const [undo, setUndo] = useState(null)
  const [showStopped, setShowStopped] = useState(false)
  const [gDay, setGDay] = useState(null) // 묶음 예정일 일괄 변경 { g, day }
  const [arm, setArm] = useState(null) // 완료 해제를 한 번 물어둔 칸 { id, m }
  // 묶음 이름 고치기 — 클릭하면 그 자리에서 입력칸으로 바뀐다 (2026-08-21)
  const [renaming, setRenaming] = useState(null) // { g, value }
  // Esc로 취소했는데도 입력칸이 없어지면서 blur가 걸려 그 값이 저장되는 걸 막는 플래그
  // (React가 포커스 있는 input을 없앨 때 그 blur를 지난 렌더의 onBlur로 흘려보낸다)
  const skipRenameSave = useRef(false)
  // 묶음 새로 만들기 — 이름부터 정하고 나면 그 묶음의 첫 항목 만들기로 이어진다 (2026-08-22)
  const [newGroup, setNewGroup] = useState(null) // 입력 중인 이름, null이면 닫힘
  // 드래그로 순서 바꾸기 — 항목은 아무 데나 끌어다 놓으면 그 자리로, 묶음은 손잡이(⠿)를
  // 끌어야 통째로 옮겨간다. 놓일 자리는 파란 줄로 미리 보여준다. (2026-08-21)
  const [dragItem, setDragItem] = useState(null) // 끄는 중인 항목 id
  const [overRow, setOverRow] = useState(null) // { id, after } 항목 위에 떠 있을 때
  const [overGroup, setOverGroup] = useState(null) // { g, after } 묶음 머리 위에 떠 있을 때
  const undoTimer = useRef(null)
  const armTimer = useRef(null)

  const ymOf = (m) => `${year}-${pad2(m)}`
  const curYm = thisYm()

  useEffect(() => () => { clearTimeout(undoTimer.current); clearTimeout(armTimer.current) }, [])

  // 회차 찾기 — 메모 전체를 한 번만 훑어 (루틴id|연월) 색인을 만든다
  const cycles = useMemo(() => {
    const map = new Map()
    for (const m of memos) if (m.routineId && m.ym) map.set(m.routineId + '|' + m.ym, m)
    return map
  }, [memos])
  const cycleOf = (rid, ym) => cycles.get(rid + '|' + ym)

  // 중단한 항목은 목록에서 내려 접어둔다 — 지운 게 아니라 "끝난 것"이라 지난 기록은 그대로 남는다.
  // 격자 맨 아래 "중단 N건"을 펼치면 그때까지의 체크가 다 보인다. (2026-08-11)
  // 반복 종료 날짜가 아직 안 온 루틴은 살아 있다 — 이번 달이 끝난 달을 지나야 중단 묶음으로 간다
  const live = routines.filter((r) => !routineStopped(r))
  const stoppedList = routines.filter((r) => routineStopped(r))

  // 그룹 순서는 정의 순서를 따른다 (엑셀의 구분 열 순서가 그대로 들어온다)
  const groups = []
  for (const r of live) {
    const g = r.group || '기타'
    if (!groups.includes(g)) groups.push(g)
  }
  // 중단한 것들은 맨 아래 한 묶음으로 모아 접어둔다 (묶음 하나를 더 두는 것과 같은 취급)
  if (stoppedList.length) groups.push(STOPPED)

  // 매주 반복 메모 — 루틴(달마다 회차 하나)이 아니라 메모 하나가 매주 굴러가는 방식이라 격자의
  // "그 달 완료" 칸을 가질 수 없다. 그래도 반복하는 일은 여기서 한눈에 보여야 하므로 (2026-10-29
  // 사용자: "매주로 만들었는데 루틴 화면에 안 뜬다") 맨 위 '매주' 묶음에 줄로 둔다.
  // 칸에는 그 달에 남은 횟수만 적는다(지금 회차 포함) — 완료는 상세·달력에서 한다. 요일·시각 순.
  const weeklies = useMemo(
    () =>
      memos
        .filter(isWeeklyLive)
        .sort((a, b) => `${dowOf(a.due)}${a.time || '99'}`.localeCompare(`${dowOf(b.due)}${b.time || '99'}`)),
    [memos]
  )
  const weeklyLeft = (m, month) => {
    const from = `${ymOf(month)}-01`
    const to = `${ymOf(month)}-${pad2(new Date(year, month, 0).getDate())}`
    const cur = m.due >= from && m.due <= to ? 1 : 0
    return cur + weeklyAhead(m, from, to).length
  }

  // 왼쪽 위 배지는 "고른 달" 기준 — 월 머리를 누르면 그 달의 남은 건수로 바뀐다
  const selYm = ymOf(selMonth)
  const remain = routines.filter(
    (r) => !blankTitle(r.title) && routineHasMonth(r, selYm) && (cycleOf(r.id, selYm) || {}).status !== 'done'
  ).length
  const selCount = routines.filter((r) => !blankTitle(r.title) && routineHasMonth(r, selYm)).length

  // 묶음의 지금 값 — 패널을 열 때 이 값으로 채워야 한쪽만 바꿔도 다른 쪽이 안 덮인다
  // 묶음 순서(STOPPED 제외)와, 그 순서를 그대로 편 항목 id 목록 — 드래그로 옮길 때
  // "지금 화면에 보이는 순서"를 그대로 기준으로 삼는다.
  const orderedGroups = groups.filter((x) => x !== STOPPED)
  const flatLiveIds = orderedGroups.flatMap((g) => live.filter((r) => (r.group || '기타') === g).map((r) => r.id))

  function parseDrag(e) {
    try {
      return JSON.parse(e.dataTransfer.getData('text/plain'))
    } catch {
      return null
    }
  }

  // 항목 하나를 다른 자리(다른 묶음일 수도 있다)로 옮긴다. targetId가 없으면 그 묶음 맨 끝.
  function moveItem(draggedId, targetGroup, targetId, after) {
    const d = live.find((r) => r.id === draggedId)
    if (!d) return
    const flat = flatLiveIds.filter((id) => id !== draggedId)
    let idx = targetId ? flat.indexOf(targetId) : -1
    if (idx === -1) idx = flat.length
    else if (after) idx += 1
    flat.splice(idx, 0, draggedId)
    if ((d.group || '기타') !== targetGroup) updateRoutine(draggedId, { group: targetGroup })
    reorderRoutines(flat)
  }

  // 묶음 하나를 통째로 다른 묶음의 앞/뒤로 옮긴다 — 안에 있는 항목 순서는 그대로 딸려간다.
  function moveGroup(draggedG, targetG, after) {
    if (draggedG === targetG) return
    const order = orderedGroups.filter((g) => g !== draggedG)
    let idx = order.indexOf(targetG)
    if (idx === -1) idx = order.length
    else if (after) idx += 1
    order.splice(idx, 0, draggedG)
    reorderRoutines(order.flatMap((g) => live.filter((r) => (r.group || '기타') === g).map((r) => r.id)))
  }

  function groupNow(g) {
    const rs = live.filter((r) => (r.group || '기타') === g)
    const tally = {}
    for (const r of rs) tally[r.dueDay || 5] = (tally[r.dueDay || 5] || 0) + 1
    const day = Number(Object.keys(tally).sort((a, b) => tally[b] - tally[a])[0]) || 5
    return {
      day,
      shift: rs.length > 0 && rs.every((r) => Number(r.dueShift) === 1) ? 1 : 0,
    }
  }

  function startEdit(r) {
    setEditId(r.id)
    setForm({
      title: r.title,
      group: r.group || '',
      desc: r.desc || '',
      dueDay: r.dueDay || 5,
      dueShift: Number(r.dueShift) || 0,
      months: r.months || null,
      kind: routineKind(r),
      everyYears: Number(r.everyYears) > 1 ? Number(r.everyYears) : null,
      // 분기·반기를 새로 고를 때 어느 달부터 펼지 — 지금 목록의 첫 달, 없으면 시작한 달
      baseMonth: (r.months && r.months[0]) || Number((r.startYm || thisYm()).slice(5, 7)),
      alarm: r.alarm || null,
      endNote: r.endNote || '',
    })
  }

  // 이름 없이 닫으면 그 줄은 없던 일로 — "+ 항목"을 눌렀다 만 빈 줄이 남지 않게
  // (메모의 빈 초안 정리와 같은 규칙)
  function cancelEdit() {
    const r = routines.find((x) => x.id === editId)
    if (r && blankTitle(r.title)) removeRoutine(r.id)
    setEditId(null)
  }

  function saveEdit() {
    if (!form.title.trim()) return cancelEdit()
    updateRoutine(editId, {
      title: form.title.trim(),
      group: form.group.trim() || '기타',
      desc: form.desc.trim(),
      // 31일까지 받는다 — 그 날이 없는 달(2월 등)은 routineDue가 말일로 당긴다 (2026-08-14)
      dueDay: Math.min(31, Math.max(1, Number(form.dueDay) || 5)),
      dueShift: Number(form.dueShift) || 0,
      months: form.kind === 'custom' ? form.months : monthsFor(form.kind, form.baseMonth),
      // N년마다는 이 폼에서 새로 고르지 않는다 — 다른 주기를 고르면 풀린다
      everyYears: form.kind === 'years' ? form.everyYears : null,
      alarm: form.alarm || null,
      endNote: form.endNote.trim(),
    })
    setEditId(null)
  }

  function addTo(group) {
    startEdit(addRoutine({ title: '', group, dueDay: 5 }))
  }

  // 칸 하나의 상태 — 그 달 회차 메모에서 읽는다
  function cell(r, m) {
    const ym = ymOf(m)
    if (!routineHasMonth(r, ym)) return { kind: 'na' }
    const c = cycleOf(r.id, ym)
    // 앞으로 올 달인가는 "그 달분을 하는 달" 기준 — 익월 발행이면 8월분은 9월에 한다
    const future = cycleYm(r, ym) > curYm
    if (!c) return { kind: future ? 'future' : 'open' }
    const rec = (c.history || []).length > 0 || (c.files || []).length > 0
    return { kind: c.status === 'done' ? 'done' : future ? 'future' : 'open', rec }
  }

  function openCycle(r) {
    // 이름부터 적어야 회차가 생긴다 — 이름 없는 줄을 누르면 열리는 대신 이름칸이 열린다
    if (blankTitle(r.title)) return startEdit(r)
    const memo = ensureCycle(r.id, ymOf(selMonth))
    if (memo) onOpen(memo.id)
  }

  // 칸을 잘못 눌러 완료가 켜지거나 꺼지는 일이 잦다 — 누른 직후 몇 초간 되돌릴 수 있게 한다
  // (보드의 완료 되돌리기 바와 같은 방식). 확인을 묻지 않는 이유: 매달 수십 번 누르는
  // 자리라 물어보면 그게 더 성가시다. (2026-08-11 사용자 요청)
  //
  // 여기에 더해 **완료 해제는 같은 칸을 두 번 눌러야** 풀린다 (2026-08-14 사용자 요청).
  // 해놓은 것이 지워지는 쪽이 더 아프고, 해제는 어쩌다 한 번이라 두 번 눌러도 안 성가시다.
  // 완료 켜기는 그대로 한 번 — 매달 수십 번 누르는 자리다. 팝업 대신 그 칸이 물어본다
  // ([전부 이 날로]와 같은 방식 — 이 앱은 팝업 금지).
  function tapCell(r, m) {
    const ym = ymOf(m)
    const was = (cycleOf(r.id, ym) || {}).status === 'done'
    if (was && !(arm && arm.id === r.id && arm.m === m)) {
      clearTimeout(armTimer.current)
      setArm({ id: r.id, m })
      armTimer.current = setTimeout(() => setArm(null), 4000)
      return
    }
    clearTimeout(armTimer.current)
    setArm(null)
    toggleCycle(r.id, ym)
    clearTimeout(undoTimer.current)
    setUndo({
      label: `${r.title} ${m}월 — ${was ? '완료 해제' : '완료'}`,
      fn: () => toggleCycle(r.id, ym),
    })
    undoTimer.current = setTimeout(() => setUndo(null), 6000)
  }

  return (
    <div className="view rt-view">
      <datalist id="rt-group-list">
        {orderedGroups.map((g) => (
          <option key={g} value={g} />
        ))}
      </datalist>
      <div className="rt-head">
        {/* 화면 이름 — 메모 화면의 "보드"·"표" 머리줄과 같은 자리 (2026-12-05 A안) */}
        <span className="rt-heading">루틴</span>
        <button onClick={() => setYear((y) => y - 1)}>‹</button>
        <span className="rt-year">{year}년</span>
        <button onClick={() => setYear((y) => y + 1)}>›</button>
        {selCount > 0 && (
          <span className={'rt-remain' + (remain === 0 ? ' done' : '')}>
            {selMonth}월 {remain === 0 ? '다 끝남' : `${remain}건 남음`}
          </span>
        )}
        <span className="rt-hint">칸 = 완료 · 이름 = 그 달 기록</span>
        {/* 새 묶음 — 이름부터 정하고 나면 그 묶음의 첫 항목 만들기(addTo)로 이어진다.
            여태 묶음은 항목을 만들 때 곁다리로만 생겼는데, 처음부터 이름을 정하고
            싶을 때를 위한 길 (2026-08-22 사용자: "항목을 추가/삭제 할수 있는기능도 넣어줘") */}
        {newGroup === null ? (
          <button className="rt-paste-btn" onClick={() => setNewGroup('')}>
            + 새 묶음
          </button>
        ) : (
          <span className="rt-newgroup">
            <input
              autoFocus
              className="rt-newgroup-input"
              value={newGroup}
              placeholder="새 묶음 이름"
              onChange={(e) => setNewGroup(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const name = newGroup.trim()
                  setNewGroup(null)
                  if (name) addTo(name)
                }
                if (e.key === 'Escape') setNewGroup(null)
              }}
            />
            <button
              className="btn-done"
              disabled={!newGroup.trim()}
              onClick={() => {
                const name = newGroup.trim()
                setNewGroup(null)
                if (name) addTo(name)
              }}
            >
              만들기
            </button>
            <button onClick={() => setNewGroup(null)}>취소</button>
          </span>
        )}
        <button
          className={'rt-paste-btn' + (paste ? ' on' : '')}
          title="엑셀에서 표를 복사해 붙여넣으면 그대로 읽습니다 (파일 업로드가 막힌 곳에서도 됩니다)"
          onClick={() => setPaste(paste ? null : { text: '' })}
        >
          엑셀에서 붙여넣기
        </button>
      </div>

      {paste && (
        <div className="rt-paste">
          {/* 붙여넣은 표가 월간체크리스트인지 문서 접수대장인지는 머리줄을 보고 앱이 가른다 (2026-08-12) */}
          <div className="panel-sec-label">
            엑셀에서 머리줄까지 함께 긁어 복사한 뒤 여기에 붙여넣으세요 (Ctrl+V) — 월간체크리스트(항목명…)도,
            문서 접수대장(접수일·문서명…)도 읽습니다
          </div>
          <textarea
            className="rt-paste-area"
            autoFocus
            rows={5}
            value={paste.text}
            placeholder={'구분\t사업장\t항목명\t거래처\t…\t7월\t8월\t…\n공과금·구미\t구미\t전기요금 …'}
            onChange={(e) => setPaste({ text: e.target.value })}
          />
          {paste.error && <div className="rt-paste-err">{paste.error}</div>}
          {paste.result && <div className="rt-paste-ok">{paste.result}</div>}
          <div className="rt-paste-btns">
            {!paste.parsed ? (
              <button
                className="btn-done"
                onClick={() => {
                  try {
                    const parsed = readRoutinePaste(paste.text, year)
                    setPaste({ ...paste, parsed, error: null })
                  } catch (e) {
                    setPaste({ ...paste, parsed: null, error: e.message })
                  }
                }}
              >
                읽기
              </button>
            ) : paste.parsed.kind === 'receipt' ? (
              <button
                className="btn-done"
                onClick={() => {
                  const n = importRoutineCycles(paste.parsed)
                  setPaste({
                    text: '',
                    result: `넣었습니다 — 새 루틴 ${n.routines}건, 회차 ${n.cycles}건, 기록 ${n.lines}줄` +
                      (n.updated ? ` (기존 회차 ${n.updated}건에 이어 붙임)` : ''),
                  })
                }}
              >
                회차 {paste.parsed.items.length}건 넣기
              </button>
            ) : (
              <button
                className="btn-done"
                onClick={() => {
                  const n = importRoutineRows(paste.parsed)
                  setPaste({
                    text: '',
                    result: `넣었습니다 — 새 루틴 ${n.added}건, 갱신 ${n.updated}건, 지난 완료 ${n.cycles}건`,
                  })
                }}
              >
                {paste.parsed.rows.length}건 넣기
              </button>
            )}
            <button onClick={() => setPaste(null)}>닫기</button>
            {paste.parsed && (
              <span className="rt-hint">
                {paste.parsed.kind === 'receipt'
                  ? `문서 접수대장 — 기록 ${paste.parsed.lines}줄을 그 달 회차로 (완료로 표시, 차수는 회차 안에 줄로)`
                  : `${year}년 기준 · 이름이 같은 루틴은 묶음·설명만 갱신됩니다`}
              </span>
            )}
          </div>
        </div>
      )}

      <div className="rt-scroll">
        <table className="rt-table">
          <thead>
            <tr>
              <th className="rt-name-col" />
              {MONTHS.map((m) => (
                <th
                  key={m}
                  className={'rt-mh' + (m === selMonth ? ' on' : '') + (ymOf(m) === curYm ? ' now' : '')}
                  onClick={() => setSelMonth(m)}
                  title={`${m}월 기록 보기`}
                >
                  {m}
                </th>
              ))}
              <th className="rt-menu-col" />
            </tr>
          </thead>
          <tbody>
            {/* 매주 묶음 — 고정 묶음이라 이름 고치기·끌어 옮기기·+가 없다 (항목은 상세의 [반복]에서 매주로) */}
            {weeklies.length > 0 && (
              <tr className="rt-group">
                <td className="rt-gname">
                  <span title="매주 반복하는 메모 — 완료하면 다음 주로 넘어갑니다. 반복은 상세의 [반복]에서 바꿉니다">
                    매주
                  </span>
                </td>
                {MONTHS.map((mm) => (
                  <td key={mm} className={'rt-gcell' + (mm === selMonth ? ' sel' : '')} />
                ))}
                <td className="rt-gcell" />
              </tr>
            )}
            {weeklies.map((m, i) => {
              const detail = narrow && renderDetail ? renderDetail(m.id) : null
              return (
                <Fragment key={'w' + m.id}>
                  <tr className={'rt-row' + (i % 2 ? ' rt-alt' : '')}>
                    <td className="rt-name">
                      <span
                        className="rt-title"
                        title={m.desc ? `${m.title}\n${m.desc}` : m.title}
                        onClick={() => onOpen(m.id)}
                      >
                        {m.title || '(이름 없음)'}
                      </span>
                      <span className="rt-stop-tag" title={`매주 ${DOW[dowOf(m.due)]}요일${m.time ? ' ' + m.time : ''}`}>
                        {DOW[dowOf(m.due)]}
                        {m.time ? ' ' + m.time : ''}
                      </span>
                      {m.repeatUntil && (
                        <span className="rt-stop-tag" title="반복 종료 — 상세의 [반복 종료]에서 바꿉니다">
                          {Number(m.repeatUntil.slice(5, 7))}/{Number(m.repeatUntil.slice(8, 10))}까지
                        </span>
                      )}
                      {m.alarm && (
                        <span className="rt-stop-tag" title={`미리 알림 — ${m.alarm.text}`}>
                          알림
                        </span>
                      )}
                    </td>
                    {MONTHS.map((mm) => {
                      const n = weeklyLeft(m, mm)
                      return (
                        <td
                          key={mm}
                          className={'rt-cell rt-wk' + (n ? '' : ' rt-na') + (mm === selMonth ? ' sel' : '')}
                          title={n ? `${mm}월에 ${n}번 남음 — 누르면 상세` : ''}
                          onClick={() => n && onOpen(m.id)}
                        >
                          {n || ''}
                        </td>
                      )
                    })}
                    <td className="rt-menu" />
                  </tr>
                  {/* 폰: 이름을 누르면 그 줄 아래에서 상세가 펼쳐진다 (루틴 줄과 같은 규칙) */}
                  {detail && (
                    <tr className="rt-detail-row">
                      <td colSpan={14}>{detail}</td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
            {groups.map((g) => (
              <Fragment key={g}>
                {/* 묶음 머리 — 칸 열을 colSpan으로 덮지 않는다. 덮으면 그 줄에서 열이 끊겨
                    아래위 체크가 따로 노는 것처럼 보인다(2026-08-11 지적). 열은 그대로 두고
                    이름 칸에만 글자를 얹어, 고른 달의 세로 띠가 위아래로 쭉 이어지게 한다. */}
                <tr
                  className={
                    'rt-group' +
                    (overGroup && overGroup.g === g ? (overGroup.after ? ' drop-below' : ' drop-above') : '')
                  }
                  onDragOver={(e) => {
                    if (g === STOPPED) return
                    e.preventDefault()
                    const rect = e.currentTarget.getBoundingClientRect()
                    setOverGroup({ g, after: e.clientY - rect.top > rect.height / 2 })
                  }}
                  onDrop={(e) => {
                    if (g === STOPPED) return
                    e.preventDefault()
                    const cur = overGroup
                    setOverGroup(null)
                    setDragItem(null)
                    const data = parseDrag(e)
                    if (!data) return
                    // 항목을 묶음 머리에 놓으면 그 묶음 맨 끝으로 — 처음 그 묶음에 넣는 것과 같다
                    if (data.kind === 'routine-item') {
                      moveItem(data.id, g, null, true)
                    } else if (data.kind === 'routine-group' && data.g !== g) {
                      moveGroup(data.g, g, cur && cur.g === g ? cur.after : false)
                    }
                  }}
                >
                  <td className="rt-gname">
                    {g === STOPPED ? (
                      <button
                        className="rt-fold"
                        title="끝난 루틴 — 지난 기록은 그대로 남아 있습니다"
                        onClick={() => setShowStopped((v) => !v)}
                      >
                        {showStopped ? '▾' : '▸'} 중단 {stoppedList.length}건
                      </button>
                    ) : (
                      <>
                        {/* 손잡이를 끌어야 묶음 전체가 옮겨간다 — 이름·버튼을 누르는 평소 동작과
                            안 겹치게 손잡이만 draggable로 둔다 (2026-08-21) */}
                        <span
                          className="rt-ghandle"
                          draggable
                          title="끌어서 묶음 순서를 바꿉니다"
                          onDragStart={(e) => {
                            e.dataTransfer.setData('text/plain', JSON.stringify({ kind: 'routine-group', g }))
                            e.dataTransfer.effectAllowed = 'move'
                          }}
                          onDragEnd={() => setOverGroup(null)}
                        >
                          ⠿
                        </span>
                        {renaming && renaming.g === g ? (
                          <input
                            className="rt-gname-input"
                            autoFocus
                            value={renaming.value}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => setRenaming({ g, value: e.target.value })}
                            onBlur={() => {
                              if (skipRenameSave.current) {
                                skipRenameSave.current = false
                              } else {
                                renameGroup(g, renaming.value)
                              }
                              setRenaming(null)
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') e.currentTarget.blur()
                              if (e.key === 'Escape') {
                                skipRenameSave.current = true
                                e.currentTarget.blur()
                              }
                            }}
                          />
                        ) : (
                          <span
                            className="rt-gname-text"
                            title="눌러서 묶음 이름을 고칩니다"
                            onClick={() => setRenaming({ g, value: g })}
                          >
                            {g}
                          </span>
                        )}
                        <button className="rt-add" onClick={() => addTo(g)}>
                          +
                        </button>
                        {/* 묶음 통째로 예정일 바꾸기 — 34건을 하나씩 고치지 않게 (2026-08-11) */}
                        <button
                          className="rt-add"
                          title="이 묶음의 예정일을 한 번에 바꿉니다"
                          onClick={() => setGDay(gDay && gDay.g === g ? null : { g, ...groupNow(g) })}
                        >
                          날짜
                        </button>
                      </>
                    )}
                  </td>
                  {MONTHS.map((m) => (
                    <td key={m} className={'rt-gcell' + (m === selMonth ? ' sel' : '')} />
                  ))}
                  <td className="rt-gcell" />
                </tr>
                {gDay && gDay.g === g && (
                  <tr className="rt-edit-row">
                    <td colSpan={14}>
                      <div className="rt-edit rt-gday">
                        {/* "날짜 방식(고정/매번 잡음)"은 2026-09-15 없앴다 — 자동으로 잡힌 날은
                            전부 흐리게, 내가 옮기거나 확정하면 진하게 (규칙 하나) */}
                        <div className="rt-grow">
                          <label>
                            「{g}」 예정일 통일
                            <span className="rt-day">
                              <select
                                className="edit-select rt-shift"
                                value={Number(gDay.shift) || 0}
                                onChange={(e) => setGDay({ ...gDay, shift: Number(e.target.value) })}
                              >
                                <option value={0}>매월 그 달</option>
                                <option value={1}>매월 다음 달</option>
                              </select>
                              <input
                                type="number"
                                min="1"
                                max="31"
                                value={gDay.day}
                                onChange={(e) => setGDay({ ...gDay, day: e.target.value })}
                              />
                              일
                            </span>
                          </label>
                          {/* 확인은 팝업 대신 그 자리에서 두 번 누르기 —
                              앱 원칙이 팝업 금지이고, 회사 PC에서 확인창이 막히면
                              아무 일도 안 일어난 것처럼 보인다 (2026-08-13) */}
                          {gDay.sure ? (
                            <>
                              <button
                                className="rt-danger-btn on"
                                onClick={() => {
                                  const n = setGroupDueDay(g, gDay.day, gDay.shift)
                                  setGDay(null)
                                  setUndo({
                                    label: `「${g}」 ${n}건을 매월 ${gDay.shift ? '다음 달 ' : ''}${gDay.day}일로 옮겼습니다`,
                                    fn: null,
                                  })
                                  clearTimeout(undoTimer.current)
                                  undoTimer.current = setTimeout(() => setUndo(null), 5000)
                                }}
                              >
                                정말 전부 바꿉니다
                              </button>
                              <button onClick={() => setGDay({ ...gDay, sure: false })}>취소</button>
                              <span className="rt-hint t-red">
                                이 묶음 항목의 예정일이 전부 {gDay.shift ? '다음 달 ' : ''}
                                {gDay.day}일이 됩니다 (지금 날짜는 사라집니다).
                                이미 완료한 회차는 그대로 둡니다
                              </span>
                            </>
                          ) : (
                            <>
                              <button
                                className="rt-danger-btn"
                                onClick={() => setGDay({ ...gDay, sure: true })}
                              >
                                전부 이 날로
                              </button>
                              <span className="rt-hint">항목마다 날짜가 다르면 쓰지 마세요 (개별은 ⋯ → 수정)</span>
                            </>
                          )}
                        </div>
                        {/* 묶음 통째로 지우기 — 항목 하나씩 지우던 걸 한 번에. 지운 뒤에도
                            기록이 남은 회차는 메모로 남는다(항목 하나 지울 때와 같은 규칙).
                            중단한 항목은 이미 지난 일이라 손대지 않는다.
                            (2026-08-22 사용자: "항목을 추가/삭제 할수 있는기능도 넣어줘") */}
                        <div className="rt-grow">
                          {gDay.delSure ? (
                            <>
                              <button
                                className="rt-danger-btn on"
                                onClick={() => {
                                  const n = removeGroup(g)
                                  setGDay(null)
                                  setUndo({
                                    label: `「${g}」 ${n}건을 지웠습니다 — 기록이 있던 회차는 메모로 남습니다`,
                                    fn: null,
                                  })
                                  clearTimeout(undoTimer.current)
                                  undoTimer.current = setTimeout(() => setUndo(null), 5000)
                                }}
                              >
                                정말 이 묶음을 지웁니다
                              </button>
                              <button onClick={() => setGDay({ ...gDay, delSure: false })}>취소</button>
                              <span className="rt-hint t-red">
                                「{g}」의 항목 {live.filter((r) => (r.group || '기타') === g).length}건이 목록에서
                                지워집니다. 완료·기록이 있던 회차는 메모로 남고, 빈 회차는 같이 지워집니다
                              </span>
                            </>
                          ) : (
                            <>
                              <button className="rt-danger-btn" onClick={() => setGDay({ ...gDay, delSure: true })}>
                                묶음 지우기
                              </button>
                              <span className="rt-hint">이 묶음의 항목이 전부 목록에서 지워집니다</span>
                            </>
                          )}
                        </div>
                        <div className="rt-edit-btns">
                          <button onClick={() => setGDay(null)}>닫기</button>
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
                {(g === STOPPED
                  ? showStopped
                    ? stoppedList
                    : []
                  : live.filter((r) => (r.group || '기타') === g)
                ).map((r, i) => {
                    const stopped = routineStopped(r)
                    const detail = renderDetail ? renderDetail((cycleOf(r.id, ymOf(selMonth)) || {}).id) : null
                    return (
                      <Fragment key={r.id}>
                        <tr
                          className={
                            'rt-row' +
                            // 한 줄 걸러 옅은 바탕 — 묶음마다 첫 줄부터 다시 센다(열린 상세 줄에 안 밀리게)
                            (i % 2 ? ' rt-alt' : '') +
                            (stopped ? ' rt-stopped' : '') +
                            (dragItem === r.id ? ' dragging' : '') +
                            (overRow && overRow.id === r.id ? (overRow.after ? ' drop-below' : ' drop-above') : '')
                          }
                          // 중단한 항목은 순서를 안 바꾼다 — 접힌 목록이라 옮길 이유가 없다 (2026-08-21)
                          draggable={!stopped}
                          onDragStart={(e) => {
                            e.dataTransfer.setData('text/plain', JSON.stringify({ kind: 'routine-item', id: r.id }))
                            e.dataTransfer.effectAllowed = 'move'
                            setDragItem(r.id)
                          }}
                          onDragOver={(e) => {
                            if (stopped) return
                            e.preventDefault()
                            const rect = e.currentTarget.getBoundingClientRect()
                            setOverRow({ id: r.id, after: e.clientY - rect.top > rect.height / 2 })
                          }}
                          onDrop={(e) => {
                            if (stopped) return
                            e.preventDefault()
                            e.stopPropagation()
                            const cur = overRow
                            setDragItem(null)
                            setOverRow(null)
                            const data = parseDrag(e)
                            if (!data || data.kind !== 'routine-item' || data.id === r.id) return
                            moveItem(data.id, r.group || '기타', r.id, cur && cur.id === r.id ? cur.after : false)
                          }}
                          onDragEnd={() => {
                            setDragItem(null)
                            setOverRow(null)
                          }}
                        >
                          {/* 설명(엑셀 비고)은 격자에 안 쓴다 — 한 화면에 최대한 많이 보이는 게 먼저고,
                              내용은 이름을 눌러 여는 상세의 '작업 설명'에 그대로 있다.
                              마우스를 올리면 말풍선으로도 보인다 (2026-08-11 사용자 지시) */}
                          <td className="rt-name">
                            <span
                              className="rt-title"
                              title={r.desc ? `${r.title}\n${r.desc}` : r.title}
                              onClick={() => openCycle(r)}
                            >
                              {r.title || '(이름 없음)'}
                            </span>
                            {/* 익월 처리(8월분을 9월에)는 격자만 봐서는 알 수 없다 —
                                이름 옆 작은 꼬리표로 (2026-09-07) */}
                            {Number(r.dueShift) === 1 && (
                              <span
                                className="rt-stop-tag"
                                title={`그 달분을 다음 달 ${Number(r.dueDay) || 5}일에 처리합니다`}
                              >
                                익월 {Number(r.dueDay) || 5}일
                              </span>
                            )}
                            {stopped && (
                              <span className="rt-stop-tag" title={r.endNote}>
                                {Number(r.endYm.slice(5, 7))}월 중단
                              </span>
                            )}
                            {/* 반복 종료 날짜를 정해둔 루틴 — 그 달까지 하고 끝난다 (2026-09-15) */}
                            {!stopped && r.endYm && (
                              <span className="rt-stop-tag" title="반복 종료 — 상세의 [반복 종료]에서 바꿉니다">
                                {Number(shiftYm(r.endYm, -1).slice(5, 7))}월까지
                              </span>
                            )}
                            {r.alarm && (
                              <span className="rt-stop-tag" title={`미리 알림 — ${r.alarm.text}`}>
                                알림
                              </span>
                            )}
                          </td>
                          {MONTHS.map((m) => {
                            const c = cell(r, m)
                            const armed = arm && arm.id === r.id && arm.m === m
                            return (
                              <td
                                key={m}
                                className={
                                  'rt-cell rt-' + c.kind + (m === selMonth ? ' sel' : '') +
                                  (c.rec ? ' rec' : '') + (armed ? ' arm' : '')
                                }
                                onClick={() => c.kind !== 'na' && tapCell(r, m)}
                                title={
                                  c.kind === 'na'
                                    ? '해당 없음'
                                    : armed
                                      ? '한 번 더 누르면 완료가 풀립니다'
                                      : c.kind === 'done'
                                        ? '완료 — 풀려면 두 번 누릅니다'
                                        : '누르면 완료'
                                }
                              >
                                {c.kind === 'na' ? '–' : armed ? '↺' : c.kind === 'done' ? '✓' : '·'}
                              </td>
                            )
                          })}
                          <td className="rt-menu">
                            <button
                              className="rt-dots"
                              aria-label="항목 수정"
                              onClick={() => (editId === r.id ? cancelEdit() : startEdit(r))}
                            >
                              ⋯
                            </button>
                          </td>
                        </tr>
                        {editId === r.id && form && (
                          <tr className="rt-edit-row">
                            <td colSpan={14}>
                              <div className="rt-edit">
                                <label>
                                  이름
                                  <input
                                    value={form.title}
                                    autoFocus
                                    placeholder="예: 전기요금 보디가드 305호"
                                    onChange={(e) => setForm({ ...form, title: e.target.value })}
                                    onKeyDown={(e) => e.key === 'Enter' && saveEdit()}
                                  />
                                </label>
                                <label>
                                  묶음
                                  <input
                                    list="rt-group-list"
                                    value={form.group}
                                    placeholder="예: 공과금·구미 (다른 묶음 이름을 적으면 그쪽으로 옮겨집니다)"
                                    onChange={(e) => setForm({ ...form, group: e.target.value })}
                                  />
                                </label>
                                <label className="rt-wide">
                                  매달 같은 설명
                                  <input
                                    value={form.desc}
                                    placeholder="검침 11일~익월 10일 · 회계전표 · 한국전력공사"
                                    onChange={(e) => setForm({ ...form, desc: e.target.value })}
                                  />
                                </label>
                                {/* 반복·예정일·미리 알림 — 상세 패널의 일정 칸과 같은 이름·같은 순서 (2026-09-15).
                                    "날짜: 고정/매번 잡음"은 없앴다 — 자동으로 잡힌 날은 전부 흐리게 뜬다 */}
                                <label>
                                  반복
                                  <span className="rt-day">
                                  <select
                                    className="edit-select"
                                    value={form.kind}
                                    onChange={(e) => {
                                      const kind = e.target.value
                                      // 분기·반기를 새로 고르면 1·4·7·10월(1·7월)부터 — 만든 달에
                                      // 끌려가 11월에 만들면 2·5·8·11월로 굳던 문제 (2026-10-20)
                                      const fresh = kind !== form.kind && (kind === 'quarter' || kind === 'half')
                                      setForm({ ...form, kind, baseMonth: fresh ? 1 : form.baseMonth })
                                    }}
                                  >
                                    {ROUTINE_REPEAT.map(([k, label]) => (
                                      <option key={k} value={k}>
                                        {label}
                                      </option>
                                    ))}
                                    {form.kind === 'custom' && <option value="custom">정해둔 달</option>}
                                    {form.everyYears && <option value="years">{form.everyYears}년마다</option>}
                                  </select>
                                  {/* 분기·반기·매년은 몇 월에 하는지 고른다 — 만든 달로 정해지면 고칠 길이 없었다 */}
                                  {SPAN_STEP[form.kind] && (
                                    <select
                                      className="edit-select"
                                      aria-label="해당 달"
                                      value={((Number(form.baseMonth) || 1) - 1) % SPAN_STEP[form.kind] + 1}
                                      onChange={(e) => setForm({ ...form, baseMonth: Number(e.target.value) })}
                                    >
                                      {MONTHS.slice(0, SPAN_STEP[form.kind]).map((b) => (
                                        <option key={b} value={b}>
                                          {monthsFor(form.kind, b).join('·')}월
                                        </option>
                                      ))}
                                    </select>
                                  )}
                                  </span>
                                </label>
                                <label>
                                  예정일
                                  <span className="rt-day">
                                    {/* 그 달분을 언제 하는가 — 전기요금처럼 8월분 고지서가 익월
                                        3일에 나오는 것들. 이걸 안 두면 8월분을 손으로 9월로
                                        옮긴 뒤 9월분이 또 만들어져 같은 날에 둘이 뜬다.
                                        (2026-09-07 사용자: "내가 임의로 옮기면 또 꼬임") */}
                                    <select
                                      className="edit-select rt-shift"
                                      value={Number(form.dueShift) || 0}
                                      onChange={(e) => setForm({ ...form, dueShift: Number(e.target.value) })}
                                    >
                                      <option value={0}>매월 그 달</option>
                                      <option value={1}>매월 다음 달</option>
                                    </select>
                                    <input
                                      type="number"
                                      min="1"
                                      max="31"
                                      value={form.dueDay}
                                      onChange={(e) => setForm({ ...form, dueDay: e.target.value })}
                                    />
                                    일
                                  </span>
                                  {/* 29~31일은 없는 달이 있다 — 그 달은 말일로 간다는 걸 미리 알려준다 */}
                                  {Number(form.dueDay) > 28 && (
                                    <span className="rt-hint">그 날이 없는 달은 말일로</span>
                                  )}
                                  {Number(form.dueShift) === 1 && (
                                    <span className="rt-hint">
                                      8월분을 9월 {Math.min(31, Math.max(1, Number(form.dueDay) || 5))}일에 —
                                      익월 발행 고지서처럼
                                    </span>
                                  )}
                                </label>
                                <div className="rt-wide rt-alarm">
                                  <span className="rt-alarm-k">미리 알림</span>
                                  <AlarmField alarm={form.alarm} onChange={(a) => setForm((f) => ({ ...f, alarm: a }))} />
                                </div>
                                {stopped && (
                                  <label className="rt-wide">
                                    중단 메모
                                    <input
                                      value={form.endNote}
                                      placeholder="예: 박유림 인계"
                                      onChange={(e) => setForm({ ...form, endNote: e.target.value })}
                                    />
                                  </label>
                                )}
                                <div className="rt-edit-btns">
                                  <button className="btn-done" onClick={saveEdit}>
                                    저장
                                  </button>
                                  <button onClick={cancelEdit}>취소</button>
                                  {!stopped ? (
                                    <button
                                      title="이 달부터 안 함 — 지난 기록은 그대로 남습니다"
                                      onClick={() => stopRoutine(r.id, thisYm(), form.endNote.trim())}
                                    >
                                      중단
                                    </button>
                                  ) : (
                                    <button onClick={() => updateRoutine(r.id, { endYm: null })}>중단 해제</button>
                                  )}
                                  <button
                                    className="rt-del"
                                    title="정의만 지웁니다 — 이미 만들어진 회차 메모는 남습니다"
                                    onClick={() => {
                                      if (
                                        window.confirm(
                                          `"${r.title}" 루틴을 목록에서 지울까요?\n지난 회차 메모는 메모로 그대로 남습니다.`
                                        )
                                      ) {
                                        removeRoutine(r.id)
                                        setEditId(null)
                                      }
                                    }}
                                  >
                                    삭제
                                  </button>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                        {/* 폰: 이름을 누르면 그 줄 아래에서 상세가 펼쳐진다 (보드·달력과 같은 규칙) */}
                        {narrow && detail && (
                          <tr className="rt-detail-row">
                            <td colSpan={14}>{detail}</td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>

      {routines.length === 0 && (
        <div className="empty">
          아직 루틴이 없습니다. 매달 도는 일을 여기에 두면 한 해가 격자로 보입니다.
          <div className="rt-empty-btn">
            <button className="btn-done" onClick={() => addTo('기타')}>
              첫 항목 만들기
            </button>
          </div>
        </div>
      )}

      {/* 되돌릴 게 없는 알림(묶음 예정일 변경 등)은 같은 자리에 글자만 띄운다 */}
      {undo && (
        <div className="undo-bar">
          <span>{undo.label}</span>
          {undo.fn && (
            <button
              onClick={() => {
                undo.fn()
                clearTimeout(undoTimer.current)
                setUndo(null)
              }}
            >
              되돌리기
            </button>
          )}
        </div>
      )}

      <div className="rt-legend">
        <span>
          <b className="rt-t-done">✓</b> 완료
        </span>
        <span>
          <b className="rt-t-open">·</b> 남음 (고른 달은 색으로)
        </span>
        <span>
          <b className="rt-t-rec">•</b> 그 달 기록 있음
        </span>
        <span>
          <b className="rt-t-na">–</b> 해당 없음
        </span>
        {weeklies.length > 0 && (
          <span>
            <b className="rt-t-wk">4</b> 매주 — 그 달에 남은 횟수
          </span>
        )}
      </div>
    </div>
  )
}

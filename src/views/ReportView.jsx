import { Fragment, useMemo, useRef, useState } from 'react'
import { buildWeekly, weekStartOf, reportSamples, formText, mdw, md } from '../report'
import { fmtWon } from '../derive'
import { setArea, setRoutineArea } from '../store'
import { AREAS } from '../areas'
import { addDays, todayStr } from '../parser'
import useHeldStatus from '../useHeldStatus'
import useIsNarrow from '../useIsNarrow'

// 주간보고 초안 (2026-12-07) — 보기 바꾸기의 다섯째 보기. 데이터 규칙은 src/report.js.
// 분야 × (실적 = 이번 주 한 일 | 계획 = 다음 주 할 일 — 회사 양식 칸 이름을 따랐다). 줄을 누르면 상세(결과 한 줄·금액을 거기서 쓴다).
// 분야가 틀렸으면 줄 끝 "분야"로 고르거나 줄을 다른 분야 칸으로 끌어 놓는다 — 상세의 분야 칸은 2026-11-09에 뺐고,
// 고칠 곳은 보고서 화면에 두기로 했다.

const TAGS = { active: ['b-teal', '진행 중'], late: ['b-red', '밀림'], done: ['b-gray', '완료'] }
// 끄는 동안 아래에 뜨는 버튼 — 업무 분야 · 미분류 · 개인(보고서에서 빠진다)
const DROP_CHIPS = [
  ...AREAS.filter(([id]) => id !== 'personal'),
  [null, '미분류'],
  ['personal', '개인 (보고서에서 빼기)'],
]

function AreaPick({ area, uncategorized, onPick }) {
  return (
    <label
      className={'rp-pick' + (uncategorized ? ' need' : '')}
      title="분야 바꾸기"
      onClick={(e) => e.stopPropagation()}
    >
      <span>{uncategorized ? '분야 고르기' : '분야'}</span>
      <select
        aria-label="분야 바꾸기"
        value={area || 'none'}
        onChange={(e) => onPick(e.target.value === 'none' ? null : e.target.value)}
      >
        {AREAS.map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
        <option value="none">미분류</option>
      </select>
    </label>
  )
}

function Tag({ tag }) {
  const t = TAGS[tag]
  return t ? <span className={'kb-badge ' + t[0]}>{t[1]}</span> : null
}

export default function ReportView({ memos, allMemos, routines, onOpen, renderDetail }) {
  const today = todayStr()
  const narrow = useIsNarrow()
  const thisWeek = weekStartOf(today)
  // 목요일은 주가 막 시작한 날 — 주간보고를 쓰는 날이라 끝난 주(지난 목~어제 수)를 먼저 보여준다
  const [start, setStart] = useState(() => (today === thisWeek ? addDays(thisWeek, -7) : thisWeek))
  const [openGroups, setOpenGroups] = useState(() => new Set())
  const [copied, setCopied] = useState(null) // 'done' | 'next' — 방금 복사한 칸
  const statusOf = useHeldStatus(renderDetail)
  // 끌어서 분야 옮기기 (2026-12-07, 사용자: "미분류나 다른칸으로 드래그해서 옮기기 가능?").
  // 브라우저 기본 끌기(draggable) — 달력 목록과 같은 길이라 아이폰은 길게 눌러 끈다.
  // 끄는 동안 화면 아래에 분야 버튼 줄이 뜬다: 표에 없는 분야(차량 등)·개인(보고서에서 빼기)도 놓을 수 있게.
  const drag = useRef(null) // { l, from }
  const [dragging, setDragging] = useState(false)
  const [over, setOver] = useState(null)

  const samples = useMemo(() => reportSamples(allMemos, routines), [allMemos, routines])
  const r = buildWeekly({ memos, routines, samples, start, today, isDone: (m) => statusOf(m) === 'done' })

  const rel = start === thisWeek ? '이번 주' : start === addDays(thisWeek, -7) ? '지난주' : start === addDays(thisWeek, 7) ? '다음 주' : ''

  // 양식의 내 Part 칸이 둘(금주 실적·계획)이라 복사도 칸마다 (2026-12-09, 사용자가 준 양식 기준)
  const texts = { done: formText(r, 'done'), next: formText(r, 'next') }
  function copy(col) {
    const text = texts[col]
    const done = () => {
      setCopied(col)
      setTimeout(() => setCopied((c) => (c === col ? null : c)), 1500)
    }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text) && done())
    } else if (fallbackCopy(text)) done()
  }

  const toggle = (key) =>
    setOpenGroups((s) => {
      const n = new Set(s)
      if (n.has(key)) n.delete(key)
      else n.add(key)
      return n
    })

  const applyArea = (l, a) => {
    if (l.group) l.routineIds.forEach((id) => setRoutineArea(id, a))
    else setArea(l.m, a)
  }
  const endDrag = () => {
    drag.current = null
    setDragging(false)
    setOver(null)
  }
  const dragProps = (l, from) => ({
    draggable: true,
    onDragStart: (e) => {
      e.stopPropagation()
      drag.current = { l, from }
      e.dataTransfer.setData('text/plain', 'report-line')
      e.dataTransfer.effectAllowed = 'move'
      // 끌기를 시작한 그 순간에 화면을 바꾸면 크롬이 끌기를 취소한다 — 한 박자 뒤에
      setTimeout(() => drag.current && setDragging(true), 0)
    },
    onDragEnd: endDrag,
  })
  // 놓는 곳 — 표의 분야 줄 하나(미분류 포함, area null), 또는 아래 버튼 줄의 분야 하나
  const dropProps = (area, key) => ({
    onDragOver: (e) => {
      if (!drag.current || drag.current.from === area) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      if (over !== key) setOver(key)
    },
    onDragLeave: (e) => {
      if (!e.currentTarget.contains(e.relatedTarget)) setOver((k) => (k === key ? null : k))
    },
    onDrop: (e) => {
      e.preventDefault()
      const d = drag.current
      endDrag()
      if (d && d.from !== area) applyArea(d.l, area)
    },
  })

  const pickFor = (l, sectionArea) => {
    // 폰은 미분류 줄에만 — 줄마다 붙으면 카드가 버튼투성이가 된다 (PC는 줄에 마우스를 올리면)
    const unc = !sectionArea
    if (narrow && !unc) return null
    if (l.group) {
      return (
        <AreaPick
          area={sectionArea}
          uncategorized={unc}
          onPick={(a) => applyArea(l, a)}
        />
      )
    }
    return <AreaPick area={sectionArea} uncategorized={unc} onPick={(a) => applyArea(l, a)} />
  }

  // 폰: 누른 줄이 그 자리에서 상세로 바뀐다. 한 메모가 두 칸에 걸리면(진행 중 + 다음 주) 첫 줄에서만
  let detailShown = false
  const memoLine = (l, col, sectionArea, sub) => {
    const m = l.m
    const d = !detailShown && renderDetail ? renderDetail(m.id) : null
    if (d) {
      detailShown = true
      return <div className="rp-detail" key={m.id + col}>{d}</div>
    }
    const res = col === 'done' && !l.sub ? (m.result || '').trim() : ''
    return (
      <div
        key={m.id + col}
        className={'rp-line' + (sub ? ' rp-subline' : '')}
        onClick={() => onOpen(m.id)}
        {...dragProps(l, sectionArea)}
      >
        <span className="rp-date">{md(l.date)}</span>
        <span className="rp-text">
          <span className="rp-t">
            {m.repeat ? '↻ ' : ''}
            {m.title || '제목 없음'}
          </span>
          {l.repeat > 1 && <span className="rp-sub"> {l.repeat}회</span>}
          {(l.sub || res) && <span className="rp-sub"> — {l.sub || res}</span>}
          {l.amount > 0 && <span className="rp-won"> {fmtWon(l.amount)}</span>}
          {l.tag && <> <Tag tag={l.tag} /></>}
        </span>
        {!sub && pickFor(l, sectionArea)}
      </div>
    )
  }

  const groupLine = (l, col, sectionArea) => {
    const key = sectionArea + '|' + l.key
    const open = openGroups.has(key)
    return (
      <Fragment key={key}>
        <div
          className={'rp-line rp-group' + (open ? ' open' : '')}
          onClick={() => toggle(key)}
          aria-expanded={open}
          {...dragProps(l, sectionArea)}
        >
          <span className="rp-date">{l.items.length}건</span>
          <span className="rp-text">
            <span className="rp-t">
              {l.group}
              {l.month && <span className="rp-month"> {l.month}</span>}
            </span>
            {!open && <span className="rp-sub"> — {l.names.join(', ')}</span>}
            {l.amount > 0 && <span className="rp-won"> {fmtWon(l.amount)}</span>}
            {l.tag && <> <Tag tag={l.tag} /></>}
            <span className="rp-caret" aria-hidden="true">{open ? '▾' : '▸'}</span>
          </span>
          {pickFor(l, sectionArea)}
        </div>
        {open &&
          l.items.map((x) =>
            memoLine({ m: x.m, date: x.date, amount: x.m.amount || 0 }, col, sectionArea, true)
          )}
      </Fragment>
    )
  }

  const lines = (list, col, sectionArea) =>
    list.map((l) => (l.group ? groupLine(l, col, sectionArea) : memoLine(l, col, sectionArea, false)))

  return (
    <div className="rp">
      <div className="rp-head">
        <button className="rp-nav" aria-label="앞 주" onClick={() => setStart(addDays(start, -7))}>
          ‹
        </button>
        <span className="rp-range">
          {mdw(r.start)} ~ {mdw(r.end)}
          {rel && <span className="rp-rel">{rel}</span>}
        </span>
        <button className="rp-nav" aria-label="다음 주" onClick={() => setStart(addDays(start, 7))}>
          ›
        </button>
        {start !== thisWeek && (
          <button className="rp-this" onClick={() => setStart(thisWeek)}>
            이번 주
          </button>
        )}
        <span className="rp-copies">
          <button className="rp-copy" onClick={() => copy('done')} disabled={!texts.done}>
            {copied === 'done' ? '복사됨' : '실적 복사'}
          </button>
          <button className="rp-copy" onClick={() => copy('next')} disabled={!texts.next}>
            {copied === 'next' ? '복사됨' : '계획 복사'}
          </button>
        </span>
      </div>
      <div className="rp-sum">
        끝낸 일 {r.doneCount}건{r.activeCount > 0 && ` · 진행 중 ${r.activeCount}건`}
        {r.amount > 0 && ` · 금액 ${fmtWon(r.amount)}`}
      </div>
      {r.sections.length === 0 ? (
        <div className="rp-empty">이 주에 끝낸 일도, 다음 주에 잡힌 일도 없습니다</div>
      ) : (
        <div className="rp-table">
          {!narrow && (
            <div className="rp-row rp-colhead">
              <div>분야</div>
              <div>실적 · {md(r.start)}~{md(r.end)}</div>
              <div>계획 · {md(r.ns)}~{md(r.ne)}</div>
            </div>
          )}
          {r.sections.map((s) => (
            <section
              key={s.area || 'none'}
              className={'rp-row' + (s.area ? '' : ' rp-none') + (over === 'row-' + s.area ? ' rp-drop' : '')}
              {...dropProps(s.area, 'row-' + s.area)}
            >
              <div className="rp-area">
                <span>{s.label}</span>
                {s.amount > 0 && <span className="rp-area-won">{fmtWon(s.amount)}</span>}
              </div>
              <div className="rp-col">
                {narrow && s.done.length > 0 && <div className="rp-col-label">실적</div>}
                {s.done.length ? lines(s.done, 'done', s.area) : !narrow && <span className="rp-nil">—</span>}
              </div>
              <div className="rp-col">
                {narrow && s.next.length > 0 && <div className="rp-col-label">계획</div>}
                {s.next.length ? lines(s.next, 'next', s.area) : !narrow && <span className="rp-nil">—</span>}
              </div>
            </section>
          ))}
        </div>
      )}
      {dragging && (
        <div className="rp-dropbar">
          {DROP_CHIPS.map(([id, label]) =>
            drag.current && drag.current.from === id ? null : (
              <div key={id || 'none'} className={'rp-chip' + (over === 'chip-' + id ? ' on' : '')} {...dropProps(id, 'chip-' + id)}>
                {label}
              </div>
            )
          )}
        </div>
      )}
    </div>
  )
}

function fallbackCopy(text) {
  const ta = document.createElement('textarea')
  ta.value = text
  ta.setAttribute('readonly', '')
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  ta.remove()
  return ok
}

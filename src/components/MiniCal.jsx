import { useState } from 'react'
import { holiday } from '../holidays'

const pad = (n) => String(n).padStart(2, '0')

// 왼쪽 메뉴의 작은 달력 (2026-12-05, A안 — 사용자: "A가 깔끔하네"). PC 전용.
// 오늘은 파란 동그라미. 날짜 고르기 전용 — 바쁜 날 굵게(3건 이상)는 2026-12-17 뺐다
// (사용자: "2건 이하를 굳이 나눈 이유가?" → 굵기 없애기. 바쁜 정도는 큰 달력에서 본다). 날짜를 누르면 메모 화면의
// 달력이 그 날로 간다(calJump). 달 넘기기는 이 작은 달력 안에서만 — 큰 달력과 따로 논다.
export default function MiniCal({ today, onPick }) {
  const [ym, setYm] = useState(() => today.slice(0, 7))
  const y = Number(ym.slice(0, 4))
  const mo = Number(ym.slice(5, 7)) - 1

  const first = new Date(y, mo, 1).getDay()
  const days = new Date(y, mo + 1, 0).getDate()
  const cells = [...Array(first).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)]
  const move = (k) => {
    const d = new Date(y, mo + k, 1)
    setYm(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`)
  }

  return (
    <div className="minical">
      <div className="minical-head">
        <span className="minical-title">
          {y}년 {mo + 1}월
        </span>
        <button className="minical-nav" aria-label="이전 달" onClick={() => move(-1)}>
          ‹
        </button>
        <button className="minical-nav" aria-label="다음 달" onClick={() => move(1)}>
          ›
        </button>
      </div>
      <div className="minical-grid">
        {['일', '월', '화', '수', '목', '금', '토'].map((d, i) => (
          <span key={d} className={'minical-dow' + (i === 0 ? ' sun' : i === 6 ? ' sat' : '')}>
            {d}
          </span>
        ))}
        {cells.map((d, i) => {
          if (d === null) return <span key={'e' + i} />
          const date = `${ym}-${pad(d)}`
          const dw = i % 7
          return (
            <button
              key={date}
              className={
                'minical-day' +
                (date === today ? ' now' : '') +
                (dw === 0 || holiday(date) ? ' sun' : dw === 6 ? ' sat' : '')
              }
              title={`${mo + 1}월 ${d}일`}
              onClick={() => onPick(date)}
            >
              {d}
            </button>
          )
        })}
      </div>
    </div>
  )
}

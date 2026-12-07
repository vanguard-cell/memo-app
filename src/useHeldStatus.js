import { useRef } from 'react'
import { memoStatus } from './derive'

// 상세가 열려 있는 동안은 그 메모를 "연 순간의 상태" 칸·자리에 붙잡아 둔다 (2026-12-07).
// 펼친 상세에서(또는 달력 목록 끝 ✓로) 완료하면 메모가 접힌 '완료' 목록이나 목록 맨 아래로
// 옮겨져 상세·줄이 사라지거나 안 보이는 곳으로 갔다 — 결과 한 줄을 쓸 틈이 없었다. 닫으면 제자리로.
//   isOpen(id) — 그 메모가 지금 열려 있나 (renderDetail처럼 열렸으면 무언가를 돌려주는 함수도 된다)
//   statusOf(m) — 정렬·칸 나누기에 쓸 상태. 화면의 배지·색은 진짜 상태(memoStatus) 그대로 쓸 것
//   statusOf.hold(m) — 상태가 바뀌기 직전에 지금 상태로 붙잡기. 줄 끝 ✓처럼 "열기 + 완료"가 한 번에
//     일어나면 열린 뒤 처음 그릴 때 이미 완료라서, 바꾸기 전에 불러야 한다.
export default function useHeldStatus(isOpen) {
  const held = useRef(null) // { id, st }
  const statusOf = (m) => {
    const st = memoStatus(m)
    if (!isOpen || !isOpen(m.id)) {
      if (held.current && held.current.id === m.id) held.current = null
      return st
    }
    if (!held.current || held.current.id !== m.id) held.current = { id: m.id, st }
    return held.current.st
  }
  statusOf.hold = (m) => {
    held.current = { id: m.id, st: memoStatus(m) }
  }
  return statusOf
}

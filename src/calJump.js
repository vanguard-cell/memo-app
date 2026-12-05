// 왼쪽 메뉴의 작은 달력에서 날짜를 누르면 메모 화면의 달력이 그 날로 간다 (2026-12-05, A안).
// 메뉴(App)와 달력(MemosView → CalendarView)은 멀리 떨어져 있어서, 고른 날을 여기 맡겨 두고
// 알림만 보낸다. 메모 화면이 아직 안 떠 있으면(루틴·보관을 보던 중) 뜨자마자 맡긴 날을 찾아간다.
let pending = null

export function requestCalJump(date) {
  pending = date
  window.dispatchEvent(new Event('cal-jump'))
}

// MemosView — 맡긴 날이 있으면 달력 보기로 바꾼다 (가져가지는 않는다)
export function peekCalJump() {
  return pending
}

// CalendarView — 맡긴 날을 가져가 그 달로 넘기고 그 날을 고른다
export function takeCalJump() {
  const d = pending
  pending = null
  return d
}

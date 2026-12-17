// 다른 창(카톡 등)을 쓰다가 이 창으로 돌아오며 누른 첫 클릭 = "창 고르기" (2026-12-17, 사용자: "카톡 쓰다가
// 빈 곳 누르면 상세가 꺼지는 게 불편하다 — 그 창을 선택하는 느낌으로 누르는 건데"). 빈 곳 클릭으로 닫는
// 곳들(상세 패널·달력 오른쪽 칸·년월 고르기·작은 목록·왼쪽 메뉴 빈 곳)은 이 클릭이면 아무것도 안 닫는다.
// 창이 다시 잡힌(focus) 직후 아주 짧은 사이에 눌린 것만 그렇게 본다 — Alt+Tab으로 돌아와 한참 뒤에 누른 건 보통 클릭.
let focusAt = 0
let wake = false
window.addEventListener('focus', () => {
  focusAt = Date.now()
})
// 다른 처리보다 먼저(capture) 이번 누름이 창 고르기인지 정해 둔다 — 뒤따르는 click도 같은 판정
const mark = () => {
  wake = Date.now() - focusAt < 400
}
// pointerdown은 mousedown·click보다 늘 먼저 온다
window.addEventListener('pointerdown', mark, true)

export const isWakeClick = () => wake

// 공용 스트로크 아이콘 (2026-07-31) — 사이드바 메뉴와 상세 액션 줄이 같은 그림 언어를 쓴다.
// 보관=상자, 삭제=휴지통: 버튼을 누르면 어디로 가는지 그림이 그대로 말해준다. (보류는 2026-10-29 없앴다)
export const ic = (path) => (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {path}
  </svg>
)

export const ICONS = {
  memo: ic(<><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></>),
  keep: ic(<><rect x="3" y="4" width="18" height="4" rx="1" /><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8" /><path d="M10 12h4" /></>),
  trash: ic(<><path d="M3 6h18" /><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" /><path d="M19 6l-1 14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 6" /></>),
  backup: ic(<path d="M17.5 19a4.5 4.5 0 0 0 .4-9A6 6 0 0 0 6.1 8.5 4.5 4.5 0 0 0 6.5 19Z" />),
  // 엑셀 내보내기 = 칸 나뉜 표 (2026-12-17)
  sheet: ic(<><rect x="3" y="4" width="18" height="16" rx="1.5" /><path d="M3 10h18" /><path d="M3 15h18" /><path d="M9 10v10" /></>),
  // 루틴 = 돌아오는 화살표. 매달·해마다 같은 자리로 돌아오는 일 (2026-08-11)
  routine: ic(<><path d="M4 10a8 8 0 0 1 13.7-5.7L20 6" /><path d="M20 3v3h-3" /><path d="M20 14a8 8 0 0 1-13.7 5.7L4 18" /><path d="M4 21v-3h3" /></>),
  restore: ic(<><path d="M12 21V9" /><path d="M8 13l4-4 4 4" /><path d="M4 5h16" /></>),
  out: ic(<><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="M16 17l5-5-5-5" /><path d="M21 12H9" /></>),
  check: ic(<path d="M4 12l6 6L20 6" />),
  undo: ic(<><path d="M9 14L4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-2" /></>),
  next: ic(<><path d="M5 12h13" /><path d="M12 6l6 6-6 6" /></>),
  calendar: ic(<><rect x="4" y="5" width="16" height="16" rx="2" /><path d="M16 3v4M8 3v4M4 11h16" /></>),
  flag: ic(<><path d="M5 21V4" /><path d="M5 4c4-2 6 2 10 0v9c-4 2-6-2-10 0" /></>),
  flagOff: ic(<><path d="M5 21V4" /><path d="M5 4c4-2 6 2 10 0v9c-4 2-6-2-10 0" /><path d="M3 3l18 18" /></>),
  chevronR: ic(<path d="M9 6l6 6-6 6" />),
  // 보기 고르기 (2026-11-09) — 보드 = 세 칸, 표 = 줄 나뉜 칸, 타임라인 = 어긋난 막대
  board: ic(<><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16M15 4v16" /></>),
  table: ic(<><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 10h18M3 15h18M9 10v10" /></>),
  timeline: ic(<><path d="M4 6h9" /><path d="M9 12h11" /><path d="M6 18h8" /></>),
  // 주간보고 (2026-12-07) — 줄 쓴 종이
  report: ic(<><path d="M6 3h9l4 4v14H6z" /><path d="M9 11h7M9 15h7M9 19h4" /></>),
  // 아침 알림 (2026-12-05) — 종
  bell: ic(<><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></>),
}

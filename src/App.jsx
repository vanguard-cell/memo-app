import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { isWakeClick } from './wakeClick'
import { exportXlsx } from './exportXlsx'
import {
  subscribe, getMemos, getTrash, getDayOrder, getAuth, signOut, downloadBackup, runDiagnostics, areaOf,
  addMemo, updateMemo, completeMemo, purgeMemos,
  getRoutines, ensureThisMonth, ensureAlarmCycles, convertRepeatMemos, dedupeCycles, cleanupBlankRoutines, adoptDoneDays, alignTentative, importData, importRoutineRows,
} from './store'
import { readRoutineXlsx } from './importXlsx'
import { todayStr } from './parser'
import { hasSupabase } from './supabase'
import useIsNarrow from './useIsNarrow'
import MemoDetail from './components/MemoDetail'
import Login from './components/Login'
import MemosView from './views/MemosView'
import TrashView from './views/TrashView'
import KeepView from './views/KeepView'
import RoutineView from './views/RoutineView'
import ErrorBoundary from './components/ErrorBoundary'
import MiniCal from './components/MiniCal'
import { requestCalJump } from './calJump'
import { ICONS } from './icons'
import { pushSupport, pushIsOn, enablePush, disablePush } from './push'

// 화면은 하나(메모) — 오늘 탭은 2026-07-15 요약 타일로 흡수, 달력 탭은 메모탭 보기로 흡수,
// 점검탭은 2026-07-14 제거(데이터는 store·서버 보존, 반복 기한 변환 예정).

// 사이드바·상세 공용 아이콘은 src/icons.jsx — 같은 그림 언어 (2026-07-31 모듈로 분리)

// 8월치 따라잡기 — 이 기기에서 한 번만 돈다 (2026-08-20)
const ADOPT_KEY = 'hds-adopt-done-2026-08'

// 새 버전 감지 — 탭을 오래 열어두면 옛 코드가 계속 돌므로, 탭에 돌아올 때마다
// 배포본의 스크립트 파일명이 바뀌었는지 확인해서 새로고침 배너를 띄운다
function useUpdateReady() {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const cur = (document.querySelector('script[src*="assets/index-"]') || {}).src || ''
    const curName = cur.split('/').pop()
    if (!curName) return
    let stopped = false
    let lastCheck = 0
    async function check() {
      if (Date.now() - lastCheck < 60000) return
      lastCheck = Date.now()
      try {
        const res = await fetch('index.html', { cache: 'no-store' })
        const html = await res.text()
        const m = html.match(/assets\/(index-[\w-]+\.js)/)
        if (!stopped && m && m[1] !== curName) setReady(true)
      } catch {
        // 오프라인 등 — 조용히 넘어간다
      }
    }
    const onVis = () => {
      if (document.visibilityState === 'visible') check()
    }
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('focus', onVis)
    const iv = setInterval(check, 10 * 60 * 1000)
    return () => {
      stopped = true
      clearInterval(iv)
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('focus', onVis)
    }
  }, [])
  return ready
}

// 날짜 바뀜 알아채기 (2026-11-12) — 회사 PC에 앱을 띄워 둔 채 자정·달이 넘어가면 새로고침 전까지
// "오늘"·D-day·이번 달 루틴 회차가 어제 그대로였다(이번 달 회차는 앱을 열 때만 만들었다).
// 1분마다, 그리고 화면으로 돌아올 때 날짜를 보고, 바뀌었으면 today가 바뀐다 — 화면을 새로 그리고
// 이번 달 회차·미리 알림 회차를 다시 챙긴다. 글을 쓰는 중이면(글자가 든 칸에 커서) 다음 확인으로 미룬다.
function useToday() {
  const [today, setToday] = useState(todayStr)
  useEffect(() => {
    const check = () => {
      if (todayStr() === today) return
      const a = document.activeElement
      if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && a.value) return
      setToday(todayStr())
    }
    const onVis = () => {
      if (document.visibilityState === 'visible') check()
    }
    const iv = setInterval(check, 60000)
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('focus', onVis)
    return () => {
      clearInterval(iv)
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('focus', onVis)
    }
  }, [today])
  return today
}

export default function App() {
  const memos = useSyncExternalStore(subscribe, getMemos)
  const trash = useSyncExternalStore(subscribe, getTrash)
  const dayOrder = useSyncExternalStore(subscribe, getDayOrder)
  const auth = useSyncExternalStore(subscribe, getAuth)
  const routines = useSyncExternalStore(subscribe, getRoutines)
  const [openId, setOpenId] = useState(null)
  const [showTrash, setShowTrash] = useState(false)
  const [showKeep, setShowKeep] = useState(false)
  const [showRoutine, setShowRoutine] = useState(false)
  const [closing, setClosing] = useState(false)
  const closeTimer = useRef(null)
  // 보관 — 날짜 없이 넣어둔 메모. 완료한 것은 보관 화면 아래 '완료한 목록'에 (보관함이 잠기면 다른 화면엔 안 보인다)
  const keeps = memos.filter((m) => m.keep && m.status !== 'done')
  // 루틴·보관 메뉴 옆 숫자(안 끝난 루틴 수·남은 체크 수)는 2026-11-09 사용자 요청으로 없앴다 — 재도입 금지
  const narrow = useIsNarrow()
  const updateReady = useUpdateReady()
  // 아침 알림 — 폰 위쪽 종 아이콘 (2026-12-05). note = 몇 초 뜨는 한 줄 안내(팝업 아님)
  const [pushOn, setPushOn] = useState(false)
  const [pushBusy, setPushBusy] = useState(false)
  const [note, setNote] = useState('')
  const noteTimer = useRef(null)
  useEffect(() => {
    pushIsOn().then(setPushOn).catch(() => {})
  }, [])
  function showNote(t) {
    clearTimeout(noteTimer.current)
    setNote(t)
    noteTimer.current = setTimeout(() => setNote(''), 6000)
  }
  function togglePush() {
    if (pushBusy) return
    const sup = pushSupport()
    if (sup === 'install') return showNote('알림은 홈 화면 앱에서 켤 수 있어요 — 공유 버튼 → 홈 화면에 추가')
    if (sup !== 'ok') return showNote('이 브라우저는 알림을 받을 수 없어요')
    setPushBusy(true)
    // enablePush는 누른 자리에서 바로 — 아이폰은 그래야 허락 창을 띄운다
    const job = pushOn ? disablePush() : enablePush()
    job
      .then(() => {
        setPushOn(!pushOn)
        showNote(pushOn ? '아침 알림을 껐습니다' : '매일 아침 7:30에 알려드려요 — 지금 한 번 보냈어요')
      })
      .catch((e) => {
        if (e && e.message === 'denied') showNote('알림이 막혀 있어요 — 설정 → 알림에서 이 앱을 허용해 주세요')
        else if (e && e.message === 'dismissed') showNote('알림 허용을 누르면 켜집니다')
        else showNote('알림을 켜지 못했어요 — 잠시 뒤 다시 눌러 주세요')
      })
      .finally(() => setPushBusy(false))
  }
  const today = useToday()
  const open = memos.find((m) => m.id === openId)
  // 지금 보고 있는 화면 — 화면별 안전장치(ErrorBoundary)의 key로 쓴다.
  // 다른 화면으로 옮기면 key가 바뀌어 오류 상태가 저절로 풀린다.
  const screen = showTrash ? 'trash' : showRoutine ? 'routine' : showKeep ? 'keep' : 'memo'

  // 제목·기록·설명이 모두 빈 "임시 메모"(+ 로 만들었다가 안 쓰고 닫은 것)는 완전히 지운다.
  // 톰스톤(휴지통)이 아니라 purge — 빈 초안이 휴지통에 쌓이지 않게.
  function discardIfEmptyDraft(id) {
    // 최신 store 상태를 직접 읽는다 (제목 저장 직후 닫힘 등 타이밍에서 stale 방지)
    const m = getMemos().find((x) => x.id === id)
    if (m && !(m.title || '').trim() && (!m.history || m.history.length === 0) && !(m.desc || '').trim() && (!m.files || m.files.length === 0) && !m.keep) {
      purgeMemos([m.id])
    }
  }

  // 메모 열기 — 닫히는 중이었다면 취소하고 그대로 이어서 연다.
  // 열려있던 게 빈 초안이면 버리고 넘어간다.
  function openMemo(id) {
    clearTimeout(closeTimer.current)
    setClosing(false)
    if (openId && openId !== id) discardIfEmptyDraft(openId)
    setOpenId(id)
  }

  // 보드 칸의 + — 그 칸 상태의 새 메모(제목 빈칸·오늘 예정)를 바로 만들고 상세를 연다.
  // 작성 패널을 따로 두지 않고 상세 패널을 그대로 쓴다 (제목·날짜·작업설명·진행기록 동일).
  function openCompose(status) {
    clearTimeout(closeTimer.current)
    setClosing(false)
    if (openId) discardIfEmptyDraft(openId)
    const m = addMemo({ title: '', due: todayStr() })
    if (status === 'active') updateMemo(m.id, { stage: 'active' })
    else if (status === 'done') completeMemo(m.id)
    setOpenId(m.id)
  }

  // 왼쪽 메뉴 빈 곳이나 "메모"를 누르면 보관함·휴지통을 닫고 메모 화면으로 돌아간다
  function backToMemo() {
    setOpenId(null)
    setShowKeep(false)
    setShowTrash(false)
    setShowRoutine(false)
  }

  // 왼쪽 메뉴는 한 번에 하나만 켜진다 — 켜져 있던 걸 끄고 그 화면으로
  function goTo(which) {
    setOpenId(null)
    setShowKeep(which === 'keep' && !showKeep)
    setShowTrash(which === 'trash' && !showTrash)
    setShowRoutine(which === 'routine' && !showRoutine)
  }

  // 이름 없는 빈 줄과 주인 없는 빈 회차 치우기 — **앱을 열 때 한 번만** 돈다.
  // 예전엔 아래 ensureThisMonth와 한 묶음이라 routines.length가 바뀔 때마다 돌았는데,
  // "+ 항목"·"+ 새 묶음"은 빈 줄을 먼저 만들고 이름칸을 여는 방식이라 그 줄이 생기는
  // 순간 이 정리가 다시 돌아 방금 만든 줄을 지워버렸다 — 누른 사람에게는 아무 반응이
  // 없는 것처럼 보인다. (2026-08-22 사용자 제보)
  const cleanedOnce = useRef(false)
  useEffect(() => {
    if (!auth.ready || cleanedOnce.current) return
    cleanedOnce.current = true
    cleanupBlankRoutines()
  }, [auth.ready])

  // 이미 만들어진 회차의 가예정 표시를 지금 규칙에 맞춘다 — **앱을 열 때마다** (2026-09-07).
  // 예전엔 이 기기에서 딱 한 번만 돌아서, 그 뒤에 어긋나면 되돌릴 길이 없었다
  // (달력의 10월 예정 자리는 규칙을 읽어 그리니 흐린데, 9월 회차는 진하게 남는 식).
  // 손 안 댄 회차만 건드리므로 여러 번 돌아도 결과가 같다 — 기록을 썼거나, 날짜를
  // 확정했거나, 자동 날짜에서 옮겨둔 회차는 내가 잡은 약속이라 안 건드린다.
  // 서버와 맞춘 뒤(auth.synced)에 판단한다 — 옛 사본으로 정하면 엉뚱하게 흐려진다.
  useEffect(() => {
    if (!auth.ready || !auth.synced || !routines.length) return
    alignTentative()
  }, [auth.ready, auth.synced, routines.length, today])

  // 이번 달 회차를 채운다 — 루틴에 걸린 일이 오늘 화면·달력에 뜨려면 그 달 메모가 있어야 한다.
  // 지난 달은 자동으로 만들지 않는다(안 한 달이 우르르 살아나 화면을 덮는다). (2026-08-11)
  // ⚠️ **서버와 맞춘 뒤(auth.synced)** 만든다 — 로그인 확인만 되면 바로 만들던 때는 다른
  // 기기가 이미 만든 회차가 도착하기 전에 똑같은 것을 하나 더 만들어, 달력 한 날에 같은
  // 줄이 두 개 뜨는 일이 있었다. 만들기 전에 그렇게 겹친 회차를 먼저 치운다. (2026-09-07)
  // 미리 알림이 걸린 루틴은 알림 날이 온 달의 회차도 미리 만든다 — 10월 3일 일정의 1주 전
  // 알림은 9월에 떠야 한다(ensureAlarmCycles). 알림 규칙이 바뀌면 다시 돈다. (2026-09-15)
  const alarmKey = routines.map((r) => (r.alarm ? `${r.id}:${r.alarm.n}${r.alarm.unit}` : '')).join()
  useEffect(() => {
    if (!auth.ready || !auth.synced) return
    dedupeCycles()
    ensureThisMonth()
    ensureAlarmCycles()
    // today: 켜 둔 채 날짜가 바뀌면 다시 — 새 달 회차, 알림 날이 온 회차 (2026-11-12)
  }, [auth.ready, auth.synced, routines.length, alarmKey, today])

  // 예전 반복 메모(매달·매년)를 루틴으로 옮긴다 — 서버와 맞춘 뒤 앱을 열 때 한 번 (2026-09-15)
  const convertedOnce = useRef(false)
  useEffect(() => {
    if (!auth.ready || !auth.synced || convertedOnce.current) return
    convertedOnce.current = true
    convertRepeatMemos()
  }, [auth.ready, auth.synced])

  // 8월에 실제로 한 날로 옮겨 완료해 둔 회차 — 그 날을 루틴 예정일로 한 번에 맞춘다.
  // 앞으로는 회차 상세가 그때그때 물어보므로(매달 N일로) 이건 이미 쌓인 8월을 따라잡는
  // 일회성 정리다. 서버와 맞춘 뒤에 판단하도록 잠깐 기다린다 — 옛 사본으로 정하면
  // 엉뚱한 날이 규칙이 된다. (2026-08-20 사용자 요청)
  const [dayFix, setDayFix] = useState(null)
  useEffect(() => {
    if (!auth.ready || !routines.length) return
    if (localStorage.getItem(ADOPT_KEY)) return
    const t = setTimeout(() => {
      if (localStorage.getItem(ADOPT_KEY)) return
      const changed = adoptDoneDays('2026-08')
      localStorage.setItem(ADOPT_KEY, '1')
      if (changed.length) setDayFix(changed)
    }, 6000)
    return () => clearTimeout(t)
  }, [auth.ready, routines.length])

  // 가져오기 — 백업 파일(.json)과 월간체크리스트 엑셀(.xlsx) 둘 다 받는다.
  // 엑셀은 「항목명」 열이 있는 표를 찾아 루틴으로 읽는다 (src/importXlsx.js).
  async function importFile(file) {
    if (!file) return
    try {
      if (/\.xlsx?$/i.test(file.name)) {
        const year = new Date().getFullYear()
        const parsed = await readRoutineXlsx(file, year)
        const ok = window.confirm(
          `「${file.name}」의 [${parsed.sheet}] 시트에서 ${parsed.rows.length}건을 읽었습니다.\n` +
            `${year}년 루틴으로 넣을까요?\n\n` +
            '· 이름이 같은 루틴은 묶음·설명만 갱신됩니다 (예정일·주기·중단은 그대로)\n' +
            '· 표에 표시된 달은 그 달 완료로 들어갑니다'
        )
        if (!ok) return
        const n = importRoutineRows(parsed)
        window.alert(
          `엑셀에서 가져왔습니다 — 새 루틴 ${n.added}건, 갱신 ${n.updated}건, 지난 완료 ${n.cycles}건`
        )
        return
      }
      const n = importData(JSON.parse(await file.text()))
      if (n.kind === 'area') {
        window.alert(
          `분야를 정리했습니다 — 메모 ${n.areaMemos}건, 루틴 ${n.areaRoutines}개` +
            (n.guessed ? `\n파일 뒤에 만든 메모 ${n.guessed}건은 비슷한 메모를 보고 자동으로 정했습니다` : '')
        )
        return
      }
      window.alert(
        (n.memos + n.routines === 0
          ? '이미 다 들어 있는 내용입니다 (새로 추가된 것 없음)'
          : `가져왔습니다 — 루틴 ${n.routines}건, 메모 ${n.memos}건`) +
          (n.removed ? `\n예전에 넣은 루틴 ${n.removed}개를 거뒀습니다` : '')
      )
    } catch (e) {
      console.error('가져오기 실패', e)
      // 브라우저의 NotReadableError — 파일을 고른 뒤 읽으려는 순간 막힌 것.
      // 열에 아홉은 그 파일을 엑셀에서 열어둔 상태다(윈도우가 잠근다). 원문이 영어라 풀어 쓴다.
      const locked = /NotReadableError|could not be read|permission/i.test(
        (e && (e.name + ' ' + e.message)) || ''
      )
      window.alert(
        locked
          ? '파일을 읽지 못했습니다.\n\n' +
              '· 그 엑셀을 지금 엑셀 프로그램에서 열어두셨다면 닫고 다시 시도해 주세요 (열려 있으면 파일이 잠깁니다)\n' +
              '· 그래도 안 되면 파일을 바탕화면에 복사해서 그 복사본을 골라 보세요\n' +
              '· 회사 보안 프로그램이 브라우저의 파일 읽기를 막는 경우도 있습니다'
          : '가져오지 못했습니다: ' + e.message
      )
    }
  }

  // 닫기 — PC는 오른쪽으로 미끄러져 나간 뒤 사라진다. 빈 초안이면 지운다.
  function closePanel() {
    const closingId = openId
    if (narrow) {
      setOpenId(null)
      discardIfEmptyDraft(closingId)
      return
    }
    setClosing(true)
    clearTimeout(closeTimer.current)
    closeTimer.current = setTimeout(() => {
      setOpenId(null)
      setClosing(false)
      discardIfEmptyDraft(closingId)
    }, 160)
  }

  // 빈 곳을 누르면(또는 Esc) 패널이 닫힌다. 메모를 여는 자리·+ 버튼은 예외.
  useEffect(() => {
    if (narrow || !open) return
    const KEEP_OPEN =
      '.detail, .kb-card, .kb-add, .row, .mv-table tbody tr, .tlv-label, .tlv-bar, .cal-ev, .cal-period-chip, .update-bar, .undo-bar, .rt-row, .rt-paste, .rt-edit-row, .mv-view'
    const onDown = (e) => {
      if (isWakeClick()) return // 다른 창에서 돌아오며 누른 첫 클릭 — src/wakeClick.js
      if (e.target.closest && e.target.closest(KEEP_OPEN)) return
      closePanel()
    }
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      // 입력 중일 땐 그 입력의 Esc(수정 취소)가 우선
      const t = e.target
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return
      closePanel()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [narrow, open])

  // 폰: 누른 줄 바로 아래에 상세를 펼침 (각 뷰가 자기 줄 밑에서 호출)
  const renderDetail = (id) => {
    if (!narrow || openId !== id) return null
    if (open && open.id === id) {
      return (
        <MemoDetail key={open.id} inline memo={open} onOpen={openMemo} onClose={() => setOpenId(null)} />
      )
    }
    return null
  }

  if (hasSupabase && !auth.ready) return null
  if (hasSupabase && !auth.loggedIn) return <Login />

  const sidePanel = !narrow

  return (
    <div className={'app app-mid' + (sidePanel && open ? ' with-detail' : '')}>
      {updateReady && (
        <div className="update-bar">
          새 버전이 배포됐습니다
          <button onClick={() => window.location.reload()}>새로고침</button>
        </div>
      )}
      {!updateReady && dayFix && (
        <div className="update-bar" title={dayFix.map((c) => c.title + ": " + c.from + "일 → " + c.to + "일").join(", ")}>
          8월에 한 날에 맞춰 루틴 예정일 {dayFix.length}건을 옮겼습니다 (마우스를 올리면 목록)
          <button onClick={() => setDayFix(null)}>확인</button>
        </div>
      )}
      {!narrow && (
        <aside
          className="sidenav"
          onClick={(e) => {
            // 빈 곳(버튼·탭이 아닌 곳)을 누르면 열린 상세만 닫는다.
            // 예전엔 메모 화면으로 돌아갔는데, 루틴·보관함을 보다가 옆을 잘못 눌러
            // 화면이 통째로 바뀌는 게 놀랍다는 지적 (2026-08-11).
            // 화면은 왼쪽 메뉴를 눌렀을 때만 바뀐다 — 달력에서 빈 곳을 눌러도
            // 달력이 그대로 있고 상세만 닫히는 것과 같은 규칙.
            if (e.target.closest('button, .stab') || isWakeClick()) return
            setOpenId(null)
          }}
        >
          {/* 메뉴 글자는 영어로 (2026-12-05, 사용자: "굳 왼쪽 메뉴 영어로 다 바꾸자") — 화면 안 글자는 한국어 그대로 */}
          {/* 로고 (2026-12-18) — 라벨기 테이프 두 장, 남색 MY + 벽돌 LOG. 그림 파일은 public/logo.svg */}
          <div className="brand">
            <img className="brand-logo" src={`${import.meta.env.BASE_URL}logo.svg`} alt="My Log" />
          </div>
          {/* 검색칸(= 새 메모 칸) 자리 — 메모 화면이 여기에 그려 넣는다(MemosView의 portal).
              루틴·보관·휴지통을 볼 땐 같은 모양의 버튼 — 누르면 메모 화면으로 가서 커서가 칸에 (2026-12-05, A안) */}
          <div id="side-search" className="side-search" />
          {screen !== 'memo' && (
            <button className="side-search-ph" onClick={backToMemo}>
              검색 · 새 메모
            </button>
          )}
          {/* 작은 달력 — 날짜를 누르면 메모 화면의 달력이 그 날로 */}
          <MiniCal
            today={today}
            onPick={(date) => {
              if (screen !== 'memo') backToMemo()
              requestCalJump(date)
            }}
          />
          <button
            className={'stab' + (!showKeep && !showTrash && !showRoutine ? ' on' : '')}
            onClick={backToMemo}
          >
            <span className="stab-ic">{ICONS.memo}</span>Memo
          </button>
          {/* 루틴 — 매달·해마다 도는 일. 메모와 나란한 항목이지 메모의 상태가 아니다 (2026-08-11) */}
          <button
            className={'stab' + (showRoutine ? ' on' : '')}
            title="매달·분기·해마다 도는 일을 1년 격자로 — 칸을 누르면 그 달 완료"
            onClick={() => goTo('routine')}
          >
            <span className="stab-ic">{ICONS.routine}</span>Routine
          </button>
          {/* 보관 — 날짜 없이 넣어둔 목록(살 것 등). 달력을 보다가 한 번씩 들어와 체크하는 곳이라
              아래 서랍에서 메뉴로 올렸다 (2026-10-29 사용자 지시) */}
          <button
            className={'stab' + (showKeep ? ' on' : '')}
            title="날짜 없이 넣어둔 목록 — 들어가서 바로 체크·추가"
            onClick={() => goTo('keep')}
          >
            <span className="stab-ic">{ICONS.keep}</span>Archive
          </button>
          {/* 위는 "매일 쓰는 화면"(메모·루틴·보관)만. 휴지통과 도구(백업·가져오기)는 아래에
              아이콘 한 줄로 — 폰 상단 줄과 같은 문법. 계정도 로그아웃 옆으로 (2026-08-11 사용자 지시) */}
          <div className="sidenav-foot">
            <div className="sfoot-row">
              {[
                ['trash', ICONS.trash, '휴지통', trash.length, showTrash, () => goTo('trash')],
              ].map(([key, icon, label, n, on, go]) => (
                <button key={key} className={'sfoot-ic' + (on ? ' on' : '')} title={label} aria-label={label} onClick={go}>
                  {icon}
                  {n > 0 && <span className="sfoot-n">{n}</span>}
                </button>
              ))}
              <button
                className="sfoot-ic"
                title="백업 — 메모·루틴 전체를 JSON 파일로 저장 (사고 대비 보험)"
                aria-label="백업"
                onClick={downloadBackup}
              >
                {ICONS.backup}
              </button>
              {/* 엑셀 내보내기 (2026-12-17) — 업무대장 한 장(진행 기록은 칸 하나에). 보관 메모는 뺀다. PC만(폰 위쪽 줄은 꽉 찼다) */}
              <button
                className="sfoot-ic"
                title="엑셀 내보내기 — 업무대장 (진행 기록 포함 · 보관 메모 제외)"
                aria-label="엑셀 내보내기"
                onClick={() =>
                  exportXlsx(getMemos(), areaOf).catch((e) => {
                    console.error('엑셀 내보내기 실패', e)
                    alert('엑셀 파일을 만들지 못했습니다 — 잠시 뒤 다시 눌러 주세요')
                  })
                }
              >
                {ICONS.sheet}
              </button>
              {/* 가져오기 — 백업 되돌리기 겸 엑셀에서 루틴 읽어오기 (2026-08-11) */}
              <label
                className="sfoot-ic"
                title="가져오기 — 백업 파일(JSON) 되돌리기 · 월간체크리스트 엑셀(XLSX)에서 루틴 읽어오기"
              >
                {ICONS.restore}
                <input
                  type="file"
                  accept="application/json,.json,.xlsx,.xls"
                  onChange={(e) => {
                    importFile(e.target.files[0])
                    e.target.value = ''
                  }}
                />
              </label>
            </div>
            {hasSupabase && auth.loggedIn && (
              <>
                <button className="who" title="누르면 진단 결과가 뜹니다" onClick={runDiagnostics}>
                  {auth.email}
                </button>
                <button className="stab stab-foot" title={auth.email} onClick={signOut}>
                  <span className="stab-ic">{ICONS.out}</span>로그아웃
                </button>
              </>
            )}
          </div>
        </aside>
      )}
      <div className="workarea">
        {/* 폰 상단 — PC 사이드바와 같은 아이콘 언어로 한 줄에 (2026-08-05).
            예전엔 이메일+보관함/휴지통/백업/로그아웃이 작은 글자로 두 줄을 차지했다.
            순서는 PC 메뉴와 같게 루틴 → 보관 → 휴지통 (보류는 2026-10-29 없앴다). */}
        {narrow && (
          <header className="topbar">
            <div className="brand">
              <img className="brand-logo" src={`${import.meta.env.BASE_URL}logo.svg`} alt="My Log" />
              {hasSupabase && auth.loggedIn && (
                <button
                  className={'sync-dot' + (auth.syncError ? ' bad' : '')}
                  title={auth.email}
                  aria-label="동기화 상태 — 누르면 진단 결과"
                  onClick={runDiagnostics}
                />
              )}
              {hasSupabase && auth.syncError && <span className="sync-bad">동기화 안 됨</span>}
            </div>
            <nav className="ptabs">
              {[
                // 숫자는 휴지통만 (루틴·보관 숫자는 2026-11-09 없앴다)
                ['routine', ICONS.routine, '루틴', 0, showRoutine, () => goTo('routine')],
                ['keep', ICONS.keep, '보관', 0, showKeep, () => goTo('keep')],
                ['trash', ICONS.trash, '휴지통', trash.length, showTrash, () => goTo('trash')],
              ].map(([key, icon, label, n, on, go]) => (
                <button
                  key={key}
                  className={'ptab' + (on ? ' on' : '')}
                  title={label}
                  aria-label={label}
                  onClick={() => { setOpenId(null); go() }}
                >
                  {icon}
                  {n > 0 && <span className="ptab-n">{n}</span>}
                </button>
              ))}
              {hasSupabase && auth.loggedIn && (
                <button
                  className={'ptab' + (pushOn ? ' on' : '')}
                  title={pushOn ? '아침 알림 켜짐 (7:30) — 누르면 끕니다' : '아침 알림 받기'}
                  aria-label={pushOn ? '아침 알림 끄기' : '아침 알림 받기'}
                  aria-pressed={pushOn}
                  onClick={togglePush}
                >
                  {ICONS.bell}
                </button>
              )}
              <button className="ptab" title="백업" aria-label="백업" onClick={downloadBackup}>
                {ICONS.backup}
              </button>
              {hasSupabase && auth.loggedIn && (
                <button className="ptab" title="로그아웃" aria-label="로그아웃" onClick={signOut}>
                  {ICONS.out}
                </button>
              )}
            </nav>
          </header>
        )}
        {/* 화면마다 안전장치 — 한 화면이 잘못돼도 왼쪽 메뉴는 살아 있어 다른 화면으로 갈 수 있다.
            key가 바뀌면(=다른 화면으로 옮기면) 오류 상태가 저절로 풀린다 (2026-08-11) */}
        {/* 날짜가 바뀌면(today) 화면을 새로 그린다 — 달력의 이번 달·오늘 선택, D-day 계산이 전부 새 날짜로 */}
        <ErrorBoundary key={screen + ':' + today}>
        {showTrash ? (
          <TrashView memos={trash} onClose={() => setShowTrash(false)} />
        ) : showRoutine ? (
          <div className="layout">
            <main>
              <RoutineView routines={routines} memos={memos} onOpen={openMemo} renderDetail={renderDetail} />
            </main>
            {sidePanel && open && (
              <MemoDetail key={open.id} memo={open} closing={closing} onOpen={openMemo} onClose={closePanel} />
            )}
          </div>
        ) : showKeep ? (
          <div className="layout">
            <main>
              <KeepView
                memos={keeps}
                done={memos.filter((m) => m.keep && m.status === 'done')}
                openId={openId}
                onOpen={openMemo}
                renderDetail={renderDetail}
              />
            </main>
            {sidePanel && open && (
              <MemoDetail key={open.id} memo={open} closing={closing} onOpen={openMemo} onClose={closePanel} />
            )}
          </div>
        ) : (
          <div className="layout">
            <main>
              <MemosView memos={memos} routines={routines} dayOrder={dayOrder} onOpen={openMemo} onCompose={openCompose} renderDetail={renderDetail} />
            </main>
            {sidePanel && open && (
              <MemoDetail key={open.id} memo={open} closing={closing} onOpen={openMemo} onClose={closePanel} />
            )}
          </div>
        )}
        </ErrorBoundary>
      </div>
      {note && (
        <div className="undo-bar" role="status">
          <span>{note}</span>
        </div>
      )}
      {/* 하단 상태줄 — 엑셀식: 건수 + 동기화 상태 (PC 전용, 2026-07-30 시안) */}
      {!narrow && (
        <div className="statusbar">
          <span>메모 {memos.length}건</span>
          <span className="sb-sync">
            <span
              className={
                'sb-dot' +
                (!hasSupabase || !auth.loggedIn ? ' off' : auth.syncError ? ' bad' : '')
              }
            />
            {!hasSupabase
              ? '로컬 저장'
              : !auth.loggedIn
                ? '로그인 안 됨'
                : auth.syncError
                  ? '동기화 안 됨'
                  : '동기화 정상'}
          </span>
        </div>
      )}
    </div>
  )
}

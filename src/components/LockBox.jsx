import { useState, useSyncExternalStore } from 'react'
import { setMemoLock, subscribe, getArchive, createArchive, unlockArchive } from '../store'
import { keyFor, openText } from '../lock'

// 보관함 잠금 (2026-12-12, 사용자: "보관 전체 잠금 — 처음 한 번 비밀번호를 정하고, 열 때마다 넣고,
// 제목까지 전부 잠긴 채 서버에"). 비밀번호는 어디에도 저장하지 않는다 — 잊으면 못 연다.

// 보관 화면 대신 뜨는 칸 — 처음이면 비밀번호 정하기, 아니면 열기
export function ArchiveGate() {
  const archive = useSyncExternalStore(subscribe, getArchive)
  const setup = !archive.hasVault
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  async function go() {
    if (busy || !pw) return
    setMsg('')
    if (setup) {
      if (pw.length < 4) return setMsg('4글자 이상')
      if (pw !== pw2) return setMsg('두 칸이 다릅니다')
    }
    setBusy(true)
    try {
      if (setup) {
        const r = await createArchive(pw)
        if (r === 'exists') {
          setPw2('')
          setMsg('다른 기기에서 이미 정한 비밀번호가 있습니다 — 그 비밀번호로 여세요')
        }
      } else if (!(await unlockArchive(pw))) setMsg('비밀번호가 다릅니다')
    } catch (e) {
      console.error(e)
      setMsg('지금은 할 수 없습니다 — 인터넷 연결을 확인해 주세요')
    }
    setBusy(false)
  }

  const enter = (e) => e.key === 'Enter' && go()
  return (
    <div className="lock-box lock-gate">
      <div className="panel-sec-label">
        {setup ? '🔒 보관함 비밀번호 정하기' : '🔒 보관함이 잠겨 있습니다'}
      </div>
      {setup && (
        <div className="lock-note">
          보관 메모는 제목까지 이 비밀번호로 잠겨 저장됩니다. 비밀번호는 어디에도 저장되지 않아서, 잊으면 아무도 열 수 없습니다.
        </div>
      )}
      <div className="lock-row">
        <input
          type="password"
          className="lock-input"
          autoFocus
          autoComplete={setup ? 'new-password' : 'current-password'}
          placeholder="비밀번호"
          value={pw}
          onChange={(e) => setPw(e.target.value)}
          onKeyDown={setup ? undefined : enter}
        />
        {setup && (
          <input
            type="password"
            className="lock-input"
            autoComplete="new-password"
            placeholder="한 번 더"
            value={pw2}
            onChange={(e) => setPw2(e.target.value)}
            onKeyDown={enter}
          />
        )}
        <button className="btn-done" disabled={busy} onClick={go}>
          {busy ? (setup ? '잠그는 중…' : '여는 중…') : setup ? '정하기' : '열기'}
        </button>
        {msg && <span className="lock-msg">{msg}</span>}
      </div>
    </div>
  )
}

// 예전(메모별) 잠금으로 잠긴 메모 — 보관함 비밀번호와 다른 비밀번호였던 것만 여기 남는다.
// 그 비밀번호로 한 번 열면 보관함 잠금으로 옮겨진다(글은 작업 설명 칸으로).
export function LockedBox({ memo }) {
  const archive = useSyncExternalStore(subscribe, getArchive)
  const [pw, setPw] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  async function open() {
    if (!pw || busy) return
    setBusy(true)
    setMsg('')
    const t = await openText(await keyFor(pw, memo.lock), memo.lock)
    setBusy(false)
    if (t == null) return setMsg('비밀번호가 다릅니다')
    setMemoLock(memo.id, null, t)
  }

  // 보관함 밖에서 풀면 맨글자로 서버에 간다 — 보관함 안에서만
  if (!memo.keep || !archive.open)
    return (
      <div className="lock-box">
        <div className="panel-sec-label">🔒 예전 방식으로 잠긴 메모 — 보관으로 옮겨 보관함 안에서 열 수 있습니다</div>
      </div>
    )

  return (
    <div className="lock-box">
      <div className="panel-sec-label">🔒 예전 방식으로 잠긴 메모 — 그때 비밀번호로 한 번 열면 보관함 잠금으로 옮겨집니다</div>
      <div className="lock-row">
        <input
          type="password"
          className="lock-input"
          autoComplete="current-password"
          placeholder="그때 비밀번호"
          value={pw}
          onChange={(e) => setPw(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && open()}
        />
        <button className="btn-done" disabled={busy} onClick={open}>
          {busy ? '여는 중…' : '열기'}
        </button>
        {msg && <span className="lock-msg">{msg}</span>}
      </div>
    </div>
  )
}

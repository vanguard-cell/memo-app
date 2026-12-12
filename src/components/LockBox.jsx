import { useEffect, useRef, useState } from 'react'
import { setMemoLock } from '../store'
import { newKey, keyFor, sealText, openText } from '../lock'

// 메모 잠금 (2026-12-12, 사용자: "보관 메모에 암호 같은 걸 저장 — 제 비밀번호로 잠가서 서버에는
// 알아볼 수 없는 글자로만"). 비밀번호는 이 칸이 열려 있는 동안 화면 메모리에만 있다 —
// 상세를 닫으면 다시 잠긴다. 잊으면 못 연다(되살릴 길 없음).

// 잠그기 — 비밀번호 두 번 + [잠그기]. 지금 적힌 설명·진행 기록을 한 덩어리로 암호화한다.
// getPlain: 부른 쪽이 "아직 저장 안 된 설명"까지 넣은 지금 글을 준다.
export function LockSetup({ memo, getPlain, onDone, onCancel }) {
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  async function lock() {
    if (pw.length < 4) return setMsg('4글자 이상')
    if (pw !== pw2) return setMsg('두 칸이 다릅니다')
    setBusy(true)
    const k = await newKey(pw)
    const lockData = await sealText(k, getPlain())
    setMemoLock(memo.id, lockData)
    onDone()
  }

  return (
    <div className="lock-box">
      <div className="panel-sec-label">잠그기 — 비밀번호를 잊으면 열 수 없습니다</div>
      <div className="lock-row">
        <input
          type="password"
          className="lock-input"
          autoFocus
          autoComplete="new-password"
          placeholder="비밀번호"
          value={pw}
          onChange={(e) => setPw(e.target.value)}
        />
        <input
          type="password"
          className="lock-input"
          autoComplete="new-password"
          placeholder="한 번 더"
          value={pw2}
          onChange={(e) => setPw2(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !busy && lock()}
        />
      </div>
      <div className="lock-row">
        <button className="btn-done" disabled={busy} onClick={lock}>
          {busy ? '잠그는 중…' : '잠그기'}
        </button>
        <button className="linkish" onClick={onCancel}>
          취소
        </button>
        {msg && <span className="lock-msg">{msg}</span>}
      </div>
    </div>
  )
}

// 잠긴 메모 — 비밀번호를 넣으면 글 칸이 열린다. 고치면 자동으로 다시 암호화해 저장.
export function LockedBox({ memo }) {
  const [pw, setPw] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [text, setText] = useState(null) // null = 아직 안 열림
  const pass = useRef(null) // 열린 동안만 — 다른 기기가 다시 잠가 salt가 바뀌어도 열 수 있게
  const keyRef = useRef(null) // { key, salt, iter }
  const latest = useRef('')
  const saved = useRef('')
  const mine = useRef(null) // 내가 마지막으로 저장한 lock — 남이 바꾼 것과 가르려고
  const timer = useRef(null)
  const chain = useRef(Promise.resolve())

  async function open() {
    if (!pw) return
    setBusy(true)
    setMsg('')
    const key = await keyFor(pw, memo.lock)
    const t = await openText(key, memo.lock)
    setBusy(false)
    if (t == null) return setMsg('비밀번호가 다릅니다')
    pass.current = pw
    keyRef.current = { key, salt: memo.lock.salt, iter: memo.lock.iter }
    latest.current = saved.current = t
    mine.current = memo.lock
    setPw('')
    setText(t)
  }

  function save() {
    clearTimeout(timer.current)
    const v = latest.current
    if (!keyRef.current || v === saved.current) return
    saved.current = v
    const k = keyRef.current
    const id = memo.id
    // 차례로 — 앞의 저장이 끝난 뒤 다음 것을 (늦게 끝난 옛 글이 새 글을 덮지 않게)
    chain.current = chain.current.then(async () => {
      const l = await sealText(k, v)
      mine.current = l
      setMemoLock(id, l)
    })
  }

  // 닫을 때 적던 것 저장
  useEffect(() => () => save(), [])

  // 다른 기기에서 고친 것이 들어오면 — 지금 고치는 중이 아닐 때만 다시 푼다
  useEffect(() => {
    if (text == null || !memo.lock || memo.lock === mine.current) return
    if (latest.current !== saved.current) return
    let gone = false
    ;(async () => {
      const key = await keyFor(pass.current, memo.lock)
      const t = await openText(key, memo.lock)
      if (gone || t == null) return
      keyRef.current = { key, salt: memo.lock.salt, iter: memo.lock.iter }
      mine.current = memo.lock
      latest.current = saved.current = t
      setText(t)
    })()
    return () => {
      gone = true
    }
  }, [memo.lock])

  function relock() {
    save()
    keyRef.current = null
    pass.current = null
    setText(null)
  }

  async function unlockForGood() {
    clearTimeout(timer.current)
    await chain.current
    keyRef.current = null
    pass.current = null
    saved.current = latest.current
    setMemoLock(memo.id, null, latest.current.trim())
  }

  if (text == null)
    return (
      <div className="lock-box">
        <div className="panel-sec-label">🔒 잠긴 메모</div>
        <div className="lock-row">
          <input
            type="password"
            className="lock-input"
            autoComplete="current-password"
            placeholder="비밀번호"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !busy && open()}
          />
          <button className="btn-done" disabled={busy} onClick={open}>
            {busy ? '여는 중…' : '열기'}
          </button>
          {msg && <span className="lock-msg">{msg}</span>}
        </div>
      </div>
    )

  return (
    <div className="lock-box">
      <div className="panel-sec-label">🔓 열림 — 상세를 닫으면 다시 잠깁니다</div>
      <textarea
        className="desc-input lock-text"
        autoFocus
        value={text}
        rows={Math.max(4, text.split('\n').length + 1)}
        onChange={(e) => {
          setText(e.target.value)
          latest.current = e.target.value
          clearTimeout(timer.current)
          timer.current = setTimeout(save, 700)
        }}
        onBlur={save}
      />
      <div className="lock-row">
        <button className="linkish" onClick={relock}>
          지금 잠그기
        </button>
        <button className="linkish" title="암호를 풀고 보통 메모로 (글은 작업 설명 칸으로)" onClick={unlockForGood}>
          잠금 풀기
        </button>
      </div>
    </div>
  )
}

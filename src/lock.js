// 메모 잠금 (2026-12-12) — 비밀번호로 브라우저 안에서 암호화해, 서버·이 기기 저장소에는
// 알아볼 수 없는 글자(lock 칸)만 남긴다. 비밀번호는 어디에도 저장하지 않는다 — 잊으면 못 연다.
//
// 방식: 비밀번호 → PBKDF2(SHA-256, 60만 번, 메모마다 무작위 salt) → AES-GCM 256 열쇠.
// 저장할 때마다 새 iv. GCM이라 비밀번호가 틀리면 풀기가 실패한다(틀린 글자가 나오지 않는다).
// 이 파일은 store에 기대지 않는다.

const ITER = 600000
const enc = new TextEncoder()
const dec = new TextDecoder()

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

export async function deriveKey(password, salt, iter = ITER) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

// 새로 잠글 때 — 새 salt로 열쇠를 만든다. 돌려준 열쇠·salt로 sealText를 부른다.
export async function newKey(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  return { key: await deriveKey(password, salt), salt: b64(salt), iter: ITER }
}

// 이미 잠긴 것을 열 때 — 그 lock의 salt로 열쇠를 만든다.
export function keyFor(password, lock) {
  return deriveKey(password, unb64(lock.salt), lock.iter || ITER)
}

export async function sealText({ key, salt, iter }, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify({ text })))
  return { v: 1, iter, salt, iv: b64(iv), ct: b64(ct) }
}

// 틀린 비밀번호면 null
export async function openText(key, lock) {
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(lock.iv) }, key, unb64(lock.ct))
    return JSON.parse(dec.decode(pt)).text ?? ''
  } catch {
    return null
  }
}

// 처음 잠글 때 설명과 진행 기록을 한 덩어리 글로 — 잠긴 메모는 글 칸 하나뿐이다.
// (체크 여부·날짜는 남지 않는다. 기록 전용 줄도 글로 들어간다)
export function plainOf(memo) {
  const lines = (memo.history || []).map((h) => h && h.text).filter(Boolean)
  return [(memo.desc || '').trim(), ...lines].filter(Boolean).join('\n')
}

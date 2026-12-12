// 메모 잠금 (2026-12-12) — 비밀번호로 브라우저 안에서 암호화해, 서버·이 기기 저장소에는
// 알아볼 수 없는 글자(lock 칸)만 남긴다. 비밀번호는 어디에도 저장하지 않는다 — 잊으면 못 연다.
//
// 방식: 비밀번호 → PBKDF2(SHA-256, 60만 번, 메모마다 무작위 salt) → AES-GCM 256 열쇠.
// 저장할 때마다 새 iv. GCM이라 비밀번호가 틀리면 풀기가 실패한다(틀린 글자가 나오지 않는다).
// 이 파일은 store에 기대지 않는다.

const ITER = 600000
const enc = new TextEncoder()
const dec = new TextDecoder()

// 긴 메모도 되게 잘라서 (한 번에 펼치면 브라우저가 인자 수 한도에 걸린다)
function b64(buf) {
  const a = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000))
  return btoa(s)
}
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

// ---------------------------------------------------------------------------
// 보관함 잠금 (2026-12-12 두 번째, 사용자: "메모별 잠금 말고 보관 전체 잠금 — 처음 한 번 비밀번호를
// 정하고, 열 때마다 넣고, 보관 메모는 제목까지 전부 잠긴 채 서버에").
//
// 열쇠 한 쌍(ECDH P-256):
//   · 잠그는 열쇠(pub) — 그대로 저장. 보관함이 잠겨 있어도 이걸로 새 보관 메모를 잠글 수 있다.
//   · 여는 열쇠(priv) — 비밀번호(PBKDF2 60만 번)로 만든 열쇠로 암호화해서만 저장.
// 이 둘이 "보관함 줄"(type:'vault')이 되어 memos 표에 산다(루틴처럼) — 기기끼리 같은 열쇠를 쓴다.
// 메모 하나를 잠글 때마다 일회용 열쇠 + HKDF → AES-GCM. 비밀번호는 어디에도 저장하지 않는다.
// ---------------------------------------------------------------------------

const EC = { name: 'ECDH', namedCurve: 'P-256' }
const INFO = enc.encode('memo-archive-v1')

export async function createVault(password) {
  const pair = await crypto.subtle.generateKey(EC, true, ['deriveBits'])
  const pub = b64(await crypto.subtle.exportKey('raw', pair.publicKey))
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', pair.privateKey)
  const k = await newKey(password)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k.key, pkcs8)
  const now = new Date().toISOString()
  const vault = {
    id: crypto.randomUUID(),
    type: 'vault',
    v: 1,
    pub,
    wrap: { iter: k.iter, salt: k.salt, iv: b64(iv), ct: b64(ct) },
    createdAt: now,
    updatedAt: now,
  }
  return { vault, priv: await crypto.subtle.importKey('pkcs8', pkcs8, EC, false, ['deriveBits']) }
}

// 틀린 비밀번호면 null
export async function openVault(vault, password) {
  try {
    const key = await deriveKey(password, unb64(vault.wrap.salt), vault.wrap.iter)
    const pkcs8 = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(vault.wrap.iv) }, key, unb64(vault.wrap.ct))
    return await crypto.subtle.importKey('pkcs8', pkcs8, EC, false, ['deriveBits'])
  } catch {
    return null
  }
}

export const vaultPub = (vault) => crypto.subtle.importKey('raw', unb64(vault.pub), EC, false, [])

async function aesFrom(priv, pubKey, epkRaw, use) {
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pubKey }, priv, 256)
  const hk = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: epkRaw, info: INFO },
    hk,
    { name: 'AES-GCM', length: 256 },
    false,
    [use]
  )
}

// 겉에 남는 칸 — 동기화·삭제·첨부 파일 정리에 꼭 필요한 것만. 나머지(제목 포함)는 전부 ct 안에.
// filePaths는 저장 경로(무작위 이름)뿐 — 파일 이름은 안에 있다. 이게 없으면 파일 정리가 쓰는 파일을 지운다.
export async function sealMemo(pub, memo) {
  const eph = await crypto.subtle.generateKey(EC, true, ['deriveBits'])
  const epk = await crypto.subtle.exportKey('raw', eph.publicKey)
  const key = await aesFrom(eph.privateKey, pub, epk, 'encrypt')
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(memo)))
  const paths = (memo.files || []).map((f) => f && f.path).filter(Boolean)
  return {
    id: memo.id,
    keep: true,
    createdAt: memo.createdAt,
    updatedAt: memo.updatedAt,
    ...(memo.deleted ? { deleted: true } : {}),
    ...(paths.length ? { filePaths: paths } : {}),
    sealed: { v: 1, epk: b64(epk), iv: b64(iv), ct: b64(ct) },
  }
}

// 못 풀면 null. 겉 칸(고친 시각·삭제 표식)이 안의 것보다 우선 — 잠긴 채 합쳐지며 바뀔 수 있다.
export async function openMemo(priv, env) {
  try {
    const epk = unb64(env.sealed.epk)
    const pubKey = await crypto.subtle.importKey('raw', epk, EC, false, [])
    const key = await aesFrom(priv, pubKey, epk, 'decrypt')
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(env.sealed.iv) }, key, unb64(env.sealed.ct))
    const m = JSON.parse(dec.decode(pt))
    return { ...m, id: env.id, keep: true, updatedAt: env.updatedAt, deleted: !!env.deleted }
  } catch {
    return null
  }
}

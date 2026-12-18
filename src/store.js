import { todayStr, parse, addDays } from './parser'
import { supabase, hasSupabase } from './supabase'
import { alarmStart, alarmDays, alarmSpanMonths, splitTime, isWeeklyLive, weeklyAhead } from './schedule'
import { guessArea, areaSample, isArea } from './areas'
import { merge3, sealLocked } from './merge'
import { listStoredFiles, removeStoredFiles } from './files'
import { vaultPub, sealMemo, openMemo, createVault, openVault, keyFor, openText } from './lock'

const KEY = 'hds-memo-data-v1'

// 보관함 잠금 (2026-12-12, src/lock.js·개발노트 `보관함 잠금`) — 보관 메모는 제목까지 잠근 모양(sealed)으로만
// 이 기기·서버에 저장한다. 여는 열쇠(archivePriv)는 이 탭 메모리에만 — 보관 화면을 떠나면 버린다.
// 열려 있는 동안 state 안의 보관 메모는 맨글자, 저장·올리기 직전에 잠근 모양으로 바꾼다(wireOf).
let archivePriv = null
let pubKey = null
let pubFor = null // pubKey가 어느 보관함 줄의 것인지
const wireCache = new WeakMap() // 맨글자 보관 메모(객체) → 잠근 모양. 같은 것을 두 번 잠그지 않게
const isPlainKeep = (m) => !!(m && m.keep && !m.sealed && !m.purged && !m.type)
// 보관함 줄 — 두 기기가 거의 동시에 만들었으면 먼저 만든 것
const vaultOf = (s) =>
  (s.vaults || []).reduce((a, v) => (v.deleted || (a && (a.createdAt || '') <= (v.createdAt || '')) ? a : v), null)
// 잠긴 메모의 겉 칸 (lock.js sealMemo) — 이 밖의 칸이 붙으면 맨글자가 샌 것이라 걷어낸다
const ENVELOPE = new Set(['id', 'keep', 'createdAt', 'updatedAt', 'deleted', 'filePaths', 'sealed'])

function migrate(memos) {
  return memos.map((raw) => {
    if (raw.sealed) return raw // 잠긴 보관 메모 — 열 때 migrate한다
    // 진행 기록에서 빼는 건 첫 버전 전 시안이 저절로 남기던 "완료 처리"·"다시 열음" 줄뿐이다.
    // ⚠️ type:'log' 줄을 통째로 빼지 말 것 — 문서 접수대장 가져오기(importRoutineCycles)가 차수마다
    // 남기는 기록이 type:'log'다. 예전엔 여기서 다 빼서 가져온 차수 기록이 앱을 다시 열면 사라졌다 (2026-11-12).
    const m = {
      ...raw,
      history: (raw.history || []).filter((h) => h.text !== '완료 처리' && h.text !== '다시 열음'),
    }
    delete m.category
    // 마감 기능은 2026-09-15 없앴다 — 마감 메모는 마감일 하루짜리 일정으로 바꾼다.
    // ("던진 날 ~ 마감"으로 저장돼 있어 기간으로 두면 몇 달짜리 띠가 생긴다)
    if (m.deadline && m.period && m.period.end) {
      m.due = m.period.end
      m.period = null
    }
    delete m.deadline
    // 제목 앞의 시각("11:00 주간보고")은 시간 칸으로 — 날짜를 제목에서 떼는 것과 같은 규칙 (2026-10-29).
    // 시간 칸이 이미 차 있으면 손대지 않는다(직접 정한 값이 먼저). 루틴 회차는 빼둔다 — 회차 제목은
    // 규칙 이름에서 나오므로(cycleTitle) 떼면 "자동 제목 그대로" 판정(renamedRule 등)이 어긋난다.
    if (!m.time && !m.endTime && !m.routineId) {
      const t = splitTime(m.title)
      if (t) {
        m.title = t.title
        m.time = t.time
        if (t.endTime) m.endTime = t.endTime
      }
    }
    const p = parse(m.title)
    if (!m.period && p.period) {
      if (p.deadline) {
        // 제목에 "9/30까지"가 남아 있던 것 — 위와 같은 규칙으로 그날 하루짜리로
        m.due = p.period.end
      } else {
        m.period = p.period
        if (m.due === p.period.start) m.due = null
      }
    }
    if ((m.due || m.period) && p.cleaned && p.cleaned !== m.title) {
      m.title = p.cleaned
    }
    // 기한과 기간을 동시에 가진 메모 정리 — 기한이 기간 끝과 같으면 중복이므로 기한을 지운다
    // (달력에 같은 메모가 기한 칩 + 만기 칩으로 두 번 그려지던 문제)
    if (m.due && m.period && m.period.end && m.due === m.period.end) {
      m.due = null
    }
    // 보류는 2026-10-29 없앴다 (사용자: "보류랑 보관이랑 의미가 겹친다") — 보류해 둔 메모는
    // 보관으로 옮긴다. 둘 다 "날짜 없이 넣어둔 것"이라 진행기록·설명은 그대로 이어진다.
    if (m.hold) {
      m.keep = true
      m.due = null
      m.period = null
    }
    delete m.hold
    delete m.holdAt
    // 날짜 없는 미완료 메모는 오늘 기한으로 — 완료 전까지 오늘 화면에서 괴롭힌다
    // (보관·삭제된 메모는 예외)
    if (!m.due && !m.period && m.status !== 'done' && !m.keep && !m.deleted) {
      m.due = todayStr()
    }
    return m
  })
}

function load() {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const data = JSON.parse(raw)
      if (Array.isArray(data.memos)) {
        return {
          memos: migrate(data.memos),
          works: Array.isArray(data.works) ? data.works : [],
          routines: Array.isArray(data.routines) ? data.routines : [],
          dayOrder: data.dayOrder || {},
          vaults: Array.isArray(data.vaults) ? data.vaults : [],
        }
      }
    }
  } catch (e) {
    console.error('저장 데이터를 읽지 못했습니다', e)
  }
  return { memos: [], works: [], routines: [], dayOrder: {}, vaults: [] }
}

// 삭제는 지우지 않고 표식(deleted:true)만 남긴다 — UI에는 안 보이고,
// 다른 기기의 옛 복사본이 "서버에 없네?" 하며 다시 올려 되살리는 걸 막는다.
// 표식은 30일 뒤 동기화 때 실제로 삭제된다.
let archiveSnap = { hasVault: false, open: false }
function withVisible(s) {
  // 보관함이 잠겨 있으면 보관 메모는 어디에도(검색·표·휴지통) 안 보인다
  const hasVault = !!vaultOf(s)
  const hide = (m) => m.sealed || (hasVault && !archivePriv && m.keep)
  if (archiveSnap.hasVault !== hasVault || archiveSnap.open !== !!archivePriv)
    archiveSnap = { hasVault, open: !!archivePriv }
  return {
    ...s,
    archive: archiveSnap,
    visible: s.memos.filter((m) => !m.deleted && !hide(m)),
    // ⚠️ 화면이 읽는 목록은 반드시 여기서 한 번만 만들어 담아둔다.
    // useSyncExternalStore는 "상태가 그대로면 같은 것"이 나와야 하는데, getter에서 매번
    // filter·sort로 새 배열을 만들면 렌더할 때마다 값이 달라져 무한 렌더로 화면이 하얘진다.
    // (2026-08-11 루틴 추가하며 실제로 그렇게 됐다)
    routineList: (s.routines || [])
      .filter((r) => !r.deleted)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    // 휴지통: 삭제 표식이 붙은 메모 (최근 삭제한 것부터). 30일 뒤 동기화 때 완전 삭제된다.
    // purged(완전 삭제한 빈 표식)는 내용이 이미 지워졌으므로 휴지통에도 안 보인다.
    trash: s.memos
      .filter((m) => m.deleted && !m.purged && !hide(m))
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)),
  }
}

let state = withVisible(load())
let session = null
const listeners = new Set()

// synced = 서버와 한 번 맞춰봤는가. 이번 달 회차 만들기(ensureThisMonth)는 이걸 기다린다 —
// 안 기다리면 다른 기기가 만든 회차가 도착하기 전에 똑같은 걸 하나 더 만든다 (2026-09-07)
let authSnap = { ready: !hasSupabase, loggedIn: false, email: null, syncError: false, synced: !hasSupabase }

function notify() {
  listeners.forEach((fn) => fn())
}

function setAuth(patch) {
  authSnap = { ...authSnap, ...patch }
  notify()
}

// 이 기기에 저장이 안 된 적이 있나 — 브라우저 저장 공간(약 5MB)이 꽉 찬 것. 진단 화면에 보인다.
let storageFailed = false

// 잠긴 메모에 맨글자가 끼어들면(어느 길로든) 저장 전에 걷어낸다 — merge.js sealLocked
// 잠긴 보관 메모에 겉 칸 밖의 칸이 붙어도(잠긴 사이 늦게 온 고치기 등) 걷어낸다
const stray = (m) => m.sealed && Object.keys(m).some((k) => !ENVELOPE.has(k))
const bare = (m) => Object.fromEntries(Object.entries(m).filter(([k]) => ENVELOPE.has(k)))
function sealAll(memos) {
  const bad = (m) => stray(m) || (m.lock && (m.desc || (m.history && m.history.length)))
  return memos.some(bad) ? memos.map((m) => (stray(m) ? bare(m) : sealLocked(m))) : memos
}

// 맨글자 보관 메모를 잠근 모양으로 (wireCache에 담아 둔다)
async function ensurePub() {
  const v = vaultOf(state)
  if (!v) return null
  if (pubFor !== v.id) {
    pubKey = await vaultPub(v)
    pubFor = v.id
  }
  return pubKey
}
async function sealMany(list) {
  const pub = await ensurePub()
  if (!pub) return
  for (const m of list) if (!wireCache.has(m)) wireCache.set(m, await sealMemo(pub, m))
}
// 이 기기 밖으로(저장·서버·백업) 나가는 모양 — 보관함이 있으면 보관 메모는 잠근 것만
async function wireOf(m) {
  if (!isPlainKeep(m) || !vaultOf(state)) return m
  await sealMany([m])
  return wireCache.get(m)
}

function writeLocal(s) {
  const locked = !!vaultOf(s)
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        memos: locked ? s.memos.map((m) => (isPlainKeep(m) ? wireCache.get(m) : m)) : s.memos,
        works: s.works,
        routines: s.routines,
        dayOrder: s.dayOrder,
        vaults: s.vaults || [],
      })
    )
  } catch (e) {
    console.error('이 기기에 저장 실패 (저장 공간 부족?)', e)
    storageFailed = true
  }
}

// 보관함이 있으면 맨글자 보관 메모를 먼저 잠근 뒤 적는다(잠그기는 기다려야 해서 아주 잠깐 늦게 적힌다).
// 그 사이 또 고쳤으면 이번 것은 건너뛴다 — 나중 것이 적는다.
let persistRun = 0
function persist() {
  const s = state
  const run = ++persistRun
  const todo = vaultOf(s) ? s.memos.filter((m) => isPlainKeep(m) && !wireCache.has(m)) : []
  if (!todo.length) return writeLocal(s)
  sealMany(todo)
    .then(() => {
      if (run === persistRun) writeLocal(s)
    })
    .catch((e) => console.error('보관 메모 잠그기 실패', e))
}

// 보관함이 잠겨 있는데 메모리에 맨글자 보관 메모가 있으면(방금 잠갔다, 잠긴 채 [보관]으로 보냈다,
// 옛 사본을 읽었다) 잠근 모양으로 바꿔 둔다
let sealingMem = false
function sealInMemorySoon() {
  if (sealingMem) return
  sealingMem = true
  Promise.resolve()
    .then(async () => {
      await sealMany(state.memos.filter(isPlainKeep))
      if (archivePriv) return // 그 사이 다시 열었다
      for (const [id, x] of seen) if (isPlainKeep(x)) seen.set(id, await wireOf(x))
      const swap = (m) => (isPlainKeep(m) && wireCache.has(m) ? wireCache.get(m) : m)
      if (state.memos.some((m) => swap(m) !== m)) commit({ ...state, memos: state.memos.map(swap) })
    })
    .catch((e) => console.error('보관 메모 잠그기 실패', e))
    .finally(() => {
      sealingMem = false
    })
}

function commit(next) {
  state = withVisible({ ...next, memos: sealAll(next.memos) })
  // 저장 공간이 꽉 차 이 기기에 못 적어도 화면 반영과 서버 올리기는 그대로 간다 (2026-11-12).
  // 예전엔 여기서 오류가 나 화면도 안 바뀌고 서버에도 안 올라가서, 눌러도 반응이 없는 것처럼 보였다.
  persist()
  notify()
  if (vaultOf(state) && !archivePriv && state.memos.some(isPlainKeep)) sealInMemorySoon()
}

export function subscribe(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export const getMemos = () => state.visible
export const getTrash = () => state.trash
export const getWorks = () => state.works
export const getDayOrder = () => state.dayOrder
// 루틴 정의 — 지운 것(표식)은 빼고, 화면에 놓인 순서대로.
// 목록 자체는 withVisible()에서 만들어 담아둔다 (여기서 만들면 무한 렌더)
export const getRoutines = () => state.routineList
export const getAuth = () => authSnap
export const getArchive = () => state.archive

// ---------- 서버 동기화 ----------

// 서버에서 마지막으로 본 모양 (id → 그 줄). 두 기기가 같은 메모를 따로 고쳤을 때 "누가 무엇을
// 바꿨나"를 가르는 기준이다 (src/merge.js). 앱을 열 때는 이 기기의 사본으로 시작한다.
const seen = new Map()
for (const x of [...state.memos, ...state.works, ...state.routines, ...(state.vaults || [])]) seen.set(x.id, x)
// 옛 사본에 맨글자 보관 메모가 있으면 바로 잠가 다시 적는다
if (vaultOf(state) && state.memos.some(isPlainKeep)) {
  persist()
  sealInMemorySoon()
}

const findRow = (id) =>
  state.memos.find((m) => m.id === id) ||
  state.works.find((w) => w.id === id) ||
  state.routines.find((r) => r.id === id) ||
  (state.vaults || []).find((v) => v.id === id)

// 서버 줄을 이 기기 모양으로 — 메모만 옛 모양 고치기(migrate)를 거친다
const fromServer = (d) => (d.type || d.sealed ? d : migrate([d])[0])

// 받은 줄 중 잠긴 보관 메모를 연다 — 보관함이 열려 있을 때만 (못 열면 잠긴 채로 둔다)
async function openSealed(byId) {
  if (!archivePriv) return
  for (const [id, d] of byId) {
    if (!d.sealed) continue
    const o = await openMemo(archivePriv, d)
    if (!o) continue
    const m = migrate([o])[0]
    wireCache.set(m, d)
    byId.set(id, m)
  }
}

// 접수대장 기록 줄 되찾기 (2026-11-12) — 예전 migrate가 이 기기 사본에서 type:'log' 줄을 지웠지만
// 고친 시각(updatedAt)은 그대로라, 그 뒤로 안 고친 회차는 서버에 그 줄이 남아 있다. 고친 시각이 같은데
// 서버 쪽에 그 줄이 더 많으면 서버 것을 쓴다 — 둘은 그 줄 말고는 같은 사본이다. 한 번 받으면 같아진다.
const logCount = (m) => (m.history || []).filter((h) => h.type === 'log').length

// 한 줄 맞추기 — [쓸 것, 서버에 올려야 하나]
//  · 서버에 없다 → 내 것을 올린다
//  · 고친 시각이 같다 → 그대로 (서버에만 남은 접수대장 기록 줄이 있으면 서버 것)
//  · 둘 다 내가 마지막으로 본 뒤에 바뀌었다(두 기기에서 따로 고침) → 합쳐서 올린다
//  · 아니면 나중에 고친 쪽 (같으면 서버 것)
function reconcile(local, srv) {
  if (!srv) return [local, true]
  const lu = local.updatedAt || ''
  const su = srv.updatedAt || ''
  if (lu === su) return [logCount(srv) > logCount(local) ? srv : local, false]
  // 완전 삭제는 되돌릴 수 없다 — 한쪽이라도 완전 삭제했으면 합치지 않고 그 표식을 쓴다
  // (합치면 지운 메모에 다른 기기의 옛 칸이 섞여 빈 제목 메모로 되살아날 수 있다)
  if (srv.purged || local.purged) return srv.purged ? [srv, false] : [local, true]
  // 한쪽만 잠긴 모양이면(이 기기의 보관함이 잠겨 있다) 칸마다 합칠 수 없다 — 나중 것
  if (!!srv.sealed !== !!local.sealed) return su >= lu ? [srv, false] : [local, true]
  const base = seen.get(local.id)
  if (base && lu !== (base.updatedAt || '') && su !== (base.updatedAt || '')) {
    return [merge3(base, local, srv), true]
  }
  return su >= lu ? [srv, false] : [local, true]
}

// 맞춰보다 바뀐 줄을 이 기기 상태에 넣는다 (서버에 다시 올리지는 않는다)
function replaceRows(rows) {
  if (!rows.length) return
  const by = new Map(rows.map((x) => [x.id, x]))
  const swap = (arr) => arr.map((x) => by.get(x.id) || x)
  commit({
    ...state,
    memos: swap(state.memos),
    works: swap(state.works),
    routines: swap(state.routines),
    vaults: swap(state.vaults || []),
  })
}

// 그대로 덮어쓰기 — 방금 서버와 맞춰본 것(syncFromServer)과 완전 삭제 표식에만 쓴다
async function upsertRows(list) {
  for (let i = 0; i < list.length; i += 500) {
    const rows = await Promise.all(
      list.slice(i, i + 500).map(async (m) => ({ id: m.id, data: await wireOf(m), updated_at: m.updatedAt }))
    )
    const { error } = await supabase.from('memos').upsert(rows)
    if (error) throw error
  }
  for (const x of list) seen.set(x.id, x)
}

// 서버에 올리기 (2026-11-12 바꿈) — 올리기 직전에 서버 것을 다시 보고, 내가 마지막으로 본 뒤
// 다른 기기가 고쳤으면 덮지 않고 합쳐서 올린다(합친 것은 이 기기 화면에도 넣는다).
// 한 줄로 세워 차례로 보낸다 — 같은 메모를 연달아 고쳐도 앞뒤가 꼬이지 않게.
// 줄마다 지금 이 기기의 최신 것을 다시 읽어서 올린다(줄 서 있는 사이 또 고쳤을 수 있다).
let pushChain = Promise.resolve()
function pushMemoRows(items) {
  const ids = [...new Set(items.map((x) => x.id))]
  const run = pushChain.then(() => pushNow(ids))
  pushChain = run.catch(() => {})
  return run
}

async function pushNow(ids) {
  // 100개씩 — 서버에 묻는 주소에 id가 다 들어가므로 너무 길어지지 않게
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100)
    const { data: rows, error } = await supabase.from('memos').select('id,data').in('id', part)
    if (error) throw error
    const srv = new Map(rows.filter((r) => r.data).map((r) => [r.id, fromServer(r.data)]))
    await openSealed(srv)
    const changed = []
    const up = []
    for (const id of part) {
      const local = findRow(id)
      if (!local) continue
      const s = srv.get(id)
      const [v, push] = reconcile(local, s)
      if (v !== local) changed.push(v)
      if (push) up.push(v)
      else if (s) seen.set(id, v)
    }
    replaceRows(changed)
    if (up.length) await upsertRows(up)
  }
}

function remoteUpsert(id) {
  if (!hasSupabase || !session) return
  const memo = findRow(id)
  if (!memo) return
  pushMemoRows([memo])
    .then(() => setAuth({ syncError: false }))
    .catch((e) => {
      console.error('동기화 실패', e)
      setAuth({ syncError: true })
    })
}

function remotePushState() {
  if (!hasSupabase || !session) return
  supabase
    .from('app_state')
    .upsert({ user_id: session.user.id, day_order: state.dayOrder, updated_at: new Date().toISOString() })
    .then(({ error }) => {
      if (error) console.error('동기화 실패', error)
      setAuth({ syncError: !!error })
    })
}

// 서버에서 줄을 받아온다 — ⚠️ 서버는 한 번에 1,000줄까지만 돌려주고 나머지는 말없이 뺀다(2026-11-12).
// 그대로 두면 1,000줄이 넘는 순간 새 기기엔 일부 메모가 안 보이고, 받지 못한 줄을 "서버에 없네" 하고
// 옛 사본으로 다시 올려 다른 기기에서 고친 내용을 덮는다. 그래서 전체 개수를 같이 물어 끝까지 나눠 받는다.
// since를 주면 그 뒤에 고친 줄만.
const PAGE = 1000
async function fetchRows(since) {
  const rows = []
  for (;;) {
    let q = supabase.from('memos').select('id,data,updated_at', { count: 'exact' })
    if (since) q = q.gt('updated_at', since)
    const { data, error, count } = await q.order('id').range(rows.length, rows.length + PAGE - 1)
    if (error) throw error
    rows.push(...data)
    if (!data.length || (count != null ? rows.length >= count : data.length < PAGE)) return rows
  }
}

// ---------- 첨부 파일 치우기 (2026-11-12) ----------
// 예전엔 휴지통에서 완전 삭제해도(그리고 30일 지나 아주 지워져도) 메모만 지워지고 파일은 서버에 남아
// 저장 공간(무료 1GB)을 계속 차지했다.
// 잠긴 보관 메모는 겉의 filePaths로 (안의 files는 못 본다 — 없으면 쓰는 파일을 지운다)
const filePaths = (rows) =>
  rows.flatMap((r) => [...(r.files || []).map((f) => f && f.path), ...(r.sealed ? r.filePaths || [] : [])]).filter(Boolean)

// 지운 메모들의 파일을 서버에서 지운다 — 다른 메모가 아직 쓰는 파일은 남긴다
function dropFiles(goneRows) {
  if (!hasSupabase || !session) return
  const used = new Set(filePaths([...state.memos, ...state.works, ...state.routines]))
  const paths = [...new Set(filePaths(goneRows))].filter((p) => !used.has(p))
  if (paths.length) removeStoredFiles(paths).catch((e) => console.error('첨부 파일 지우기 실패', e))
}

// 주인 없는 파일 치우기 — 이번 수정 전에 완전 삭제한 메모들이 남긴 파일. 일주일에 한 번, 서버와 다 맞춘 뒤.
// 어느 메모(휴지통 포함)도 안 쓰고 올린 지 30일이 지난 파일만 지운다 — 다른 기기에서 막 올리고
// 아직 메모가 서버에 안 올라간 파일을 지우지 않게.
const SWEEP_KEY = 'hds-file-sweep'
async function sweepOrphanFiles() {
  try {
    if (Date.now() - Number(localStorage.getItem(SWEEP_KEY) || 0) < 7 * 86400000) return
    const used = new Set(filePaths([...state.memos, ...state.works, ...state.routines]))
    const stored = await listStoredFiles()
    // 쓰는 파일이 하나도 없다고 나오면 뭔가 잘못 읽은 것 — 아무것도 지우지 않는다
    if (!used.size && stored.length) return
    const cutoff = Date.now() - 30 * 86400000
    const orphans = stored.filter((f) => !used.has(f.path) && (Date.parse(f.createdAt) || Date.now()) < cutoff)
    if (orphans.length) await removeStoredFiles(orphans.map((f) => f.path))
    localStorage.setItem(SWEEP_KEY, String(Date.now()))
  } catch (e) {
    console.error('주인 없는 파일 치우기 실패', e)
  }
}

// 서버와 맞추기. recent = 최근에 바뀐 줄만 받아온다(켜 둔 동안 1분마다 — 아래 setInterval).
// 전부 받는 건 로그인할 때와 창으로 돌아올 때(requestSync).
let syncing = false
let newestMs = 0 // 받아온 줄 중 가장 늦게 고친 시각 — "그 뒤로 바뀐 것만" 물을 때 기준
async function syncFromServer({ recent = false } = {}) {
  if (syncing) return
  syncing = true
  try {
    // 기기마다 시계가 조금씩 달라서 10분 겹쳐 묻는다
    const since = recent && newestMs ? new Date(newestMs - 10 * 60000).toISOString() : null
    if (recent && !since) return
    const rows = await fetchRows(since)
    const st = recent ? null : (await supabase.from('app_state').select('day_order').maybeSingle()).data
    for (const r of rows) newestMs = Math.max(newestMs, Date.parse(r.updated_at) || 0)

    // ⚠️ 받아오는 동안에도 이 기기에서 고칠 수 있다 — 다 받은 뒤, 지금 상태와 한 번에(기다림 없이) 맞춘다.
    // (예전엔 맞춘 다음 app_state를 또 기다렸다가 저장해서, 그 사이 만든 메모가 화면에서 사라졌다)
    const serverById = new Map(rows.filter((r) => r.data).map((r) => [r.id, fromServer(r.data)]))
    await openSealed(serverById)
    // 서버에 맨글자로 있는 보관 메모 — 보관함이 있으면 잠근 모양으로 다시 올린다(옛 기기·보관함 만들기 전 것)
    const plainOnServer = new Set(
      rows.filter((r) => r.data && r.data.keep && !r.data.sealed && !r.data.type && !r.data.purged).map((r) => r.id)
    )
    const toPush = []
    let changed = false
    const pick = (locals) =>
      locals.map((local) => {
        const srv = serverById.get(local.id)
        serverById.delete(local.id)
        // 최근 것만 받을 땐 "서버에 없다" = "안 바뀌었다"라서 올리지 않는다
        if (!srv && recent) return local
        const [v, push] = reconcile(local, srv)
        if (push) toPush.push(v)
        else if (srv) seen.set(v.id, v)
        if (v !== local) changed = true
        return v
      })
    const memos = pick(state.memos)
    const works = pick(state.works)
    // 루틴 정의도 같은 memos 테이블에 type:'routine' 행으로 산다 (works와 같은 방식 — 서버 스키마 그대로)
    const routines = pick(state.routines)
    const vaults = pick(state.vaults || [])
    // 서버에만 있는 행
    for (const [, d] of serverById) {
      changed = true
      seen.set(d.id, d)
      if (d.type === 'work') works.push(d)
      else if (d.type === 'routine') routines.push(d)
      else if (d.type === 'vault') vaults.push(d)
      else memos.push(d)
    }
    works.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    routines.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    if (vaultOf({ vaults }))
      for (const m of memos) if (plainOnServer.has(m.id) && isPlainKeep(m) && !toPush.includes(m)) toPush.push(m)

    if (recent) {
      if (changed) commit({ ...state, memos, works, routines, vaults })
      if (toPush.length) await upsertRows(toPush)
      if (authSnap.syncError) setAuth({ syncError: false }) // 바뀐 게 없으면 화면을 다시 그리지 않는다
      return
    }

    const dayOrder = { ...((st && st.day_order) || {}), ...state.dayOrder }

    // 30일 지난 삭제 표식은 이번 동기화에서 실제로 지운다 (모든 기기에 전파된 뒤)
    const cutoff = new Date(Date.now() - 30 * 86400000).toISOString()
    const isOldTomb = (x) => x.deleted && (x.updatedAt || '') < cutoff
    const oldTombs = [...memos, ...works, ...routines].filter(isOldTomb)
    const tombIds = oldTombs.map((x) => x.id)

    commit({
      memos: memos.filter((x) => !isOldTomb(x)),
      works: works.filter((x) => !isOldTomb(x)),
      routines: routines.filter((x) => !isOldTomb(x)),
      dayOrder,
      vaults,
    })
    if (toPush.length) await upsertRows(toPush.filter((x) => !isOldTomb(x)))
    for (let i = 0; i < tombIds.length; i += 100) {
      await supabase.from('memos').delete().in('id', tombIds.slice(i, i + 100))
    }
    dropFiles(oldTombs) // 30일 지나 아주 지우는 메모의 첨부 파일도 같이
    remotePushState()
    setAuth({ syncError: false, synced: true })
    sweepOrphanFiles()
  } catch (e) {
    console.error('서버 동기화 실패', e)
    // 인터넷이 없어도 이번 달 회차는 만들어져야 한다 — 받아오기를 시도했다는 것까지가 synced
    if (recent) setAuth({ syncError: true })
    else setAuth({ syncError: true, synced: true })
  } finally {
    syncing = false
  }
}

// 탭에 다시 돌아오거나 인터넷이 재연결되면 서버와 다시 맞춘다.
// (로그인 순간에만 받아오면, 열어둔 탭이 다른 기기의 변경을 영영 못 봄)
let lastSyncAt = 0
function requestSync() {
  if (!hasSupabase || !session) return
  if (Date.now() - lastSyncAt < 15000) return // 과도한 재요청 방지
  lastSyncAt = Date.now()
  syncFromServer()
}

if (hasSupabase) {
  supabase.auth.onAuthStateChange((_event, s) => {
    const wasLoggedIn = !!session
    session = s
    // synced는 로그인·로그아웃이 실제로 바뀔 때만 다시 잡는다 — 토큰 자동 갱신
    // (한 시간마다 오는 같은 사용자의 이벤트)에 false로 되돌리면, 그 뒤로는 이번 달
    // 회차 만들기가 영영 안 돈다
    const patch = { ready: true, loggedIn: !!s, email: s ? s.user.email : null }
    if (!s) patch.synced = true
    else if (!wasLoggedIn) patch.synced = false
    setAuth(patch)
    if (s && !wasLoggedIn) {
      lastSyncAt = Date.now()
      syncFromServer()
    }
  })
  window.addEventListener('focus', requestSync)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') requestSync()
  })
  window.addEventListener('online', requestSync)
  // 켜 둔 동안 1분마다 최근에 바뀐 것만 받아온다 (2026-11-12) — 회사 PC에 띄워 둔 앱에, 폰에서 고친 것이
  // 창을 바꾸지 않아도 넘어오게. 화면이 안 보이는 동안(다른 탭·최소화)은 쉰다.
  setInterval(() => {
    if (session && authSnap.synced && document.visibilityState === 'visible') syncFromServer({ recent: true })
  }, 60000)
}

export async function signInWithGoogle() {
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin + window.location.pathname },
  })
  return error ? error.message : null
}

export async function sendLoginLink(email) {
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: window.location.origin + window.location.pathname },
  })
  return error ? error.message : null
}

export async function signOut() {
  await supabase.auth.signOut()
}

// 이 기기 저장 공간 — 브라우저는 사이트 하나에 약 5MB만 준다(같은 github.io 주소의 다른 페이지와 나눠 씀).
// 글자 하나를 2바이트로 센다 — 가장 빡빡하게 세는 브라우저(아이폰 사파리) 기준이라 실제로는 이보다 여유 있다.
function storageLine() {
  try {
    let chars = 0
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      chars += k.length + (localStorage.getItem(k) || '').length
    }
    const mb = (chars * 2) / 1048576
    const pct = Math.round((mb / 5) * 100)
    return (
      `이 기기 저장 공간: ${mb.toFixed(1)}MB 씀 · 약 ${Math.max(0, 5 - mb).toFixed(1)}MB 남음 (5MB 중 ${pct}% 사용)` +
      (storageFailed ? ' — ⚠️ 꽉 차서 이 기기에 저장이 안 된 적 있음 (서버에는 올라감)' : '')
    )
  } catch (e) {
    return '이 기기 저장 공간: 확인 실패 (' + (e.message || e) + ')'
  }
}

// 자가 진단 — 화면의 이메일을 탭하면 실행. 폰에서 "왜 안 보이는지"를 그 자리에서 알려준다.
export async function runDiagnostics() {
  const lines = []
  try {
    const { data } = await supabase.auth.getUser()
    const u = data && data.user
    lines.push(`계정: ${u ? u.email : '(로그인 안 됨)'}`)
    lines.push(`사용자 ID: ${u ? u.id.slice(0, 13) : '-'}`)
  } catch (e) {
    lines.push('계정 확인 실패: ' + (e.message || e))
  }
  try {
    const { count, error } = await supabase.from('memos').select('id', { count: 'exact', head: true })
    lines.push(error ? `서버 조회 오류: ${error.message}` : `서버에 있는 내 데이터: ${count}건`)
  } catch (e) {
    lines.push('서버 연결 실패: ' + (e.message || e))
  }
  lines.push(`이 기기에 보이는 메모: ${state.visible.length}건 (점검 ${state.works.length}건)`)
  lines.push(storageLine())
  try {
    const fs = await listStoredFiles()
    const mb = fs.reduce((a, f) => a + f.size, 0) / 1048576
    const pct = (mb / 1024) * 100
    lines.push(
      `서버 첨부 파일: ${fs.length}개 · ${mb.toFixed(1)}MB (무료 한도 1GB 중 ${pct < 1 ? '1% 미만' : Math.round(pct) + '%'} 사용)`
    )
  } catch (e) {
    lines.push('서버 첨부 파일: 확인 실패 (' + (e.message || e) + ')')
  }
  lines.push(`동기화 오류 표시: ${authSnap.syncError ? '있음' : '없음'}`)
  lines.push(`앱 버전(빌드 시각): ${typeof __BUILD__ !== 'undefined' ? __BUILD__ : '개발 모드'}`)
  lines.push(`브라우저: ${navigator.userAgent.slice(0, 80)}`)
  alert('[진단 결과]\n' + lines.join('\n'))
}

// ---------- 메모 조작 ----------

export function addMemo({ title, due, period, fromWork, keep }) {
  const now = new Date().toISOString()
  // 달력 "바로 추가"에 "11:00 회의"처럼 적어도 시각은 시간 칸으로 (migrate와 같은 규칙)
  const t = splitTime(title)
  const memo = {
    id: crypto.randomUUID(),
    title: t ? t.title : title,
    ...(t ? { time: t.time, endTime: t.endTime } : {}),
    ...autoArea(t ? t.title : title),
    status: 'open',
    keep: !!keep,
    due: keep ? null : due || null,
    period: keep ? null : period || null,
    history: [],
    fromWork: fromWork || null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    snoozeUntil: null,
  }
  commit({ ...state, memos: [memo, ...state.memos] })
  remoteUpsert(memo.id)
  return memo
}

// ---------- 보관함 잠금 (2026-12-12) ----------

// 처음 한 번 — 비밀번호를 정하고 보관함을 연다. 다른 기기가 먼저 정했으면 그걸 가져오고 'exists'
export async function createArchive(password) {
  if (vaultOf(state)) return 'exists'
  if (hasSupabase && session) {
    const { data, error } = await supabase.from('memos').select('id,data').eq('data->>type', 'vault')
    if (error) throw error
    const found = (data || []).map((r) => r.data).filter((v) => v && v.type === 'vault')
    if (found.length) {
      for (const v of found) seen.set(v.id, v)
      commit({ ...state, vaults: found })
      return 'exists'
    }
  }
  const { vault, priv } = await createVault(password)
  archivePriv = priv
  commit({ ...state, vaults: [vault] })
  await moveOldLocks(password)
  if (hasSupabase && session) {
    try {
      await upsertRows([vault])
      // 서버에 맨글자로 있던 보관 메모를 잠근 모양으로 덮는다(빠진 것은 다음 동기화가 다시 올린다)
      await upsertRows(state.memos.filter(isPlainKeep))
      setAuth({ syncError: false })
    } catch (e) {
      console.error('보관함 올리기 실패', e)
      setAuth({ syncError: true })
    }
  }
  return 'ok'
}

// 비밀번호가 맞으면 true — 잠긴 보관 메모를 이 탭 메모리에서 연다
export async function unlockArchive(password) {
  const v = vaultOf(state)
  if (!v) return false
  const priv = await openVault(v, password)
  if (!priv) return false
  archivePriv = priv
  const opened = new Map() // 잠긴 객체 → 연 것
  for (const m of state.memos) {
    if (!m.sealed) continue
    const o = await openMemo(priv, m)
    if (!o) continue
    const mm = migrate([o])[0]
    wireCache.set(mm, m)
    opened.set(m, mm)
  }
  for (const [id, x] of seen) {
    if (!x || !x.sealed) continue
    const o = await openMemo(priv, x)
    if (o) seen.set(id, migrate([o])[0])
  }
  if (archivePriv !== priv) return false // 여는 사이 화면을 떠났다
  commit({ ...state, memos: state.memos.map((m) => opened.get(m) || m) })
  await moveOldLocks(password)
  return true
}

// 보관 화면을 떠나면 — 여는 열쇠를 버리고 메모리의 보관 메모도 잠근 모양으로 (commit → sealInMemorySoon)
export function lockArchive() {
  if (!archivePriv) return
  archivePriv = null
  commit({ ...state })
}

// 예전(메모별) 잠금으로 잠근 보관 메모 — 같은 비밀번호면 풀어서 보관함 잠금으로 옮긴다.
// 다른 비밀번호였던 것은 상세에서 그 비밀번호로 한 번 열면 옮겨진다(LockBox.jsx LockedBox).
async function moveOldLocks(password) {
  for (const m of state.memos.filter((x) => x.lock && x.keep && !x.deleted && !x.sealed)) {
    const t = await openText(await keyFor(password, m.lock), m.lock)
    if (t != null) setMemoLock(m.id, null, t)
  }
}

// 메모 잠금 (2026-12-12, src/lock.js) — lock은 브라우저에서 암호화한 글 덩어리.
// 잠그면 설명·진행 기록의 맨글자를 지운다(commit의 sealAll이 한 번 더 지킨다).
// lock이 null이면 풀린 것 — 그때만 글을 설명 칸으로 되돌린다.
export function setMemoLock(id, lock, plainDesc) {
  const now = new Date().toISOString()
  commit({
    ...state,
    memos: state.memos.map((m) =>
      m.id !== id
        ? m
        : lock
          ? { ...m, lock, desc: '', history: [], updatedAt: now }
          : { ...m, lock: null, desc: plainDesc || '', updatedAt: now }
    ),
  })
  remoteUpsert(id)
}

export function updateMemo(id, patch) {
  const now = new Date().toISOString()
  const before = state.memos.find((m) => m.id === id)
  commit({
    ...state,
    memos: state.memos.map((m) =>
      m.id === id
        ? { ...m, ...patch, ...settle(m, patch), ...trackMove(m, patch), ...reArea(m, patch), updatedAt: now }
        : m
    ),
  })
  remoteUpsert(id)
  // 회차 제목을 고치면 루틴 이름도 따라 바뀐다 — 격자는 규칙 이름을, 상세는 회차 제목을
  // 보여줘서 "상세에서 고쳤는데 메인이 안 바뀐다"가 됐다 (2026-08-14 사용자 지적).
  // 아래 renamedRule이 자동 제목 모양을 지킨 경우에만 이름을 되뽑는다.
  const rule = before && typeof patch.title === 'string' ? renamedRule(before, patch.title) : null
  if (rule) updateRoutine(before.routineId, { title: rule })
}

// 회차 제목에서 바뀐 루틴 이름을 되뽑는다. 조건 둘 다 맞아야 한다:
//  · 고치기 전 제목이 자동 제목 그대로였다 = 그 달만의 제목을 쓰던 회차가 아니다
//  · 새 제목도 "○○ — 8월분" 모양이다 = 앞의 이름만 바꾼 것이다
// "8월분 재발행"처럼 그 달 얘기를 덧붙인 제목은 그 달 것으로 두고 규칙은 안 건드린다.
function renamedRule(m, next) {
  if (!m.routineId || !m.ym) return null
  const r = state.routines.find((x) => x.id === m.routineId)
  if (!r || m.title !== cycleTitle(r.title, m.ym)) return null
  const tail = cycleTitle('', m.ym)
  const v = next.trim()
  if (!v.endsWith(tail)) return null
  const name = v.slice(0, -tail.length).trim()
  return name && name !== r.title ? name : null
}

// 가예정 풀기 — 루틴이 자동으로 찍어둔 날짜(tentative)는 "아직 안 잡은 자리"일 뿐이라,
// 내가 날짜를 건드리는 순간 "내가 정한 날"이 된다 (달력에서 끌기·날짜 지정·하루 미루기·정보 수정).
// 묶음 예정일 일괄 변경은 updateMemo를 안 거치므로 여기 안 걸린다 — 그건 내가 잡은 날이 아니니까.
// dateFixed를 같이 남긴다 ([이 날로 확정]과 같은 표식): 앱을 열 때마다 도는 정렬
// (alignTentative)이 "규칙은 매번 잡음인데 이 회차는 확정이네" 하고 도로 흐리게 만들지 않게.
// 자동 날짜와 같은 날로 손수 고쳐둔 경우가 여기 걸린다. (2026-09-07)
// ---------- 분야 (2026-11-06) ----------
// 메모마다 area(안전보건·소방…, src/areas.js). 루틴 회차는 자기 칸을 쓰지 않고 루틴의 분야를 따른다 —
// 회차가 달마다 새로 생겨도 같은 분야로 묶이게. areaAuto = 앱이 추정한 것(제목을 고치면 다시 추정한다).
// 사용자가 고르거나 정리 파일로 들어온 분야는 areaAuto가 없고, 그것만 추정의 본보기가 된다.
function areaSamples(exceptId) {
  const out = []
  for (const m of state.memos) {
    if (m.deleted || m.routineId || !m.area || m.areaAuto || m.id === exceptId) continue
    out.push(areaSample(m.title, m.area))
  }
  for (const r of state.routines) if (!r.deleted && r.area) out.push(areaSample(r.title, r.area))
  return out
}
function autoArea(title, exceptId) {
  const a = guessArea(title, areaSamples(exceptId))
  return a ? { area: a, areaAuto: true } : null
}
// 제목을 고치면 다시 추정한다 — 단 내가 정한 분야(미분류로 둔 것 포함)는 건드리지 않는다
const reArea = (m, patch) =>
  typeof patch.title === 'string' && !('area' in patch) && !m.routineId && !m.areaNone && (m.areaAuto || !m.area)
    ? autoArea(patch.title, m.id)
    : null

export const areaOf = (m) => {
  if (!m) return null
  if (m.routineId) {
    const r = state.routines.find((x) => x.id === m.routineId)
    return (r && r.area) || null
  }
  return m.area || null
}

// 분야를 고른다(주간보고 화면). 루틴 회차면 루틴의 분야를 바꾼다(다음 달 회차도 같은 분야).
// 분야 없이 부르면 "미분류로 둔다" — areaNone을 남겨 보고서가 다시 추정해 도로 옮기지 않게 한다
// (2026-12-07, 사용자: 주간보고에서 줄을 미분류 칸으로 끌었는데 안 옮겨졌다). 빈 area만으로는 표시가 안 된다 —
// 분야가 비어 있는(null) 옛 루틴·메모가 있어서 그것들은 계속 추정해야 한다.
export function setArea(m, area) {
  const a = isArea(area) ? area : null
  if (m.routineId) return updateRoutine(m.routineId, { area: a, areaNone: !a })
  updateMemo(m.id, { area: a, areaAuto: false, areaNone: !a })
}
export const setRoutineArea = (id, area) => {
  const a = isArea(area) ? area : null
  updateRoutine(id, { area: a, areaNone: !a })
}

// 처음 잡은 날 · 미룬 횟수 (2026-11-06, 보고서 중간점검) — 날짜를 옮기면 원래 날짜가 덮여서
// "계획보다 늦어진 일"을 뽑을 수 없었다. 화면엔 안 보이고 보고서를 만들 때만 쓴다.
// · 기준 날짜는 하루짜리면 그날, 기간이면 끝나는 날 (늦어졌나를 보려는 것이라 끝을 본다)
// · 보관(날짜 뗌)이나 날짜 없던 메모에 날짜를 주는 건 옮긴 걸로 안 센다
// · 패치에 firstDue가 들어 있으면 되돌리기·변환이 직접 정하는 것이라 세지 않는다
const planDay = (m) => m.due || (m.period && m.period.end) || null
function trackMove(m, patch) {
  if ('firstDue' in patch) return null
  if (!('due' in patch) && !('period' in patch)) return null
  const from = planDay(m)
  const to = planDay({ ...m, ...patch })
  if (!from || !to || from === to) return null
  return { firstDue: m.firstDue || from, dueMoves: (m.dueMoves || 0) + 1 }
}

const settle = (m, patch) =>
  m.tentative && !('tentative' in patch) && ('due' in patch || 'period' in patch)
    ? { tentative: false, dateFixed: true }
    : null

export function addHistory(id, text, date) {
  const now = new Date().toISOString()
  commit({
    ...state,
    memos: state.memos.map((m) =>
      m.id === id
        ? {
            ...m,
            history: [...m.history, { date: date || todayStr(), text, ts: Date.now(), done: false }],
            // 기록을 한 줄이라도 남겼다 = 업체와 얘기가 됐다 — 가예정을 푼다 (2026-08-13)
            tentative: false,
            updatedAt: now,
          }
        : m
    ),
  })
  remoteUpsert(id)
}

export function updateHistory(id, index, patch) {
  const now = new Date().toISOString()
  commit({
    ...state,
    memos: state.memos.map((m) =>
      m.id === id
        ? {
            ...m,
            history: m.history.map((h, i) => (i === index ? { ...h, ...patch } : h)),
            updatedAt: now,
          }
        : m
    ),
  })
  remoteUpsert(id)
}

export function removeHistory(id, index) {
  const now = new Date().toISOString()
  commit({
    ...state,
    memos: state.memos.map((m) => {
      if (m.id !== id) return m
      const history = m.history.filter((_, i) => i !== index)
      // 미리 알림 체크 줄을 지우면 체크도 풀린다 — 칩과 기록이 따로 놀지 않게
      const unchecked = m.history[index] && m.history[index].alarm && !history.some((h) => h.alarm)
      return { ...m, history, ...(unchecked ? { alarmCheckedAt: null } : {}), updatedAt: now }
    }),
  })
  remoteUpsert(id)
}

// ---------- 미리 알림 체크 (2026-09-15) ----------
// 체크 = 그 메모 진행 기록에 "체크한 날 · 알림 내용 ✓" 한 줄. 기록에 체크가 생기므로
// 보드에서는 진행중으로 넘어간다(사용자 확정). 루틴 회차의 알림 내용은 루틴 정의에 있다.
const alarmOfMemo = (m) => {
  if (m.routineId) {
    const r = state.routines.find((x) => x.id === m.routineId && !x.deleted)
    return r ? r.alarm || null : null
  }
  return m.alarm || null
}

export function checkAlarm(id) {
  const m = state.memos.find((x) => x.id === id)
  const alarm = m && alarmOfMemo(m)
  if (!m || !alarm || m.alarmCheckedAt) return
  const now = new Date().toISOString()
  const today = todayStr()
  commit({
    ...state,
    memos: state.memos.map((x) =>
      x.id === id
        ? {
            ...x,
            alarmCheckedAt: today,
            history: [...x.history, { date: today, text: alarm.text, ts: Date.now(), done: true, doneAt: today, alarm: true }],
            stage: x.stage === 'todo' ? null : x.stage ?? null,
            tentative: false,
            updatedAt: now,
          }
        : x
    ),
  })
  remoteUpsert(id)
}

// 체크 풀기 — 체크할 때 남긴 줄(마지막 알림 줄)도 같이 지운다
export function uncheckAlarm(id) {
  const m = state.memos.find((x) => x.id === id)
  if (!m || !m.alarmCheckedAt) return
  const now = new Date().toISOString()
  let last = -1
  m.history.forEach((h, i) => {
    if (h.alarm) last = i
  })
  commit({
    ...state,
    memos: state.memos.map((x) =>
      x.id === id
        ? { ...x, alarmCheckedAt: null, history: x.history.filter((_, i) => i !== last), updatedAt: now }
        : x
    ),
  })
  remoteUpsert(id)
}

// 아직 안 만든 달의 루틴 알림을 체크하면 그 달 회차를 그때 만들고 체크한다
export function checkRoutineAlarm(routineId, ym) {
  const c = ensureCycle(routineId, ym)
  if (c) checkAlarm(c.id)
}

// 체크한 날 (2026-11-06) — 진행 기록엔 "적은 날"만 있어서, 지난주에 적고 이번 주에 체크한 일이
// 이번 주 실적으로 안 잡혔다. 체크하면 그날을 doneAt에 남기고, 풀면 지운다.
function flipDone(h) {
  if (h.done) {
    const rest = { ...h, done: false }
    delete rest.doneAt
    return rest
  }
  return { ...h, done: true, doneAt: todayStr() }
}

export function toggleHistory(id, index) {
  const target = state.memos.find((m) => m.id === id)
  // 알림 체크 줄의 체크를 끄는 것 = 알림 체크 해제 (줄도 같이 사라진다)
  if (target && target.history[index] && target.history[index].alarm && target.history[index].done) {
    const now = new Date().toISOString()
    const history = target.history.filter((_, i) => i !== index)
    commit({
      ...state,
      memos: state.memos.map((m) =>
        m.id === id
          ? { ...m, history, ...(history.some((h) => h.alarm) ? {} : { alarmCheckedAt: null }), updatedAt: now }
          : m
      ),
    })
    remoteUpsert(id)
    return
  }
  const now = new Date().toISOString()
  commit({
    ...state,
    memos: state.memos.map((m) =>
      m.id === id
        ? {
            ...m,
            history: m.history.map((h, i) => (i === index ? flipDone(h) : h)),
            // 체크를 켜는 건 착수 — 보드에서 할일로 고정해둔 것도 풀어준다
            stage: !m.history[index].done && m.stage === 'todo' ? null : m.stage ?? null,
            updatedAt: now,
          }
        : m
    ),
  })
  remoteUpsert(id)
}

// 반복 메모의 다음 예정일 — 원래 예정일 기준으로 굴러간다 (늦게 완료해도 주기가 안 밀림).
// 한 번은 무조건 전진하고, 그래도 과거면 오늘 이후가 될 때까지 굴린다.
function addMonthsClamped(ymd, n) {
  const [y, mo, d] = ymd.split('-').map(Number)
  const t = new Date(y, mo - 1 + n, 1)
  const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate()
  const pad = (x) => String(x).padStart(2, '0')
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(Math.min(d, last))}`
}

export function nextRepeatDate(due, repeat) {
  const today = todayStr()
  let d = due
  let guard = 0
  do {
    if (repeat === 'weekly') d = addDays(d, 7)
    else if (repeat === 'yearly') d = addMonthsClamped(d, 12)
    else d = addMonthsClamped(d, 1)
  } while (d <= today && guard++ < 200)
  return d
}

export function completeMemo(id) {
  const now = new Date().toISOString()
  const target = state.memos.find((m) => m.id === id)
  const startsYears = target && Number(target.repeatYears) > 1 && !target.routineId && target.status !== 'done'
  commit({
    ...state,
    memos: state.memos.map((m) => {
      if (m.id !== id) return m
      // 반복 메모(매주): 완료 대신 다음 주기로 굴러간다 — 할일로 복귀, 기록은 계속 쌓임 (2026-07-31).
      // 반복 종료일(repeatUntil)을 넘어가면 그때는 진짜로 끝낸다. 미리 알림 체크는 다음 주기용으로 비운다.
      if (m.repeat && m.due) {
        const next = nextRepeatDate(m.due, m.repeat)
        if (!m.repeatUntil || next <= m.repeatUntil) {
          // 한 회차를 끝낸 날을 남긴다 (2026-11-06) — 예전엔 날짜만 다음 주로 넘어가서
          // "이번 주에 했다"는 흔적이 없었고, 주간회의 같은 반복 업무가 실적에서 통째로 빠졌다.
          // due = 그 회차의 예정일, at = 완료를 누른 날. 다음 회차는 미룬 기록을 새로 센다.
          const repeatDone = [...(m.repeatDone || []), { due: m.due, at: todayStr() }]
          return {
            ...m,
            due: next,
            stage: 'todo',
            snoozeUntil: null,
            alarmCheckedAt: null,
            repeatDone,
            firstDue: null,
            dueMoves: 0,
            updatedAt: now,
          }
        }
      }
      return { ...m, status: 'done', completedAt: now, tentative: false, updatedAt: now }
    }),
  })
  remoteUpsert(id)
  if (startsYears) startYearsRoutine(id)
}

// 완료하면 N년마다 루틴이 되는 메모 (2026-11-06, 근골격계 유해요인조사) — 아직 한 번도 안 한 법정 조사는
// 시작 날을 미리 정할 수 없다(사용자: "새로 내가 작성하면 그때부터 시작"). 메모에 repeatYears를 두고,
// 완료하는 순간 그 날(예정일이 있고 지났으면 예정일)부터 N년마다 도는 루틴을 만들고 이 메모를 첫 회차로 삼는다.
// 그래서 격자에는 처음 한 해가 ✓로 남고 N년 뒤에 다음 회차가 뜬다. 되돌리기(다시 열기)는 회차만 다시 연다.
function startYearsRoutine(id) {
  const m = state.memos.find((x) => x.id === id)
  if (!m || m.routineId) return
  const n = Number(m.repeatYears)
  const today = todayStr()
  const date = m.due && m.due <= today ? m.due : today
  const r = addRoutine({
    title: m.title.trim(),
    group: m.repeatGroup || '법정 의무',
    desc: [`${n}년마다`, `최초 실시 ${date}`, m.desc && m.desc.trim()].filter(Boolean).join(' · '),
    dueDay: Number(date.slice(8, 10)),
    months: [Number(date.slice(5, 7))],
    startYm: date.slice(0, 7),
    area: m.area || null,
    everyYears: n,
  })
  updateMemo(m.id, {
    routineId: r.id,
    ym: date.slice(0, 7),
    keep: false,
    due: date,
    period: null,
    repeatYears: null,
    repeatGroup: null,
    tentative: false,
    dateFixed: true,
    firstDue: m.firstDue ?? null, // 루틴으로 바꾸는 건 날짜를 미룬 게 아니다
  })
}

export function reopenMemo(id) {
  const now = new Date().toISOString()
  commit({
    ...state,
    memos: state.memos.map((m) =>
      m.id === id ? { ...m, status: 'open', completedAt: null, updatedAt: now } : m
    ),
  })
  remoteUpsert(id)
}

export function deleteMemo(id) {
  const now = new Date().toISOString()
  commit({
    ...state,
    memos: state.memos.map((m) => (m.id === id ? { ...m, deleted: true, updatedAt: now } : m)),
  })
  remoteUpsert(id)
}

// 휴지통에서 복구 — 삭제 표식만 떼면 원래 자리(보드·달력)로 돌아온다
export function restoreMemo(id) {
  const now = new Date().toISOString()
  commit({
    ...state,
    memos: state.memos.map((m) => (m.id === id ? { ...m, deleted: false, updatedAt: now } : m)),
  })
  remoteUpsert(id)
}

// 휴지통에서 여러 개 한 번에 복구
export function restoreMemos(ids) {
  const now = new Date().toISOString()
  commit({
    ...state,
    memos: state.memos.map((m) =>
      ids.includes(m.id) ? { ...m, deleted: false, updatedAt: now } : m
    ),
  })
  if (!hasSupabase || !session) return
  pushMemoRows(state.memos.filter((m) => ids.includes(m.id)))
    .then(() => setAuth({ syncError: false }))
    .catch((e) => {
      console.error('동기화 실패', e)
      setAuth({ syncError: true })
    })
}

// 보관함에서 꺼내기 — 지정한 날짜(예정)를 달아 할 일로 보낸다 (여러 개 한 번에 가능)
export function unkeepMemos(ids, due) {
  const now = new Date().toISOString()
  commit({
    ...state,
    memos: state.memos.map((m) =>
      ids.includes(m.id) ? { ...m, keep: false, due, updatedAt: now } : m
    ),
  })
  if (!hasSupabase || !session) return
  pushMemoRows(state.memos.filter((m) => ids.includes(m.id)))
    .then(() => setAuth({ syncError: false }))
    .catch((e) => {
      console.error('동기화 실패', e)
      setAuth({ syncError: true })
    })
}

// 휴지통에서 완전 삭제 — 30일을 기다리지 않고 지금 내용을 지운다. 되돌릴 수 없음.
// 행을 통째로 지우지 않고 빈 표식(purged)만 남기는 이유: 서버에서 사라지면 다른 기기에 남아
// 있던 옛 복사본이 "서버에 없네?" 하며 다시 올려 되살아난다(휴지통에 도로 나타나던 문제).
// 표식은 화면 어디에도 안 보이고, 30일 뒤 동기화 때 행까지 실제로 지워진다.
export function purgeMemos(ids) {
  const now = new Date().toISOString()
  const idSet = new Set(ids)
  const tombs = []
  const memos = state.memos.map((m) => {
    if (!idSet.has(m.id)) return m
    const tomb = {
      id: m.id,
      deleted: true,
      purged: true,
      title: '',
      history: [],
      createdAt: m.createdAt || now,
      updatedAt: now,
    }
    tombs.push(tomb)
    return tomb
  })
  if (!tombs.length) return
  const gone = state.memos.filter((m) => idSet.has(m.id))
  commit({ ...state, memos })
  dropFiles(gone)
  if (!hasSupabase || !session) return
  // 합치지 않고 그대로 덮는다 — 지운 것에 다른 기기의 옛 내용이 도로 붙으면 안 된다
  upsertRows(tombs)
    .then(() => setAuth({ syncError: false }))
    .catch((e) => {
      console.error('완전 삭제 동기화 실패', e)
      setAuth({ syncError: true })
    })
}

// 제목 앞머리로 쓴 말머리 목록 — 최근에 쓴 순. 입력칸에서 "["를 쳤을 때 보여준다.
// 고정 목록을 두지 않는 이유는 TagSuggest.jsx에 적어 뒀다(쓰는 말이 계속 늘어난다).
// 루틴 회차 제목([전표]…)도 같이 센다 — 그게 제일 많이 쓰는 말머리다. (2026-10-07)
const TAG_RE = /^\s*\[([^\][\n]{1,12})\]/
export function knownTags(limit = 20) {
  // 손으로 쓴 메모의 말머리를 먼저, 루틴 회차에서만 본 말머리는 뒤로. 루틴은 매달 1일에
  // 서른 몇 건이 한꺼번에 생겨서, 그냥 최근순으로 세면 [전표]·[정기점검]이 한 달 내내
  // 윗자리를 차지하고 정작 내가 쓰는 말이 밀린다. (2026-10-07)
  const mine = new Map()
  const auto = new Map()
  for (const m of state.memos) {
    if (m.deleted) continue
    const g = TAG_RE.exec(m.title || '')
    const tag = g && g[1].trim()
    if (!tag) continue
    const box = m.routineId ? auto : mine
    const at = m.createdAt || m.updatedAt || ''
    if (!box.has(tag) || box.get(tag) < at) box.set(tag, at)
  }
  const recent = (box) =>
    [...box.entries()].sort((a, b) => (a[1] < b[1] ? 1 : -1)).map(([t]) => t)
  const out = recent(mine)
  for (const t of recent(auto)) if (!out.includes(t)) out.push(t)
  return out.slice(0, limit)
}

// ---------- 루틴 (매달·분기·해마다 도는 일) — 2026-08-11 ----------
// 정의와 회차를 나눈다:
//  · 정의(routines) = 반복 규칙 그 자체. 이름·묶음·매달 같은 설명(엑셀 비고 열)·예정일·해당 월.
//  · 회차(memos) = 그 달의 실제 일. 그냥 메모라서 달력·오늘·검색·상세·파일·진행기록이 전부 그대로 붙는다.
// 회차에 repeat를 쓰지 않는 이유: repeat은 메모 하나가 앞으로 굴러가는 방식이라
// "몇 월에 했나"가 안 남는다. 격자로 1년을 보려면 달마다 회차가 따로 있어야 한다.
// 회차는 미리 12개를 만들지 않는다 — 이번 달치만 자동으로, 나머지는 칸을 누를 때.

const pad2 = (n) => String(n).padStart(2, '0')
export const thisYm = () => todayStr().slice(0, 7)

// 연월 옮기기 — '2026-08'에서 +1이면 '2026-09', -1이면 '2026-07'
export function shiftYm(ym, n) {
  const [y, m] = ym.split('-').map(Number)
  const t = new Date(y, m - 1 + (Number(n) || 0), 1)
  return `${t.getFullYear()}-${pad2(t.getMonth() + 1)}`
}

// 두 연월의 차이(달 수) — '2026-08' → '2026-09'는 1
export const ymDiff = (from, to) => {
  const [ay, am] = from.split('-').map(Number)
  const [by, bm] = to.split('-').map(Number)
  return (by - ay) * 12 + (bm - am)
}

// 그 달의 예정일 — 말일보다 큰 날짜(31일 등)는 그 달 말일로 당긴다.
// dueShift는 "일이 벌어지는 달이 그 달분이 아닐 때" 쓴다: 8월분 전기요금 고지서가
// 익월 3일에 나오면 dueDay=3·dueShift=1 → 8월분의 날짜가 9월 3일이 된다.
// (2026-09-07 사용자: "8월분이 익월 3일쯤에 발행되거든 — 수동으로 옮긴 8월분하고
//  자동으로 만들어진 9월분이 같이 뜬다")
export function routineDue(ym, dueDay, dueShift) {
  const target = dueShift ? shiftYm(ym, dueShift) : ym
  const [y, m] = target.split('-').map(Number)
  const last = new Date(y, m, 0).getDate()
  return `${target}-${pad2(Math.min(Math.max(1, dueDay || 1), last))}`
}

// 규칙이 정한 그 달 회차의 날짜 — routineDue를 부를 때 dueShift를 빠뜨리지 않도록
// 정의를 통째로 받는 이 함수를 쓴다
export const cycleDue = (r, ym) => routineDue(ym, r.dueDay, r.dueShift)

// 그 달분을 처리하는 달 — 8월분·익월 발행이면 '2026-09'
export const cycleYm = (r, ym) => shiftYm(ym, r.dueShift || 0)

// 반대로, 이 달에 처리하는 것은 몇 월분인가 — 익월 발행이면 9월에 하는 건 8월분
export const labelYm = (r, ym) => shiftYm(ym, -(r.dueShift || 0))

// 회차 메모의 자동 제목 — 이름을 고칠 때 "손대지 않은 회차"를 가려내는 데도 쓴다
export const cycleTitle = (title, ym) => `${title} — ${Number(ym.slice(5, 7))}월분`

// 그 달에 해당하는 루틴인가 — months가 비어 있으면 매월, 아니면 그 달 목록에만
export function routineHasMonth(r, ym) {
  const m = Number(ym.slice(5, 7))
  if (r.startYm && ym < r.startYm) return false
  if (r.endYm && ym >= r.endYm) return false
  if (r.months && r.months.length > 0 && !r.months.includes(m)) return false
  // N년마다 (2026-11-06) — 시작한 해부터 N년 간격의 해에만. 달력 예정 자리·격자·회차 만들기가 다 여기를 본다
  const n = Number(r.everyYears) || 1
  if (n > 1) {
    const y0 = Number((r.startYm || ym).slice(0, 4))
    if ((Number(ym.slice(0, 4)) - y0) % n !== 0) return false
  }
  return true
}

export const routineOf = (id) => state.routines.find((r) => r.id === id && !r.deleted) || null

// 이미 끝난 루틴인가 — endYm이 이번 달 이후면 "그 달까지 하고 끝남"(반복 종료 날짜)이라 아직 살아 있다.
// 격자의 "중단" 묶음과 순서 매기기가 같은 판정을 쓴다. (2026-09-15 반복 종료 추가)
export const routineStopped = (r) => !!r.endYm && r.endYm <= thisYm()

export const routineCycle = (routineId, ym) =>
  state.visible.find((m) => m.routineId === routineId && m.ym === ym)

// 그 달 회차를 "만든 적이 있나" — 지운 것(휴지통 표식)까지 센다.
// routineCycle은 보이는 것만 찾으므로 그걸로 판정하면 내가 지운 회차를 앱이 다음에 열 때
// 다시 만들어낸다. 지운 건 지운 것으로 둔다. (2026-08-19 사용자: "지웠는데 자꾸 생성되지")
const cycleEverMade = (routineId, ym) =>
  state.memos.some((m) => m.routineId === routineId && m.ym === ym)

// 이름이 사실상 비어 있는가 — 눈에 안 보이는 글자(제로폭 공백 등)만 남은 것도 빈 이름으로 본다.
// 그런 게 섞이면 trim()을 통과해 "— 8월분" 같은 이름 없는 회차가 계속 만들어진다.
export const blankTitle = (t) => !String(t || '').replace(/[\s\u200b-\u200f\u2060\ufeff]/g, '')

// 루틴이 자동으로 만든 회차의 날짜는 전부 "앱이 잡은 날"이라 흐리게 태어난다 —
// 내가 날짜를 옮기거나 기록·완료하거나 [이 날로 확정]을 누르면 진해진다.
// (2026-09-15 "고정 / 매번 잡음" 선택을 없애고 이 규칙 하나로 합쳤다. flexible 필드는 더 안 쓴다)
// alarm = 미리 알림 규칙 { n, unit, daily, text } — 회차마다 규칙에서 계산해 칩을 띄운다.
export function addRoutine({ title, group, desc, dueDay, dueShift, months, startYm, alarm, area, everyYears }) {
  const now = new Date().toISOString()
  const r = {
    id: crypto.randomUUID(),
    type: 'routine',
    title: title || '',
    area: isArea(area) ? area : guessArea(title, areaSamples()),
    group: group || '기타',
    desc: desc || '',
    dueDay: dueDay || 5,
    // 0이면 그 달 안, 1이면 다음 달에 처리하는 일(익월 발행 고지서 등)
    dueShift: Number(dueShift) || 0,
    months: months || null,
    ...(Number(everyYears) > 1 ? { everyYears: Number(everyYears) } : {}),
    alarm: alarm || null,
    startYm: startYm || thisYm(),
    endYm: null,
    endNote: '',
    order: state.routines.length,
    createdAt: now,
    updatedAt: now,
  }
  commit({ ...state, routines: [...state.routines, r] })
  remoteUpsert(r.id)
  return r
}

// 예정일을 바꾸면 이미 만들어진 그 루틴의 회차 날짜도 같이 옮긴다 (완료된 회차는 그대로 —
// 지난 일은 지난 일이다). 묶음 일괄(setGroupDueDay)은 원래 그렇게 동작했는데 항목 하나를
// 고칠 때는 정의만 바뀌어서, 예정일을 14일로 고쳐도 달력의 회차는 5일에 남아 있었다.
// (2026-08-13 사용자: "각 항목마다 날짜 지정해뒀는데 달력에 표시가 안되는데?")
// 이름을 고치면 회차 제목도 따라간다 — 격자는 규칙 이름을, 달력·오늘·검색은 회차 제목을
// 보여주므로 한쪽만 바뀌면 같은 일이 두 이름으로 남는다. 단 **자동으로 지어진 제목
// ("○○ — 8월분") 그대로인 회차만** 바꾼다 — 그 달만 따로 적어둔 제목은 내가 쓴 글이다.
// 날짜와 달리 지난 회차도 같이 바꾼다(이름은 딱지일 뿐, 언제 했나는 그대로다).
// (2026-08-14 사용자: "이름을 새롬 승강기로 바꿨는데 메인에서는 안바뀌네")
export function updateRoutine(id, patch) {
  const now = new Date().toISOString()
  const before = state.routines.find((r) => r.id === id)
  // 날짜 규칙 = 예정일 + 몇 달 뒤에 하는가(dueShift). 둘 중 하나만 바뀌어도 회차를 옮긴다.
  const rule = before ? { ...before, ...patch } : null
  const dayMoved =
    before &&
    (('dueDay' in patch && Number(patch.dueDay) !== Number(before.dueDay)) ||
      ('dueShift' in patch && (Number(patch.dueShift) || 0) !== (Number(before.dueShift) || 0)))
  const newTitle = typeof patch.title === 'string' ? patch.title.trim() : ''
  const renamed = before && newTitle && newTitle !== before.title
  const routines = state.routines.map((r) => (r.id === id ? { ...r, ...patch, updatedAt: now } : r))
  const moved = []
  const memos =
    dayMoved || renamed
      ? state.memos.map((m) => {
          if (m.routineId !== id || !m.ym) return m
          let next = m
          if (dayMoved && m.status !== 'done') next = { ...next, due: cycleDue(rule, m.ym) }
          if (renamed && m.title === cycleTitle(before.title, m.ym)) {
            next = { ...next, title: cycleTitle(newTitle, m.ym) }
          }
          if (next === m) return m
          next = { ...next, updatedAt: now }
          moved.push(next)
          return next
        })
      : state.memos
  commit({ ...state, routines, memos })
  if (moved.length && hasSupabase && session) {
    pushMemoRows(moved)
      .then(() => setAuth({ syncError: false }))
      .catch((e) => {
        console.error('동기화 실패', e)
        setAuth({ syncError: true })
      })
  }
  remoteUpsert(id)
}

// 묶음 통째로 예정일 바꾸기 — 34건을 하나씩 고치는 건 일이라 묶음 단위로 준다 (2026-08-11).
// 이미 만들어진 회차의 날짜도 같이 옮긴다(완료된 회차는 그대로 둔다 — 지난 일은 지난 일이다).
export function setGroupDueDay(group, day, shift) {
  const now = new Date().toISOString()
  // 31일까지 — 그 날이 없는 달은 routineDue가 말일로 당긴다 (2026-08-14)
  const d = Math.min(31, Math.max(1, Number(day) || 1))
  const sh = Number(shift) || 0
  const ids = new Set(
    state.routines.filter((r) => !r.deleted && (r.group || '기타') === group).map((r) => r.id)
  )
  if (!ids.size) return 0
  const routines = state.routines.map((r) =>
    ids.has(r.id) ? { ...r, dueDay: d, dueShift: sh, updatedAt: now } : r
  )
  const memos = state.memos.map((m) =>
    m.routineId && ids.has(m.routineId) && m.ym && m.status !== 'done'
      ? { ...m, due: routineDue(m.ym, d, sh), updatedAt: now }
      : m
  )
  commit({ ...state, routines, memos })
  const changed = [
    ...routines.filter((r) => ids.has(r.id)),
    ...memos.filter((m) => m.routineId && ids.has(m.routineId) && m.status !== 'done'),
  ]
  if (hasSupabase && session && changed.length) {
    pushMemoRows(changed)
      .then(() => setAuth({ syncError: false }))
      .catch((e) => {
        console.error('동기화 실패', e)
        setAuth({ syncError: true })
      })
  }
  return ids.size
}

// 아직 손 안 댄 "앱이 잡아둔 날"인가 — 흐리게 둬도 되는 회차의 조건 하나.
// 기록을 썼거나, [이 날로 확정]을 눌렀거나(dateFixed), 규칙이 찍은 날에서 옮겼으면
// 이미 내가 잡은 약속이다. (2026-08-22 → 2026-10-12 조건을 한 군데로 모음)
const untouchedAutoDay = (m, r) =>
  !m.dateFixed && !(m.history || []).length && (!m.due || m.due === cycleDue(r, m.ym))

// 자동으로 찍힌 날짜가 마침 맞을 때 — 날짜를 안 옮기고 "이 날 맞다"만 표시한다
// dateFixed 표식을 같이 남긴다 — 나중에 날짜 방식을 다시 켜거나 일괄 정리가 돌 때
// "이건 내가 이 날로 확정한 것"이라 다시 흐려지지 않는다 (2026-08-22)
export const confirmDate = (id) => updateMemo(id, { tentative: false, dateFixed: true })

// 묶음 이름을 통째로 바꾼다 — 지금까지는 항목마다 ⋯ → 수정에서 같은 이름을 하나씩
// 다시 타이핑해야 했다. 그 묶음의 모든 항목(중단한 것도 데이터는 같이) 이름을 한 번에 고친다.
// (2026-08-21 사용자: "대분류 자유롭게 수정하고 싶어")
export function renameGroup(oldName, newName) {
  const name = newName.trim() || '기타'
  if (name === oldName) return
  const now = new Date().toISOString()
  const ids = new Set(
    state.routines.filter((r) => !r.deleted && (r.group || '기타') === oldName).map((r) => r.id)
  )
  if (!ids.size) return
  const routines = state.routines.map((r) => (ids.has(r.id) ? { ...r, group: name, updatedAt: now } : r))
  commit({ ...state, routines })
  const changed = routines.filter((r) => ids.has(r.id))
  if (hasSupabase && session) {
    pushMemoRows(changed)
      .then(() => setAuth({ syncError: false }))
      .catch((e) => {
        console.error('동기화 실패', e)
        setAuth({ syncError: true })
      })
  }
}

// 묶음을 통째로 지운다 — 이 묶음에 있는 살아 있는 항목을 전부 removeRoutine과 같은 규칙으로
// 지운다(기록이 남은 회차는 메모로 남고, 빈 회차만 같이 지워진다). 중단(끝난)한 항목은
// 이미 지난 일이라 그대로 둔다 — 묶음 삭제로 옛 이력까지 건드리지 않는다.
// 돌려주는 값은 지운 항목 수. (2026-08-22 사용자: "항목을 추가/삭제 할수 있는기능도 넣어줘")
export function removeGroup(groupName) {
  const now = new Date().toISOString()
  const ids = new Set(
    state.routines.filter((r) => !r.deleted && !routineStopped(r) && (r.group || '기타') === groupName).map((r) => r.id)
  )
  if (!ids.size) return 0
  const gone = state.memos.filter((m) => m.routineId && ids.has(m.routineId) && !m.deleted && !cycleHasRecord(m))
  const goneIds = new Set(gone.map((m) => m.id))
  const routines = state.routines.map((r) => (ids.has(r.id) ? { ...r, deleted: true, updatedAt: now } : r))
  const memos = state.memos.map((m) => (goneIds.has(m.id) ? { ...m, deleted: true, updatedAt: now } : m))
  commit({ ...state, routines, memos })
  const changed = [
    ...routines.filter((r) => ids.has(r.id)),
    ...memos.filter((m) => goneIds.has(m.id)),
  ]
  if (hasSupabase && session) {
    pushMemoRows(changed)
      .then(() => setAuth({ syncError: false }))
      .catch((e) => {
        console.error('동기화 실패', e)
        setAuth({ syncError: true })
      })
  }
  return ids.size
}

// 화면에서 드래그로 순서를 바꾸면(항목 순서 · 다른 묶음으로 옮기기 · 묶음 통째로 순서 바꾸기)
// 이 함수가 전체 순서를 한 번에 다시 매긴다. 몇십 건 수준이라 끼워 넣기보다 매번 전부
// 다시 번호를 매기는 쪽이 간단하고 확실하다. 중단한 항목은 화면에 안 보이므로 orderedLiveIds에
// 없다 — 지금 순서 그대로 살아 있는 항목들 뒤에 이어 붙인다. (2026-08-21)
export function reorderRoutines(orderedLiveIds) {
  const now = new Date().toISOString()
  const stoppedIds = state.routines
    .filter((r) => !r.deleted && routineStopped(r))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((r) => r.id)
  const pos = new Map([...orderedLiveIds, ...stoppedIds].map((id, i) => [id, i]))
  const routines = state.routines.map((r) =>
    pos.has(r.id) ? { ...r, order: pos.get(r.id), updatedAt: now } : r
  )
  commit({ ...state, routines })
  const changed = routines.filter((r) => pos.has(r.id))
  if (hasSupabase && session) {
    pushMemoRows(changed)
      .then(() => setAuth({ syncError: false }))
      .catch((e) => {
        console.error('동기화 실패', e)
        setAuth({ syncError: true })
      })
  }
}

// 중단 — 지우는 게 아니라 "이 달부터 안 함". 지난 회차는 이력으로 그대로 남는다
// (엑셀에서 행을 지우면 처리 이력까지 사라지던 것과 다르다)
export const stopRoutine = (id, endYm, endNote) =>
  updateRoutine(id, { endYm: endYm || thisYm(), endNote: endNote || '' })

// 회차에 남은 게 있나 — 완료·진행기록·파일 중 하나라도 있으면 "기록"이다.
const cycleHasRecord = (m) =>
  m.status === 'done' || (m.history || []).length > 0 || (m.files || []).length > 0

// 정의를 지운다. 기록이 남은 회차는 메모로 그대로 둔다(검색·이력 보존) — 다만 **아무것도
// 안 한 빈 회차는 같이 치운다**. 예전엔 전부 남겨서, 루틴을 지워도 달력에 그 달 회차가
// 계속 떠 있고 지울 곳을 찾기 어려웠다. (2026-08-19)
export function removeRoutine(id) {
  const now = new Date().toISOString()
  const gone = state.memos.filter((m) => m.routineId === id && !m.deleted && !cycleHasRecord(m))
  const goneIds = new Set(gone.map((m) => m.id))
  const routines = state.routines.map((r) => (r.id === id ? { ...r, deleted: true, updatedAt: now } : r))
  const memos = state.memos.map((m) => (goneIds.has(m.id) ? { ...m, deleted: true, updatedAt: now } : m))
  commit({ ...state, routines, memos })
  const changed = [
    ...routines.filter((r) => r.id === id),
    ...memos.filter((m) => goneIds.has(m.id)),
  ]
  if (hasSupabase && session) {
    pushMemoRows(changed)
      .then(() => setAuth({ syncError: false }))
      .catch((e) => {
        console.error('동기화 실패', e)
        setAuth({ syncError: true })
      })
  }
}

// 같은 (루틴, 연월) 회차가 둘 이상 있으면 하나로 줄인다 — 달력 한 날에 똑같은 줄이
// 두 개 뜨던 문제. 원인은 기기 사이 시차다: 앱은 로그인 확인(auth.ready)만 되면 이번 달
// 회차를 만드는데(ensureThisMonth), 서버에서 받아오기(syncFromServer)는 그보다 늦게 끝난다.
// 그래서 회사 PC가 만든 9월분이 아직 안 온 상태에서 집 PC가 또 하나를 만든다.
// (2026-09-07 사용자: "자동으로 매핑된 9월분이 같이 있는 오류")
// 남길 것은 "손댄 쪽" — 완료했거나 기록·파일이 붙은 회차. 둘 다 손댔으면 건드리지 않는다
// (내가 쓴 글이 사라지면 안 된다). 지운 표식은 남으므로 다음에 앱을 열어도 다시 안 생긴다.
export function dedupeCycles() {
  const now = new Date().toISOString()
  const groups = new Map()
  for (const m of state.memos) {
    if (!m.routineId || !m.ym || m.deleted) continue
    const k = m.routineId + '|' + m.ym
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(m)
  }
  const drop = new Set()
  for (const [, list] of groups) {
    if (list.length < 2) continue
    const r = routineOf(list[0].routineId)
    // 손댄 회차 = 완료·기록·파일이 있거나, 자동 제목("○○ — 9월분")에서 고쳐 쓴 것
    const touched = (m) =>
      cycleHasRecord(m) || (r && !blankTitle(r.title) && m.title !== cycleTitle(r.title, m.ym))
    const kept = list.filter(touched)
    if (kept.length > 1) continue // 둘 다 손댄 것 — 사람이 정할 일이라 그대로 둔다
    // 손댄 쪽을 남기고, 아무것도 손대지 않았으면 먼저 만들어진 것 하나만 남긴다
    const oldest = (a, b) => (a.createdAt || '').localeCompare(b.createdAt || '')
    const keep = kept.length ? kept[0] : list.slice().sort(oldest)[0]
    for (const m of list) if (m.id !== keep.id) drop.add(m.id)
  }
  if (!drop.size) return 0
  const memos = state.memos.map((m) => (drop.has(m.id) ? { ...m, deleted: true, updatedAt: now } : m))
  commit({ ...state, memos })
  const changed = memos.filter((m) => drop.has(m.id))
  if (hasSupabase && session) {
    pushMemoRows(changed)
      .then(() => setAuth({ syncError: false }))
      .catch((e) => {
        console.error('동기화 실패', e)
        setAuth({ syncError: true })
      })
  }
  return drop.size
}

// 앱을 열 때 빈 줄을 치운다 — 이름 없는 루틴과, 주인이 없어진(지워졌거나 이름 없는) 빈 회차.
// "+ 항목"을 누르면 그 줄이 바로 만들어지므로, 이름을 안 적고 새로고침하거나 다른 화면으로
// 넘어가면 "(이름 없음)" 줄과 "— 8월분" 회차가 남는다(취소로 닫을 때만 정리됐다).
// 기록이 있는 회차는 손대지 않는다. (2026-08-19)
export function cleanupBlankRoutines() {
  const now = new Date().toISOString()
  // ⚠️ 방금 만든 빈 줄은 건드리지 않는다. "+ 항목"·"+ 새 묶음"은 줄을 먼저 만들고 이름칸을
  // 여는 방식이라, 갓 태어난 줄까지 쓸어버리면 누른 사람 눈에는 아무 일도 안 일어난 것처럼
  // 보인다. (2026-08-22 사용자: "새묶음 이름에 점검주기라고 두번 만들었는데 반응이 없음")
  const graceAgo = new Date(Date.now() - 5 * 60000).toISOString()
  const sweepable = (r) => blankTitle(r.title) && (r.createdAt || '') < graceAgo
  const blank = new Set(state.routines.filter((r) => !r.deleted && sweepable(r)).map((r) => r.id))
  const live = new Set(state.routines.filter((r) => !r.deleted && !blank.has(r.id)).map((r) => r.id))
  const orphan = state.memos.filter(
    (m) => m.routineId && !m.deleted && !live.has(m.routineId) && !cycleHasRecord(m)
  )
  const orphanIds = new Set(orphan.map((m) => m.id))
  if (!blank.size && !orphanIds.size) return 0
  const routines = state.routines.map((r) => (blank.has(r.id) ? { ...r, deleted: true, updatedAt: now } : r))
  const memos = state.memos.map((m) => (orphanIds.has(m.id) ? { ...m, deleted: true, updatedAt: now } : m))
  commit({ ...state, routines, memos })
  const changed = [
    ...routines.filter((r) => blank.has(r.id)),
    ...memos.filter((m) => orphanIds.has(m.id)),
  ]
  if (hasSupabase && session) {
    pushMemoRows(changed)
      .then(() => setAuth({ syncError: false }))
      .catch((e) => {
        console.error('동기화 실패', e)
        setAuth({ syncError: true })
      })
  }
  return changed.length
}

// 회차를 실제로 한 날로 옮겼을 때, 그 날을 규칙의 예정일로 삼는다 — "앞으로도 매달 18일".
// 상세 화면이 그 자리에서 물어보고(안 누르면 그 달만의 일로 남는다) 여기서 규칙을 고친다.
// 규칙이 바뀌면 updateRoutine이 아직 안 끝난 회차의 날짜도 같이 옮긴다. (2026-08-20)
export function adoptCycleDay(memoId) {
  const m = state.memos.find((x) => x.id === memoId)
  if (!m || !m.routineId || !m.due || !m.ym) return 0
  const day = Number(m.due.slice(8, 10))
  const r = routineOf(m.routineId)
  if (!r || !day) return 0
  // 옮겨둔 날이 그 달분의 달이 아니면(8월분을 9월 3일로) 그것까지 규칙으로 삼는다 —
  // 안 그러면 다음 달분이 또 제 달에 생겨 같은 날에 두 개가 뜬다 (2026-09-07)
  const shift = Math.max(0, Math.min(6, ymDiff(m.ym, m.due.slice(0, 7))))
  if (Number(r.dueDay) === day && (Number(r.dueShift) || 0) === shift) return 0
  updateRoutine(m.routineId, { dueDay: day, dueShift: shift })
  return day
}

// 지난 달들을 한 번에 맞추기 — 그 달 회차를 실제로 한 날로 옮겨 완료해 뒀다면
// 그 날을 규칙의 예정일로 삼는다. 앞으로는 상세에서 그때그때 물어보므로(adoptCycleDay)
// 이건 이미 쌓인 달을 따라잡기 위한 일괄 처리다. 34건을 한 번에 저장한다.
// (2026-08-20 사용자 요청: "8월에 완료한 것들은 이번만 루틴에서 날짜 바꿔줘")
// ⚠️ 이미 다 돌고 끝난 일회성 정리다 — 기기마다 localStorage 표식으로 한 번만 돈다.
export function adoptDoneDays(ym) {
  const now = new Date().toISOString()
  const dayById = new Map()
  const changes = []
  for (const r of state.routines) {
    if (r.deleted) continue // flexible(고정/매번 잡음)은 2026-09-15에 없어진 필드
    const c = state.memos.find((m) => !m.deleted && m.routineId === r.id && m.ym === ym)
    if (!c || c.status !== 'done' || !c.due) continue
    const day = Number(c.due.slice(8, 10))
    // 규칙대로 찍힌 날 그대로면 옮긴 게 아니다 (말일 당김도 여기서 걸러진다)
    if (!day || c.due === cycleDue(r, ym)) continue
    // 다른 달로 옮겨 끝냈으면 "몇 달 뒤에 하는 일"인 것까지 규칙으로 삼는다 (2026-09-07)
    const shift = Math.max(0, Math.min(6, ymDiff(ym, c.due.slice(0, 7))))
    dayById.set(r.id, { day, shift })
    changes.push({ title: r.title, from: Number(r.dueDay) || 5, to: day, shift })
  }
  if (!dayById.size) return []
  const routines = state.routines.map((r) =>
    dayById.has(r.id)
      ? { ...r, dueDay: dayById.get(r.id).day, dueShift: dayById.get(r.id).shift, updatedAt: now }
      : r
  )
  // 아직 안 끝난 회차는 새 날로 따라 옮긴다 — 완료한 회차는 한 날 그대로 둔다(지난 일은 지난 일)
  const moved = []
  const memos = state.memos.map((m) => {
    if (!m.routineId || !m.ym || m.deleted || m.status === 'done') return m
    if (!dayById.has(m.routineId)) return m
    const { day, shift } = dayById.get(m.routineId)
    const due = routineDue(m.ym, day, shift)
    if (due === m.due) return m
    const next = { ...m, due, updatedAt: now }
    moved.push(next)
    return next
  })
  commit({ ...state, routines, memos })
  const changed = [...routines.filter((r) => dayById.has(r.id)), ...moved]
  if (hasSupabase && session) {
    pushMemoRows(changed)
      .then(() => setAuth({ syncError: false }))
      .catch((e) => {
        console.error('동기화 실패', e)
        setAuth({ syncError: true })
      })
  }
  return changes
}

// 매달 적어 오던 메모를 루틴으로 만든다 — 이 메모가 그 달 기록이 되고, 다음 달부터
// 자동으로 돈다. 적어둔 진행기록·파일은 그 메모에 그대로 있으니 첫 회차의 기록이 된다.
// 예정일은 이 메모의 날짜, 시작 달도 이 메모의 달 — 그 앞의 달들은 "해당 없음"으로 둔다
// (안 한 것처럼 빈칸으로 남지 않게). 유동(가예정)으로 만들지 않는 이유: 날짜가 매달 조금씩
// 달라도 다음 달 회차가 흐리게 뜨는 것보다 다른 것들과 똑같이 보이는 게 낫다는 사용자
// 판단이다 — 그 근처에서 처리하고 실제 한 날로 옮기면 된다. (2026-08-21 사용자 요청)
// 2026-09-15부터는 상세의 [반복]에서 매월·분기·반기·매년을 고르면 여기로 온다(months).
// 메모에 걸려 있던 미리 알림은 루틴 정의로 옮긴다 — 다음 달 회차에도 따라오게.
// 루틴 회차는 하루짜리라 기간이었으면 시작일 하루로 줄인다.
export function makeRoutineFromMemo(memoId, { months = null } = {}) {
  const m = state.memos.find((x) => x.id === memoId)
  if (!m || m.routineId || blankTitle(m.title)) return null
  const date = m.due || (m.period && m.period.start) || (m.completedAt || '').slice(0, 10) || todayStr()
  const ym = date.slice(0, 7)
  const r = addRoutine({
    title: m.title.trim(),
    group: '기타',
    desc: m.desc || '',
    dueDay: Number(date.slice(8, 10)) || 5,
    months,
    startYm: ym,
    alarm: m.alarm || null,
    area: m.area || null, // 메모의 분야를 루틴이 이어받는다 — 회차는 루틴의 분야를 따른다
  })
  // dateFixed — 원래 메모의 날짜는 내가 정한 날이다. 표식이 없으면 앱을 열 때 도는
  // 흐림 맞추기(alignTentative)가 "손 안 댄 자동 날짜"로 보고 흐리게 만든다.
  updateMemo(m.id, {
    routineId: r.id,
    ym,
    tentative: false,
    dateFixed: true,
    firstDue: m.firstDue ?? null, // 루틴으로 바꾸는 건 날짜를 미룬 게 아니다
    due: date,
    period: null,
    repeat: null,
    repeatUntil: null,
    alarm: null,
  })
  return r
}

// 예전 "반복 메모"(매달·매년)를 루틴으로 옮긴다 — 앱을 열 때 서버와 맞춘 뒤 한 번 돈다.
// 매주는 메모 하나가 굴러가는 방식 그대로 둔다. (2026-09-15 사용자 확정)
export function convertRepeatMemos() {
  const list = state.memos.filter(
    (m) =>
      !m.deleted && !m.routineId && m.status !== 'done' && m.due && !blankTitle(m.title) &&
      (m.repeat === 'monthly' || m.repeat === 'yearly')
  )
  for (const m of list) {
    makeRoutineFromMemo(m.id, { months: m.repeat === 'yearly' ? [Number(m.due.slice(5, 7))] : null })
  }
  return list.length
}

// 이미 만들어진 회차의 가예정(흐린) 표시를 지금 규칙에 맞춘다 — **앱을 열 때마다** 돈다.
// 규칙은 하나다: **손 안 댄 자동 날짜는 흐리게**(2026-09-15 "고정/매번 잡음"을 없애면서
// 모든 루틴이 같아졌다). 진하게 만드는 건 그때그때 하는 일이라(날짜 옮기기 → settle,
// 기록 → addHistory, 완료 → completeMemo, [이 날로 확정] → confirmDate) 여기서는
// **흐리게만** 되돌린다. 손댄 회차는 untouchedAutoDay가 걸러 내므로 몇 번을 돌아도
// 결과가 같다.
// 열 때마다 도는 이유: 한 기기에서 한 번만 돌던 때(2026-08-22)는 그 뒤에 어긋나면
// 되돌릴 길이 없었다 — 이번 달 회차만 진하게 남는 식으로. (2026-09-07)
export function alignTentative() {
  const now = new Date().toISOString()
  const byId = new Map(state.routines.filter((r) => !r.deleted).map((r) => [r.id, r]))
  const moved = []
  const memos = state.memos.map((m) => {
    if (!m.routineId || !m.ym || m.deleted || m.status === 'done') return m
    const r = byId.get(m.routineId)
    if (!r) return m
    if (m.tentative || !untouchedAutoDay(m, r)) return m
    const next = { ...m, tentative: true, updatedAt: now }
    moved.push(next)
    return next
  })
  if (!moved.length) return 0
  commit({ ...state, memos })
  if (hasSupabase && session) {
    pushMemoRows(moved)
      .then(() => setAuth({ syncError: false }))
      .catch((e) => {
        console.error('동기화 실패', e)
        setAuth({ syncError: true })
      })
  }
  return moved.length
}

// 회차 메모 한 개 만들기 (저장은 부르는 쪽에서 — 여러 개를 한 번에 담을 수 있게)
function newCycle(r, ym) {
  const now = new Date().toISOString()
  return {
    id: crypto.randomUUID(),
    title: cycleTitle(r.title, ym),
    status: 'open',
    keep: false,
    due: cycleDue(r, ym),
    period: null,
    history: [],
    desc: r.desc || '',
    routineId: r.id,
    ym,
    // 루틴이 찍은 날짜는 앱이 자리만 잡아둔 것 — 확정 전까지 달력에서 흐리게 보인다
    tentative: true,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    snoozeUntil: null,
  }
}

// 그 달의 회차를 찾고, 없으면 만든다
export function ensureCycle(routineId, ym) {
  const found = routineCycle(routineId, ym)
  if (found) return found
  const r = state.routines.find((x) => x.id === routineId)
  // 이름 없는 루틴(= "+ 항목"을 눌렀다 만 빈 줄)은 회차를 만들지 않는다. 그 줄을 눌렀다가
  // 달력에 이름 없는 "— 8월분" 회차가 태어나고, 루틴을 지워도 그 회차는 남아 계속 뜨던 문제.
  // (2026-08-19 사용자: "이거 지워도 계속 뜨는데 왜그러냐") 앱 시작(ensureThisMonth)과
  // 달력 예고(ghost)는 원래 이름 없는 루틴을 건너뛴다 — 여기만 빠져 있었다.
  if (!r || r.deleted || blankTitle(r.title)) return null
  const memo = newCycle(r, ym)
  commit({ ...state, memos: [memo, ...state.memos] })
  remoteUpsert(memo.id)
  return memo
}

// 격자 칸 클릭 — 완료 ↔ 되돌리기. 회차가 없으면 만들면서 완료 처리한다.
// 완료 경로는 메모와 같은 것을 쓰므로 오늘 화면·달력·보드가 저절로 따라온다.
export function toggleCycle(routineId, ym) {
  const cyc = ensureCycle(routineId, ym)
  if (!cyc) return
  if (cyc.status === 'done') reopenMemo(cyc.id)
  else completeMemo(cyc.id)
}

// 앱을 열 때 이번 달 회차를 채운다 — 그래야 오늘 화면·달력에 이번 달 할 일로 뜬다.
// 지난 달은 자동으로 만들지 않는다(안 한 달이 우르르 살아나 화면을 덮는다).
// 34건이 한꺼번에 생기는 첫 달을 생각해 한 번에 담고 한 번만 저장한다
// (하나씩 만들면 저장·서버 요청이 34번 난다)
export function ensureThisMonth() {
  const now = thisYm()
  const made = []
  for (const r of getRoutines()) {
    if (blankTitle(r.title)) continue
    // 이번 달에 "하는" 회차를 만든다 — 익월 발행(dueShift)이면 그건 지난 달분이다.
    // 그 달분을 그 달에 만들면 9월에 8월분과 9월분이 나란히 뜬다 (2026-09-07)
    const ym = labelYm(r, now)
    if (routineHasMonth(r, ym) && !cycleEverMade(r.id, ym)) made.push(newCycle(r, ym))
  }
  if (!made.length) return 0
  commit({ ...state, memos: [...made, ...state.memos] })
  if (hasSupabase && session) {
    pushMemoRows(made)
      .then(() => setAuth({ syncError: false }))
      .catch((e) => {
        console.error('동기화 실패', e)
        setAuth({ syncError: true })
      })
  }
  return made.length
}

// 미리 알림 날이 온 루틴의 회차를 미리 만든다 — 10월 3일 일정의 1주 전 알림(9월 26일)은
// 9월에 떠야 하는데 회차는 원래 그 달이 돼야 생긴다. 알림이 걸린 루틴만, 알림 날이 이미
// 온 달만 만든다(그래야 보드에서도 체크할 수 있다). 앞으로 올 알림 칩은 회차 없이
// 규칙에서 계산해 달력에 그린다(alarmItems). (2026-09-15)
export function ensureAlarmCycles() {
  const today = todayStr()
  const now = thisYm()
  const made = []
  for (const r of getRoutines()) {
    if (!r.alarm || !r.alarm.text || blankTitle(r.title)) continue
    const span = alarmSpanMonths(r.alarm) + 1
    for (let k = 0; k <= span; k++) {
      const ym = shiftYm(labelYm(r, now), k)
      if (!routineHasMonth(r, ym) || cycleEverMade(r.id, ym)) continue
      if (made.some((c) => c.routineId === r.id && c.ym === ym)) continue
      const due = cycleDue(r, ym)
      if (due >= today && alarmStart(due, r.alarm) <= today) made.push(newCycle(r, ym))
    }
  }
  if (!made.length) return 0
  commit({ ...state, memos: [...made, ...state.memos] })
  if (hasSupabase && session) {
    pushMemoRows(made)
      .then(() => setAuth({ syncError: false }))
      .catch((e) => {
        console.error('동기화 실패', e)
        setAuth({ syncError: true })
      })
  }
  return made.length
}

// 기간(from~to, 'YYYY-MM-DD') 안에 뜨는 미리 알림 칩 목록.
// 메모(루틴 회차 포함)에 걸린 알림 + 아직 회차가 없는 달의 루틴 알림(규칙에서 계산).
// 화면이 useMemo 안에서 부른다 — useSyncExternalStore getter로 쓰면 안 된다(새 배열).
// rules=false면 규칙 계산은 빼고 있는 메모만 본다(검색 중인 달력·보드).
// 돌려주는 항목: { key, date, done, text, base, ahead?, memo | (routine, ym) }
export function alarmItems(memos, routines, from, to, { rules = true } = {}) {
  const today = todayStr()
  const byId = new Map(routines.filter((r) => !r.deleted).map((r) => [r.id, r]))
  const out = []
  const add = (days, rest) => {
    for (const d of days) if (d.date >= from && d.date <= to) out.push({ ...rest, ...d })
  }
  for (const m of memos) {
    if (m.deleted || m.status === 'done' || m.keep) continue
    const alarm = m.routineId ? (byId.get(m.routineId) || {}).alarm : m.alarm
    const base = m.due || (m.period && m.period.start)
    if (!alarm || !alarm.text || !base) continue
    const days = alarmDays({ base, alarm, checkedAt: m.alarmCheckedAt, today })
    add(days, { key: m.id, memo: m, text: alarm.text, base })
    // 매주 반복의 앞 회차 알림 (2026-11-05, 사용자: "주간보고 전날 알림이 이번 주만 뜨고
    // 18일엔 안 떠 있다"). 매주는 메모 하나가 굴러가서 앞 회차는 메모가 없다 — weeklyAhead
    // 날짜마다 알림 칩을 미리 그린다(ahead). 체크는 그 회차가 지금 회차가 된 뒤에 한다.
    // 알림 날이 이미 지난 회차는 안 그린다(그 몫은 지금 회차 알림이 오늘로 따라온다).
    if (!rules || !isWeeklyLive(m)) continue
    const taken = new Set(days.map((d) => d.date))
    for (const b of weeklyAhead(m, from, addDays(to, 31 * alarmSpanMonths(alarm)))) {
      if (alarmStart(b, alarm) < today) continue
      const ahead = alarmDays({ base: b, alarm, checkedAt: null, today }).filter((d) => !taken.has(d.date))
      for (const d of ahead) taken.add(d.date)
      add(ahead, { key: m.id + '|' + b, memo: m, text: alarm.text, base: b, ahead: true })
    }
  }
  if (!rules) return out
  for (const r of byId.values()) {
    if (!r.alarm || !r.alarm.text || blankTitle(r.title)) continue
    const span = alarmSpanMonths(r.alarm) + 1
    const firstYm = labelYm(r, from.slice(0, 7))
    for (let k = -1; k <= span + 1; k++) {
      const ym = shiftYm(firstYm, k)
      if (!routineHasMonth(r, ym) || cycleEverMade(r.id, ym)) continue
      const base = cycleDue(r, ym)
      if (base < today) continue // 지난 달분은 회차가 없으면 알릴 것도 없다
      add(alarmDays({ base, alarm: r.alarm, checkedAt: null, today }), {
        key: r.id + '|' + ym,
        routine: r,
        ym,
        text: r.alarm.text,
        base,
      })
    }
  }
  return out
}

export function setDayOrder(date, ids) {
  commit({ ...state, dayOrder: { ...state.dayOrder, [date]: ids } })
  remotePushState()
}

// 전체 백업 — 메모(보관·완료 포함)·점검·순서를 JSON 파일로 내려받는다 (이 파일로 복원 가능)
export async function downloadBackup() {
  // 보관 메모는 잠근 모양 그대로 (보관함 줄도 같이 — 다른 계정·새 기기에서 되돌려도 같은 비밀번호로 열린다)
  const memos = await Promise.all(state.memos.filter((m) => !m.deleted).map(wireOf))
  const data = {
    app: 'My Log',
    exportedAt: new Date().toISOString(),
    memos,
    vaults: state.vaults || [],
    works: state.works,
    routines: state.routines.filter((r) => !r.deleted),
    dayOrder: state.dayOrder,
  }
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `MyLog-백업-${todayStr()}.json`
  a.click()
  URL.revokeObjectURL(a.href)
}

// 가져오기 — 백업 파일이나 엑셀에서 변환한 파일을 그대로 받는다 (2026-08-11).
// 지금까지는 내보내기만 있어서 백업 파일을 만들어도 되돌릴 길이 없었다.
// 규칙: 같은 id가 이미 있으면 건드리지 않는다(덮어쓰기 없음) — 두 번 눌러도 안전하다.
// 돌려주는 값은 {memos, routines} 실제로 추가된 건수.
export function importData(data) {
  if (data && data.kind === 'area-patch') return importAreaPatch(data)
  if (!data || (!Array.isArray(data.memos) && !Array.isArray(data.routines))) {
    throw new Error('My Log 백업 파일이 아닙니다')
  }
  const has = (arr, id) => arr.some((x) => x.id === id)
  // 지울 루틴 (2026-11-06) — 고침 파일이 예전에 넣은 루틴을 거둘 때. 회차를 한 번이라도 만든 루틴은
  // 기록이 있을 수 있으니 건드리지 않는다
  let removed = 0
  for (const rid of data.removeRoutines || []) {
    const r = state.routines.find((x) => x.id === rid && !x.deleted)
    if (!r || state.memos.some((m) => m.routineId === rid)) continue
    removeRoutine(rid)
    removed++
  }
  const newMemos = (data.memos || []).filter((m) => m && m.id && !has(state.memos, m.id))
  const newRoutines = (data.routines || []).filter((r) => r && r.id && !has(state.routines, r.id))
  // 보관함 줄 — 이 기기에 보관함이 없을 때만 (있으면 백업의 잠긴 메모는 그 비밀번호로만 열린다)
  const newVaults = vaultOf(state) ? [] : (data.vaults || []).filter((v) => v && v.id && v.type === 'vault')
  if (!newMemos.length && !newRoutines.length) return { memos: 0, routines: 0, removed }
  const base = state.routines.length
  const routines = newRoutines.map((r, i) => ({ ...r, type: 'routine', order: r.order ?? base + i }))
  commit({
    ...state,
    memos: [...migrate(newMemos), ...state.memos],
    routines: [...state.routines, ...routines],
    dayOrder: { ...state.dayOrder, ...(data.dayOrder || {}) },
    vaults: [...(state.vaults || []), ...newVaults],
  })
  for (const x of [...newVaults, ...newMemos, ...routines]) remoteUpsert(x.id)
  if (data.dayOrder) remotePushState()
  return { memos: newMemos.length, routines: routines.length, removed }
}

// 분야 정리 파일 (2026-11-06) — Claude가 백업을 읽고 메모·루틴마다 분야를 정해 만든 파일을
// 가져오기로 넣는다. { kind:'area-patch', memos:{id:분야}, routines:{id:분야} }
// · 이미 내가 고른 분야(areaAuto 없음)는 덮지 않는다 — 파일을 늦게 넣어도 손으로 고친 게 남게
// · 파일에 없는 메모(백업 뒤에 만든 것)는 방금 들어온 분야를 본보기로 추정해서 채운다
// · updatedAt은 1ms만 올린다 — 서버보다 새것이 되어 다른 기기로 퍼지되, 정렬(최근 고친 순)은 그대로
// 돌려주는 값: { areaMemos, areaRoutines, guessed }
function importAreaPatch(data) {
  const pm = data.memos || {}
  const pr = data.routines || {}
  const bump = (u) => new Date(Date.parse(u || 0) + 1).toISOString()
  const changed = []
  let areaMemos = 0
  let areaRoutines = 0
  let guessed = 0
  const routines = state.routines.map((r) => {
    if (r.deleted || r.area || !isArea(pr[r.id])) return r
    areaRoutines++
    const next = { ...r, area: pr[r.id], updatedAt: bump(r.updatedAt) }
    changed.push(next)
    return next
  })
  let memos = state.memos.map((m) => {
    if (m.deleted || m.routineId || (m.area && !m.areaAuto) || !isArea(pm[m.id])) return m
    areaMemos++
    const next = { ...m, area: pm[m.id], areaAuto: false, updatedAt: bump(m.updatedAt) }
    changed.push(next)
    return next
  })
  state = withVisible({ ...state, routines, memos })
  const samples = areaSamples()
  memos = memos.map((m) => {
    if (m.deleted || m.routineId || m.area) return m
    const a = guessArea(m.title, samples)
    if (!a) return m
    guessed++
    const next = { ...m, area: a, areaAuto: true, updatedAt: bump(m.updatedAt) }
    changed.push(next)
    return next
  })
  commit({ ...state, routines, memos })
  if (hasSupabase && session && changed.length) {
    // 수백 건이라 한 번에 나눠 올린다 (한 건씩 올리면 요청이 수백 번 나간다)
    const chunks = []
    for (let i = 0; i < changed.length; i += 200) chunks.push(changed.slice(i, i + 200))
    Promise.all(chunks.map(pushMemoRows))
      .then(() => setAuth({ syncError: false }))
      .catch((e) => {
        console.error('동기화 실패', e)
        setAuth({ syncError: true })
      })
  }
  return { kind: 'area', areaMemos, areaRoutines, guessed }
}

// 엑셀에서 읽은 줄들을 루틴으로 들인다 (src/importXlsx.js가 넘겨준다, 2026-08-11).
// · 이름이 같은 루틴이 이미 있으면 묶음·설명만 갱신한다 — 예정일·주기·중단은 손대지 않는다.
//   (엑셀을 다시 넣어도 앱에서 손으로 정한 것들이 안 날아가게. 대신 설명은 엑셀이 원본이라 덮어쓴다)
// · 표에서 O가 찍힌 달은 그 달 회차를 완료로 만든다. 이미 있는 회차는 건드리지 않는다.
// 돌려주는 값: {added, updated, cycles}
export function importRoutineRows({ rows, year }) {
  const now = new Date().toISOString()
  const byTitle = new Map(state.routines.filter((r) => !r.deleted).map((r) => [r.title.trim(), r]))
  const routines = [...state.routines]
  const madeCycles = []
  const touched = []
  let added = 0
  let updated = 0

  for (const row of rows) {
    const key = row.title.trim()
    let r = byTitle.get(key)
    if (r) {
      // 예정일은 엑셀에 '예정일' 열이 있을 때만 따라간다 — 없으면 앱에서 정한 값을 지킨다
      const next = {
        ...r,
        group: row.group,
        desc: row.desc,
        ...(row.dueDay ? { dueDay: row.dueDay } : {}),
        updatedAt: now,
      }
      routines[routines.indexOf(r)] = next
      byTitle.set(key, next)
      touched.push(next)
      r = next
      updated++
    } else {
      r = {
        id: crypto.randomUUID(),
        type: 'routine',
        title: key,
        area: guessArea(key + ' ' + (row.group || ''), areaSamples()),
        group: row.group,
        desc: row.desc,
        dueDay: row.dueDay || 5,
        months: null,
        startYm: `${year}-01`,
        endYm: null,
        endNote: '',
        order: routines.length,
        createdAt: now,
        updatedAt: now,
      }
      routines.push(r)
      byTitle.set(key, r)
      touched.push(r)
      added++
    }
    for (const m of row.done) {
      const ym = `${year}-${pad2(m)}`
      if (routineCycle(r.id, ym) || madeCycles.some((c) => c.routineId === r.id && c.ym === ym)) continue
      // 엑셀에는 "그 달에 했다"만 있고 며칠에 했는지가 없다 — 완료일은 지어내지 않고 비워둔다
      madeCycles.push({ ...newCycle(r, ym), status: 'done' })
    }
  }

  commit({ ...state, routines, memos: [...madeCycles, ...state.memos] })
  const push = [...touched, ...madeCycles]
  if (hasSupabase && session && push.length) {
    pushMemoRows(push)
      .then(() => setAuth({ syncError: false }))
      .catch((e) => {
        console.error('동기화 실패', e)
        setAuth({ syncError: true })
      })
  }
  return { added, updated, cycles: madeCycles.length }
}

// 문서 접수대장 → 그 달 회차의 기록 (2026-08-12).
// 체크리스트 가져오기와 다른 점: 여기는 "언제 무엇을 받았다"는 지난 사실이라
//  · 회차를 완료로 넣되 완료일을 실제 접수일로 적는다 (체크리스트는 날짜가 없어 비워둔다)
//  · 차수마다 진행기록 한 줄로 쌓는다 (체크만으로는 1·2·3차가 안 남는다)
//  · 이미 있는 루틴 정의는 건드리지 않는다 — 접수대장은 기록이지 규칙이 아니다
// 같은 표를 두 번 붙여넣어도 같은 줄(날짜+글)은 다시 안 쌓인다.
export function importRoutineCycles({ items }) {
  const now = new Date().toISOString()
  const byTitle = new Map(state.routines.filter((r) => !r.deleted).map((r) => [r.title.trim(), r]))
  const routines = [...state.routines]
  const madeRoutines = []
  const madeCycles = []
  const changedCycles = new Map() // id → 바뀐 회차 (한 회차에 여러 줄이 붙을 수 있다)
  let addedRoutines = 0
  let addedLines = 0

  // 시작 달은 루틴마다 "자기 기록의 첫 달"로 잡는다 — 전체에서 가장 이른 달을 쓰면
  // 7월부터 있는 항목이 5·6월에 안 한 것처럼 빈 칸으로 남는다 (격자는 시작 전이면 '해당 없음')
  const earliestOf = new Map()
  for (const it of items) {
    const k = it.title.trim()
    if (!earliestOf.has(k) || it.ym < earliestOf.get(k)) earliestOf.set(k, it.ym)
  }

  for (const it of items) {
    const key = it.title.trim()
    const earliest = earliestOf.get(key)
    let r = byTitle.get(key)
    if (!r) {
      r = {
        id: crypto.randomUUID(),
        type: 'routine',
        title: key,
        area: guessArea(key + ' ' + (it.group || ''), areaSamples()),
        group: it.group || '기타',
        desc: it.desc || '',
        dueDay: 5,
        months: null,
        startYm: earliest || thisYm(),
        endYm: null,
        endNote: '',
        order: routines.length,
        createdAt: now,
        updatedAt: now,
      }
      routines.push(r)
      madeRoutines.push(r)
      byTitle.set(key, r)
      addedRoutines++
    } else if (r.startYm && earliest && earliest < r.startYm) {
      // 지난 달 기록을 넣는데 시작이 그 뒤면 격자에 안 보인다 — 시작만 당긴다
      const next = { ...r, startYm: earliest, updatedAt: now }
      routines[routines.indexOf(r)] = next
      madeRoutines.push(next)
      byTitle.set(key, next)
      r = next
    }

    // 읽는 쪽에서 (문서명, 연월)로 이미 묶어 오므로 한 회차는 한 번만 지나간다
    const exist = routineCycle(r.id, it.ym)
    if (exist) {
      const has = new Set((exist.history || []).map((h) => `${h.date}|${h.text}`))
      const add = it.lines.filter((l) => !has.has(`${l.date}|${l.text}`))
      if (!add.length) continue
      addedLines += add.length
      const history = [...(exist.history || []), ...add.map((l) => ({ ...l, type: 'log' }))]
        .sort((a, b) => a.date.localeCompare(b.date))
      changedCycles.set(exist.id, { ...exist, history, updatedAt: now })
    } else {
      addedLines += it.lines.length
      const last = it.lines[it.lines.length - 1].date
      madeCycles.push({
        ...newCycle(r, it.ym),
        // 접수한 날이 곧 그 달 일이 이뤄진 날 — 예정일 대신 실제 날짜를 적는다
        due: it.lines[0].date,
        status: 'done',
        completedAt: last + 'T00:00:00.000Z',
        history: it.lines.map((l) => ({ ...l, type: 'log' })),
      })
    }
  }

  const edited = [...changedCycles.values()]
  const editedIds = new Set(edited.map((c) => c.id))
  commit({
    ...state,
    routines,
    memos: [...madeCycles, ...state.memos.map((m) => (editedIds.has(m.id) ? changedCycles.get(m.id) : m))],
  })
  const push = [...madeRoutines, ...madeCycles, ...edited]
  if (hasSupabase && session && push.length) {
    pushMemoRows(push)
      .then(() => setAuth({ syncError: false }))
      .catch((e) => {
        console.error('동기화 실패', e)
        setAuth({ syncError: true })
      })
  }
  return { routines: addedRoutines, cycles: madeCycles.length, updated: edited.length, lines: addedLines }
}

// ---------- 파일 첨부 (2026-07-31 부활) ----------
// 실물은 Storage 'files' 버킷에, 여기서는 메모에 실리는 메타데이터만 다룬다 (동기화 그대로 탐)

export function attachFile(id, file) {
  const now = new Date().toISOString()
  commit({
    ...state,
    memos: state.memos.map((m) =>
      m.id === id ? { ...m, files: [...(m.files || []), file], updatedAt: now } : m
    ),
  })
  remoteUpsert(id)
}

export function detachFile(id, path) {
  const now = new Date().toISOString()
  commit({
    ...state,
    memos: state.memos.map((m) =>
      m.id === id ? { ...m, files: (m.files || []).filter((f) => f.path !== path), updatedAt: now } : m
    ),
  })
  remoteUpsert(id)
}

// ---------- 점검(안전관리 캘린더) ----------
// work = { id, type:'work', area, title, cycle, owner, evidence, months:[1..12], risk,
//          runs: { '2026-07': { done, note } }, order, createdAt, updatedAt }

export function addWork(fields) {
  const now = new Date().toISOString()
  const work = {
    id: crypto.randomUUID(),
    type: 'work',
    area: fields.area || '',
    title: fields.title,
    cycle: fields.cycle || '',
    owner: fields.owner || '',
    evidence: fields.evidence || '',
    months: fields.months || [],
    risk: !!fields.risk,
    runs: {},
    history: [],
    order: state.works.length ? Math.max(...state.works.map((w) => w.order ?? 0)) + 1 : 0,
    createdAt: now,
    updatedAt: now,
  }
  commit({ ...state, works: [...state.works, work] })
  remoteUpsert(work.id)
  return work
}

export function updateWork(id, patch) {
  const now = new Date().toISOString()
  commit({
    ...state,
    works: state.works.map((w) => (w.id === id ? { ...w, ...patch, updatedAt: now } : w)),
  })
  remoteUpsert(id)
}

export function deleteWork(id) {
  const now = new Date().toISOString()
  commit({
    ...state,
    works: state.works.map((w) => (w.id === id ? { ...w, deleted: true, updatedAt: now } : w)),
  })
  remoteUpsert(id)
}

export function toggleWorkRun(id, ym) {
  const now = new Date().toISOString()
  commit({
    ...state,
    works: state.works.map((w) => {
      if (w.id !== id) return w
      const runs = { ...(w.runs || {}) }
      if (runs[ym] && runs[ym].done) delete runs[ym]
      else runs[ym] = { done: true, at: now.slice(0, 10) }
      return { ...w, runs, updatedAt: now }
    }),
  })
  remoteUpsert(id)
}

export function setWorkRunNote(id, ym, note) {
  const now = new Date().toISOString()
  commit({
    ...state,
    works: state.works.map((w) => {
      if (w.id !== id || !w.runs || !w.runs[ym]) return w
      const runs = { ...w.runs, [ym]: { ...w.runs[ym], note: note.trim() || undefined } }
      return { ...w, runs, updatedAt: now }
    }),
  })
  remoteUpsert(id)
}

function patchWorkHistory(id, fn) {
  const now = new Date().toISOString()
  commit({
    ...state,
    works: state.works.map((w) =>
      w.id === id ? { ...w, history: fn(w.history || []), updatedAt: now } : w
    ),
  })
  remoteUpsert(id)
}

export function addWorkHistory(id, text, date) {
  patchWorkHistory(id, (h) => [...h, { date: date || todayStr(), text, ts: Date.now(), done: false }])
}

export function toggleWorkHistory(id, index) {
  patchWorkHistory(id, (h) => h.map((x, i) => (i === index ? { ...x, done: !x.done } : x)))
}

export function updateWorkHistory(id, index, patch) {
  patchWorkHistory(id, (h) => h.map((x, i) => (i === index ? { ...x, ...patch } : x)))
}

export function removeWorkHistory(id, index) {
  patchWorkHistory(id, (h) => h.filter((_, i) => i !== index))
}

export function seedWorks(rows) {
  const now = new Date().toISOString()
  const works = rows.map((r, i) => ({
    id: crypto.randomUUID(),
    type: 'work',
    area: r.area,
    title: r.title,
    cycle: r.cycle,
    owner: r.owner,
    evidence: r.evidence,
    months: r.months,
    risk: !!r.risk,
    runs: {},
    history: [],
    order: i,
    createdAt: now,
    updatedAt: now,
  }))
  commit({ ...state, works })
  if (hasSupabase && session) {
    pushMemoRows(works).catch((e) => {
      console.error('동기화 실패', e)
      setAuth({ syncError: true })
    })
  }
}

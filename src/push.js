import { supabase, hasSupabase } from './supabase'

// 아침 알림 (2026-12-05, 사용자: "아침에 일어났을때 오늘 주요일정 뭐 이런식으로 오게") — 개발노트 `아침 알림`.
// 매일 7:30(주말 포함) 서버 함수 morning-digest가 "오늘 n건 · 밀린 일 n건"을 보낸다. 여기는 이 기기를
// 받는 목록(push_subs)에 넣고 빼는 일만 한다. 아이폰은 홈 화면에 추가한 앱에서만 알림을 받을 수 있다(iOS 16.4+).
// 공개 키(VAPID_PUBLIC)는 공개돼도 되는 값이다 — 짝인 비밀 키는 Supabase 함수 비밀값에만 있다.
export const VAPID_PUBLIC = 'BD_ZZKkC4-WiEkolN5pCXpCMSvD0pz9EmPQkzun9hehztp5cvKCrNnWFM3uDkmq6JBTFyIBCSTZB_jop7z5mA5w'

const isIOS = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true

// 'ok' | 'install'(아이폰 사파리 — 홈 화면 앱에서만 된다) | 'unsupported'
export function pushSupport() {
  const ok = hasSupabase && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  if (ok) return 'ok'
  return isIOS() && !isStandalone() ? 'install' : 'unsupported'
}

export async function pushIsOn() {
  if (pushSupport() !== 'ok' || Notification.permission !== 'granted') return false
  const reg = await navigator.serviceWorker.getRegistration()
  return !!(reg && (await reg.pushManager.getSubscription()))
}

function b64ToBytes(s) {
  const b = atob((s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(b, (c) => c.charCodeAt(0))
}

// 켜기 — ⚠️ 버튼을 누른 그 자리에서 바로 불러야 한다(아이폰은 누른 직후가 아니면 허락 창을 안 띄운다).
// 켜고 나면 오늘 아침 알림을 지금 한 번 보내 본다 — 어떻게 오는지 바로 보이게.
export async function enablePush() {
  const perm = await Notification.requestPermission()
  if (perm !== 'granted') throw new Error(perm === 'denied' ? 'denied' : 'dismissed')
  await navigator.serviceWorker.register('./sw.js')
  const reg = await navigator.serviceWorker.ready
  const sub =
    (await reg.pushManager.getSubscription()) ||
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(VAPID_PUBLIC) }))
  const j = sub.toJSON()
  const { error } = await supabase
    .from('push_subs')
    .upsert({ endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, ua: navigator.userAgent.slice(0, 200) })
  if (error) throw error
  const { data } = await supabase.functions.invoke('morning-digest', { body: { test: true } })
  return data
}

export async function disablePush() {
  const reg = await navigator.serviceWorker.getRegistration()
  const sub = reg && (await reg.pushManager.getSubscription())
  if (!sub) return
  await supabase.from('push_subs').delete().eq('endpoint', sub.endpoint)
  await sub.unsubscribe()
}

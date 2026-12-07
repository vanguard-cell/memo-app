// 아침 알림 보내기 (2026-12-05) — Supabase Edge Function `morning-digest`.
// · 매일 22:30 UTC(한국 7:30, 주말 포함) pg_cron이 x-cron-secret을 달고 부른다 → 알림 받는 사람 전부에게 보낸다
// · 앱이 "알림 받기"를 켜면 로그인 토큰으로 부른다 → 그 사람에게만 지금 한 번 보낸다(시험 알림)
// · ?preview=1 (+ x-cron-secret) → 보내지 않고 내용만 돌려준다
// 비밀값(VAPID_PRIVATE_KEY·CRON_SECRET)은 Supabase 함수 비밀값에만 있다 — 저장소엔 없다.
import webpush from 'npm:web-push@3.6.7'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { buildDigest } from './digest.js'

const APP_URL = 'https://vanguard-cell.github.io/memo-app/'
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

// 한국 날짜 'YYYY-MM-DD'
const kstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)

async function loadUser(sb: any, uid: string) {
  const rows: any[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from('memos').select('data').eq('user_id', uid).order('id').range(from, from + 999)
    if (error) throw error
    rows.push(...data)
    if (data.length < 1000) break
  }
  const items = rows.map((r) => r.data).filter(Boolean)
  return { memos: items.filter((x: any) => !x.type), routines: items.filter((x: any) => x.type === 'routine') }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { persistSession: false },
    })
    const secret = Deno.env.get('CRON_SECRET')
    const isCron = !!secret && req.headers.get('x-cron-secret') === secret
    let only: string | null = null
    if (!isCron) {
      const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
      const { data, error } = await sb.auth.getUser(jwt)
      if (error || !data?.user) return json({ error: 'unauthorized' }, 401)
      only = data.user.id
    }
    const today = kstToday()

    if (isCron && new URL(req.url).searchParams.get('preview') === '1') {
      const { data: users, error } = await sb.from('app_state').select('user_id')
      if (error) throw error
      const out = []
      for (const u of users) {
        const { memos, routines } = await loadUser(sb, u.user_id)
        out.push(buildDigest(memos, routines, today))
      }
      return json({ today, digests: out })
    }

    webpush.setVapidDetails(
      Deno.env.get('VAPID_SUBJECT') || APP_URL,
      Deno.env.get('VAPID_PUBLIC_KEY')!,
      Deno.env.get('VAPID_PRIVATE_KEY')!
    )
    let q = sb.from('push_subs').select('*')
    if (only) q = q.eq('user_id', only)
    const { data: subs, error } = await q
    if (error) throw error

    const byUser = new Map<string, any[]>()
    for (const s of subs) byUser.set(s.user_id, [...(byUser.get(s.user_id) || []), s])
    let sent = 0
    let removed = 0
    const failed: string[] = []
    let lastDigest = null
    for (const [uid, list] of byUser) {
      const { memos, routines } = await loadUser(sb, uid)
      const d = buildDigest(memos, routines, today)
      lastDigest = d
      const payload = JSON.stringify({ title: d.title, body: d.body, url: APP_URL, tag: 'morning-' + today })
      for (const s of list) {
        try {
          // urgency high — 애플은 보통(normal)이면 배터리 아끼느라 늦게 띄울 수 있다 (2026-12-07, 사용자: "오늘아침 알람 안오던데"
          // — 서버 기록은 7:30에 애플까지 보냄 성공이었다)
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, {
            TTL: 6 * 3600,
            urgency: 'high',
          })
          sent++
        } catch (e: any) {
          // 404·410 = 그 기기에서 알림을 끄거나 앱을 지움 → 목록에서 뺀다
          if (e?.statusCode === 404 || e?.statusCode === 410) {
            await sb.from('push_subs').delete().eq('endpoint', s.endpoint)
            removed++
          } else failed.push(String(e?.statusCode || e?.message || e))
        }
      }
    }
    return json({ today, sent, removed, failed, ...(only ? { digest: lastDigest } : {}) })
  } catch (e: any) {
    return json({ error: String(e?.message || e) }, 500)
  }
})

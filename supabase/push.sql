-- 아침 알림 (2026-12-05) — 받을 기기 목록. 기기마다 한 줄(endpoint = 그 기기 알림 주소).
-- 앱이 "알림 받기"를 누르면 넣고, 끄면 지운다. 함수(morning-digest)가 매일 아침 이 목록으로 보낸다.
create table if not exists public.push_subs (
  endpoint text primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  p256dh text not null,
  auth text not null,
  ua text,
  created_at timestamptz not null default now()
);

alter table public.push_subs enable row level security;

drop policy if exists "own subs" on public.push_subs;
create policy "own subs" on public.push_subs
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- 매일 정한 시각에 함수를 부르는 데 쓴다
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 예약 (비밀값이 들어가므로 이 파일엔 모양만 적는다 — 실제 등록은 관리 API로 했다):
-- select cron.schedule('morning-digest', '30 22 * * *',   -- 22:30 UTC = 한국 아침 7:30, 매일(주말 포함)
--   $$ select net.http_post(
--        url := 'https://vfnwworlsricfxyxditc.supabase.co/functions/v1/morning-digest',
--        headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', '<CRON_SECRET>'),
--        body := '{}'::jsonb, timeout_milliseconds := 60000) $$);

begin;

-- 沿用旧版 Supabase 已有的便签表和账号，已有记录无需复制。
create table if not exists public.desktop_notes (
  id text not null,
  user_id uuid not null default auth.uid(),
  title text not null default '',
  content text not null default '',
  color text not null default 'sunny',
  bounds jsonb default '{}'::jsonb,
  created_at bigint not null,
  updated_at bigint not null,
  deleted_at bigint,
  primary key (user_id, id)
);

create table if not exists public.ai_ask_platform_configs (
  id text not null,
  user_id uuid not null default auth.uid(),
  updated_at bigint not null,
  settings jsonb,
  primary key (user_id, id)
);

alter table public.desktop_notes enable row level security;
alter table public.ai_ask_platform_configs enable row level security;

revoke all on public.desktop_notes, public.ai_ask_platform_configs from public, anon;
grant select, insert, update on public.desktop_notes, public.ai_ask_platform_configs to authenticated;

-- 限制性策略与旧策略相交，保证旧项目上的其他策略不能放开跨账号访问。
drop policy if exists ai_ask_sync_owner on public.desktop_notes;
create policy ai_ask_sync_owner on public.desktop_notes as restrictive to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists ai_ask_sync_access on public.desktop_notes;
create policy ai_ask_sync_access on public.desktop_notes to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists ai_ask_sync_owner on public.ai_ask_platform_configs;
create policy ai_ask_sync_owner on public.ai_ask_platform_configs as restrictive to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists ai_ask_sync_access on public.ai_ask_platform_configs;
create policy ai_ask_sync_access on public.ai_ask_platform_configs to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- 新版本原子覆盖旧版本，优先接受删除，已删除的记录继续保留。
create or replace function public.ai_ask_guard_note_update()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.deleted_at is not null or (new.deleted_at is null and new.updated_at <= old.updated_at) then
    return null;
  end if;
  return new;
end;
$$;

create or replace function public.ai_ask_guard_platform_update()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.settings is null or (new.settings is not null and new.updated_at <= old.updated_at) then
    return null;
  end if;
  return new;
end;
$$;

drop trigger if exists ai_ask_guard_note_update on public.desktop_notes;
create trigger ai_ask_guard_note_update before update on public.desktop_notes
  for each row execute function public.ai_ask_guard_note_update();

drop trigger if exists ai_ask_guard_platform_update on public.ai_ask_platform_configs;
create trigger ai_ask_guard_platform_update before update on public.ai_ask_platform_configs
  for each row execute function public.ai_ask_guard_platform_update();

commit;

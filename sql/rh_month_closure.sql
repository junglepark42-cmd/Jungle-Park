begin;

create table if not exists rh_private.month_closures (
  month_start date not null check (extract(day from month_start) = 1),
  revision integer not null check (revision > 0),
  request_id uuid not null unique,
  closed_by text not null references public.employes(id),
  closed_at timestamptz not null default now(),
  snapshot jsonb not null,
  reopened_by text references public.employes(id),
  reopened_at timestamptz,
  reopen_reason text,
  primary key (month_start, revision)
);
create unique index if not exists rh_one_current_month_closure
  on rh_private.month_closures(month_start) where reopened_at is null;
alter table rh_private.month_closures disable row level security;
revoke all on rh_private.month_closures from public, anon, authenticated;

create or replace function rh_private.guard_closed_month() returns trigger
language plpgsql security definer set search_path = '' as $$
declare old_day date; new_day date;
begin
  if tg_table_name = 'planning' then
    if tg_op <> 'INSERT' then old_day := old.date; end if;
    if tg_op <> 'DELETE' then new_day := new.date; end if;
  else
    if tg_op <> 'INSERT' then
      select date into old_day from public.planning where id = old.shift_id;
    end if;
    if tg_op <> 'DELETE' then
      select date into new_day from public.planning where id = new.shift_id;
    end if;
  end if;
  if exists (
    select 1 from rh_private.month_closures
    where reopened_at is null
      and month_start in (date_trunc('month', old_day)::date, date_trunc('month', new_day)::date)
  ) then
    raise exception 'Mois clôturé : réouverture nécessaire';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function rh_private.guard_closed_month() from public, anon, authenticated;
drop trigger if exists rh_guard_closed_month on public.planning;
create trigger rh_guard_closed_month before insert or update or delete on public.planning
  for each row execute function rh_private.guard_closed_month();
drop trigger if exists rh_guard_closed_month on rh_private.actuals;
create trigger rh_guard_closed_month before insert or update or delete on rh_private.actuals
  for each row execute function rh_private.guard_closed_month();

-- Internal operation. The application must authenticate the manager before calling it.
create or replace function rh_private.close_month(
  p_month date, p_actor text, p_request uuid, p_snapshot jsonb
) returns integer language plpgsql set search_path = '' as $$
declare v_revision integer;
begin
  if p_month is null or extract(day from p_month) <> 1
     or p_month >= date_trunc('month',now() at time zone 'Europe/Paris')::date then
    raise exception 'Sélectionner un mois terminé';
  end if;
  if not exists (select 1 from public.employes where id=p_actor and is_manager)
     or exists (select 1 from rh_private.archive where emp_id=p_actor) then
    raise exception 'Accès réservé au gérant';
  end if;
  if p_request is null or jsonb_typeof(p_snapshot) is distinct from 'object' then
    raise exception 'Clôture incomplète';
  end if;

  -- Wait for in-flight planning changes before persisting a month state.
  lock table public.planning, rh_private.actuals in share row exclusive mode;
  select revision into v_revision from rh_private.month_closures
  where request_id=p_request and month_start=p_month and closed_by=p_actor and snapshot=p_snapshot;
  if found then return v_revision; end if;
  if exists (select 1 from rh_private.month_closures where month_start=p_month and reopened_at is null) then
    raise exception 'Mois déjà clôturé';
  end if;
  select coalesce(max(revision),0)+1 into v_revision
  from rh_private.month_closures where month_start=p_month;
  insert into rh_private.month_closures(month_start,revision,request_id,closed_by,snapshot)
  values(p_month,v_revision,p_request,p_actor,p_snapshot);
  return v_revision;
end;
$$;
revoke all on function rh_private.close_month(date,text,uuid,jsonb) from public, anon, authenticated;

create or replace function rh_private.reopen_month(p_month date,p_actor text,p_reason text)
returns integer language plpgsql set search_path = '' as $$
declare v_revision integer;
begin
  if nullif(btrim(p_reason),'') is null then raise exception 'Motif de réouverture requis'; end if;
  if not exists (select 1 from public.employes where id=p_actor and is_manager)
     or exists (select 1 from rh_private.archive where emp_id=p_actor) then
    raise exception 'Accès réservé au gérant';
  end if;
  lock table public.planning, rh_private.actuals in share row exclusive mode;
  update rh_private.month_closures set reopened_by=p_actor,reopened_at=now(),reopen_reason=btrim(p_reason)
  where month_start=p_month and reopened_at is null returning revision into v_revision;
  if not found then raise exception 'Mois non clôturé'; end if;
  return v_revision;
end;
$$;
revoke all on function rh_private.reopen_month(date,text,text) from public, anon, authenticated;

commit;

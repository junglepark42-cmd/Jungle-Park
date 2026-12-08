begin;
create table if not exists rh_private.attendance (
  id uuid primary key default gen_random_uuid(),
  emp_id text not null references public.employes(id),
  original_arrival timestamptz not null default clock_timestamp(),
  original_departure timestamptz,
  arrival timestamptz not null,
  departure timestamptz,
  arrival_request uuid not null unique,
  departure_request uuid unique,
  check (departure is null or departure >= arrival)
);
create unique index if not exists rh_attendance_one_open
  on rh_private.attendance(emp_id) where departure is null;
create index if not exists rh_attendance_history
  on rh_private.attendance(emp_id,arrival desc);
create table if not exists rh_private.attendance_changes (
  id bigint generated always as identity primary key,
  attendance_id uuid not null references rh_private.attendance(id),
  manager_id text not null references public.employes(id),
  reason text not null check (length(btrim(reason)) > 0),
  changed_at timestamptz not null default now(),
  previous_arrival timestamptz not null,
  previous_departure timestamptz,
  arrival timestamptz not null,
  departure timestamptz
);
alter table rh_private.attendance disable row level security;
alter table rh_private.attendance_changes disable row level security;
revoke all on rh_private.attendance,rh_private.attendance_changes from public,anon,authenticated;

create or replace function rh_private.record_attendance(p_emp text,p_action text,p_request uuid)
returns rh_private.attendance language plpgsql set search_path = '' as $$
declare v_entry rh_private.attendance; v_now timestamptz;
begin
  if p_request is null or p_action is null or p_action not in ('arrival','departure') then
    raise exception 'Pointage invalide';
  end if;
  perform 1 from public.employes e where e.id=p_emp
    and not exists (select 1 from rh_private.archive a where a.emp_id=e.id)
    and (e.contract_end is null or e.contract_end >= (now() at time zone 'Europe/Paris')::date)
    for update;
  if not found then raise exception 'Pointage indisponible'; end if;

  select * into v_entry from rh_private.attendance
  where emp_id=p_emp and (
    (p_action='arrival' and arrival_request=p_request)
    or (p_action='departure' and departure_request=p_request)
  );
  if found then return v_entry; end if;

  select * into v_entry from rh_private.attendance where emp_id=p_emp and departure is null;
  v_now := clock_timestamp();
  if p_action='arrival' then
    if found then raise exception 'Une arrivée est déjà ouverte. Vérifiez le départ précédent.'; end if;
    insert into rh_private.attendance(emp_id,original_arrival,arrival,arrival_request)
    values(p_emp,v_now,v_now,p_request) returning * into v_entry;
  else
    if not found then raise exception 'Aucune arrivée ouverte'; end if;
    update rh_private.attendance set original_departure=v_now,departure=v_now,departure_request=p_request
    where id=v_entry.id returning * into v_entry;
  end if;
  return v_entry;
end;
$$;
revoke all on function rh_private.record_attendance(text,text,uuid) from public,anon,authenticated;

create or replace function rh_private.correct_attendance(
  p_id uuid,p_manager text,p_arrival timestamptz,p_departure timestamptz,p_reason text
) returns rh_private.attendance language plpgsql set search_path = '' as $$
declare v_entry rh_private.attendance;
begin
  if nullif(btrim(p_reason),'') is null then raise exception 'Motif de correction requis'; end if;
  if not exists (select 1 from public.employes where id=p_manager and is_manager)
     or exists (select 1 from rh_private.archive where emp_id=p_manager) then
    raise exception 'Accès réservé au gérant';
  end if;
  if p_arrival is null or p_departure < p_arrival then raise exception 'Horaires invalides'; end if;

  select * into v_entry from rh_private.attendance where id=p_id;
  if not found then raise exception 'Pointage introuvable'; end if;
  perform 1 from public.employes where id=v_entry.emp_id for update;
  select * into strict v_entry from rh_private.attendance where id=p_id for update;
  insert into rh_private.attendance_changes(
    attendance_id,manager_id,reason,previous_arrival,previous_departure,arrival,departure
  ) values (p_id,p_manager,btrim(p_reason),v_entry.arrival,v_entry.departure,p_arrival,p_departure);
  update rh_private.attendance set arrival=p_arrival,departure=p_departure
  where id=p_id returning * into v_entry;
  return v_entry;
end;
$$;
revoke all on function rh_private.correct_attendance(uuid,text,timestamptz,timestamptz,text)
  from public,anon,authenticated;
commit;

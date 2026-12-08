begin;

-- Browser entry point. Every action checks the existing RH session.
create or replace function public.rh_month_api(action text,payload jsonb,session_token uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  employee public.employes%rowtype;
  selected_month date;
  next_month date;
  closure rh_private.month_closures;
  projection jsonb;
  revision text;
  requested jsonb;
  version integer;
begin
  select e.* into employee
  from public.employes e join rh_private.sessions s on s.emp_id=e.id
  where s.token=session_token and s.expires_at>now()
    and not exists(select 1 from rh_private.archive a where a.emp_id=e.id);
  if employee.id is null then raise exception 'Session expirée : reconnectez-vous'; end if;

  if action='my_attendance' then
    return coalesce((select jsonb_agg(to_jsonb(a) order by a.arrival desc) from (
      select id,arrival,departure from rh_private.attendance
      where emp_id=employee.id order by arrival desc limit 100
    ) a),'[]'::jsonb);
  elsif action in ('arrival','departure') then
    return to_jsonb(rh_private.record_attendance(employee.id,action,(payload->>'request_id')::uuid));
  end if;
  if employee.is_manager is distinct from true then raise exception 'Accès réservé au gérant'; end if;
  if action='correct_attendance' then
    return to_jsonb(rh_private.correct_attendance(
      (payload->>'id')::uuid,employee.id,(payload->>'arrival')::timestamp at time zone 'Europe/Paris',
      (payload->>'departure')::timestamp at time zone 'Europe/Paris',payload->>'reason'));
  end if;

  if action='contract_months' then
    return coalesce((
      select jsonb_agg(jsonb_build_object('month',c.month_start,'shifts',coalesce(m.shifts,'[]'::jsonb)) order by c.month_start)
      from rh_private.month_closures c
      cross join lateral (
        select jsonb_agg(shift order by shift->>'date',shift->>'id') as shifts
        from jsonb_array_elements(c.snapshot->'people') person
        cross join lateral jsonb_array_elements(person->'shifts') shift
        where person->>'emp_id'=payload->>'emp_id'
          and (shift->>'date')::date between (payload->>'from')::date and (payload->>'to')::date
          and (shift->>'contract_id' is null or shift->>'contract_id'=payload->>'contract_id')
      ) m
      where c.reopened_at is null
        and c.month_start<=(payload->>'to')::date
        and c.month_start+interval '1 month'>(payload->>'from')::date
    ),'[]'::jsonb);
  end if;

  selected_month := (payload->>'month')::date;
  if selected_month is null or extract(day from selected_month)<>1 then raise exception 'Mois invalide'; end if;
  next_month := (selected_month + interval '1 month')::date;

  if action in ('close_month','reopen_month') then
    lock table public.planning,rh_private.actuals in share row exclusive mode;
  end if;
  if action='reopen_month' then
    return jsonb_build_object('revision',rh_private.reopen_month(selected_month,employee.id,payload->>'reason'));
  end if;

  select * into closure from rh_private.month_closures
  where month_start=selected_month and reopened_at is null;
  if action='month_status' then
    return jsonb_build_object('closed',closure.revision is not null,'revision',closure.revision);
  end if;
  if closure.revision is not null then
    if action='month_review' then return closure.snapshot || jsonb_build_object('closed',true); end if;
    if action='close_month' and closure.request_id=(payload->>'request_id')::uuid
       and closure.closed_by=employee.id then
      return jsonb_build_object('closed',true,'revision',closure.revision);
    end if;
    raise exception 'Mois déjà clôturé';
  end if;
  if action not in ('month_review','close_month') then raise exception 'Action inconnue'; end if;

  with raw as (
    select p.id,p.emp_id,p.contract_id,p.date,p.emp_nom,p.heure_debut,p.heure_fin,p.poste,
      a.minutes as validated_minutes,p.rh_scheduled_absence_minutes,
      case when p.heure_debut is null or p.heure_fin is null then 0
           else greatest(0,extract(epoch from (p.heure_fin::time-p.heure_debut::time))/60)::integer end as planned,
      case when lower(p.poste)='vacances / cp' then 'cp'
           when lower(btrim(p.poste))='absent - maladie hors carence' then 'credited_absence'
           when lower(p.poste) ~ 'absent|maladie' then 'absence' else 'work' end as category
    from public.planning p left join rh_private.actuals a on a.shift_id=p.id
    where p.date>=selected_month and p.date<next_month
  ), rows as (
    select raw.*,
      case when category='work' then coalesce(validated_minutes,planned) else 0 end as work_minutes,
      case when category='cp' then planned
           when category='credited_absence' then coalesce(rh_scheduled_absence_minutes,0)
           else 0 end as credit_minutes
    from raw
  ), people as (
    select emp_id,emp_nom as name,sum(work_minutes) as work_minutes,
      jsonb_agg(to_jsonb(rows) order by date,heure_debut,id) as shifts
    from rows group by emp_id,emp_nom
  )
  select jsonb_build_object('closed',false,'people',coalesce(
    jsonb_agg(to_jsonb(people) || jsonb_build_object('attendance',coalesce((
      select jsonb_agg(to_jsonb(a) order by a.arrival) from rh_private.attendance a
      where a.emp_id=people.emp_id and (a.arrival at time zone 'Europe/Paris')::date>=selected_month
      and (a.arrival at time zone 'Europe/Paris')::date<next_month
    ),'[]'::jsonb)) order by name,emp_id),'[]'::jsonb)) into projection from people;

  revision := md5(projection::text);
  if action='month_review' then return projection || jsonb_build_object('revision',revision); end if;
  if payload->>'revision' is distinct from revision then raise exception 'Le mois a changé : rouvrir le récapitulatif'; end if;
  -- Keep the historical placeholder in the month totals without assigning it
  -- to an employee or contract. Unidentified rows in the new tracking period still block closing.
  if exists(
    select 1 from jsonb_array_elements(projection->'people') as p
    where p->>'emp_id' is null
      and not (selected_month < date '2026-11-01' and lower(btrim(coalesce(p->>'name','')))='extra')
  ) then
    raise exception 'Des créneaux doivent être rattachés à un salarié avant la clôture';
  end if;
  if jsonb_typeof(payload->'retained') is distinct from 'array' then raise exception 'Heures retenues manquantes'; end if;

  with changes as (
    select shift_id,minutes from jsonb_to_recordset(payload->'retained') as x(shift_id text,minutes integer)
  ), expected as (
    select s->>'id' as id
    from jsonb_array_elements(projection->'people') p
    cross join lateral jsonb_array_elements(p->'shifts') s
    where s->>'category'='work'
  )
  select jsonb_build_object('valid',
    (select count(*)=count(distinct shift_id) from changes)
    and not exists(select 1 from changes where minutes is null or minutes not between 0 and 1440)
    and not exists(select id from expected except select shift_id from changes)
    and not exists(select shift_id from changes except select id from expected)
  ) into requested;
  if not (requested->>'valid')::boolean then raise exception 'Heures retenues incomplètes ou invalides'; end if;

  with changes as (
    select shift_id,minutes from jsonb_to_recordset(payload->'retained') as x(shift_id text,minutes integer)
  ), updated_people as (
    select p as person,coalesce(jsonb_agg(
      case when c.shift_id is null then s else s || jsonb_build_object('work_minutes',c.minutes) end
      order by shift_order
    ) filter (where s is not null),'[]'::jsonb) as shifts,
    coalesce(sum(coalesce(c.minutes,(s->>'work_minutes')::integer)),0) as minutes
    from jsonb_array_elements(projection->'people') p
    left join lateral jsonb_array_elements(p->'shifts') with ordinality as x(s,shift_order) on true
    left join changes c on c.shift_id=s->>'id'
    group by p
  )
  select jsonb_build_object('closed',true,'people',coalesce(jsonb_agg(
    person || jsonb_build_object('shifts',shifts,'work_minutes',minutes)
    order by person->>'name',person->>'emp_id'
  ),'[]'::jsonb)) into projection from updated_people;

  version := rh_private.close_month(selected_month,employee.id,(payload->>'request_id')::uuid,projection);
  return jsonb_build_object('closed',true,'revision',version);
end;
$$;
revoke all on function public.rh_month_api(text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.rh_month_api(text,jsonb,uuid) to anon,authenticated;
commit;

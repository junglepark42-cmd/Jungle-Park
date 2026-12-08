begin;

alter table public.planning
  add column if not exists rh_scheduled_absence_minutes integer
  check (rh_scheduled_absence_minutes between 0 and 1440);

-- Credit is based on the original work slot. A standalone absence has no
-- scheduled work to replace, regardless of the times entered on that row.
create or replace function rh_private.capture_scheduled_absence()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.rh_scheduled_absence_minutes := null;
  if lower(btrim(coalesce(new.poste,''))) !~ 'absent|maladie' then
    return new;
  end if;
  new.rh_scheduled_absence_minutes := 0;
  if tg_op = 'UPDATE'
     and new.id = old.id
     and new.date = old.date
     and new.emp_id is not distinct from old.emp_id
     and (new.emp_id is not null or new.emp_nom is not distinct from old.emp_nom) then
    if lower(btrim(coalesce(old.poste,''))) ~ 'absent|maladie' then
      new.rh_scheduled_absence_minutes := coalesce(old.rh_scheduled_absence_minutes,0);
    elsif lower(btrim(coalesce(old.poste,''))) <> 'vacances / cp'
          and old.heure_debut is not null and old.heure_fin is not null then
      new.rh_scheduled_absence_minutes := greatest(0,
        extract(epoch from (old.heure_fin::time-old.heure_debut::time))/60
      )::integer;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function rh_private.capture_scheduled_absence() from public,anon,authenticated;
drop trigger if exists rh_record_scheduled_absence on public.planning;
create trigger rh_record_scheduled_absence before insert or update on public.planning
  for each row execute function rh_private.capture_scheduled_absence();

commit;

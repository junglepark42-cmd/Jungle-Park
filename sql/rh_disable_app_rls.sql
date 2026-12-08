begin;

-- Jungle Park application tables only. Managed Supabase schemas are excluded.
do $$
declare
  relation record;
begin
  for relation in
    select n.nspname as schema_name, c.relname as table_name
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('public','rh_private')
      and c.relkind in ('r','p')
      and c.relrowsecurity
  loop
    execute format('alter table %I.%I disable row level security',relation.schema_name,relation.table_name);
  end loop;
end;
$$;

commit;

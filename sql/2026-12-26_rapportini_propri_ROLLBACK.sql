-- Rollback di 2026-12-26_rapportini_propri.sql: rimette le due policy con cui gli
-- operai scrivevano direttamente rapporti_v1 (come al 25/12/2026), riporta
-- unisci_record alla versione del 25/12 e toglie salva_rapporti_operaio.
-- I dati non vanno ripristinati: la migrazione non li modifica.
begin;

create policy dati_insert_operaio_rapporti on public.dati
  for insert to authenticated
  with check (mio_ruolo() = 'operaio' and chiave = 'rapporti_v1');
create policy dati_update_operaio_rapporti on public.dati
  for update to authenticated
  using (mio_ruolo() = 'operaio' and chiave = 'rapporti_v1')
  with check (mio_ruolo() = 'operaio' and chiave = 'rapporti_v1');

create or replace function public.unisci_record(p_chiave text, p_record jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v jsonb;
begin
  if p_record is null or jsonb_typeof(p_record) <> 'array' then
    raise exception 'unisci_record: p_record deve essere un array';
  end if;

  update dati d set
    valore =
      coalesce((
        select jsonb_agg(
                 coalesce((select n from jsonb_array_elements(p_record) n
                           where n->>'id' = e.v->>'id' limit 1), e.v)
                 order by e.ord)
        from jsonb_array_elements(case when jsonb_typeof(d.valore) = 'array' then d.valore else '[]'::jsonb end)
             with ordinality e(v, ord)
      ), '[]'::jsonb)
      ||
      coalesce((
        select jsonb_agg(n order by o)
        from jsonb_array_elements(p_record) with ordinality p(n, o)
        where n->>'id' is null
           or not exists (select 1
                          from jsonb_array_elements(case when jsonb_typeof(d.valore) = 'array' then d.valore else '[]'::jsonb end) x
                          where x->>'id' = n->>'id')
      ), '[]'::jsonb),
    ts = now()
  where chiave = p_chiave
  returning valore into v;

  if not found then
    -- Riga assente (o non scrivibile: allora l'insert fallisce con errore, mai in silenzio)
    insert into dati(chiave, valore, ts) values (p_chiave, p_record, now())
    returning valore into v;
  end if;
  return v;
end;
$$;

revoke all on function public.unisci_record(text, jsonb) from public, anon;
grant execute on function public.unisci_record(text, jsonb) to authenticated;

drop function if exists public.salva_rapporti_operaio(jsonb);

commit;

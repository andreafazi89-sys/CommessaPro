-- Rapportini propri del 26/12/2026
-- Prima: gli operai potevano riscrivere tutta la chiave dati.rapporti_v1 (policy
-- dati_insert_operaio_rapporti e dati_update_operaio_rapporti), quindi chi sapeva
-- usare le API poteva cambiare o cancellare i rapportini dei colleghi.
-- Dopo: gli operai non scrivono piu' direttamente su `dati`. Il loro salvataggio
-- passa da unisci_record (la stessa chiamata che le pagine fanno gia' dal 25/12),
-- che per un operaio su rapporti_v1 gira la richiesta a salva_rapporti_operaio:
--   - un rapportino nuovo viene salvato con autore, operaioEmail e operaio
--     dell'operaio collegato (non si puo' scrivere a nome di un altro);
--   - un rapportino gia' presente si aggiorna solo se e' suo
--     (autore, o operaioEmail se autore e' vuoto, uguale alla sua email);
--   - i rapportini degli altri presenti nella richiesta vengono ignorati, senza
--     errore: cosi' un rapportino sbagliato in coda sul telefono non blocca gli altri;
--   - autore, operaio e i dati della correzione (correttoDa, originale...) restano
--     quelli del server: l'operaio non puo' toglierli.
-- Admin, direzione e ufficio: nessun cambiamento (stessa funzione, stesse policy).
-- Nessun dato viene modificato. Rollback: 2026-12-26_rapportini_propri_ROLLBACK.sql
begin;

-- 1. Backup delle definizioni attuali e della chiave rapporti_v1 (traccia e rollback)
create table public.backup_rls_20261226 as
  select 'policy' as tipo, tablename || ' / ' || policyname as nome,
         cmd, qual, with_check, null::text as definizione, null::jsonb as valore, now() as salvato_il
    from pg_policies
   where schemaname = 'public' and tablename = 'dati'
  union all
  select 'funzione', 'public.unisci_record', null, null, null,
         pg_get_functiondef('public.unisci_record(text, jsonb)'::regprocedure), null, now()
  union all
  select 'dati', 'rapporti_v1', null, null, null, null, valore, now()
    from public.dati where chiave = 'rapporti_v1';
alter table public.backup_rls_20261226 enable row level security;
revoke all on public.backup_rls_20261226 from anon, authenticated;

-- 2. Salvataggio dei rapportini di un operaio: solo i suoi
create or replace function public.salva_rapporti_operaio(p_record jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text;
  v_nome  text;
  v_base  jsonb;
  v_ok    jsonb;
  v       jsonb;
begin
  if not utente_attivo() or mio_ruolo() is distinct from 'operaio' then
    raise exception 'salva_rapporti_operaio: non autorizzato';
  end if;
  if p_record is null or jsonb_typeof(p_record) <> 'array' then
    raise exception 'salva_rapporti_operaio: p_record deve essere un array';
  end if;

  select lower(trim(email)), nullif(trim(nome), '') into v_email, v_nome
    from utenti where id = auth.uid();
  if coalesce(v_email, '') = '' then
    raise exception 'salva_rapporti_operaio: utente senza email';
  end if;

  -- Blocca la riga: due salvataggi nello stesso istante passano uno alla volta
  select case when jsonb_typeof(valore) = 'array' then valore else '[]'::jsonb end
    into v_base from dati where chiave = 'rapporti_v1' for update;
  if not found then
    raise exception 'salva_rapporti_operaio: chiave rapporti_v1 assente';
  end if;

  -- Record ammessi: nuovi (con id) oppure gia' dell'operaio.
  -- Se ci sono due versioni dello stesso id vale l'ultima (come nell'app).
  select coalesce(jsonb_agg(
           case when s.v is null then
                  (n - 'correttoDa' - 'correttoDaEmail' - 'correttoIl' - 'originale')
                  || jsonb_build_object('autore', v_email, 'operaioEmail', v_email,
                                        'operaio', coalesce(v_nome, n->>'operaio', ''),
                                        'tipo', 'operaio')
                else
                  (n - 'correttoDa' - 'correttoDaEmail' - 'correttoIl' - 'originale')
                  || jsonb_build_object('autore', s.v->'autore', 'operaio', s.v->'operaio')
                  || jsonb_build_object('operaioEmail', coalesce(s.v->'operaioEmail', to_jsonb(v_email)))
                  || jsonb_strip_nulls(jsonb_build_object(
                       'tipo',            s.v->'tipo',
                       'correttoDa',      s.v->'correttoDa',
                       'correttoDaEmail', s.v->'correttoDaEmail',
                       'correttoIl',      s.v->'correttoIl',
                       'originale',       s.v->'originale'))
           end order by p.o), '[]'::jsonb)
    into v_ok
    from (select distinct on (n->>'id') n, o
            from jsonb_array_elements(p_record) with ordinality x(n, o)
           where jsonb_typeof(n) = 'object' and coalesce(n->>'id', '') <> ''
           order by n->>'id', o desc) p
    left join lateral (select e as v from jsonb_array_elements(v_base) e
                        where e->>'id' = p.n->>'id' limit 1) s on true
   where s.v is null
      or lower(coalesce(nullif(s.v->>'autore', ''), s.v->>'operaioEmail', '')) = v_email;

  update dati d set
    valore =
      coalesce((
        select jsonb_agg(
                 coalesce((select n from jsonb_array_elements(v_ok) n
                           where n->>'id' = e.v->>'id' limit 1), e.v)
                 order by e.ord)
        from jsonb_array_elements(v_base) with ordinality e(v, ord)
      ), '[]'::jsonb)
      ||
      coalesce((
        select jsonb_agg(n order by o)
        from jsonb_array_elements(v_ok) with ordinality p(n, o)
        where not exists (select 1 from jsonb_array_elements(v_base) x
                          where x->>'id' = n->>'id')
      ), '[]'::jsonb),
    ts = case when jsonb_array_length(v_ok) > 0 then now() else d.ts end
  where chiave = 'rapporti_v1'
  returning valore into v;
  return v;
end;
$$;

revoke all on function public.salva_rapporti_operaio(jsonb) from public, anon;
grant execute on function public.salva_rapporti_operaio(jsonb) to authenticated;

-- 3. unisci_record: per un operaio su rapporti_v1 passa da salva_rapporti_operaio.
--    Per tutti gli altri e' identica a quella del 25/12/2026 (SECURITY INVOKER).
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

  if p_chiave = 'rapporti_v1' and mio_ruolo() = 'operaio' then
    return salva_rapporti_operaio(p_record);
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

-- 4. Gli operai non scrivono piu' direttamente su dati
drop policy if exists dati_insert_operaio_rapporti on public.dati;
drop policy if exists dati_update_operaio_rapporti on public.dati;

commit;

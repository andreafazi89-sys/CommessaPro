-- PROVA di 2026-12-26_rapportini_propri.sql: applica tutto in una transazione,
-- fa le verifiche come operaio e come ufficio e poi annulla tutto con un errore
-- voluto che riporta i risultati ("PROVA OK" o "PROVA FALLITA"). Non cambia nulla.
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


-- 5. Verifiche
do $$
declare
  op uuid; op_email text; op_nome text; uf uuid;
  id_mio text; id_altro text; altro_prima jsonb;
  l0 int; l1 int; l2 int; n_upd int := -1; err_diretto text := 'nessun errore';
  nuovo jsonb; mio jsonb; altro_dopo jsonb; uf_ok jsonb; esito text;
begin
  select id, lower(email), nome into op, op_email, op_nome from utenti
   where ruolo = 'operaio' and coalesce(attivo, true) and lower(email) = 'a.lup@pierantonicm.com';
  select id into uf from utenti where ruolo = 'ufficio' and coalesce(attivo, true) limit 1;
  select e->>'id' into id_mio from dati, jsonb_array_elements(valore) e
   where chiave = 'rapporti_v1' and lower(e->>'autore') = op_email limit 1;
  select e->>'id', e into id_altro, altro_prima from dati, jsonb_array_elements(valore) e
   where chiave = 'rapporti_v1' and lower(coalesce(e->>'autore', '')) not in (op_email, '')
     and e->>'autore' not like '[migrato]%' limit 1;
  select jsonb_array_length(valore) into l0 from dati where chiave = 'rapporti_v1';

  -- come operaio
  perform set_config('request.jwt.claims', json_build_object('sub', op, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  -- a) nuovo rapportino scritto "a nome di un altro": si salva come suo
  perform unisci_record('rapporti_v1', jsonb_build_array(jsonb_build_object(
    'id', '__prova_nuovo__', 'ore', 1, 'autore', 'altro@esempio.it', 'operaio', 'Altro', 'correttoDa', 'finto')));
  select jsonb_array_length(valore) into l1 from dati where chiave = 'rapporti_v1';
  -- b) modifica del proprio e c) tentativo sul rapportino di un collega, nella stessa richiesta
  perform unisci_record('rapporti_v1', jsonb_build_array(
    jsonb_build_object('id', id_mio, 'ore', 7.5, 'descrizione', '__prova_mio__'),
    jsonb_build_object('id', id_altro, 'ore', 99, 'eliminato', true, 'autore', op_email)));
  select jsonb_array_length(valore) into l2 from dati where chiave = 'rapporti_v1';
  -- d) scrittura diretta sulla tabella: deve essere rifiutata
  begin
    update dati set ts = now() where chiave = 'rapporti_v1';
    get diagnostics n_upd = row_count;
  exception when others then err_diretto := sqlerrm;
  end;
  begin
    insert into dati(chiave, valore, ts) values ('__prova__', '[]'::jsonb, now());
  exception when others then err_diretto := err_diretto || ' / insert: ' || sqlerrm;
  end;
  execute 'reset role';

  select e into nuovo from dati, jsonb_array_elements(valore) e where chiave = 'rapporti_v1' and e->>'id' = '__prova_nuovo__';
  select e into mio from dati, jsonb_array_elements(valore) e where chiave = 'rapporti_v1' and e->>'id' = id_mio;
  select e into altro_dopo from dati, jsonb_array_elements(valore) e where chiave = 'rapporti_v1' and e->>'id' = id_altro;

  -- come ufficio: modifica di un rapportino qualsiasi, come prima
  perform set_config('request.jwt.claims', json_build_object('sub', uf, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  perform unisci_record('rapporti_v1', jsonb_build_array(altro_prima || '{"descrizione":"__prova_ufficio__"}'::jsonb));
  execute 'reset role';
  select e into uf_ok from dati, jsonb_array_elements(valore) e where chiave = 'rapporti_v1' and e->>'id' = id_altro;

  esito := format('rapporti %s -> %s -> %s (atteso +1 poi uguale); nuovo autore %s operaio %s correttoDa %s; mio ore %s; collega invariato %s; scrittura diretta righe %s, errore %s; ufficio %s',
                  l0, l1, l2, nuovo->>'autore', nuovo->>'operaio', coalesce(nuovo->>'correttoDa', '-'),
                  mio->>'ore', (altro_dopo = altro_prima), n_upd, err_diretto, uf_ok->>'descrizione');
  if l1 = l0 + 1 and l2 = l1
     and nuovo->>'autore' = op_email and nuovo->>'operaio' = op_nome and nuovo->>'correttoDa' is null
     and mio->>'ore' = '7.5' and mio->>'descrizione' = '__prova_mio__' and lower(mio->>'autore') = op_email
     and altro_dopo = altro_prima
     and n_upd = 0 and err_diretto like '% / insert: %'
     and uf_ok->>'descrizione' = '__prova_ufficio__' then
    raise exception 'PROVA OK (annullata): %', esito;
  else
    raise exception 'PROVA FALLITA (annullata): %', esito;
  end if;
end $$;
rollback;

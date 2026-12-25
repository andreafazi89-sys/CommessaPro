-- Controllo generale del 25/12/2026
-- 1. unisci_record: salvataggio "chirurgico" fatto dal server in un solo passo.
--    Prima ogni pagina leggeva l'array, aggiungeva i suoi record e lo riscriveva:
--    se due telefoni salvavano nello stesso istante, il secondo cancellava il
--    record del primo. Qui l'unione avviene dentro un solo UPDATE, che Postgres
--    esegue uno alla volta sulla stessa riga. Gira con i permessi di chi chiama
--    (SECURITY INVOKER): valgono le stesse policy di prima.
-- 2. aggiungi_sal_operaio: gli operai non possono scrivere cantieri_v1, quindi la
--    voce SAL che creavano (data, %, descrizione) restava solo sul telefono e le
--    foto restavano senza voce. Questa funzione aggiunge SOLO una voce SAL nuova a
--    un cantiere esistente, senza poter toccare il resto del cantiere.
-- 3. Lettura di `dati`: gli operai leggono solo rapporti_v1, cantieri_v1 e
--    subappaltatori_v1 (quello che serve a Rapportini e SAL). Admin, direzione e
--    ufficio leggono tutto come prima.
-- 4. Bucket Foto: cancellare o sovrascrivere file resta ad admin, direzione e
--    ufficio. Gli operai caricano soltanto (le foto SAL erano gia' protette).
-- Rollback: 2026-12-25_controllo_generale_ROLLBACK.sql

-- 1 ─────────────────────────────────────────────────────────────────────────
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

-- 2 ─────────────────────────────────────────────────────────────────────────
create or replace function public.aggiungi_sal_operaio(p_cantiere_id text, p_sal jsonb)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nome text;
  v_data text;
  v_voce jsonb;
  v_ts text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
begin
  if not utente_attivo() or mio_ruolo() is distinct from 'operaio' then
    raise exception 'aggiungi_sal_operaio: non autorizzato';
  end if;
  if coalesce(trim(p_sal->>'id'), '') = '' or coalesce(trim(p_sal->>'desc'), '') = '' then
    raise exception 'aggiungi_sal_operaio: servono id e descrizione';
  end if;

  select coalesce(nullif(nome, ''), email) into v_nome from utenti where id = auth.uid();
  v_data := case when coalesce(p_sal->>'data', '') ~ '^\d{4}-\d{2}-\d{2}'
                 then left(p_sal->>'data', 10) else to_char(current_date, 'YYYY-MM-DD') end;
  v_voce := jsonb_build_object(
    'id',       left(p_sal->>'id', 100),
    'data',     v_data,
    'perc',     left(coalesce(p_sal->>'perc', ''), 5),
    'desc',     left(p_sal->>'desc', 2000),
    'foto',     '[]'::jsonb,
    'autore',   v_nome,
    'autoreId', auth.uid(),
    'creatoIl', v_ts);

  -- Gia' presente (es. secondo invio dallo stesso telefono): non la duplico
  if exists (select 1 from dati d, jsonb_array_elements(d.valore) c, jsonb_array_elements(coalesce(c->'sal', '[]'::jsonb)) s
             where d.chiave = 'cantieri_v1' and c->>'id' = p_cantiere_id and s->>'id' = v_voce->>'id') then
    return 'esiste';
  end if;

  update dati d set
    valore = (
      select jsonb_agg(
               case when e.v->>'id' = p_cantiere_id
                    then e.v || jsonb_build_object(
                           'sal', jsonb_build_array(v_voce) || coalesce(e.v->'sal', '[]'::jsonb),
                           'timestamp', v_ts)
                    else e.v end
               order by e.ord)
      from jsonb_array_elements(d.valore) with ordinality e(v, ord)),
    ts = now()
  where d.chiave = 'cantieri_v1'
    and exists (select 1 from jsonb_array_elements(d.valore) c
                where c->>'id' = p_cantiere_id
                  and coalesce(c->>'eliminato', 'false') <> 'true'
                  and coalesce(c->>'fisso', 'false') <> 'true');
  if not found then
    raise exception 'aggiungi_sal_operaio: cantiere non trovato';
  end if;
  return 'ok';
end;
$$;

revoke all on function public.aggiungi_sal_operaio(text, jsonb) from public, anon;
grant execute on function public.aggiungi_sal_operaio(text, jsonb) to authenticated;

-- 3 ─────────────────────────────────────────────────────────────────────────
drop policy if exists dati_select_authenticated on public.dati;
create policy dati_select_authenticated on public.dati
  for select to authenticated
  using (
    utente_attivo()
    and (
      mio_ruolo() = any (array['admin', 'direzione', 'ufficio'])
      or chiave = any (array['rapporti_v1', 'cantieri_v1', 'subappaltatori_v1'])
    )
  );

-- 4 ─────────────────────────────────────────────────────────────────────────
drop policy if exists "Foto autenticati delete" on storage.objects;
create policy "Foto autenticati delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'Foto' and utente_attivo() and mio_ruolo() = any (array['admin', 'direzione', 'ufficio']));

drop policy if exists "Foto autenticati update" on storage.objects;
create policy "Foto autenticati update" on storage.objects
  for update to authenticated
  using (bucket_id = 'Foto' and utente_attivo() and mio_ruolo() = any (array['admin', 'direzione', 'ufficio']))
  with check (bucket_id = 'Foto' and utente_attivo() and mio_ruolo() = any (array['admin', 'direzione', 'ufficio']));

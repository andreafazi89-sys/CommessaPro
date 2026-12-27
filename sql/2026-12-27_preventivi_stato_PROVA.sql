-- PROVA A VUOTO: esegue la migrazione, simula ogni utente reale e poi ANNULLA TUTTO.
-- Il risultato compare come errore "DRYRUN ...": e voluto.
-- Usa come prova il primo sopralluogo vero (solo il suo id, nulla viene salvato).
-- Atteso: l'admin vede, crea e modifica; direzione e ufficio vedono ma non scrivono;
-- operai e disattivati non vedono nulla e non scrivono; nessuno cancella; nessuno scrive
-- lo storico a mano; stato non valido, sopralluogo inesistente e date incoerenti rifiutati.
do $prova$
declare ris text := ''; r record; sop text; visti int; storico int; ins text; upd text; del text; sto text; n int; nome_agg text;
begin

-- 1. Tabella dello stato
create table public.preventivi_stato (
  sopralluogo_id text primary key,
  stato text not null,
  data_invio date,
  data_esito date,
  aggiornato_da uuid default auth.uid(),
  aggiornato_da_nome text,
  aggiornato_il timestamptz not null default now(),
  constraint preventivi_stato_valido check (stato in
    ('DA_FARE', 'IN_LAVORAZIONE', 'INVIATO', 'ACCETTATO', 'RIFIUTATO', 'NON_SERVE')),
  constraint preventivi_date_coerenti check (data_esito is null or data_invio is null or data_esito >= data_invio)
);
create index preventivi_stato_stato on public.preventivi_stato (stato);

-- 2. Storico: una riga per ogni inserimento o modifica (serve a "da quanti giorni",
--    a capire chi ha cambiato cosa e a rimediare a un cambio sbagliato)
create table public.preventivi_stato_storico (
  id bigint generated always as identity primary key,
  sopralluogo_id text not null,
  stato text not null,
  data_invio date,
  data_esito date,
  aggiornato_da uuid,
  aggiornato_da_nome text,
  aggiornato_il timestamptz not null
);
create index preventivi_storico_sop on public.preventivi_stato_storico (sopralluogo_id, aggiornato_il);

-- 3. Chi vede e chi modifica. Per dare la modifica anche a ufficio e direzione basta
--    sostituire il corpo di modifica_preventivi() con
--    select coalesce(public.mio_ruolo() = any (array['admin', 'direzione', 'ufficio']), false);
--    (oppure una spunta su utenti come gestisce_assenze). Policy e app non cambiano.
create or replace function public.vede_preventivi() returns boolean
  language sql stable security definer set search_path to 'public' as $f$
  select coalesce(public.mio_ruolo() = any (array['admin', 'direzione', 'ufficio']), false);
$f$;
create or replace function public.modifica_preventivi() returns boolean
  language sql stable security definer set search_path to 'public' as $f$
  select coalesce(public.mio_ruolo() = 'admin', false);
$f$;
revoke execute on function public.vede_preventivi(), public.modifica_preventivi() from public, anon;
grant execute on function public.vede_preventivi(), public.modifica_preventivi() to authenticated;

-- 4. Trigger prima del salvataggio: chi e quando li mette il server (non l'app);
--    un sopralluogo nuovo deve esistere in dati.sopralluoghi_v3 (niente righe per id inventati).
--    Senza login (SQL Editor, compilazione iniziale) tiene i valori passati.
create or replace function public.preventivi_stato_prima() returns trigger
  language plpgsql security definer set search_path to 'public' as $f$
begin
  if tg_op = 'INSERT' and not exists (
       select 1 from public.dati d,
              jsonb_array_elements(case when jsonb_typeof(d.valore) = 'array' then d.valore else '[]'::jsonb end) s
        where d.chiave = 'sopralluoghi_v3' and s->>'id' = new.sopralluogo_id) then
    raise exception 'Sopralluogo % non trovato', new.sopralluogo_id using errcode = '23503';
  end if;
  if tg_op = 'UPDATE' and new.sopralluogo_id is distinct from old.sopralluogo_id then
    raise exception 'Il sopralluogo di una riga non si cambia';
  end if;
  if auth.uid() is not null then
    new.aggiornato_da := auth.uid();
    new.aggiornato_da_nome := (select nome from public.utenti where id = auth.uid());
  end if;
  new.aggiornato_il := now();
  return new;
end;
$f$;
create or replace function public.preventivi_stato_dopo() returns trigger
  language plpgsql security definer set search_path to 'public' as $f$
begin
  insert into public.preventivi_stato_storico
    (sopralluogo_id, stato, data_invio, data_esito, aggiornato_da, aggiornato_da_nome, aggiornato_il)
  values (new.sopralluogo_id, new.stato, new.data_invio, new.data_esito, new.aggiornato_da, new.aggiornato_da_nome, new.aggiornato_il);
  return null;
end;
$f$;
revoke execute on function public.preventivi_stato_prima(), public.preventivi_stato_dopo() from public, anon, authenticated;
create trigger preventivi_stato_prima before insert or update on public.preventivi_stato
  for each row execute function public.preventivi_stato_prima();
create trigger preventivi_stato_dopo after insert or update on public.preventivi_stato
  for each row execute function public.preventivi_stato_dopo();

-- 5. Permessi. Nessun delete per nessuno; lo storico lo scrive solo il trigger.
alter table public.preventivi_stato enable row level security;
alter table public.preventivi_stato_storico enable row level security;
revoke all on public.preventivi_stato, public.preventivi_stato_storico from anon, authenticated;
grant select, insert, update on public.preventivi_stato to authenticated;
grant select on public.preventivi_stato_storico to authenticated;
create policy preventivi_select on public.preventivi_stato for select to authenticated
  using (public.vede_preventivi());
create policy preventivi_insert on public.preventivi_stato for insert to authenticated
  with check (public.modifica_preventivi());
create policy preventivi_update on public.preventivi_stato for update to authenticated
  using (public.modifica_preventivi()) with check (public.modifica_preventivi());
create policy preventivi_storico_select on public.preventivi_stato_storico for select to authenticated
  using (public.vede_preventivi());

-- 6. Backup notturno interno: aggiunge le due tabelle all'istantanea delle 02:00 UTC
create or replace function backup.fai_istantanea()
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  adesso timestamptz := now();
begin
  insert into backup.istantanee (preso_il, tabella, righe, contenuto)
  select adesso, 'dati', count(*), coalesce(jsonb_agg(to_jsonb(t) order by t.chiave), '[]') from public.dati t
  union all
  select adesso, 'utenti', count(*), coalesce(jsonb_agg(to_jsonb(t) order by t.nome), '[]') from public.utenti t
  union all
  select adesso, 'sal_foto', count(*), coalesce(jsonb_agg(to_jsonb(t) order by t.data_caricamento), '[]') from public.sal_foto t
  union all
  select adesso, 'preventivi_stato', count(*), coalesce(jsonb_agg(to_jsonb(t) order by t.sopralluogo_id), '[]') from public.preventivi_stato t
  union all
  select adesso, 'preventivi_stato_storico', count(*), coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]') from public.preventivi_stato_storico t
  union all
  select adesso, 'storage_foto', count(*),
         coalesce(jsonb_agg(jsonb_build_object('name', o.name, 'size', o.metadata->>'size', 'created_at', o.created_at) order by o.name), '[]')
  from storage.objects o where o.bucket_id = 'Foto';

  delete from backup.istantanee where preso_il < adesso - interval '30 days';
end $function$;


  select s->>'id' into sop from public.dati d,
         jsonb_array_elements(case when jsonb_typeof(d.valore) = 'array' then d.valore else '[]'::jsonb end) s
   where d.chiave = 'sopralluoghi_v3' and coalesce((s->>'eliminato')::boolean, false) = false
   limit 1;
  if sop is null then raise exception 'DRYRUN nessun sopralluogo trovato'; end if;

  -- Ogni utente reale, admin per primo (crea la riga che gli altri provano a modificare)
  for r in select id, nome, ruolo, coalesce(attivo, true) attivo from public.utenti
            order by (ruolo = 'admin') desc, ruolo, nome loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.id, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select count(*) into visti from public.preventivi_stato;
    select count(*) into storico from public.preventivi_stato_storico;
    begin
      insert into public.preventivi_stato (sopralluogo_id, stato) values (sop, 'DA_FARE')
        on conflict (sopralluogo_id) do update set stato = excluded.stato;
      ins := 'si';
    exception when others then ins := 'no';
    end;
    begin
      update public.preventivi_stato set stato = 'INVIATO', data_invio = current_date where sopralluogo_id = sop;
      get diagnostics n = row_count; upd := case when n > 0 then 'si' else 'no' end;
    exception when others then upd := 'no';
    end;
    begin
      delete from public.preventivi_stato where sopralluogo_id = sop;
      get diagnostics n = row_count; del := case when n > 0 then 'si' else 'no' end;
    exception when others then del := 'no';
    end;
    begin
      insert into public.preventivi_stato_storico (sopralluogo_id, stato, aggiornato_il) values (sop, 'DA_FARE', now());
      sto := 'si';
    exception when others then sto := 'no';
    end;
    execute 'reset role';
    ris := ris || r.ruolo || case when r.attivo then '' else ' (disattivato)' end
               || ': vede ' || visti || ' righe/' || storico || ' storico, crea ' || ins || ', modifica ' || upd
               || ', cancella ' || del || ', scrive storico ' || sto || ' ; ';
  end loop;
  perform set_config('request.jwt.claims', '', true);

  -- Senza login (anon)
  execute 'set local role anon';
  begin
    select count(*) into visti from public.preventivi_stato; ins := visti::text;
  exception when others then ins := 'negato';
  end;
  execute 'reset role';
  ris := ris || 'anon legge: ' || ins || ' ; ';

  select stato, aggiornato_da_nome into ins, nome_agg from public.preventivi_stato where sopralluogo_id = sop;
  select count(*) into storico from public.preventivi_stato_storico where sopralluogo_id = sop;
  ris := ris || 'riga finale: ' || coalesce(ins, '-') || ' da ' || coalesce(nome_agg, '-') || ', storico ' || storico || ' righe ; ';

  -- Controlli sui valori
  begin insert into public.preventivi_stato (sopralluogo_id, stato) values ('id_inesistente_prova', 'DA_FARE'); ins := 'ACCETTATO (errore)';
  exception when others then ins := 'rifiutato'; end;
  ris := ris || 'sopralluogo inesistente ' || ins || ' ; ';
  begin update public.preventivi_stato set stato = 'BOH' where sopralluogo_id = sop; ins := 'ACCETTATO (errore)';
  exception when others then ins := 'rifiutato'; end;
  ris := ris || 'stato non valido ' || ins || ' ; ';
  begin update public.preventivi_stato set data_invio = current_date, data_esito = current_date - 5 where sopralluogo_id = sop; ins := 'ACCETTATO (errore)';
  exception when others then ins := 'rifiutato'; end;
  ris := ris || 'esito prima dell invio ' || ins || ' ; ';

  perform backup.fai_istantanea();
  select count(*) into n from backup.istantanee where preso_il = now() and tabella like 'preventivi%';
  ris := ris || 'backup notturno: ' || n || ' tabelle preventivi nell istantanea';

  raise exception 'DRYRUN %', ris;
end $prova$;

-- PROVA A VUOTO: esegue la migrazione, simula ogni utente reale e poi ANNULLA TUTTO.
-- Il risultato compare come errore "DRYRUN ...": e voluto.
-- Usa come prova il primo sopralluogo vero (solo il suo id, nulla viene salvato).
-- Atteso: l'admin vede, crea e modifica; direzione, ufficio, operai e disattivati non
-- vedono e non scrivono nulla; nessuno cancella; tipo non valido, sopralluogo inesistente
-- e nota senza commessa rifiutati; da smistare senza commessa ammesso; la frase dettata
-- (testo_originale) e l'autore non cambiano con una modifica.
do $prova$
declare ris text := ''; r record; sop text; visti int; ins text; upd text; del text; n int; id_adm uuid; id_x uuid; v text; nome_aut text;
begin

  -- 1. Tabella degli appunti di commessa
  create table public.appunti_commessa (
    id uuid primary key default gen_random_uuid(),
    sopralluogo_id text,
    tipo text not null default 'NOTA',
    testo text not null,
    testo_originale text,
    scadenza date,
    fatto_il timestamptz,
    fonte text not null default 'APP',
    calendario_evento_id text,
    autore uuid default auth.uid(),
    autore_nome text,
    creato_il timestamptz not null default now(),
    aggiornato_il timestamptz not null default now(),
    eliminato boolean not null default false,
    constraint appunti_tipo_valido check (tipo in ('NOTA', 'DA_FARE', 'DA_SMISTARE')),
    constraint appunti_fonte_valida check (fonte in ('APP', 'CHAT', 'SIRI')),
    constraint appunti_testo_pieno check (length(btrim(testo)) > 0),
    constraint appunti_commessa_presente check (tipo = 'DA_SMISTARE' or sopralluogo_id is not null)
  );
  create index appunti_commessa_sop on public.appunti_commessa (sopralluogo_id, creato_il);
  create index appunti_commessa_scadenza on public.appunti_commessa (scadenza) where tipo = 'DA_FARE' and fatto_il is null and not eliminato;

  -- 2. Chi vede e chi scrive: oggi solo l'admin (scelta di Andrea del 27/12/2026).
  --    Per allargare basta cambiare il corpo di queste due funzioni, per esempio
  --    select coalesce(public.mio_ruolo() = any (array['admin', 'direzione', 'ufficio']), false);
  --    Policy e app non cambiano.
  create or replace function public.vede_appunti() returns boolean
    language sql stable security definer set search_path to 'public' as $f$
    select coalesce(public.mio_ruolo() = 'admin', false);
  $f$;
  create or replace function public.scrive_appunti() returns boolean
    language sql stable security definer set search_path to 'public' as $f$
    select coalesce(public.mio_ruolo() = 'admin', false);
  $f$;
  revoke execute on function public.vede_appunti(), public.scrive_appunti() from public, anon;
  grant execute on function public.vede_appunti(), public.scrive_appunti() to authenticated;

  -- 3. Trigger prima del salvataggio:
  --    - il sopralluogo, quando c'e', deve esistere in dati.sopralluoghi_v3;
  --    - autore e date li mette il server; testo_originale (la frase dettata) non si cambia;
  --    - smistare un DA_SMISTARE = cambiare sopralluogo_id e tipo, ammesso.
  --    Senza login (SQL Editor, funzione del server) tiene i valori passati.
  create or replace function public.appunti_commessa_prima() returns trigger
    language plpgsql security definer set search_path to 'public' as $f$
  begin
    if new.sopralluogo_id is not null
       and (tg_op = 'INSERT' or new.sopralluogo_id is distinct from old.sopralluogo_id)
       and not exists (
         select 1 from public.dati d,
                jsonb_array_elements(case when jsonb_typeof(d.valore) = 'array' then d.valore else '[]'::jsonb end) s
          where d.chiave = 'sopralluoghi_v3' and s->>'id' = new.sopralluogo_id) then
      raise exception 'Sopralluogo % non trovato', new.sopralluogo_id using errcode = '23503';
    end if;
    if tg_op = 'INSERT' then
      if auth.uid() is not null then
        new.autore := auth.uid();
        new.autore_nome := (select nome from public.utenti where id = auth.uid());
      end if;
      new.creato_il := now();
    else
      new.id := old.id;
      new.autore := old.autore;
      new.autore_nome := old.autore_nome;
      new.creato_il := old.creato_il;
      new.testo_originale := old.testo_originale;
      new.fonte := old.fonte;
    end if;
    new.aggiornato_il := now();
    return new;
  end;
  $f$;
  revoke execute on function public.appunti_commessa_prima() from public, anon, authenticated;
  create trigger appunti_commessa_prima before insert or update on public.appunti_commessa
    for each row execute function public.appunti_commessa_prima();

  -- 4. Permessi. Nessun delete per nessuno: si marca eliminato.
  alter table public.appunti_commessa enable row level security;
  revoke all on public.appunti_commessa from anon, authenticated;
  grant select, insert, update on public.appunti_commessa to authenticated;
  create policy appunti_select on public.appunti_commessa for select to authenticated
    using (public.vede_appunti());
  create policy appunti_insert on public.appunti_commessa for insert to authenticated
    with check (public.scrive_appunti());
  create policy appunti_update on public.appunti_commessa for update to authenticated
    using (public.scrive_appunti()) with check (public.scrive_appunti());

  -- 5. Backup notturno interno: aggiunge la tabella all'istantanea delle 02:00 UTC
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
    select adesso, 'appunti_commessa', count(*), coalesce(jsonb_agg(to_jsonb(t) order by t.creato_il), '[]') from public.appunti_commessa t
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
    select count(*) into visti from public.appunti_commessa;
    begin
      insert into public.appunti_commessa (sopralluogo_id, tipo, testo, testo_originale, fonte)
        values (sop, 'NOTA', 'prova ' || r.ruolo, 'frase dettata di prova', 'CHAT') returning id into id_x;
      ins := 'si';
      if r.ruolo = 'admin' and id_adm is null then id_adm := id_x; end if;
    exception when others then ins := 'no';
    end;
    begin
      update public.appunti_commessa set testo = 'modificato da ' || r.ruolo where id = id_adm;
      get diagnostics n = row_count; upd := case when n > 0 then 'si' else 'no' end;
    exception when others then upd := 'no';
    end;
    begin
      delete from public.appunti_commessa where id = id_adm;
      get diagnostics n = row_count; del := case when n > 0 then 'si' else 'no' end;
    exception when others then del := 'no';
    end;
    execute 'reset role';
    ris := ris || r.ruolo || case when r.attivo then '' else ' (disattivato)' end
               || ': vede ' || visti || ', crea ' || ins || ', modifica ' || upd || ', cancella ' || del || ' ; ';
  end loop;
  perform set_config('request.jwt.claims', '', true);

  -- Senza login (anon)
  execute 'set local role anon';
  begin
    select count(*) into visti from public.appunti_commessa; ins := visti::text;
  exception when others then ins := 'negato';
  end;
  execute 'reset role';
  ris := ris || 'anon legge: ' || ins || ' ; ';

  select count(*) into n from public.appunti_commessa;
  select testo, autore_nome into v, nome_aut from public.appunti_commessa where id = id_adm;
  ris := ris || 'righe totali ' || n || ', riga admin: "' || coalesce(v, '-') || '" autore ' || coalesce(nome_aut, '-') || ' ; ';

  -- Controlli sui valori (senza login, come il SQL Editor)
  begin insert into public.appunti_commessa (sopralluogo_id, tipo, testo) values ('id_inesistente_prova', 'NOTA', 'x'); ins := 'ACCETTATO (errore)';
  exception when others then ins := 'rifiutato'; end;
  ris := ris || 'sopralluogo inesistente ' || ins || ' ; ';
  begin insert into public.appunti_commessa (sopralluogo_id, tipo, testo) values (sop, 'BOH', 'x'); ins := 'ACCETTATO (errore)';
  exception when others then ins := 'rifiutato'; end;
  ris := ris || 'tipo non valido ' || ins || ' ; ';
  begin insert into public.appunti_commessa (tipo, testo) values ('NOTA', 'x'); ins := 'ACCETTATO (errore)';
  exception when others then ins := 'rifiutato'; end;
  ris := ris || 'nota senza commessa ' || ins || ' ; ';
  begin insert into public.appunti_commessa (tipo, testo) values ('DA_SMISTARE', 'x') returning id into id_x; ins := 'ammesso';
  exception when others then ins := 'RIFIUTATO (errore: ' || sqlerrm || ')'; end;
  ris := ris || 'da smistare senza commessa ' || ins || ' ; ';
  begin update public.appunti_commessa set sopralluogo_id = sop, tipo = 'DA_FARE', scadenza = current_date + 3 where id = id_x; ins := 'ammesso';
  exception when others then ins := 'RIFIUTATO (errore: ' || sqlerrm || ')'; end;
  ris := ris || 'smistamento ' || ins || ' ; ';
  update public.appunti_commessa set testo_originale = 'cambiata', autore_nome = 'altro' where id = id_adm;
  select testo_originale, autore_nome into v, nome_aut from public.appunti_commessa where id = id_adm;
  ris := ris || 'frase dettata dopo modifica: "' || coalesce(v, '-') || '", autore ' || coalesce(nome_aut, '-') || ' ; ';

  perform backup.fai_istantanea();
  select count(*) into n from backup.istantanee where preso_il = now() and tabella = 'appunti_commessa';
  ris := ris || 'backup notturno: ' || n || ' istantanea appunti';

  raise exception 'DRYRUN %', ris;
end $prova$;

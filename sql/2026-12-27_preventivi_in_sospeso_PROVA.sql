-- PROVA A VUOTO: applica la modifica, prova gli stati come admin e poi ANNULLA TUTTO.
-- Il risultato compare come errore "DRYRUN ...": e voluto.
-- Atteso: IN_SOSPESO accettato, stato inventato rifiutato.
do $prova$
declare ris text := ''; sop text; adm uuid;
begin
alter table public.preventivi_stato drop constraint preventivi_stato_valido;
alter table public.preventivi_stato add constraint preventivi_stato_valido check (stato in
  ('DA_FARE', 'IN_LAVORAZIONE', 'INVIATO', 'ACCETTATO', 'RIFIUTATO', 'NON_SERVE', 'IN_SOSPESO'));

  select s->>'id' into sop from public.dati d,
         jsonb_array_elements(case when jsonb_typeof(d.valore) = 'array' then d.valore else '[]'::jsonb end) s
   where d.chiave = 'sopralluoghi_v3' limit 1;
  select id into adm from public.utenti where ruolo = 'admin' and coalesce(attivo, true) limit 1;
  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin
    insert into public.preventivi_stato (sopralluogo_id, stato) values (sop, 'IN_SOSPESO')
      on conflict (sopralluogo_id) do update set stato = excluded.stato;
    ris := ris || 'IN_SOSPESO accettato ; ';
  exception when others then ris := ris || 'IN_SOSPESO RIFIUTATO (errore): ' || sqlerrm || ' ; ';
  end;
  begin
    update public.preventivi_stato set stato = 'BOH' where sopralluogo_id = sop;
    ris := ris || 'stato inventato ACCETTATO (errore) ; ';
  exception when others then ris := ris || 'stato inventato rifiutato ; ';
  end;
  execute 'reset role';
  raise exception 'DRYRUN %', ris;
end $prova$;

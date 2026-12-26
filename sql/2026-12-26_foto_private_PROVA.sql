-- PROVA di 2026-12-26_foto_private.sql: applica tutto in una transazione, conta
-- i file visibili come operaio, ufficio e senza login, poi annulla tutto con un
-- errore voluto che riporta i risultati ("PROVA OK" o "PROVA FALLITA").
-- Non cambia nulla.
begin;
drop policy if exists "Foto autenticati select" on storage.objects;
create policy "Foto autenticati select" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'Foto' and utente_attivo()
    and (mio_ruolo() = any (array['admin', 'direzione', 'ufficio']) or name like 'sal/%')
  );
update storage.buckets set public = false where id = 'Foto';

do $$
declare
  op uuid; uf uuid; pub boolean;
  tot_sop int; tot_sal int; op_sop int; op_sal int; uf_sop int; uf_sal int; an int;
  esito text;
begin
  select id into op from utenti where ruolo = 'operaio' and coalesce(attivo, true) limit 1;
  select id into uf from utenti where ruolo = 'ufficio' and coalesce(attivo, true) limit 1;
  select public into pub from storage.buckets where id = 'Foto';
  select count(*) filter (where name like 'sopralluoghi/%'), count(*) filter (where name like 'sal/%')
    into tot_sop, tot_sal from storage.objects where bucket_id = 'Foto';

  -- come operaio
  perform set_config('request.jwt.claims', json_build_object('sub', op, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) filter (where name like 'sopralluoghi/%'), count(*) filter (where name like 'sal/%')
    into op_sop, op_sal from storage.objects where bucket_id = 'Foto';
  execute 'reset role';

  -- come ufficio
  perform set_config('request.jwt.claims', json_build_object('sub', uf, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) filter (where name like 'sopralluoghi/%'), count(*) filter (where name like 'sal/%')
    into uf_sop, uf_sal from storage.objects where bucket_id = 'Foto';
  execute 'reset role';

  -- senza login
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  execute 'set local role anon';
  select count(*) into an from storage.objects where bucket_id = 'Foto';
  execute 'reset role';

  esito := format('bucket pubblico: %s (atteso false); file sopralluoghi/sal: totale %s/%s, operaio %s/%s (atteso 0/%s), ufficio %s/%s (atteso tutti), senza login %s (atteso 0)',
                  pub, tot_sop, tot_sal, op_sop, op_sal, tot_sal, uf_sop, uf_sal, an);
  if pub = false and op_sop = 0 and op_sal = tot_sal and uf_sop = tot_sop and uf_sal = tot_sal and an = 0 then
    raise exception 'PROVA OK (annullata): %', esito;
  else
    raise exception 'PROVA FALLITA (annullata): %', esito;
  end if;
end $$;
rollback;

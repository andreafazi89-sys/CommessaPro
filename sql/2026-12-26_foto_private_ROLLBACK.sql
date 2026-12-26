-- Rollback di 2026-12-26_foto_private.sql: bucket Foto di nuovo pubblico e
-- lettura dei file per tutti gli utenti attivi, come prima del 26/12/2026.
-- Le pagine nuove funzionano anche cosi' (i link firmati restano validi).
update storage.buckets set public = true where id = 'Foto';

drop policy if exists "Foto autenticati select" on storage.objects;
create policy "Foto autenticati select" on storage.objects
  for select to authenticated
  using (bucket_id = 'Foto' and utente_attivo());

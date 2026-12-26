-- Rollback di 2026-12-25_controllo_generale.sql: torna esattamente alle policy
-- del 24/12/2026 e toglie le due funzioni. Le pagine continuano a funzionare:
-- se unisci_record non esiste usano di nuovo il salvataggio di prima.

drop policy if exists dati_select_authenticated on public.dati;
create policy dati_select_authenticated on public.dati
  for select to authenticated using (utente_attivo());

drop policy if exists "Foto autenticati delete" on storage.objects;
create policy "Foto autenticati delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'Foto' and utente_attivo());

drop policy if exists "Foto autenticati update" on storage.objects;
create policy "Foto autenticati update" on storage.objects
  for update to authenticated
  using (bucket_id = 'Foto' and utente_attivo())
  with check (bucket_id = 'Foto' and utente_attivo());

drop function if exists public.aggiungi_sal_operaio(text, jsonb);
drop function if exists public.unisci_record(text, jsonb);

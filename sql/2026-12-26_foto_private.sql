-- Foto private del 26/12/2026
-- Prima il bucket Foto era pubblico: chi aveva l'indirizzo di una foto (copiato,
-- inoltrato, rimasto in una cronologia) la apriva senza login.
-- 1. Bucket Foto non pubblico: l'indirizzo ".../object/public/Foto/..." non apre
--    piu' nulla. Le pagine chiedono al server un link firmato (12 ore) con il
--    login, o scaricano la foto con il login (PDF, Word, ZIP, schizzo).
--    I record NON cambiano: l'indirizzo salvato resta come identificativo.
-- 2. Lettura dei file: admin, direzione e ufficio leggono tutto il bucket; gli
--    operai solo le foto SAL (cartella sal/), che sono le uniche che usano.
--    Caricare resta come prima per tutti gli utenti attivi.
-- Il backup notturno (GitHub Action) usa la chiave segreta e non cambia.
-- Va applicato DOPO che le pagine nuove sono in produzione.
-- Rollback: 2026-12-26_foto_private_ROLLBACK.sql

-- 2 ─────────────────────────────────────────────────────────────────────────
drop policy if exists "Foto autenticati select" on storage.objects;
create policy "Foto autenticati select" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'Foto' and utente_attivo()
    and (mio_ruolo() = any (array['admin', 'direzione', 'ufficio']) or name like 'sal/%')
  );

-- 1 ─────────────────────────────────────────────────────────────────────────
update storage.buckets set public = false where id = 'Foto';

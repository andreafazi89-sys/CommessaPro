-- Accende il lettore della Posta inviata: ogni 10 minuti pg_cron chiama la Edge Function
-- lettore-posta-inviata, passando il codice del Vault (lettore_posta_token).
-- Eseguire SOLO dopo:
--   1. 2026-12-28_preventivi_da_mail.sql applicato;
--   2. Edge Function lettore-posta-inviata pubblicata (verify_jwt = false);
--   3. segreti IMAP_UTENTE e IMAP_PASSWORD messi da Andrea nei segreti delle Edge Function.
-- Per spegnere: select cron.unschedule('lettore-posta-inviata');
create extension if not exists pg_net;

select cron.schedule('lettore-posta-inviata', '*/10 * * * *', $cron$
  select net.http_post(
    url := 'https://iradzlocobsipjazracw.supabase.co/functions/v1/lettore-posta-inviata',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-lettore-token', (select decrypted_secret from vault.decrypted_secrets where name = 'lettore_posta_token')),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000)
$cron$);

-- Accende il lettore della Posta inviata: due controlli al giorno, alle 14:00 e alle 18:10
-- ora di Roma (scelta di Andrea del 28/12/2026). pg_cron lavora in UTC: ogni job parte a
-- entrambe le ore UTC possibili (ora solare e ora legale) e chiama la Edge Function solo
-- quando a Roma e' l'ora giusta, cosi' il cambio d'ora non sposta i controlli.
-- Ogni controllo recupera tutto cio' che e' stato inviato dall'ultimo controllo riuscito.
-- Eseguire SOLO dopo:
--   1. 2026-12-28_preventivi_da_mail.sql applicato;
--   2. Edge Function lettore-posta-inviata pubblicata (verify_jwt = false);
--   3. segreti IMAP_UTENTE e IMAP_PASSWORD messi da Andrea nei segreti delle Edge Function.
-- Per spegnere: select cron.unschedule('lettore-posta-14'); select cron.unschedule('lettore-posta-18');
create extension if not exists pg_net;

create or replace function public.lettore_posta_chiama(p_ora_roma text) returns void
  language plpgsql security definer set search_path to 'public' as $f$
begin
  if to_char(now() at time zone 'Europe/Rome', 'HH24') <> p_ora_roma then
    return;
  end if;
  perform net.http_post(
    url := 'https://iradzlocobsipjazracw.supabase.co/functions/v1/lettore-posta-inviata',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-lettore-token', (select decrypted_secret from vault.decrypted_secrets where name = 'lettore_posta_token')),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000);
end;
$f$;
revoke execute on function public.lettore_posta_chiama(text) from public, anon, authenticated;

-- 14:00 Roma = 13:00 UTC (ora solare) o 12:00 UTC (ora legale)
select cron.schedule('lettore-posta-14', '0 12,13 * * *', $c$ select public.lettore_posta_chiama('14') $c$);
-- 18:10 Roma = 17:10 UTC (ora solare) o 16:10 UTC (ora legale)
select cron.schedule('lettore-posta-18', '10 16,17 * * *', $c$ select public.lettore_posta_chiama('18') $c$);

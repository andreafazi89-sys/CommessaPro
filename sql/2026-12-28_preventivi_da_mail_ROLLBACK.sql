-- Annulla 2026-12-28_preventivi_da_mail.sql (e _ATTIVA.sql se applicato).
-- Gli stati gia' segnati dalle mail restano (nello storico hanno autore "Da mail").
-- Prima del drop copia il registro in una tabella di backup (non accessibile dall'app).
begin;
select cron.unschedule(jobid) from cron.job where jobname in ('lettore-posta-14', 'lettore-posta-18');
drop function if exists public.lettore_posta_chiama(text);
create table public.backup_preventivi_mail_rollback as select * from public.preventivi_mail;
alter table public.backup_preventivi_mail_rollback enable row level security;
revoke all on public.backup_preventivi_mail_rollback from anon, authenticated;
drop function public.segna_inviato_da_mail(text, timestamptz, text, text[], text, text[]);
drop function public.lettore_posta_avvio(text);
drop function public.lettore_posta_esito(boolean, text, int);
drop table public.preventivi_mail;
drop table public.lettore_posta;
delete from vault.secrets where name = 'lettore_posta_token';
commit;

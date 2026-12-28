-- Annulla 2026-12-28_preventivi_mail_abbina.sql. Gli stati gia' cambiati abbinando restano
-- (sono nello storico). Le mail ABBINATA o SCARTATA tornano DA_ABBINARE per non perderle.
begin;
drop function public.abbina_mail_preventivo(bigint, text);
drop function public.scarta_mail_preventivo(bigint);
update public.preventivi_mail set esito = 'DA_ABBINARE' where esito in ('ABBINATA', 'SCARTATA');
alter table public.preventivi_mail drop column sistemata_il;
alter table public.preventivi_mail drop column sistemata_da_nome;
alter table public.preventivi_mail drop constraint preventivi_mail_esito_valido;
alter table public.preventivi_mail add constraint preventivi_mail_esito_valido check (esito in
  ('SEGNATO', 'REINVIO', 'GIA_INVIATO', 'IGNORATA_STATO', 'DA_ABBINARE', 'INTERNA'));
commit;

-- Annulla 2026-12-27_preventivi_in_sospeso.sql. Le righe IN_SOSPESO tornano DA_FARE
-- (lo storico conserva che erano in sospeso).
begin;
update public.preventivi_stato set stato = 'DA_FARE' where stato = 'IN_SOSPESO';
alter table public.preventivi_stato drop constraint preventivi_stato_valido;
alter table public.preventivi_stato add constraint preventivi_stato_valido check (stato in
  ('DA_FARE', 'IN_LAVORAZIONE', 'INVIATO', 'ACCETTATO', 'RIFIUTATO', 'NON_SERVE'));
commit;

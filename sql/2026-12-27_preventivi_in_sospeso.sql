-- Aggiunge lo stato IN_SOSPESO (preventivi fermi o in standby) a preventivi_stato.
-- Non tocca le righe esistenti. Lo storico non ha vincoli sullo stato: nulla da cambiare.
-- Prima eseguire 2026-12-27_preventivi_in_sospeso_PROVA.sql (non cambia nulla).
begin;
alter table public.preventivi_stato drop constraint preventivi_stato_valido;
alter table public.preventivi_stato add constraint preventivi_stato_valido check (stato in
  ('DA_FARE', 'IN_LAVORAZIONE', 'INVIATO', 'ACCETTATO', 'RIFIUTATO', 'NON_SERVE', 'IN_SOSPESO'));
commit;

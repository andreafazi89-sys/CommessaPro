-- Annulla 2026-12-27_preventivi_stato.sql. Nessun altro dato viene toccato.
-- Prima del drop copia stato e storico in tabelle di backup (non accessibili dall'app).
begin;
create table public.backup_preventivi_stato_rollback as select * from public.preventivi_stato;
create table public.backup_preventivi_storico_rollback as select * from public.preventivi_stato_storico;
alter table public.backup_preventivi_stato_rollback enable row level security;
alter table public.backup_preventivi_storico_rollback enable row level security;
revoke all on public.backup_preventivi_stato_rollback, public.backup_preventivi_storico_rollback from anon, authenticated;

-- Backup notturno come prima
create or replace function backup.fai_istantanea()
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  adesso timestamptz := now();
begin
  insert into backup.istantanee (preso_il, tabella, righe, contenuto)
  select adesso, 'dati', count(*), coalesce(jsonb_agg(to_jsonb(t) order by t.chiave), '[]') from public.dati t
  union all
  select adesso, 'utenti', count(*), coalesce(jsonb_agg(to_jsonb(t) order by t.nome), '[]') from public.utenti t
  union all
  select adesso, 'sal_foto', count(*), coalesce(jsonb_agg(to_jsonb(t) order by t.data_caricamento), '[]') from public.sal_foto t
  union all
  select adesso, 'storage_foto', count(*),
         coalesce(jsonb_agg(jsonb_build_object('name', o.name, 'size', o.metadata->>'size', 'created_at', o.created_at) order by o.name), '[]')
  from storage.objects o where o.bucket_id = 'Foto';

  delete from backup.istantanee where preso_il < adesso - interval '30 days';
end $function$;

drop table public.preventivi_stato;
drop table public.preventivi_stato_storico;
drop function public.preventivi_stato_prima();
drop function public.preventivi_stato_dopo();
drop function public.vede_preventivi();
drop function public.modifica_preventivi();
commit;

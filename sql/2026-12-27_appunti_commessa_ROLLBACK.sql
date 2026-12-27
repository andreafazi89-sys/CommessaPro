-- Annulla 2026-12-27_appunti_commessa.sql. Nessun altro dato viene toccato.
-- Prima del drop copia gli appunti in una tabella di backup (non accessibile dall'app).
begin;
create table public.backup_appunti_commessa_rollback as select * from public.appunti_commessa;
alter table public.backup_appunti_commessa_rollback enable row level security;
revoke all on public.backup_appunti_commessa_rollback from anon, authenticated;

-- Backup notturno come prima (con le tabelle dei preventivi)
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
  select adesso, 'preventivi_stato', count(*), coalesce(jsonb_agg(to_jsonb(t) order by t.sopralluogo_id), '[]') from public.preventivi_stato t
  union all
  select adesso, 'preventivi_stato_storico', count(*), coalesce(jsonb_agg(to_jsonb(t) order by t.id), '[]') from public.preventivi_stato_storico t
  union all
  select adesso, 'storage_foto', count(*),
         coalesce(jsonb_agg(jsonb_build_object('name', o.name, 'size', o.metadata->>'size', 'created_at', o.created_at) order by o.name), '[]')
  from storage.objects o where o.bucket_id = 'Foto';

  delete from backup.istantanee where preso_il < adesso - interval '30 days';
end $function$;

drop table public.appunti_commessa;
drop function public.appunti_commessa_prima();
drop function public.vede_appunti();
drop function public.scrive_appunti();
commit;

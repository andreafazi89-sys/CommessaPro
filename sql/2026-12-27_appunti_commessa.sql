-- Appunti di commessa (diario della direzione, da fare con scadenza, da smistare).
-- Una riga per appunto, agganciata all'id interno del sopralluogo come preventivi_stato:
-- l'appunto preso al sopralluogo si ritrova nel cantiere (cantieri_v1.sopralluogoId).
-- Fuori da dati: cantieri_v1 lo leggono gli operai e gli array legacy si sovrascrivono.
-- Vede e scrive: solo admin (estendibile, vedi punto 2). Operai, direzione, ufficio,
-- disattivati e anon: nulla. Nessun delete: si marca eliminato.
-- Campi pensati per lo smistamento automatico (Siri o chat): testo_originale = frase
-- dettata, mai modificabile; fonte APP|CHAT|SIRI; calendario_evento_id per la copia
-- della scadenza su Google Calendar (evita doppioni).
-- Migrazione additiva: nessun dato esistente viene toccato. Aggiunge la tabella al
-- backup notturno interno (backup.fai_istantanea).
-- Prima eseguire 2026-12-27_appunti_commessa_PROVA.sql (non cambia nulla).
begin;

-- 1. Tabella degli appunti di commessa
create table public.appunti_commessa (
  id uuid primary key default gen_random_uuid(),
  sopralluogo_id text,
  tipo text not null default 'NOTA',
  testo text not null,
  testo_originale text,
  scadenza date,
  fatto_il timestamptz,
  fonte text not null default 'APP',
  calendario_evento_id text,
  autore uuid default auth.uid(),
  autore_nome text,
  creato_il timestamptz not null default now(),
  aggiornato_il timestamptz not null default now(),
  eliminato boolean not null default false,
  constraint appunti_tipo_valido check (tipo in ('NOTA', 'DA_FARE', 'DA_SMISTARE')),
  constraint appunti_fonte_valida check (fonte in ('APP', 'CHAT', 'SIRI')),
  constraint appunti_testo_pieno check (length(btrim(testo)) > 0),
  constraint appunti_commessa_presente check (tipo = 'DA_SMISTARE' or sopralluogo_id is not null)
);
create index appunti_commessa_sop on public.appunti_commessa (sopralluogo_id, creato_il);
create index appunti_commessa_scadenza on public.appunti_commessa (scadenza) where tipo = 'DA_FARE' and fatto_il is null and not eliminato;

-- 2. Chi vede e chi scrive: oggi solo l'admin (scelta di Andrea del 27/12/2026).
--    Per allargare basta cambiare il corpo di queste due funzioni, per esempio
--    select coalesce(public.mio_ruolo() = any (array['admin', 'direzione', 'ufficio']), false);
--    Policy e app non cambiano.
create or replace function public.vede_appunti() returns boolean
  language sql stable security definer set search_path to 'public' as $f$
  select coalesce(public.mio_ruolo() = 'admin', false);
$f$;
create or replace function public.scrive_appunti() returns boolean
  language sql stable security definer set search_path to 'public' as $f$
  select coalesce(public.mio_ruolo() = 'admin', false);
$f$;
revoke execute on function public.vede_appunti(), public.scrive_appunti() from public, anon;
grant execute on function public.vede_appunti(), public.scrive_appunti() to authenticated;

-- 3. Trigger prima del salvataggio:
--    - il sopralluogo, quando c'e', deve esistere in dati.sopralluoghi_v3;
--    - autore e date li mette il server; testo_originale (la frase dettata) non si cambia;
--    - smistare un DA_SMISTARE = cambiare sopralluogo_id e tipo, ammesso.
--    Senza login (SQL Editor, funzione del server) tiene i valori passati.
create or replace function public.appunti_commessa_prima() returns trigger
  language plpgsql security definer set search_path to 'public' as $f$
begin
  if new.sopralluogo_id is not null
     and (tg_op = 'INSERT' or new.sopralluogo_id is distinct from old.sopralluogo_id)
     and not exists (
       select 1 from public.dati d,
              jsonb_array_elements(case when jsonb_typeof(d.valore) = 'array' then d.valore else '[]'::jsonb end) s
        where d.chiave = 'sopralluoghi_v3' and s->>'id' = new.sopralluogo_id) then
    raise exception 'Sopralluogo % non trovato', new.sopralluogo_id using errcode = '23503';
  end if;
  if tg_op = 'INSERT' then
    if auth.uid() is not null then
      new.autore := auth.uid();
      new.autore_nome := (select nome from public.utenti where id = auth.uid());
    end if;
    new.creato_il := now();
  else
    new.id := old.id;
    new.autore := old.autore;
    new.autore_nome := old.autore_nome;
    new.creato_il := old.creato_il;
    new.testo_originale := old.testo_originale;
    new.fonte := old.fonte;
  end if;
  new.aggiornato_il := now();
  return new;
end;
$f$;
revoke execute on function public.appunti_commessa_prima() from public, anon, authenticated;
create trigger appunti_commessa_prima before insert or update on public.appunti_commessa
  for each row execute function public.appunti_commessa_prima();

-- 4. Permessi. Nessun delete per nessuno: si marca eliminato.
alter table public.appunti_commessa enable row level security;
revoke all on public.appunti_commessa from anon, authenticated;
grant select, insert, update on public.appunti_commessa to authenticated;
create policy appunti_select on public.appunti_commessa for select to authenticated
  using (public.vede_appunti());
create policy appunti_insert on public.appunti_commessa for insert to authenticated
  with check (public.scrive_appunti());
create policy appunti_update on public.appunti_commessa for update to authenticated
  using (public.scrive_appunti()) with check (public.scrive_appunti());

-- 5. Backup notturno interno: aggiunge la tabella all'istantanea delle 02:00 UTC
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
  select adesso, 'appunti_commessa', count(*), coalesce(jsonb_agg(to_jsonb(t) order by t.creato_il), '[]') from public.appunti_commessa t
  union all
  select adesso, 'storage_foto', count(*),
         coalesce(jsonb_agg(jsonb_build_object('name', o.name, 'size', o.metadata->>'size', 'created_at', o.created_at) order by o.name), '[]')
  from storage.objects o where o.bucket_id = 'Foto';

  delete from backup.istantanee where preso_il < adesso - interval '30 days';
end $function$;

commit;

-- Preventivo segnato Inviato dalla Posta inviata (parte database).
-- Un lettore (Edge Function lettore-posta-inviata, ogni 10 minuti) guarda la Posta inviata
-- della casella Aruba di Andrea: per ogni mail con un allegato PREV-P0000-... chiama
-- segna_inviato_da_mail(). Il lettore legge solo intestazioni e NOMI degli allegati, mai
-- il contenuto dei PDF. Qui si decide tutto il resto:
--   - commessa: numero dopo PREV-P nel nome del PDF, cercato tra i sopralluoghi non eliminati
--     (se due, si scartano gli archiviati). Nessuno o piu' di uno: DA_ABBINARE, nulla cambia;
--   - mail mandata solo a indirizzi dello stesso dominio del mittente (colleghi): INTERNA, nulla cambia;
--   - nessuno stato, Da fare, In lavorazione, In sospeso: diventa INVIATO con la data della mail;
--   - Inviato: REINVIO, la data passa all'ultimo invio (costante v_reinvio_sposta_data);
--   - Accettato, Rifiutato, Non serve: mai toccati (IGNORATA_STATO);
--   - stessa mail letta di nuovo: nulla (registro con message_id).
-- Ogni mail con PREV finisce nel registro preventivi_mail (anche le scartate). Il registro non
-- contiene corpo della mail ne' PDF. Lo vede solo chi ha modifica_preventivi() (oggi l'admin).
-- Nei cambi di stato l'autore e' "Da mail" (storico preventivi_stato_storico, come sempre).
-- Le funzioni le puo' chiamare solo il server (service_role): non l'app, non gli operai.
-- La modifica dello stato dall'app resta solo admin (modifica_preventivi() non cambia).
-- Migrazione additiva: nessun dato esistente viene toccato. Non attiva nulla: il lettore
-- parte solo con 2026-12-28_preventivi_da_mail_ATTIVA.sql.
-- Prima eseguire 2026-12-28_preventivi_da_mail_PROVA.sql (non cambia nulla).
begin;

-- 1. Registro delle mail lette
create table public.preventivi_mail (
  id bigint generated always as identity primary key,
  message_id text not null,
  data_mail timestamptz not null,
  mittente text,
  destinatari text[] not null default '{}',
  oggetto text,
  allegati text[] not null default '{}',
  codice text,                  -- numero letto dal nome del PDF (es. 0123), vuoto se assente
  sopralluogo_id text,          -- valorizzato solo se la commessa e' stata riconosciuta
  esito text not null,
  dettaglio text,
  creato_il timestamptz not null default now(),
  constraint preventivi_mail_esito_valido check (esito in
    ('SEGNATO', 'REINVIO', 'GIA_INVIATO', 'IGNORATA_STATO', 'DA_ABBINARE', 'INTERNA'))
);
create unique index preventivi_mail_unica on public.preventivi_mail (message_id, coalesce(codice, ''));
create index preventivi_mail_esito on public.preventivi_mail (esito, data_mail);

-- 2. Stato del lettore (una riga): serve a vedere se l'ultimo controllo e' andato bene
--    e a non far partire letture troppo ravvicinate (protegge la casella da blocchi).
create table public.lettore_posta (
  id int primary key default 1 check (id = 1),
  ultimo_avvio timestamptz,
  ultimo_ok timestamptz,
  ultimo_errore text,
  ultimo_errore_il timestamptz,
  mail_esaminate int
);
insert into public.lettore_posta (id) values (1);

-- 3. Codice che il job pg_cron manda alla Edge Function: generato qui, nel Vault,
--    nessuno deve copiarlo a mano.
select vault.create_secret(
  replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  'lettore_posta_token',
  'Codice tra pg_cron e la Edge Function lettore-posta-inviata');

-- 4. Funzioni per il lettore (solo service_role)
create or replace function public.lettore_posta_avvio(p_token text) returns boolean
  language plpgsql security definer set search_path to 'public' as $f$
declare
  v_ok boolean;
begin
  if p_token is null or not exists (
       select 1 from vault.decrypted_secrets
        where name = 'lettore_posta_token' and decrypted_secret = p_token) then
    return false;
  end if;
  -- al massimo un avvio ogni 4 minuti
  update public.lettore_posta set ultimo_avvio = now()
   where id = 1 and (ultimo_avvio is null or ultimo_avvio < now() - interval '4 minutes')
  returning true into v_ok;
  return coalesce(v_ok, false);
end;
$f$;

create or replace function public.lettore_posta_esito(p_ok boolean, p_errore text, p_esaminate int)
  returns void
  language plpgsql security definer set search_path to 'public' as $f$
begin
  if p_ok then
    update public.lettore_posta set ultimo_ok = now(), mail_esaminate = p_esaminate where id = 1;
  else
    update public.lettore_posta set ultimo_errore = left(p_errore, 500), ultimo_errore_il = now() where id = 1;
  end if;
end;
$f$;

create or replace function public.segna_inviato_da_mail(
  p_message_id text,
  p_data timestamptz,
  p_mittente text,
  p_destinatari text[],
  p_oggetto text,
  p_allegati text[]
) returns jsonb
  language plpgsql security definer set search_path to 'public' as $f$
declare
  v_reinvio_sposta_data constant boolean := true;  -- false = un reinvio tiene la data del primo invio
  v_data date := (p_data at time zone 'Europe/Rome')::date;
  v_dest text[] := coalesce(p_destinatari, '{}');
  v_dominio text := lower(split_part(coalesce(p_mittente, ''), '@', 2));
  v_codici text[];
  v_codice text;
  v_candidati text[];
  v_sop text;
  v_stato record;
  v_esito text;
  v_dettaglio text;
  v_risultati jsonb := '[]';
begin
  if p_message_id is null or p_data is null then
    raise exception 'message_id e data obbligatori';
  end if;

  -- numeri dopo PREV-P nei nomi degli allegati (PREV-P0123-WFP-..., prev_p0123, PREV P0123)
  select coalesce(array_agg(distinct m[1] order by m[1]), '{}') into v_codici
    from unnest(coalesce(p_allegati, '{}')) a,
         regexp_matches(a, 'PREV[-_ ]*P(\d{4})', 'gi') m;

  -- mail solo interna (tutti i destinatari nel dominio del mittente): nulla cambia
  if v_dominio <> '' and cardinality(v_dest) > 0 and not exists (
       select 1 from unnest(v_dest) d where lower(split_part(d, '@', 2)) <> v_dominio) then
    insert into public.preventivi_mail
      (message_id, data_mail, mittente, destinatari, oggetto, allegati, codice, esito, dettaglio)
    values (p_message_id, p_data, p_mittente, v_dest, p_oggetto, p_allegati,
            v_codici[1], 'INTERNA', 'Inviata solo a indirizzi @' || v_dominio)
    on conflict (message_id, coalesce(codice, '')) do nothing;
    return jsonb_build_array(jsonb_build_object('esito', 'INTERNA'));
  end if;

  if cardinality(v_codici) = 0 then
    v_codici := array[null::text];
  end if;

  foreach v_codice in array v_codici loop
    -- gia' letta
    if exists (select 1 from public.preventivi_mail
                where message_id = p_message_id and coalesce(codice, '') = coalesce(v_codice, '')) then
      v_risultati := v_risultati || jsonb_build_object('codice', v_codice, 'esito', 'GIA_LETTA');
      continue;
    end if;

    v_sop := null;
    v_esito := null;
    v_dettaglio := null;

    if v_codice is null then
      v_esito := 'DA_ABBINARE';
      v_dettaglio := 'Nessun numero di commessa nel nome del PDF';
    else
      select array_agg(s->>'id' order by s->>'id') into v_candidati
        from public.dati d,
             jsonb_array_elements(case when jsonb_typeof(d.valore) = 'array' then d.valore else '[]'::jsonb end) s
       where d.chiave = 'sopralluoghi_v3'
         and coalesce((s->>'eliminato')::boolean, false) = false
         and substring(coalesce(s->>'commessa', '') from '(?i)P\s*(\d{4})') = v_codice;
      if coalesce(cardinality(v_candidati), 0) > 1 then
        select array_agg(s->>'id' order by s->>'id') into v_candidati
          from public.dati d,
               jsonb_array_elements(case when jsonb_typeof(d.valore) = 'array' then d.valore else '[]'::jsonb end) s
         where d.chiave = 'sopralluoghi_v3'
           and coalesce((s->>'eliminato')::boolean, false) = false
           and coalesce((s->>'archiviato')::boolean, false) = false
           and substring(coalesce(s->>'commessa', '') from '(?i)P\s*(\d{4})') = v_codice;
      end if;
      if coalesce(cardinality(v_candidati), 0) = 0 then
        v_esito := 'DA_ABBINARE';
        v_dettaglio := 'Nessun sopralluogo con commessa P' || v_codice;
      elsif cardinality(v_candidati) > 1 then
        v_esito := 'DA_ABBINARE';
        v_dettaglio := 'Commessa P' || v_codice || ' su piu'' sopralluoghi';
      else
        v_sop := v_candidati[1];
      end if;
    end if;

    if v_sop is not null then
      select * into v_stato from public.preventivi_stato where sopralluogo_id = v_sop for update;
      if not found then
        insert into public.preventivi_stato (sopralluogo_id, stato, data_invio, aggiornato_da, aggiornato_da_nome)
        values (v_sop, 'INVIATO', v_data, null, 'Da mail');
        v_esito := 'SEGNATO';
      elsif v_stato.stato in ('DA_FARE', 'IN_LAVORAZIONE', 'IN_SOSPESO') then
        update public.preventivi_stato
           set stato = 'INVIATO', data_invio = v_data, data_esito = null,
               aggiornato_da = null, aggiornato_da_nome = 'Da mail'
         where sopralluogo_id = v_sop;
        v_esito := 'SEGNATO';
        v_dettaglio := 'Prima: ' || v_stato.stato;
      elsif v_stato.stato = 'INVIATO' then
        if v_reinvio_sposta_data and (v_stato.data_invio is null or v_data > v_stato.data_invio) then
          update public.preventivi_stato
             set data_invio = v_data, aggiornato_da = null, aggiornato_da_nome = 'Da mail'
           where sopralluogo_id = v_sop;
          v_esito := 'REINVIO';
          v_dettaglio := 'Data invio prima: ' || coalesce(to_char(v_stato.data_invio, 'DD/MM/YYYY'), 'nessuna');
        else
          v_esito := 'GIA_INVIATO';
        end if;
      else
        v_esito := 'IGNORATA_STATO';
        v_dettaglio := 'Stato ' || v_stato.stato || ' non toccato';
      end if;
    end if;

    insert into public.preventivi_mail
      (message_id, data_mail, mittente, destinatari, oggetto, allegati, codice, sopralluogo_id, esito, dettaglio)
    values (p_message_id, p_data, p_mittente, v_dest, p_oggetto, p_allegati, v_codice, v_sop, v_esito, v_dettaglio);
    v_risultati := v_risultati || jsonb_build_object('codice', v_codice, 'sopralluogo_id', v_sop, 'esito', v_esito);
  end loop;

  return v_risultati;
end;
$f$;

revoke execute on function public.lettore_posta_avvio(text),
  public.lettore_posta_esito(boolean, text, int),
  public.segna_inviato_da_mail(text, timestamptz, text, text[], text, text[])
  from public, anon, authenticated;
grant execute on function public.lettore_posta_avvio(text),
  public.lettore_posta_esito(boolean, text, int),
  public.segna_inviato_da_mail(text, timestamptz, text, text[], text, text[])
  to service_role;

-- 5. Permessi: registro e stato del lettore in sola lettura per chi modifica i preventivi.
alter table public.preventivi_mail enable row level security;
alter table public.lettore_posta enable row level security;
revoke all on public.preventivi_mail, public.lettore_posta from anon, authenticated;
grant select on public.preventivi_mail, public.lettore_posta to authenticated;
create policy preventivi_mail_select on public.preventivi_mail for select to authenticated
  using (public.modifica_preventivi());
create policy lettore_posta_select on public.lettore_posta for select to authenticated
  using (public.modifica_preventivi());

commit;

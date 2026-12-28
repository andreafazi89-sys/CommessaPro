-- Mail di preventivo "da abbinare": l'admin le sistema dalla pagina Sopralluogo.
-- Si aggiunge a 2026-12-28_preventivi_da_mail.sql (gia' applicato).
--   abbina_mail_preventivo(id, sopralluogo): sceglie la commessa di una mail DA_ABBINARE e
--     applica le stesse regole del lettore (nessuno stato, Da fare, In lavorazione, In sospeso
--     -> Inviato con la data della mail; Inviato -> data all'ultimo invio). Accettato, Rifiutato
--     e Non serve non si toccano: l'errore chiede di cambiarlo a mano dalla scheda.
--   scarta_mail_preventivo(id): "Non e' un preventivo", la mail non compare piu'.
-- Le chiama solo chi ha modifica_preventivi() (oggi l'admin). Autore del cambio di stato:
-- chi preme il pulsante (lo mette il trigger come sempre). Nessun delete.
-- Migrazione additiva: nessun dato esistente cambia.
-- Prima eseguire 2026-12-28_preventivi_mail_abbina_PROVA.sql (non cambia nulla).
begin;

-- 1. Due esiti nuovi e chi/quando ha sistemato la mail
alter table public.preventivi_mail drop constraint preventivi_mail_esito_valido;
alter table public.preventivi_mail add constraint preventivi_mail_esito_valido check (esito in
  ('SEGNATO', 'REINVIO', 'GIA_INVIATO', 'IGNORATA_STATO', 'DA_ABBINARE', 'INTERNA', 'ABBINATA', 'SCARTATA'));
alter table public.preventivi_mail add column sistemata_il timestamptz;
alter table public.preventivi_mail add column sistemata_da_nome text;

-- 2. Abbina una mail a un sopralluogo
create or replace function public.abbina_mail_preventivo(p_id bigint, p_sopralluogo_id text) returns text
  language plpgsql security definer set search_path to 'public' as $f$
declare
  v_mail record;
  v_stato record;
  v_data date;
  v_esito text;
begin
  if not public.modifica_preventivi() then
    raise exception 'Solo chi modifica i preventivi puo'' abbinare le mail' using errcode = '42501';
  end if;
  select * into v_mail from public.preventivi_mail where id = p_id for update;
  if not found or v_mail.esito <> 'DA_ABBINARE' then
    raise exception 'Mail gia'' sistemata o non trovata';
  end if;
  if p_sopralluogo_id is null or not exists (
       select 1 from public.dati d,
              jsonb_array_elements(case when jsonb_typeof(d.valore) = 'array' then d.valore else '[]'::jsonb end) s
        where d.chiave = 'sopralluoghi_v3' and s->>'id' = p_sopralluogo_id
          and coalesce((s->>'eliminato')::boolean, false) = false) then
    raise exception 'Sopralluogo non trovato' using errcode = '23503';
  end if;

  v_data := (v_mail.data_mail at time zone 'Europe/Rome')::date;
  select * into v_stato from public.preventivi_stato where sopralluogo_id = p_sopralluogo_id for update;
  if not found then
    insert into public.preventivi_stato (sopralluogo_id, stato, data_invio) values (p_sopralluogo_id, 'INVIATO', v_data);
    v_esito := 'SEGNATO';
  elsif v_stato.stato in ('DA_FARE', 'IN_LAVORAZIONE', 'IN_SOSPESO') then
    update public.preventivi_stato set stato = 'INVIATO', data_invio = v_data, data_esito = null
     where sopralluogo_id = p_sopralluogo_id;
    v_esito := 'SEGNATO';
  elsif v_stato.stato = 'INVIATO' then
    if v_stato.data_invio is null or v_data > v_stato.data_invio then
      update public.preventivi_stato set data_invio = v_data where sopralluogo_id = p_sopralluogo_id;
      v_esito := 'REINVIO';
    else
      v_esito := 'GIA_INVIATO';
    end if;
  else
    raise exception 'Questo preventivo risulta %: se serve, cambia lo stato a mano dalla scheda',
      case v_stato.stato when 'ACCETTATO' then 'Accettato' when 'RIFIUTATO' then 'Rifiutato' else 'Non serve' end;
  end if;

  update public.preventivi_mail
     set esito = 'ABBINATA', sopralluogo_id = p_sopralluogo_id,
         dettaglio = coalesce(dettaglio || ' | ', '') || 'Abbinata a mano: ' || v_esito,
         sistemata_il = now(),
         sistemata_da_nome = (select nome from public.utenti where id = auth.uid())
   where id = p_id;
  return v_esito;
end;
$f$;

-- 3. "Non e' un preventivo"
create or replace function public.scarta_mail_preventivo(p_id bigint) returns void
  language plpgsql security definer set search_path to 'public' as $f$
begin
  if not public.modifica_preventivi() then
    raise exception 'Solo chi modifica i preventivi puo'' scartare le mail' using errcode = '42501';
  end if;
  update public.preventivi_mail
     set esito = 'SCARTATA', sistemata_il = now(),
         sistemata_da_nome = (select nome from public.utenti where id = auth.uid())
   where id = p_id and esito = 'DA_ABBINARE';
  if not found then
    raise exception 'Mail gia'' sistemata o non trovata';
  end if;
end;
$f$;

revoke execute on function public.abbina_mail_preventivo(bigint, text), public.scarta_mail_preventivo(bigint)
  from public, anon;
grant execute on function public.abbina_mail_preventivo(bigint, text), public.scarta_mail_preventivo(bigint)
  to authenticated;

commit;

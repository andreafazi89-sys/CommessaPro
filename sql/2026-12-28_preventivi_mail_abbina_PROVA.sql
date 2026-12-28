-- PROVA A VUOTO: esegue 2026-12-28_preventivi_mail_abbina.sql, simula tre mail da abbinare
-- e gli utenti reali e poi ANNULLA TUTTO. Il risultato compare come errore "DRYRUN ...": e voluto.
-- Usa come prova sopralluoghi veri (solo i loro id, nulla viene salvato).
-- Atteso: l'admin abbina una mail a un Da fare -> SEGNATO, stato Inviato con la data della mail,
-- autore l'admin; la stessa mail di nuovo -> rifiutata; mail su un Accettato -> rifiutata con
-- messaggio, stato invariato; "Non e' un preventivo" -> SCARTATA; direzione, ufficio, operai
-- e anon non abbinano e non scartano nulla.
do $prova$
declare ris text := ''; r record; sop_df text; sop_acc text; m1 bigint; m2 bigint; m3 bigint;
        v text; st text; di date; aut text; esi text;
begin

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


  select p.sopralluogo_id into sop_df from public.preventivi_stato p where p.stato = 'DA_FARE' order by 1 limit 1;
  select p.sopralluogo_id into sop_acc from public.preventivi_stato p where p.stato = 'ACCETTATO' order by 1 limit 1;
  if sop_df is null or sop_acc is null then raise exception 'DRYRUN sopralluoghi di prova non trovati'; end if;
  insert into public.preventivi_mail (message_id, data_mail, mittente, destinatari, oggetto, allegati, esito, dettaglio)
    values ('<abb1@test>', '2026-12-20 10:00+01', 'a@azienda.it', array['c@ente.org'], 'x', array['Preventivo.pdf'], 'DA_ABBINARE', 'prova')
    returning id into m1;
  insert into public.preventivi_mail (message_id, data_mail, mittente, destinatari, oggetto, allegati, esito)
    values ('<abb2@test>', '2026-12-21 10:00+01', 'a@azienda.it', array['c@ente.org'], 'x', array['Preventivo.pdf'], 'DA_ABBINARE')
    returning id into m2;
  insert into public.preventivi_mail (message_id, data_mail, mittente, destinatari, oggetto, allegati, esito)
    values ('<abb3@test>', '2026-12-22 10:00+01', 'a@azienda.it', array['c@ente.org'], 'x', array['Preventivo.pdf'], 'DA_ABBINARE')
    returning id into m3;

  for r in select id, nome, ruolo, coalesce(attivo, true) attivo from public.utenti
            order by (ruolo = 'admin') desc, ruolo, nome loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.id, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    if r.ruolo = 'admin' and v is null then
      v := public.abbina_mail_preventivo(m1, sop_df);
      execute 'reset role';
      select stato, data_invio, aggiornato_da_nome into st, di, aut from public.preventivi_stato where sopralluogo_id = sop_df;
      select esito into esi from public.preventivi_mail where id = m1;
      ris := ris || 'admin abbina Da fare: ' || v || ' -> ' || st || ' ' || to_char(di, 'DD/MM/YYYY') || ' autore ' || coalesce(aut, '-') || ', mail ' || esi || ' ; ';
      execute 'set local role authenticated';
      begin perform public.abbina_mail_preventivo(m1, sop_df); ris := ris || 'di nuovo: AMMESSA ; ';
      exception when others then ris := ris || 'di nuovo: rifiutata ; '; end;
      begin perform public.abbina_mail_preventivo(m2, sop_acc); ris := ris || 'su Accettato: AMMESSA ; ';
      exception when others then ris := ris || 'su Accettato: rifiutata (' || sqlerrm || ') ; '; end;
      begin perform public.abbina_mail_preventivo(m2, 'inesistente'); ris := ris || 'sopralluogo inesistente: AMMESSA ; ';
      exception when others then ris := ris || 'sopralluogo inesistente: rifiutata ; '; end;
      perform public.scarta_mail_preventivo(m3);
      execute 'reset role';
      select esito into esi from public.preventivi_mail where id = m3;
      select stato into st from public.preventivi_stato where sopralluogo_id = sop_acc;
      ris := ris || 'scarta: ' || esi || ', Accettato resta ' || st || ' ; ';
      continue;
    end if;
    begin perform public.abbina_mail_preventivo(m2, sop_df); v := 'SI'; exception when others then v := 'no'; end;
    begin perform public.scarta_mail_preventivo(m2); esi := 'SI'; exception when others then esi := 'no'; end;
    execute 'reset role';
    ris := ris || r.ruolo || case when r.attivo then '' else ' (disattivato)' end || ': abbina ' || v || ', scarta ' || esi || ' ; ';
  end loop;
  perform set_config('request.jwt.claims', '', true);
  execute 'set local role anon';
  begin perform public.abbina_mail_preventivo(m2, sop_df); v := 'SI'; exception when others then v := 'no'; end;
  begin perform public.scarta_mail_preventivo(m2); esi := 'SI'; exception when others then esi := 'no'; end;
  execute 'reset role';
  ris := ris || 'anon: abbina ' || v || ', scarta ' || esi;
  raise exception 'DRYRUN %', ris;
end $prova$;

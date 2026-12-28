// Edge Function "lettore-posta-inviata": alle 14:00 e alle 18:10 ora di Roma (job pg_cron, vedi
// sql/2026-12-28_preventivi_da_mail_ATTIVA.sql) guarda la casella Aruba di Andrea via IMAP
// (Posta inviata e, con TUTTE_LE_CARTELLE, anche le cartelle delle commesse) e, per ogni mail con un allegato PREV-P0000-..., chiama
// segna_inviato_da_mail() sul database, che decide se segnare Inviato il preventivo.
// Legge solo intestazioni (mittente, destinatari, oggetto, data) e NOMI degli allegati:
// i PDF non vengono scaricati. Apre la cartella in sola lettura: non cambia nulla nella casella.
// Segreti (Edge Functions > Secrets, li mette Andrea, mai nel codice):
//   IMAP_UTENTE, IMAP_PASSWORD; facoltativi IMAP_HOST (default imaps.aruba.it),
//   IMAP_CARTELLA (se la Posta inviata non viene trovata da sola).
// SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY li fornisce Supabase.
// Impostazioni: supabase/config.toml (verify_jwt = false, il controllo e' il codice
// x-lettore-token verificato da lettore_posta_avvio()).

import { createClient } from '@supabase/supabase-js';
import { leggiCasella } from './posta.ts';

// true = legge anche le cartelle delle commesse (dove Andrea sposta le mail inviate);
// false = solo la Posta inviata. La prova (?prova=1) le legge sempre tutte.
const TUTTE_LE_CARTELLE = false;

// Da quando leggere: dall'ultimo controllo riuscito meno un giorno di margine (le mail gia'
// lette le riconosce il registro), cosi' un controllo saltato o una settimana di chiusura non
// perdono nulla. Primo avvio: ultimi 3 giorni. Mai oltre 45 giorni.
const GIORNI_PRIMO_AVVIO = 3;
const GIORNI_MARGINE = 1;
const GIORNI_MASSIMI = 45;
const GIORNO = 86400000;

function daQuando(ultimoOk: string | null): Date {
  const adesso = Date.now();
  const inizio = ultimoOk ? new Date(ultimoOk).getTime() - GIORNI_MARGINE * GIORNO : adesso - GIORNI_PRIMO_AVVIO * GIORNO;
  return new Date(Math.max(inizio, adesso - GIORNI_MASSIMI * GIORNO));
}

function impostazioni(dal: Date, soloInviata: boolean) {
  const utente = Deno.env.get('IMAP_UTENTE');
  const password = Deno.env.get('IMAP_PASSWORD');
  if (!utente || !password) throw new Error('Mancano i segreti IMAP_UTENTE o IMAP_PASSWORD');
  return {
    host: Deno.env.get('IMAP_HOST') || 'imaps.aruba.it',
    porta: 993,
    sicuro: true,
    utente,
    password,
    cartella: Deno.env.get('IMAP_CARTELLA') || null,
    dal,
    soloInviata,
  };
}

function risposta(stato: number, corpo: unknown) {
  return new Response(JSON.stringify(corpo), { status: stato, headers: { 'Content-Type': 'application/json' } });
}

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });
  const { data: puoPartire, error: errAvvio } = await sb.rpc('lettore_posta_avvio', {
    p_token: req.headers.get('x-lettore-token'),
  });
  if (errAvvio) return risposta(500, { errore: errAvvio.message });
  if (!puoPartire) return risposta(403, { errore: 'Codice non valido o lettura troppo ravvicinata' });

  // Prova in sola lettura: legge la casella e dice cosa troverebbe, senza toccare il database
  // (niente stati, niente registro, niente esito). ?giorni=N guarda indietro N giorni (max 45).
  const url = new URL(req.url);
  if (url.searchParams.get('prova') === '1') {
    try {
      const giorni = Math.min(Math.max(Number(url.searchParams.get('giorni')) || 3, 1), GIORNI_MASSIMI);
      const r = await leggiCasella(impostazioni(new Date(Date.now() - giorni * GIORNO), false));
      return risposta(200, {
        prova: true, giorni, ms: r.ms, cartelleTotali: r.cartelleTotali, cartelleLette: r.cartelle,
        mailEsaminate: r.esaminate, conMail: r.conMail,
        preventivi: r.preventivi.map((m) => ({
          data: m.p_data, cartella: m.cartella, oggetto: m.p_oggetto, allegati: m.p_allegati,
          // solo i domini dei destinatari (per capire se la mail e' interna), non gli indirizzi
          domini: [...new Set(m.p_destinatari.map((d) => d.split('@')[1] || ''))],
          dominioMittente: (m.p_mittente || '').split('@')[1] || '',
        })),
      });
    } catch (e) {
      return risposta(500, { prova: true, errore: e instanceof Error ? e.message : String(e) });
    }
  }

  try {
    const { data: stato, error: errStato } = await sb.from('lettore_posta').select('ultimo_ok').eq('id', 1).single();
    if (errStato) throw new Error('lettore_posta: ' + errStato.message);
    const { esaminate, preventivi } = await leggiCasella(impostazioni(daQuando(stato.ultimo_ok), !TUTTE_LE_CARTELLE));
    const esiti = [];
    for (const { cartella: _c, ...mail } of preventivi) {
      const { data, error } = await sb.rpc('segna_inviato_da_mail', mail);
      if (error) throw new Error('segna_inviato_da_mail: ' + error.message);
      esiti.push(data);
    }
    await sb.rpc('lettore_posta_esito', { p_ok: true, p_errore: null, p_esaminate: esaminate });
    return risposta(200, { esaminate, preventivi: preventivi.length, esiti });
  } catch (e) {
    const messaggio = e instanceof Error ? e.message : String(e);
    console.error('Lettore posta:', messaggio);
    await sb.rpc('lettore_posta_esito', { p_ok: false, p_errore: messaggio, p_esaminate: 0 });
    return risposta(500, { errore: messaggio });
  }
});

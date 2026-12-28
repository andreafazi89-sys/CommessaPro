// Edge Function "lettore-posta-inviata": ogni 10 minuti (job pg_cron, vedi
// sql/2026-12-28_preventivi_da_mail_ATTIVA.sql) guarda la Posta inviata della casella
// Aruba di Andrea via IMAP e, per ogni mail con un allegato PREV-P0000-..., chiama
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
import { leggiInviata } from './posta.ts';

const GIORNI_INDIETRO = 3; // le mail gia' lette vengono riconosciute dal registro

function impostazioni() {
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
    giorni: GIORNI_INDIETRO,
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

  try {
    const { esaminate, preventivi } = await leggiInviata(impostazioni());
    const esiti = [];
    for (const mail of preventivi) {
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

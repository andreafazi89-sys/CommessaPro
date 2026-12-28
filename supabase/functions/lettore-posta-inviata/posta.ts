// Lettura IMAP della casella (solo intestazioni e nomi degli allegati, ogni cartella aperta
// in sola lettura). Nessun accesso a Supabase qui: lo fa index.ts.
// Si leggono la Posta inviata e tutte le altre cartelle (anche quelle delle commesse, dove
// Andrea sposta le mail inviate), escluse bozze, cestino, spam e posta in uscita. Fuori dalla
// Posta inviata contano solo le mail spedite dalla casella stessa (FROM = IMAP_UTENTE).
// La ricerca e' per data di spedizione (SENTSINCE, intestazione Date), che resta uguale
// quando la mail viene spostata di cartella.

import { ImapFlow } from 'imapflow';
import { cartellaInviata, cartelleDaLeggere, haPreventivo, indirizzi, nomiAllegati } from './logica.ts';

export type Mail = {
  p_message_id: string;
  p_data: string;
  p_mittente: string | null;
  p_destinatari: string[];
  p_oggetto: string | null;
  p_allegati: string[];
};

export type Impostazioni = {
  host: string;
  porta: number;
  sicuro: boolean;
  utente: string;
  password: string;
  cartella?: string | null;
  dal: Date; // mail spedite da questo giorno in poi (SENTSINCE conta solo la data)
  soloInviata?: boolean; // true = come prima, solo la Posta inviata
  limiteMs?: number; // oltre questo tempo si ferma con errore (il controllo dopo riprende da capo)
};

export type Risultato = {
  esaminate: number;
  preventivi: (Mail & { cartella: string })[];
  cartelle: number; // cartelle lette
  cartelleTotali: number;
  conMail: { cartella: string; mail: number; preventivi: number }[];
  ms: number;
};

export async function leggiCasella(imp: Impostazioni): Promise<Risultato> {
  const inizio = Date.now();
  const limite = imp.limiteMs || 110000;
  const client = new ImapFlow({
    host: imp.host,
    port: imp.porta,
    secure: imp.sicuro,
    auth: { user: imp.utente, pass: imp.password },
    logger: false,
  });
  await client.connect();
  try {
    const elenco = await client.list();
    const inviata = cartellaInviata(elenco, imp.cartella);
    if (!inviata) {
      throw new Error('Posta inviata non trovata. Cartelle: ' + elenco.map((c) => c.path).join(', '));
    }
    const daLeggere = imp.soloInviata ? [inviata] : cartelleDaLeggere(elenco, inviata);
    const viste = new Map<string, Mail & { cartella: string }>();
    const conMail: Risultato['conMail'] = [];
    let esaminate = 0;
    let lette = 0;
    for (const cartella of daLeggere) {
      if (Date.now() - inizio > limite) {
        throw new Error(`Lettura troppo lunga: lette ${lette} cartelle su ${daLeggere.length}`);
      }
      const criteri: Record<string, unknown> = { sentSince: imp.dal };
      if (cartella !== inviata) criteri.from = imp.utente;
      const lock = await client.getMailboxLock(cartella, { readOnly: true });
      try {
        lette++;
        const uids = (await client.search(criteri, { uid: true })) || [];
        if (!uids.length) continue;
        const validita = String(client.mailbox && client.mailbox.uidValidity || '');
        let prev = 0;
        for await (const m of client.fetch(uids, { envelope: true, bodyStructure: true, internalDate: true }, { uid: true })) {
          esaminate++;
          const nomi = nomiAllegati(m.bodyStructure);
          if (!haPreventivo(nomi)) continue;
          prev++;
          const env = m.envelope || {};
          const id = env.messageId || `uid:${cartella}:${validita}:${m.uid}`;
          if (viste.has(id)) continue; // stessa mail in due cartelle: conta una volta
          const data = env.date || m.internalDate;
          viste.set(id, {
            p_message_id: id,
            p_data: new Date(data as Date).toISOString(),
            p_mittente: indirizzi(env.from)[0] || null,
            p_destinatari: indirizzi(env.to, env.cc, env.bcc),
            p_oggetto: env.subject || null,
            p_allegati: nomi,
            cartella,
          });
        }
        conMail.push({ cartella, mail: uids.length, preventivi: prev });
      } finally {
        lock.release();
      }
    }
    return { esaminate, preventivi: [...viste.values()], cartelle: lette, cartelleTotali: elenco.length, conMail, ms: Date.now() - inizio };
  } finally {
    await client.logout().catch(() => {});
  }
}

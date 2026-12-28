// Lettura IMAP della Posta inviata (solo intestazioni e nomi degli allegati, cartella
// aperta in sola lettura). Nessun accesso a Supabase qui: lo fa index.ts.

import { ImapFlow } from 'imapflow';
import { cartellaInviata, haPreventivo, indirizzi, nomiAllegati } from './logica.ts';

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
  dal: Date; // mail inviate da questo giorno in poi (IMAP SINCE conta solo la data)
};

export async function leggiInviata(imp: Impostazioni): Promise<{ esaminate: number; preventivi: Mail[] }> {
  const client = new ImapFlow({
    host: imp.host,
    port: imp.porta,
    secure: imp.sicuro,
    auth: { user: imp.utente, pass: imp.password },
    logger: false,
  });
  await client.connect();
  try {
    const cartelle = await client.list();
    const cartella = cartellaInviata(cartelle, imp.cartella);
    if (!cartella) {
      throw new Error('Posta inviata non trovata. Cartelle: ' + cartelle.map((c) => c.path).join(', '));
    }
    const lock = await client.getMailboxLock(cartella, { readOnly: true });
    try {
      const uids = (await client.search({ since: imp.dal }, { uid: true })) || [];
      const preventivi: Mail[] = [];
      let esaminate = 0;
      if (uids.length) {
        const validita = String(client.mailbox && client.mailbox.uidValidity || '');
        for await (const m of client.fetch(uids, { envelope: true, bodyStructure: true, internalDate: true }, { uid: true })) {
          esaminate++;
          const nomi = nomiAllegati(m.bodyStructure);
          if (!haPreventivo(nomi)) continue;
          const env = m.envelope || {};
          const data = env.date || m.internalDate;
          preventivi.push({
            p_message_id: env.messageId || `uid:${validita}:${m.uid}`,
            p_data: new Date(data as Date).toISOString(),
            p_mittente: indirizzi(env.from)[0] || null,
            p_destinatari: indirizzi(env.to, env.cc, env.bcc),
            p_oggetto: env.subject || null,
            p_allegati: nomi,
          });
        }
      }
      return { esaminate, preventivi };
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
}

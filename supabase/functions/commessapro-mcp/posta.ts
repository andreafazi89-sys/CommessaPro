// Strumenti posta del connettore (dal 29/12/2026, scelta di Andrea: "strada A, su richiesta").
// Lavorano solo quando Andrea lo chiede in chat a Claude, nessun automatismo.
// Cosa possono fare nella casella Aruba (IMAP, stessi segreti del lettore-posta-inviata):
// - leggere la Posta in arrivo senza segnare le mail come lette (cartella aperta in sola
//   lettura, testo scaricato con BODY.PEEK); gli allegati non si aprono mai;
// - salvare una bozza nella cartella Bozze (Andrea la ritrova in Outlook e la manda lui);
// - spostare mail dalla Posta in arrivo a "Da controllare" (pubblicita' e spam: le svuota Andrea).
// - raccogliere i contatti (solo intestazioni) per costruire l'elenco fornitori.
// Non esiste nessuna funzione per inviare, eliminare, segnare come lette o toccare altre cartelle.

import { ImapFlow } from 'imapflow';
import {
  cartellaBozze, cartellaDaControllare, componiBozza, idMail, leggiId, MAX_ANTEPRIMA, MAX_MAIL_ELENCO,
  MAX_TESTO, mostraIndirizzi, nomiAllegati, oggettoRisposta, parteTesto, pulisciTesto, htmlInTesto,
  cartellaEsclusa, Raccolta,
} from './posta-logica.ts';

export type Accesso = { host: string; porta: number; sicuro: boolean; utente: string; password: string };

export function accesso(env: (k: string) => string | undefined): Accesso | null {
  const utente = env('IMAP_UTENTE');
  const password = env('IMAP_PASSWORD');
  if (!utente || !password) return null;
  return {
    host: env('IMAP_HOST') || 'imaps.aruba.it',
    porta: Number(env('IMAP_PORTA') || 993),
    sicuro: (env('IMAP_SICURO') || 'true') !== 'false',
    utente, password,
  };
}

async function conCasella<T>(a: Accesso, lavoro: (c: ImapFlow) => Promise<T>): Promise<T> {
  const client = new ImapFlow({
    host: a.host, port: a.porta, secure: a.sicuro,
    auth: { user: a.utente, pass: a.password }, logger: false,
  });
  await client.connect();
  try {
    return await lavoro(client);
  } finally {
    await client.logout().catch(() => {});
  }
}

async function testoDi(c: ImapFlow, uid: number, struttura: unknown, max: number): Promise<{ testo: string; tagliato: boolean }> {
  // deno-lint-ignore no-explicit-any
  const p = parteTesto(struttura as any);
  if (!p) return { testo: '', tagliato: false };
  const { content } = await c.download(String(uid), p.part, { uid: true, maxBytes: p.html ? max * 6 : max * 2 });
  if (!content) return { testo: '', tagliato: false };
  const pezzi: Uint8Array[] = [];
  for await (const x of content) pezzi.push(typeof x === 'string' ? new TextEncoder().encode(x) : x);
  let t = new TextDecoder().decode(concatena(pezzi));
  if (p.html) t = htmlInTesto(t);
  return pulisciTesto(t, max);
}

function concatena(l: Uint8Array[]): Uint8Array {
  const tot = new Uint8Array(l.reduce((n, x) => n + x.length, 0));
  let i = 0;
  for (const x of l) { tot.set(x, i); i += x.length; }
  return tot;
}

export type FiltroRicevute = { giorni: number; cerca?: string; solo_non_lette?: boolean; anteprima?: boolean };

export async function elencoRicevute(a: Accesso, f: FiltroRicevute) {
  return await conCasella(a, async (c) => {
    const lock = await c.getMailboxLock('INBOX', { readOnly: true });
    try {
      const validita = String(c.mailbox && c.mailbox.uidValidity || '');
      const criteri: Record<string, unknown> = { since: new Date(Date.now() - f.giorni * 86400000) };
      if (f.solo_non_lette) criteri.seen = false;
      if (f.cerca) criteri.or = [{ from: f.cerca }, { subject: f.cerca }];
      const uids = ((await c.search(criteri, { uid: true })) || []).sort((x, y) => y - x);
      const scelti = uids.slice(0, MAX_MAIL_ELENCO);
      const mail = [];
      if (scelti.length) {
        const righe = [];
        for await (const m of c.fetch(scelti, { envelope: true, bodyStructure: true, flags: true, internalDate: true }, { uid: true })) righe.push(m);
        righe.sort((x, y) => y.uid - x.uid);
        for (const m of righe) {
          const env = m.envelope || {};
          const flag = m.flags ? [...m.flags] : [];
          mail.push({
            id: idMail(validita, m.uid),
            data: new Date((env.date || m.internalDate) as Date).toLocaleString('it-IT', { timeZone: 'Europe/Rome' }),
            da: mostraIndirizzi(env.from).join(', '),
            a: mostraIndirizzi(env.to).join(', '),
            oggetto: env.subject || '',
            letta: flag.includes('\\Seen'),
            gia_risposto: flag.includes('\\Answered'),
            allegati: nomiAllegati(m.bodyStructure),
            anteprima: f.anteprima === false ? undefined : (await testoDi(c, m.uid, m.bodyStructure, MAX_ANTEPRIMA)).testo,
          });
        }
      }
      return { trovate: uids.length, mostrate: mail.length, mail };
    } finally {
      lock.release();
    }
  });
}

export async function leggiMail(a: Accesso, id: string) {
  return await conCasella(a, async (c) => {
    const lock = await c.getMailboxLock('INBOX', { readOnly: true });
    try {
      const { uid, errore } = leggiId(id, String(c.mailbox && c.mailbox.uidValidity || ''));
      if (errore || !uid) return { errore };
      const m = await c.fetchOne(String(uid), { envelope: true, bodyStructure: true }, { uid: true });
      if (!m) return { errore: 'Mail non trovata nella Posta in arrivo (forse spostata o eliminata).' };
      const env = m.envelope || {};
      const { testo, tagliato } = await testoDi(c, uid, m.bodyStructure, MAX_TESTO);
      return {
        mail: {
          id,
          data: new Date(env.date as Date).toLocaleString('it-IT', { timeZone: 'Europe/Rome' }),
          da: mostraIndirizzi(env.from).join(', '),
          rispondi_a: mostraIndirizzi(env.replyTo?.length ? env.replyTo : env.from).join(', '),
          a: mostraIndirizzi(env.to).join(', '),
          cc: mostraIndirizzi(env.cc).join(', '),
          oggetto: env.subject || '',
          allegati: nomiAllegati(m.bodyStructure),
          testo,
          testo_tagliato: tagliato,
        },
      };
    } finally {
      lock.release();
    }
  });
}

export type NuovaBozza = { a: string[]; cc: string[]; oggetto?: string; testo: string; rispondi_a_id?: string };

export async function salvaBozza(a: Accesso, b: NuovaBozza) {
  return await conCasella(a, async (c) => {
    let inRispostaA: string | null = null;
    let riferimenti: string | null = null;
    let oggetto = b.oggetto || '';
    let destinatari = b.a;
    if (b.rispondi_a_id) {
      const lock = await c.getMailboxLock('INBOX', { readOnly: true });
      try {
        const { uid, errore } = leggiId(b.rispondi_a_id, String(c.mailbox && c.mailbox.uidValidity || ''));
        if (errore || !uid) return { errore };
        const m = await c.fetchOne(String(uid), { envelope: true, headers: ['references'] }, { uid: true });
        if (!m) return { errore: 'Mail a cui rispondere non trovata nella Posta in arrivo.' };
        const env = m.envelope || {};
        inRispostaA = env.messageId || null;
        const h = m.headers ? new TextDecoder().decode(m.headers) : '';
        riferimenti = (h.match(/^references:\s*([\s\S]*?)(?:\r?\n(?!\s)|$)/im)?.[1] || '').replace(/\s+/g, ' ').trim() || null;
        if (!oggetto) oggetto = oggettoRisposta(env.subject);
        if (!destinatari.length) destinatari = (env.replyTo?.length ? env.replyTo : env.from || []).map((x) => x.address || '').filter(Boolean);
      } finally {
        lock.release();
      }
    }
    if (!destinatari.length) return { errore: 'Manca il destinatario.' };
    if (!oggetto) return { errore: 'Manca l\'oggetto.' };
    const bozze = cartellaBozze(await c.list());
    if (!bozze) return { errore: 'Cartella Bozze non trovata sul server: bozza non salvata.' };
    const messaggio = componiBozza({ da: a.utente, a: destinatari, cc: b.cc, oggetto, testo: b.testo, inRispostaA, riferimenti });
    await c.append(bozze, messaggio, ['\\Draft', '\\Seen']);
    return { cartella: bozze, a: destinatari, oggetto };
  });
}

export async function spostaDaControllare(a: Accesso, ids: string[]) {
  return await conCasella(a, async (c) => {
    const cartelle = await c.list();
    const dest = cartellaDaControllare(cartelle);
    if (!cartelle.some((x) => x.path === dest)) {
      await c.mailboxCreate(dest);
      await c.mailboxSubscribe(dest).catch(() => {}); // senza iscrizione Outlook non la mostra
    }
    const lock = await c.getMailboxLock('INBOX');
    try {
      const validita = String(c.mailbox && c.mailbox.uidValidity || '');
      const uids: number[] = [];
      for (const id of ids) {
        const { uid, errore } = leggiId(id, validita);
        if (errore || !uid) return { errore: errore + ' (nessuna mail spostata)' };
        uids.push(uid);
      }
      // solo quelle ancora nella Posta in arrivo (Andrea puo' averle gia' spostate da Outlook)
      const presenti = ((await c.search({ uid: uids.join(',') }, { uid: true })) || []) as number[];
      if (presenti.length) {
        const ris = await c.messageMove(presenti.join(','), dest, { uid: true });
        if (!ris) return { errore: 'Spostamento non riuscito (nessuna mail spostata).' };
      }
      return { cartella: dest, richieste: uids.length, spostate: presenti.length };
    } finally {
      lock.release();
    }
  });
}

// Contatti delle ultime settimane da tutte le cartelle (solo intestazioni: mittente,
// destinatari, oggetto, data). Ricevute: chi ha scritto; inviate (mittente = casella): a chi.
// Si ferma prima del limite di tempo della funzione e dice quante cartelle ha letto.
export async function raccogliContatti(a: Accesso, giorni: number, clienti: Set<string>, limiteMs = 100000) {
  const inizio = Date.now();
  return await conCasella(a, async (c) => {
    const elenco = await c.list();
    const inviata = elenco.find((x) => x.specialUse === '\\Sent')?.path;
    const daLeggere = elenco.filter((x) => !cartellaEsclusa(x)).map((x) => x.path)
      .sort((x, y) => (x === 'INBOX' ? -1 : y === 'INBOX' ? 1 : x === inviata ? -1 : y === inviata ? 1 : 0));
    const r = new Raccolta(a.utente, clienti);
    const dal = new Date(Date.now() - giorni * 86400000);
    const mio = a.utente.toLowerCase();
    let lette = 0;
    let mail = 0;
    for (const cartella of daLeggere) {
      if (Date.now() - inizio > limiteMs) break;
      const lock = await c.getMailboxLock(cartella, { readOnly: true });
      try {
        lette++;
        const uids = (await c.search({ sentSince: dal }, { uid: true })) || [];
        if (!uids.length) continue;
        for await (const m of c.fetch(uids, { envelope: true }, { uid: true })) {
          mail++;
          const env = m.envelope || {};
          const data = new Date((env.date || 0) as Date);
          const oggetto = env.subject || '';
          const daMe = (env.from || []).some((x) => String(x.address || '').toLowerCase() === mio);
          if (daMe) for (const x of [...(env.to || []), ...(env.cc || [])]) r.aggiungi(x, 'inviata', data, oggetto, cartella);
          else for (const x of env.from || []) r.aggiungi(x, 'ricevuta', data, oggetto, cartella);
        }
      } finally {
        lock.release();
      }
    }
    return { cartelle_lette: lette, cartelle_totali: daLeggere.length, mail_esaminate: mail, contatti_trovati: r.totale, contatti: r.elenco() };
  });
}

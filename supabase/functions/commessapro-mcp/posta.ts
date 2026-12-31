// Strumenti posta del connettore (dal 29/12/2026, scelta di Andrea: "strada A, su richiesta").
// Lavorano quando Andrea lo chiede in chat a Claude. Unica eccezione (Andrea, 31/12/2026):
// l'attivita' programmata delle richieste d'offerta ai fornitori crea bozze da sola, mai invii.
// Cosa possono fare nella casella Aruba (IMAP, stessi segreti del lettore-posta-inviata):
// - leggere la Posta in arrivo senza segnare le mail come lette (cartella aperta in sola
//   lettura, testo scaricato con BODY.PEEK); gli allegati non si aprono mai;
// - salvare una bozza nella cartella Bozze (Andrea la ritrova in Outlook e la manda lui),
//   dal 31/12/2026 anche con le foto del sopralluogo allegate;
// - spostare mail dalla Posta in arrivo a "Da controllare" (pubblicita' e spam: le svuota Andrea).
// - raccogliere i contatti (solo intestazioni) per costruire l'elenco fornitori.
// - dal 30/12/2026: elencare le cartelle, leggere e cercare mail anche nelle sottocartelle
//   (aperte in sola lettura) e il testo degli allegati PDF, Excel, Word (allegati.ts).
// Non esiste nessuna funzione per inviare, eliminare o segnare come lette; si scrive solo in
// Bozze e si sposta solo dalla Posta in arrivo a "Da controllare".

import { ImapFlow } from 'imapflow';
import {
  cartellaBozze, cartellaDaControllare, componiBozza, leggiId, MAX_ANTEPRIMA, MAX_MAIL_ELENCO,
  MAX_TESTO, mostraIndirizzi, nomiAllegati, oggettoRisposta, parteTesto, pulisciTesto, htmlInTesto,
  cartellaEsclusa, Raccolta, elencoAllegati, idMailIn, leggiIdIn, nomeCartella, risolviCartella, scegliAllegato,
  type FileAllegato,
} from './posta-logica.ts';
import { MAX_BYTE_BOZZA } from './logica.ts';
import {
  base64, estraiTesto, immaginiJpeg, MAX_BYTE_ALLEGATO, MAX_PAGINE_PDF, sceltaImmagini, tagliaTesto, tipoAllegato,
} from './allegati.ts';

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

export type FiltroRicevute = { giorni?: number; cerca?: string; solo_non_lette?: boolean; anteprima?: boolean; cartella?: string };

// Posta in arrivo: come prima (giorni obbligatori, cerca in mittente e oggetto).
// Altre cartelle (dal 30/12/2026): giorni facoltativi (senza = tutta la cartella) e cerca su
// tutto il contenuto (intestazioni e testo, IMAP TEXT; dentro i PDF no). Sempre al massimo
// MAX_MAIL_ELENCO mail, dalla piu' recente.
export async function elencoRicevute(a: Accesso, f: FiltroRicevute) {
  return await conCasella(a, async (c) => {
    let cartella = 'INBOX';
    if (f.cartella) {
      const r = risolviCartella(await c.list(), f.cartella);
      if (r.errore) return { errore: r.errore, trovate: 0, mostrate: 0, mail: [] };
      cartella = r.path!;
    }
    const inbox = cartella === 'INBOX';
    const lock = await c.getMailboxLock(cartella, { readOnly: true });
    try {
      const validita = String(c.mailbox && c.mailbox.uidValidity || '');
      const criteri: Record<string, unknown> = {};
      if (inbox || f.giorni) criteri.since = new Date(Date.now() - (f.giorni || 3) * 86400000);
      if (f.solo_non_lette) criteri.seen = false;
      if (f.cerca) {
        if (inbox) criteri.or = [{ from: f.cerca }, { subject: f.cerca }];
        else criteri.text = f.cerca;
      }
      if (!Object.keys(criteri).length) criteri.all = true;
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
            id: idMailIn(validita, m.uid, cartella),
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
      if (inbox) return { trovate: uids.length, mostrate: mail.length, mail };
      const totali = Number(c.mailbox && c.mailbox.exists || 0);
      const note: string[] = [];
      if (f.giorni && uids.length < totali) note.push(`Filtro di ${f.giorni} giorni: la cartella ha ${totali} mail in tutto. Richiama senza giorni per vederle tutte.`);
      if (uids.length > mail.length) note.push(`Mostrate le ${mail.length} piu' recenti su ${uids.length}: per le altre restringi con cerca.`);
      return { cartella, cartella_nome: nomeCartella(cartella, sepDi(c)), mail_in_cartella: totali, trovate: uids.length, mostrate: mail.length,
        ...(note.length ? { nota: note.join(' ') } : {}), mail };
    } finally {
      lock.release();
    }
  });
}

// Separatore delle cartelle del server ("." su Aruba)
// deno-lint-ignore no-explicit-any
function sepDi(c: ImapFlow): string { return ((c as any).namespace?.delimiter) || '.'; }

// Apre in sola lettura la cartella chiesta (INBOX se manca) e controlla che l'id sia di li'
async function apriPerId(c: ImapFlow, id: string, richiesta?: string) {
  let cartella = 'INBOX';
  if (richiesta) {
    const r = risolviCartella(await c.list(), richiesta);
    if (r.errore) return { errore: r.errore };
    cartella = r.path!;
  }
  const lock = await c.getMailboxLock(cartella, { readOnly: true });
  const { uid, errore } = leggiIdIn(id, String(c.mailbox && c.mailbox.uidValidity || ''), cartella);
  if (errore || !uid) { lock.release(); return { errore }; }
  return { lock, uid, cartella };
}
const nonTrovata = (cartella: string) => cartella === 'INBOX'
  ? 'Mail non trovata nella Posta in arrivo (forse spostata o eliminata).'
  : 'Mail non trovata nella cartella (forse spostata o eliminata).';

export async function leggiMail(a: Accesso, id: string, cartella?: string) {
  return await conCasella(a, async (c) => {
    const ap = await apriPerId(c, id, cartella);
    if (!ap.lock) return { errore: ap.errore };
    const { lock, uid } = ap;
    try {
      const m = await c.fetchOne(String(uid), { envelope: true, bodyStructure: true }, { uid: true });
      if (!m) return { errore: nonTrovata(ap.cartella) };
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
          ...(ap.cartella === 'INBOX' ? {} : { cartella: ap.cartella, cartella_nome: nomeCartella(ap.cartella, sepDi(c)) }),
          testo,
          testo_tagliato: tagliato,
        },
      };
    } finally {
      lock.release();
    }
  });
}

// allegati (dal 31/12/2026): foto e schizzi del sopralluogo, scelti dal connettore
// (fotoDaAllegare in logica.ts) e scaricati qui dal bucket Foto con il login di Andrea.
export type FileDaScaricare = { path: string; nome: string; mime: string; numero: number };
export type NuovaBozza = { a: string[]; cc: string[]; oggetto?: string; testo: string; rispondi_a_id?: string; allegati?: FileDaScaricare[] };
export type Scarica = (path: string) => Promise<Uint8Array | null>;

// Scarica i file uno alla volta; salta quelli che farebbero superare il tetto di peso.
export async function scaricaAllegati(l: FileDaScaricare[], scarica: Scarica, maxByte = MAX_BYTE_BOZZA) {
  const presi: FileAllegato[] = [];
  const allegati: { nome: string; foto: number; kb: number }[] = [];
  const esclusi: { foto: number; motivo: string }[] = [];
  let tot = 0;
  for (const f of l) {
    const dati = await scarica(f.path);
    if (!dati) { esclusi.push({ foto: f.numero, motivo: 'non scaricata dal server' }); continue; }
    if (tot + dati.length > maxByte) { esclusi.push({ foto: f.numero, motivo: `oltre il tetto di ${mb(maxByte)}` }); continue; }
    tot += dati.length;
    // numeri di seguito anche se qualche file e' rimasto fuori: foto_01, foto_02...
    const tipo = f.nome.startsWith('schizzo') ? 'schizzo' : 'foto';
    const n = presi.filter((x) => x.nome.startsWith(tipo)).length + 1;
    const nome = `${tipo}_${String(n).padStart(2, '0')}.` + (f.nome.split('.').pop() || 'jpg');
    presi.push({ nome, mime: f.mime, dati });
    allegati.push({ nome, foto: f.numero, kb: Math.round(dati.length / 1024) });
  }
  return { presi, allegati, esclusi, peso: mb(tot) };
}

export type EsitoBozza = {
  errore?: string; cartella?: string; a?: string[]; oggetto?: string;
  allegati?: { nome: string; foto: number; kb: number }[]; esclusi?: { foto: number; motivo: string }[]; peso?: string;
};

export async function salvaBozza(a: Accesso, b: NuovaBozza, scarica?: Scarica): Promise<EsitoBozza> {
  let file: Awaited<ReturnType<typeof scaricaAllegati>> | null = null;
  if (b.allegati && b.allegati.length) {
    if (!scarica) return { errore: 'Allegati non disponibili da qui: bozza non salvata.' };
    file = await scaricaAllegati(b.allegati, scarica);
    if (!file.presi.length) return { errore: 'Nessuna foto scaricata dal server: bozza non salvata.', esclusi: file.esclusi };
  }
  return await conCasella(a, async (c): Promise<EsitoBozza> => {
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
    const messaggio = componiBozza({ da: a.utente, a: destinatari, cc: b.cc, oggetto, testo: b.testo, inRispostaA, riferimenti, allegati: file?.presi });
    await c.append(bozze, messaggio, ['\\Draft', '\\Seen']);
    return { cartella: bozze, a: destinatari, oggetto,
      ...(file ? { allegati: file.allegati, esclusi: file.esclusi, peso: file.peso } : {}) };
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

// Cartelle leggibili della casella, con il numero di mail (dal 30/12/2026)
export async function elencoCartelle(a: Accesso, cerca?: string) {
  return await conCasella(a, async (c) => {
    const elenco = await c.list({ statusQuery: { messages: true } });
    const q = String(cerca || '').toLowerCase().trim();
    const cartelle = elenco.filter((x) => !cartellaEsclusa(x))
      .map((x) => ({ cartella: x.path, nome: nomeCartella(x.path, x.delimiter), mail: x.status?.messages ?? null }))
      .filter((x) => !q || x.nome.toLowerCase().includes(q))
      .sort((x, y) => (x.cartella === 'INBOX' ? -1 : y.cartella === 'INBOX' ? 1 : x.nome.localeCompare(y.nome, 'it')));
    return { totali: cartelle.length, cartelle };
  });
}

export type RichiestaAllegato = { id: string; cartella?: string; allegato: string; da_carattere?: number; immagine_da?: number };

// Testo di un allegato (dal 30/12/2026). Scaricato con BODY.PEEK dalla cartella aperta in
// sola lettura: la mail non diventa letta. Nessun file viene salvato.
export async function testoAllegato(a: Accesso, r: RichiestaAllegato) {
  return await conCasella(a, async (c) => {
    const ap = await apriPerId(c, r.id, r.cartella);
    if (!ap.lock) return { errore: ap.errore };
    const { lock, uid } = ap;
    try {
      const m = await c.fetchOne(String(uid), { bodyStructure: true }, { uid: true });
      if (!m) return { errore: nonTrovata(ap.cartella) };
      const { allegato, errore } = scegliAllegato(elencoAllegati(m.bodyStructure), r.allegato);
      if (!allegato) return { errore };
      const tipo = tipoAllegato(allegato.nome, allegato.tipo);
      const info = { allegato: allegato.nome, numero: allegato.numero };
      if (!tipo) return { errore: `"${allegato.nome}" non e' un PDF, un Excel o un Word: non si legge.` };
      if (tipo === 'xls') return { errore: `"${allegato.nome}" e' un Excel vecchio (.xls): non si legge da qui. Andrea lo apre da Outlook, oppure chiede al mittente un .xlsx o un PDF.` };
      // la dimensione nella struttura e' quella codificata (base64, circa un terzo in piu')
      if (allegato.byte * 0.75 > MAX_BYTE_ALLEGATO) return { errore: `"${allegato.nome}" pesa circa ${mb(allegato.byte * 0.75)}: oltre il limite di ${mb(MAX_BYTE_ALLEGATO)}, aprilo da Outlook.` };
      const { content } = await c.download(String(uid), allegato.part, { uid: true, maxBytes: MAX_BYTE_ALLEGATO + 1 });
      if (!content) return { errore: `"${allegato.nome}" non si riesce a scaricare.` };
      const pezzi: Uint8Array[] = [];
      let tot = 0;
      for await (const x of content) {
        const b = typeof x === 'string' ? new TextEncoder().encode(x) : x;
        tot += b.length;
        if (tot > MAX_BYTE_ALLEGATO) return { errore: `"${allegato.nome}" supera il limite di ${mb(MAX_BYTE_ALLEGATO)}: aprilo da Outlook.` };
        pezzi.push(b);
      }
      const dati = concatena(pezzi);
      let e;
      try {
        e = await estraiTesto(tipo, dati);
      } catch (err) {
        return { errore: `"${allegato.nome}" non si riesce a leggere (file rovinato, protetto da password o formato non riconosciuto): ` + (err instanceof Error ? err.message : String(err)) };
      }
      const base = { ...info, tipo, byte: dati.length, ...(e.fogli ? { fogli: e.fogli } : {}),
        ...(e.pagine ? { pagine: e.pagine, pagine_lette: e.pagine_lette } : {}) };
      const notaPagine = e.pagine && e.pagine > MAX_PAGINE_PDF ? `Lette solo le prime ${MAX_PAGINE_PDF} pagine su ${e.pagine}.` : undefined;
      if (e.scansione) {
        const imm = sceltaImmagini(immaginiJpeg(dati), r.immagine_da || 1);
        const nota = imm.scelte.length
          ? `PDF scansionato, senza testo: ti passo come immagini le pagine ${imm.scelte.map((x) => x.numero).join(', ')} (in ordine di file). Leggile tu e riporta ad Andrea solo quello che vedi, segnalando i punti poco leggibili.` +
            (imm.prossima ? ` Per le successive richiama con immagine_da = ${imm.prossima}.` : '')
          : 'PDF scansionato, senza testo, e le pagine non sono in un formato che posso passarti: Andrea deve aprirlo da Outlook.';
        return { ...base, scansione: true, nota, saltate: imm.saltate.length ? imm.saltate : undefined,
          immagini: imm.scelte.map((x) => ({ numero: x.numero, mime: 'image/jpeg', base64: base64(x.img.dati) })) };
      }
      const pezzo = tagliaTesto(e.testo, r.da_carattere || 0);
      return { ...base, ...pezzo, nota: notaPagine, testo_vuoto: !e.testo.trim() || undefined };
    } finally {
      lock.release();
    }
  });
}

const mb = (n: number) => (n / 1024 / 1024).toFixed(1).replace('.', ',') + ' MB';

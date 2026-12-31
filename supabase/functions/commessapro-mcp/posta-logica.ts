// Parti pure degli strumenti posta (nessuna rete): si provano in locale con
// node --experimental-strip-types. La rete (IMAP) e' in posta.ts.

export const MAX_MAIL_ELENCO = 30;
export const MAX_GIORNI = 14;
export const MAX_TESTO = 8000;
export const MAX_ANTEPRIMA = 300;
export const MAX_DESTINATARI = 10;
export const NOME_DA_CONTROLLARE = 'Da controllare';

type Cartella = { path: string; name?: string; specialUse?: string; delimiter?: string };

// Cartella Bozze del server: quella segnata \Drafts, poi per nome. Mai crearne una nuova:
// Outlook mostra solo la sua.
const NOMI_BOZZE = ['drafts', 'bozze', 'inbox.drafts', 'inbox.bozze', 'draft'];
export function cartellaBozze(cartelle: Cartella[]): string | null {
  const s = cartelle.find((c) => c.specialUse === '\\Drafts');
  if (s) return s.path;
  const n = cartelle.find((c) => NOMI_BOZZE.includes(c.path.toLowerCase()) || NOMI_BOZZE.includes((c.name || '').toLowerCase()));
  return n ? n.path : null;
}

// "Da controllare" sotto la Posta in arrivo, con il separatore del server (Aruba usa ".")
export function cartellaDaControllare(cartelle: Cartella[]): string {
  const inbox = cartelle.find((c) => c.path.toUpperCase() === 'INBOX');
  const sep = inbox?.delimiter || '.';
  return 'INBOX' + sep + NOME_DA_CONTROLLARE;
}

// Id di una mail della Posta in arrivo come lo vede Claude: "<uidValidity>-<uid>".
// Se la casella e' stata ricostruita (uidValidity cambiato) l'id non vale piu'.
export function idMail(validita: string | number | bigint, uid: number): string {
  return String(validita) + '-' + uid;
}
export function leggiId(id: string, validita: string | number | bigint): { uid?: number; errore?: string } {
  const m = String(id || '').trim().match(/^(\d+)-(\d+)$/);
  if (!m) return { errore: 'Id mail non valido: usa quello restituito da posta_ricevute.' };
  if (m[1] !== String(validita)) return { errore: 'La casella e\' cambiata da quando hai letto l\'elenco: rileggi posta_ricevute.' };
  return { uid: Number(m[2]) };
}

type Parte = {
  part?: string; type?: string; disposition?: string;
  parameters?: Record<string, string>; dispositionParameters?: Record<string, string>;
  childNodes?: Parte[];
};

// Parte di testo da leggere: prima text/plain, altrimenti text/html (poi ripulito).
// Gli allegati (disposition attachment) non si leggono mai.
export function parteTesto(radice: Parte | undefined | null): { part: string; html: boolean } | null {
  const testi: { part: string; html: boolean }[] = [];
  const visita = (p: Parte | undefined | null) => {
    if (!p) return;
    const tipo = (p.type || '').toLowerCase();
    if (p.disposition?.toLowerCase() !== 'attachment' && (tipo === 'text/plain' || tipo === 'text/html')) {
      testi.push({ part: p.part || '1', html: tipo === 'text/html' });
    }
    for (const f of p.childNodes || []) visita(f);
  };
  visita(radice);
  return testi.find((t) => !t.html) || testi[0] || null;
}

export function nomiAllegati(p: Parte | undefined | null): string[] {
  if (!p) return [];
  const nome = p.dispositionParameters?.filename || p.parameters?.name;
  return [...(nome ? [nome] : []), ...(p.childNodes || []).flatMap(nomiAllegati)];
}

const ENTITA: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', egrave: 'è', eacute: 'é', agrave: 'à', ograve: 'ò', ugrave: 'ù', igrave: 'ì', euro: '€' };
export function htmlInTesto(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#\d+|[a-z]+);/gi, (t, e) => e[0] === '#' ? String.fromCharCode(Number(e.slice(1))) : (ENTITA[e.toLowerCase()] ?? t));
}

export function pulisciTesto(t: string, max = MAX_TESTO): { testo: string; tagliato: boolean } {
  const pulito = String(t || '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return pulito.length > max ? { testo: pulito.slice(0, max), tagliato: true } : { testo: pulito, tagliato: false };
}

type Indirizzo = { name?: string; address?: string };
export function mostraIndirizzi(l?: Indirizzo[]): string[] {
  return (l || []).filter((a) => a.address).map((a) => a.name ? `${a.name} <${a.address}>` : String(a.address));
}

const RE_MAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,}$/i;
export function controllaIndirizzi(l: string[] | undefined, campo: string): { ok: string[]; errore?: string } {
  const ok = (l || []).map((x) => String(x).trim()).filter(Boolean);
  const male = ok.find((x) => !RE_MAIL.test(x));
  if (male) return { ok: [], errore: `Indirizzo non valido in ${campo}: ${male}` };
  return { ok };
}

function b64(s: string): string {
  const byte = new TextEncoder().encode(s);
  let bin = '';
  for (let i = 0; i < byte.length; i += 0x8000) bin += String.fromCharCode(...byte.subarray(i, i + 0x8000));
  return btoa(bin);
}
// Oggetto con lettere accentate: encoded-word UTF-8 (RFC 2047), a pezzi sotto i 75 caratteri
export function codificaOggetto(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  const pezzi: string[] = [];
  let corrente = '';
  for (const c of s) {
    if (new TextEncoder().encode(corrente + c).length > 42) { pezzi.push(corrente); corrente = ''; }
    corrente += c;
  }
  if (corrente) pezzi.push(corrente);
  return pezzi.map((p) => `=?UTF-8?B?${b64(p)}?=`).join('\r\n ');
}

export type Bozza = {
  da: string; a: string[]; cc: string[]; oggetto: string; testo: string;
  inRispostaA?: string | null; riferimenti?: string | null; data?: Date; idUnico?: string;
  allegati?: FileAllegato[];
};
export type FileAllegato = { nome: string; mime: string; dati: Uint8Array };

// Byte in base64 a righe di 76 caratteri (MIME). A blocchi di 57 x 1024 byte: ogni blocco
// diventa righe intere, senza passare un'espressione regolare su tutto il file.
export function base64Righe(d: Uint8Array): string {
  const righe: string[] = [];
  const BLOCCO = 57 * 1024;
  for (let i = 0; i < d.length; i += BLOCCO) {
    const pezzo = d.subarray(i, i + BLOCCO);
    let bin = '';
    for (let j = 0; j < pezzo.length; j += 0x8000) bin += String.fromCharCode(...pezzo.subarray(j, j + 0x8000));
    const t = btoa(bin);
    for (let k = 0; k < t.length; k += 76) righe.push(t.slice(k, k + 76));
  }
  return righe.join('\r\n') + '\r\n';
}

// Mail completa (RFC 5322) da salvare nella cartella Bozze. Testo semplice; con allegati
// (dal 31/12/2026, foto del sopralluogo) diventa multipart/mixed.
export function componiBozza(b: Bozza): string {
  const dominio = b.da.split('@')[1] || 'localhost';
  const id = b.idUnico || (Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
  const corpo = base64Righe(new TextEncoder().encode(b.testo.replace(/\r?\n/g, '\r\n')));
  const allegati = b.allegati || [];
  const righe = [
    `From: ${b.da}`,
    ...(b.a.length ? [`To: ${b.a.join(', ')}`] : []),
    ...(b.cc.length ? [`Cc: ${b.cc.join(', ')}`] : []),
    `Subject: ${codificaOggetto(b.oggetto)}`,
    `Date: ${(b.data || new Date()).toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <bozza.${id}@${dominio}>`,
    ...(b.inRispostaA ? [`In-Reply-To: ${b.inRispostaA}`] : []),
    ...(b.inRispostaA ? [`References: ${[b.riferimenti, b.inRispostaA].filter(Boolean).join(' ')}`] : []),
    'MIME-Version: 1.0',
  ];
  const testo = ['Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64'];
  if (!allegati.length) return [...righe, ...testo].join('\r\n') + '\r\n\r\n' + corpo;
  const confine = '=_cp_' + id.replace(/[^a-z0-9]/gi, '');
  const parti = [
    `--${confine}\r\n` + testo.join('\r\n') + '\r\n\r\n' + corpo,
    ...allegati.map((f) => {
      const nome = nomeFileSicuro(f.nome);
      return `--${confine}\r\n` +
        `Content-Type: ${f.mime}; name="${nome}"\r\n` +
        `Content-Disposition: attachment; filename="${nome}"\r\n` +
        'Content-Transfer-Encoding: base64\r\n\r\n' + base64Righe(f.dati);
    }),
  ];
  return [...righe, `Content-Type: multipart/mixed; boundary="${confine}"`].join('\r\n') + '\r\n\r\n' +
    parti.join('') + `--${confine}--\r\n`;
}

// Nome del file nell'intestazione: solo lettere, cifre, punto, trattino e trattino basso
export function nomeFileSicuro(n: string): string {
  return String(n || 'file').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60) || 'file';
}

export function oggettoRisposta(o: string | undefined | null): string {
  const s = String(o || '').trim();
  return /^(re|r|ris)\s*:/i.test(s) ? s : 'R: ' + s;
}

// ── Contatti e fornitori ──

export const MAX_GIORNI_CONTATTI = 180;
export const MAX_CONTATTI = 80;

// Cartelle da non leggere per i contatti: bozze, cestino, spam, posta in uscita e la nostra
// "Da controllare" (pubblicita'). Le cartelle delle commesse si leggono.
const USI_ESCLUSI = ['\\Drafts', '\\Trash', '\\Junk'];
const NOMI_ESCLUSI = ['drafts', 'bozze', 'trash', 'cestino', 'deleted items', 'deleted messages',
  'elementi eliminati', 'posta eliminata', 'junk', 'spam', 'posta indesiderata', 'junk e-mail',
  'outbox', 'posta in uscita', NOME_DA_CONTROLLARE.toLowerCase()];
type CartellaImap = Cartella & { flags?: Set<string> | string[] };
export function cartellaEsclusa(c: CartellaImap): boolean {
  const flags = c.flags ? [...c.flags] : [];
  if (flags.some((f) => /^\\noselect$|^\\nonexistent$/i.test(f))) return true;
  if (c.specialUse && USI_ESCLUSI.includes(c.specialUse)) return true;
  const nomi = [c.path, c.name || ''].map((x) => x.toLowerCase());
  return nomi.some((n) => NOMI_ESCLUSI.includes(n) || NOMI_ESCLUSI.some((e) => n.endsWith('.' + e) || n.endsWith('/' + e)));
}

export const dominio = (indirizzo: string) => (String(indirizzo).toLowerCase().split('@')[1] || '');

// Domini di caselle personali e di servizi: il dominio non dice chi e' la ditta
const DOMINI_GENERICI = new Set(['gmail.com', 'libero.it', 'hotmail.com', 'hotmail.it', 'outlook.com',
  'outlook.it', 'yahoo.com', 'yahoo.it', 'icloud.com', 'me.com', 'alice.it', 'tiscali.it', 'virgilio.it',
  'tim.it', 'live.com', 'live.it', 'fastwebnet.it', 'email.it', 'pec.it', 'legalmail.it', 'arubapec.it']);
export const dominioGenerico = (d: string) => DOMINI_GENERICI.has(d);

// Indirizzi automatici: non sono persone a cui scrivere
export function indirizzoAutomatico(indirizzo: string): boolean {
  return /^(no-?reply|do-?not-?reply|newsletter|news|notifiche?|notifications?|mailer-daemon|postmaster|info-noreply|marketing|promo)\b/i
    .test(String(indirizzo).split('@')[0] || '');
}

export type Contatto = {
  indirizzo: string; nome: string; dominio: string; ricevute: number; inviate: number;
  ultima: string; oggetti: string[]; cartelle: string[]; in_rubrica_clienti: boolean;
};

export class Raccolta {
  private m = new Map<string, Contatto & { t: number }>();
  constructor(private mio: string, private clienti: Set<string>) {}
  aggiungi(a: { address?: string; name?: string }, verso: 'ricevuta' | 'inviata', data: Date, oggetto: string, cartella: string) {
    const ind = String(a.address || '').trim().toLowerCase();
    if (!ind.includes('@') || dominio(ind) === dominio(this.mio) || indirizzoAutomatico(ind)) return;
    let c = this.m.get(ind);
    if (!c) {
      const d = dominio(ind);
      c = { indirizzo: ind, nome: '', dominio: d, ricevute: 0, inviate: 0, ultima: '', oggetti: [], cartelle: [],
        in_rubrica_clienti: this.clienti.has(ind) || (!dominioGenerico(d) && this.clienti.has('@' + d)), t: 0 };
      this.m.set(ind, c);
    }
    if (a.name && !c.nome) c.nome = a.name;
    if (verso === 'ricevuta') c.ricevute++; else c.inviate++;
    const t = data.getTime() || 0;
    if (t > c.t) { c.t = t; c.ultima = data.toISOString().slice(0, 10); }
    if (oggetto && c.oggetti.length < 3 && !c.oggetti.includes(oggetto)) c.oggetti.push(oggetto.slice(0, 120));
    if (cartella !== 'INBOX' && c.cartelle.length < 3 && !c.cartelle.includes(cartella)) c.cartelle.push(cartella);
  }
  // Prima chi ha scambiato piu' mail in entrambi i versi (le pubblicita' sono solo ricevute)
  elenco(max = MAX_CONTATTI): Contatto[] {
    return [...this.m.values()]
      .sort((x, y) => (Math.min(y.inviate, 1) - Math.min(x.inviate, 1)) || (y.ricevute + y.inviate) - (x.ricevute + x.inviate) || y.t - x.t)
      .slice(0, max)
      .map(({ t: _t, ...c }) => c);
  }
  get totale() { return this.m.size; }
}

// Indirizzi e domini dei clienti in Rubrica: per segnalare che un contatto e' un cliente
export function clientiDaRubrica(rubrica: { email?: string; eliminato?: boolean }[]): Set<string> {
  const s = new Set<string>();
  for (const r of rubrica || []) {
    if (!r || r.eliminato) continue;
    for (const e of String(r.email || '').toLowerCase().split(/[\s,;]+/).filter((x) => x.includes('@'))) {
      s.add(e);
      if (!dominioGenerico(dominio(e))) s.add('@' + dominio(e));
    }
  }
  return s;
}

export type Fornitore = {
  id: string; nome: string; categoria?: string; email?: string[]; tel?: string; referente?: string;
  note?: string; fonte?: string; eliminato?: boolean; timestamp?: number;
};
export type FornitoreIn = Partial<Fornitore> & { elimina?: boolean };

// Prepara un record di fornitori_v1: nuovo (id generato) o modifica di uno esistente (solo i
// campi passati cambiano). Eliminare = marcare eliminato, come tutto il resto di dati.
export function preparaFornitore(f: FornitoreIn, esistenti: Fornitore[], adesso = Date.now()): { rec?: Fornitore; errore?: string } {
  const vecchio = f.id ? esistenti.find((x) => x.id === f.id) : undefined;
  if (f.id && !vecchio) return { errore: `Fornitore ${f.id} non trovato: per uno nuovo ometti id.` };
  const email = f.email === undefined ? vecchio?.email : f.email.map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  const male = (email || []).find((x) => !RE_MAIL.test(x));
  if (male) return { errore: 'Indirizzo non valido: ' + male };
  const nome = String(f.nome ?? vecchio?.nome ?? '').trim();
  if (!nome) return { errore: 'Manca il nome del fornitore.' };
  if (!vecchio && esistenti.some((x) => !x.eliminato && x.nome.toLowerCase() === nome.toLowerCase())) {
    return { errore: `C'e' gia' un fornitore "${nome}": per cambiarlo passa il suo id.` };
  }
  const campo = (k: 'categoria' | 'tel' | 'referente' | 'note') => {
    const v = f[k] !== undefined ? String(f[k]).trim() : vecchio?.[k];
    return v ? String(v).slice(0, 500) : undefined;
  };
  return {
    rec: {
      id: vecchio?.id || 'forn_' + adesso.toString(36) + Math.random().toString(36).slice(2, 6),
      nome: nome.slice(0, 200),
      categoria: campo('categoria'), email: email || [], tel: campo('tel'), referente: campo('referente'),
      note: campo('note'), fonte: vecchio?.fonte || f.fonte || 'CHAT',
      eliminato: f.elimina ? true : (vecchio?.eliminato || false),
      timestamp: adesso,
    },
  };
}

// ── Cartelle e allegati (dal 30/12/2026) ──

// Nome leggibile: "INBOX.FAO.P0143" -> "Posta in arrivo > FAO > P0143"
export function nomeCartella(path: string, sep = '.'): string {
  const pezzi = String(path).split(sep || '.');
  if (pezzi[0].toUpperCase() === 'INBOX') pezzi[0] = 'Posta in arrivo';
  return pezzi.join(' > ');
}

// Impronta corta del nome cartella, dentro l'id delle mail fuori dalla Posta in arrivo:
// cosi' un id non si puo' usare per errore su un'altra cartella (FNV-1a, 6 cifre esadecimali).
export function impronta(cartella: string): string {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(cartella)) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0').slice(0, 6);
}

const eInbox = (c?: string | null) => !c || c.toUpperCase() === 'INBOX';

// Id di una mail in una cartella qualsiasi: nella Posta in arrivo resta "<uidValidity>-<uid>"
// come prima, nelle altre "<uidValidity>-<uid>-<impronta>".
export function idMailIn(validita: string | number | bigint, uid: number, cartella?: string | null): string {
  return eInbox(cartella) ? idMail(validita, uid) : idMail(validita, uid) + '-' + impronta(cartella!);
}
export function leggiIdIn(id: string, validita: string | number | bigint, cartella?: string | null): { uid?: number; errore?: string } {
  const m = String(id || '').trim().match(/^(\d+)-(\d+)(?:-([0-9a-f]{6}))?$/);
  if (!m) return { errore: 'Id mail non valido: usa quello restituito da posta_ricevute.' };
  if (eInbox(cartella)) {
    if (m[3]) return { errore: 'Questo id e\' di una mail in un\'altra cartella: indica la cartella in cui l\'hai trovata.' };
    return leggiId(id, validita);
  }
  if (m[3] !== impronta(cartella!)) return { errore: 'Id e cartella non corrispondono: usa la cartella indicata da posta_ricevute per questa mail.' };
  return leggiId(m[1] + '-' + m[2], validita);
}

// Trova la cartella chiesta da Claude tra quelle della casella: per percorso del server
// ("INBOX.FAO.P0143"), per nome leggibile ("Posta in arrivo > FAO > P0143", anche con "/")
// o per l'ultimo pezzo se e' unico ("P0143"). Le cartelle escluse non si aprono.
export function risolviCartella(elenco: (Cartella & { flags?: Set<string> | string[] })[], richiesta?: string | null): { path?: string; errore?: string } {
  const q = String(richiesta || '').trim();
  if (!q || /^(inbox|posta in arrivo)$/i.test(q)) return { path: 'INBOX' };
  const norm = (s: string) => s.toLowerCase().replace(/\s*(>|\/|\\)\s*/g, '>').replace(/\s+/g, ' ').trim();
  const nq = norm(q);
  const candidati = elenco.filter((c) => !cartellaEsclusaPerLettura(c));
  const esatta = candidati.find((c) => c.path.toLowerCase() === q.toLowerCase())
    || candidati.find((c) => norm(nomeCartella(c.path, c.delimiter)) === nq)
    || candidati.find((c) => norm(c.path.split(c.delimiter || '.').join('>')) === nq);
  if (esatta) return { path: esatta.path };
  const finale = candidati.filter((c) => norm(nomeCartella(c.path, c.delimiter)).endsWith('>' + nq));
  if (finale.length === 1) return { path: finale[0].path };
  if (finale.length > 1) return { errore: `Piu' cartelle si chiamano "${q}": ` + finale.slice(0, 8).map((c) => nomeCartella(c.path, c.delimiter)).join('; ') + '. Indica quella intera.' };
  const esclusa = (c: Cartella) => c.path.toLowerCase() === q.toLowerCase() || norm(nomeCartella(c.path, c.delimiter)) === nq
    || norm(nomeCartella(c.path, c.delimiter)).endsWith('>' + nq);
  if (elenco.some((c) => cartellaEsclusaPerLettura(c) && esclusa(c))) {
    return { errore: `La cartella "${q}" non si legge (cestino, spam, bozze, posta in uscita o Da controllare).` };
  }
  return { errore: `Cartella "${q}" non trovata: usa posta_cartelle per l'elenco.` };
}

// Per leggere: come per i contatti (fuori cestino, spam, bozze, uscita, Da controllare),
// ma la Posta inviata e' leggibile.
export function cartellaEsclusaPerLettura(c: Cartella & { flags?: Set<string> | string[] }): boolean {
  return cartellaEsclusa(c);
}

export type Allegato = { numero: number; nome: string; part: string; tipo: string; byte: number };

// Allegati con il loro numero (1, 2, ...) e la parte MIME da scaricare
export function elencoAllegati(p: (Parte & { size?: number }) | undefined | null): Allegato[] {
  const ris: Allegato[] = [];
  const visita = (x: (Parte & { size?: number }) | undefined | null) => {
    if (!x) return;
    const nome = x.dispositionParameters?.filename || x.parameters?.name;
    if (nome && !(x.childNodes || []).length) {
      ris.push({ numero: ris.length + 1, nome, part: x.part || '1', tipo: (x.type || '').toLowerCase(), byte: Number(x.size || 0) });
    }
    for (const f of x.childNodes || []) visita(f);
  };
  visita(p);
  return ris;
}

// Allegato chiesto: per numero ("2"), per nome intero o per un pezzo del nome se unico
export function scegliAllegato(lista: Allegato[], richiesta: string): { allegato?: Allegato; errore?: string } {
  const q = String(richiesta || '').trim();
  if (!lista.length) return { errore: 'La mail non ha allegati.' };
  const elenco = () => lista.map((a) => `${a.numero}) ${a.nome}`).join('; ');
  if (/^\d+$/.test(q)) {
    const a = lista.find((x) => x.numero === Number(q));
    return a ? { allegato: a } : { errore: `Allegato numero ${q} inesistente. Allegati: ${elenco()}.` };
  }
  const uguali = lista.filter((a) => a.nome.toLowerCase() === q.toLowerCase());
  if (uguali.length === 1) return { allegato: uguali[0] };
  const simili = uguali.length ? uguali : lista.filter((a) => a.nome.toLowerCase().includes(q.toLowerCase()));
  if (simili.length === 1) return { allegato: simili[0] };
  if (simili.length > 1) return { errore: `Piu' allegati corrispondono a "${q}": indica il numero. Allegati: ${elenco()}.` };
  return { errore: `Allegato "${q}" non trovato. Allegati: ${elenco()}.` };
}

// ── Firma delle bozze (dal 31/12/2026, scelta di Andrea) ──
// Il testo della firma sta nel database (dati.firma_bozze_v1), non nel codice: il repo e'
// pubblico. Si aggiunge in fondo a ogni bozza, a meno che il testo non la contenga gia'.
export const CHIAVE_FIRMA = 'firma_bozze_v1';

// Righe che riconoscono la firma: le prime due con lettere (salta le righe di asterischi)
function righeFirma(firma: string): string[] {
  return firma.split(/\r?\n/).map((r) => r.trim()).filter((r) => /[a-z]/i.test(r)).slice(0, 2);
}

export function conFirma(testo: string, firma?: string | null): { testo: string; aggiunta: boolean } {
  const f = String(firma || '').replace(/\r\n/g, '\n').trim();
  if (!f) return { testo, aggiunta: false };
  const chiave = righeFirma(f);
  if (chiave.length && chiave.every((r) => testo.includes(r))) return { testo, aggiunta: false };
  return { testo: testo.replace(/\s+$/, '') + '\n\n' + f + '\n', aggiunta: true };
}

// Record della chiave firma_bozze_v1: il primo non eliminato con un testo
export function firmaDaRecord(valore: unknown): string | null {
  if (!Array.isArray(valore)) return null;
  const r = valore.find((x) => x && !x.eliminato && typeof x.testo === 'string' && x.testo.trim());
  return r ? r.testo : null;
}

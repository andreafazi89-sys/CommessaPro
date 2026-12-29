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
};

// Mail completa (RFC 5322) da salvare nella cartella Bozze. Solo testo semplice.
export function componiBozza(b: Bozza): string {
  const dominio = b.da.split('@')[1] || 'localhost';
  const id = b.idUnico || (Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
  const corpo = b64(b.testo.replace(/\r?\n/g, '\r\n')).replace(/.{1,76}/g, '$&\r\n');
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
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
  ];
  return righe.join('\r\n') + '\r\n\r\n' + corpo;
}

export function oggettoRisposta(o: string | undefined | null): string {
  const s = String(o || '').trim();
  return /^(re|r|ris)\s*:/i.test(s) ? s : 'R: ' + s;
}

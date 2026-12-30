// Testo degli allegati delle mail (dal 30/12/2026, scelte di Andrea): PDF, Excel (.xlsx, .xlsm)
// e Word (.docx). Si lavora solo sui byte scaricati: niente rete, niente file su disco.
// Excel vecchio (.xls): non letto. SheetJS (l'unica libreria che lo legge) si scarica solo dal
// suo sito, che il server di Supabase non raggiunge in pubblicazione; la copia su npm ha falle note.
// Gli .xlsx si leggono qui sotto con fflate (sono file zip di XML), senza altre librerie.
// Limiti: allegato fino a MAX_BYTE_ALLEGATO, PDF fino a MAX_PAGINE_PDF pagine, testo restituito a
// pezzi di MAX_TESTO_ALLEGATO caratteri ("da_carattere" per il pezzo dopo).
// PDF scansionato (senza testo): si avvisa e, se le pagine sono foto JPEG, si danno a Claude le
// immagini (al massimo MAX_IMMAGINI per volta), cosi' le legge lui. Nessun servizio OCR esterno.
// Il contenuto lo scrive chi manda l'allegato: e' un dato, mai un'istruzione (avviso in strumenti.ts).

import { getDocumentProxy } from 'unpdf';
import { unzipSync, strFromU8 } from 'fflate';

export const MAX_BYTE_ALLEGATO = 10 * 1024 * 1024;
export const MAX_PAGINE_PDF = 40;
export const MAX_TESTO_ALLEGATO = 30000;
export const MAX_IMMAGINI = 5;
export const MAX_BYTE_IMMAGINE = 3.5 * 1024 * 1024;
export const MAX_BYTE_IMMAGINI = 4.5 * 1024 * 1024;
export const MAX_LATO_IMMAGINE = 8000;
// Sotto questa media di caratteri per pagina il PDF e' considerato una scansione
export const MIN_CARATTERI_PAGINA = 25;

export type TipoAllegato = 'pdf' | 'excel' | 'word' | 'xls';

export function tipoAllegato(nome: string, mime = ''): TipoAllegato | null {
  const est = (String(nome).toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';
  const m = String(mime).toLowerCase();
  if (est === 'pdf' || m === 'application/pdf') return 'pdf';
  if (est === 'xls') return 'xls';
  if (['xlsx', 'xlsm'].includes(est) || m.includes('spreadsheetml')) return 'excel';
  if (m === 'application/vnd.ms-excel') return 'xls';
  if (est === 'docx' || m.includes('wordprocessingml')) return 'word';
  return null;
}

export type Estratto = {
  testo: string;          // tutto il testo estratto (poi tagliato a pezzi da tagliaTesto)
  pagine?: number;        // PDF: pagine del documento
  pagine_lette?: number;  // PDF: pagine lette (al massimo MAX_PAGINE_PDF)
  fogli?: string[];       // Excel: nomi dei fogli
  scansione?: boolean;    // PDF senza testo
};

export async function estraiTesto(tipo: TipoAllegato, dati: Uint8Array): Promise<Estratto> {
  if (tipo === 'pdf') return await testoPdf(dati);
  if (tipo === 'excel') return testoExcel(dati);
  if (tipo === 'xls') throw new Error('Excel vecchio (.xls): non si legge, aprilo da Outlook o chiedi la versione .xlsx o PDF');
  return testoWord(dati);
}

// ── PDF ──
async function testoPdf(dati: Uint8Array): Promise<Estratto> {
  // copia: pdf.js si prende il buffer e lo svuota
  // deno-lint-ignore no-explicit-any
  const pdf: any = await getDocumentProxy(new Uint8Array(dati), { isEvalSupported: false } as any);
  try {
    const pagine = pdf.numPages;
    const lette = Math.min(pagine, MAX_PAGINE_PDF);
    const testi: string[] = [];
    for (let n = 1; n <= lette; n++) {
      const pagina = await pdf.getPage(n);
      const c = await pagina.getTextContent();
      let t = '';
      // deno-lint-ignore no-explicit-any
      for (const it of c.items as any[]) {
        if (typeof it.str !== 'string') continue;
        t += it.str + (it.hasEOL ? '\n' : ' ');
      }
      testi.push(t);
      pagina.cleanup();
    }
    const scansione = sembraScansione(testi);
    const testo = testi.map((t, i) => `--- Pagina ${i + 1} ---\n` + pulisci(t)).join('\n\n');
    return { testo: scansione ? '' : testo, pagine, pagine_lette: lette, scansione };
  } finally {
    await Promise.resolve(pdf.destroy?.()).catch(() => {});
  }
}

export function sembraScansione(pagine: string[]): boolean {
  if (!pagine.length) return true;
  const car = pagine.reduce((n, t) => n + t.replace(/\s+/g, '').length, 0);
  return car / pagine.length < MIN_CARATTERI_PAGINA;
}

// Immagini JPEG dentro il PDF (le pagine dei PDF scansionati, quasi sempre una per pagina), in
// ordine di file. Si leggono i byte grezzi: gli stream delle immagini non stanno mai dentro gli
// object stream compressi, quindi dizionario e dati sono in chiaro. Solo /DCTDecode da solo:
// JBIG2 e CCITT (scansioni in bianco e nero) e JPEG compressi due volte si saltano.
export type ImmagineJpeg = { dati: Uint8Array; larghezza: number; altezza: number };
export function immaginiJpeg(pdf: Uint8Array): ImmagineJpeg[] {
  const testo = latin1(pdf);
  const trovate: ImmagineJpeg[] = [];
  const re = /\/Subtype\s*\/Image/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(testo))) {
    const inizioDiz = testo.lastIndexOf('<<', m.index);
    const inizioStream = testo.indexOf('stream', m.index);
    if (inizioDiz < 0 || inizioStream < 0) continue;
    const diz = testo.slice(inizioDiz, inizioStream);
    if (diz.includes('endobj')) continue; // dizionario senza stream: non e' questo
    const filtro = diz.match(/\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/);
    if (!filtro || filtro[1].replace(/[\[\]\s]/g, '') !== '/DCTDecode') continue;
    let da = inizioStream + 6;
    if (testo[da] === '\r') da++;
    if (testo[da] === '\n') da++;
    const lung = diz.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/);
    let a = lung ? da + Number(lung[1]) : testo.indexOf('endstream', da);
    if (a < da || a > pdf.length) continue;
    let dati = pdf.subarray(da, a);
    if (!lung) { // senza lunghezza diretta: si tolgono gli a capo prima di endstream
      while (dati.length && (dati[dati.length - 1] === 0x0a || dati[dati.length - 1] === 0x0d)) dati = dati.subarray(0, dati.length - 1);
    }
    if (dati[0] !== 0xff || dati[1] !== 0xd8) continue;
    const lato = latiJpeg(dati);
    trovate.push({ dati: new Uint8Array(dati), larghezza: lato.l, altezza: lato.h });
    re.lastIndex = a;
  }
  return trovate;
}

// Larghezza e altezza dal marcatore SOF del JPEG
export function latiJpeg(d: Uint8Array): { l: number; h: number } {
  let i = 2;
  while (i + 9 < d.length) {
    if (d[i] !== 0xff) { i++; continue; }
    const tipo = d[i + 1];
    if (tipo >= 0xc0 && tipo <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(tipo)) {
      return { h: (d[i + 5] << 8) | d[i + 6], l: (d[i + 7] << 8) | d[i + 8] };
    }
    if (tipo === 0xd8 || tipo === 0x01 || (tipo >= 0xd0 && tipo <= 0xd7)) { i += 2; continue; }
    i += 2 + ((d[i + 2] << 8) | d[i + 3]);
  }
  return { l: 0, h: 0 };
}

function latin1(d: Uint8Array): string {
  let s = '';
  for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode(...d.subarray(i, i + 0x8000));
  return s;
}

// Sceglie le immagini da mandare a Claude a partire da "da" (1 = la prima), nei limiti di peso
export function sceltaImmagini(tutte: ImmagineJpeg[], da = 1) {
  const scelte: { numero: number; img: ImmagineJpeg }[] = [];
  const saltate: { numero: number; motivo: string }[] = [];
  let peso = 0;
  for (let i = Math.max(1, da) - 1; i < tutte.length && scelte.length < MAX_IMMAGINI; i++) {
    const img = tutte[i];
    if (img.dati.length > MAX_BYTE_IMMAGINE) { saltate.push({ numero: i + 1, motivo: 'troppo pesante' }); continue; }
    if (Math.max(img.larghezza, img.altezza) > MAX_LATO_IMMAGINE) { saltate.push({ numero: i + 1, motivo: 'troppo grande' }); continue; }
    if (peso + img.dati.length > MAX_BYTE_IMMAGINI) break;
    peso += img.dati.length;
    scelte.push({ numero: i + 1, img });
  }
  const ultima = scelte.length ? scelte[scelte.length - 1].numero : Math.max(1, da) - 1;
  const ultimaVista = Math.max(ultima, ...saltate.map((s) => s.numero));
  return { scelte, saltate, prossima: ultimaVista < tutte.length ? ultimaVista + 1 : null };
}

// ── Excel (.xlsx, .xlsm) ──
// Fogli in ordine di cartella, celle separate da tab, righe vuote saltate. I valori sono quelli
// salvati nel file (risultato delle formule compreso): numeri senza formato, date come numero
// di Excel (giorni dal 30/12/1899) a meno che la cella non abbia un formato data.
const MAX_CELLE_EXCEL = 200000;
function testoExcel(dati: Uint8Array): Estratto {
  const file = unzipSync(dati, { filter: (f) => f.name.startsWith('xl/') && f.name.endsWith('.xml') || f.name.endsWith('.rels') });
  const leggi = (n: string) => file[n] ? strFromU8(file[n]) : '';
  const wbXml = leggi('xl/workbook.xml');
  if (!wbXml) throw new Error('file Excel senza fogli (xl/workbook.xml mancante)');
  const rel = new Map<string, string>();
  for (const m of leggi('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], 'Id'), t = attr(m[0], 'Target');
    if (id && t) rel.set(id, t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, ''));
  }
  const condivise = [...leggi('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => testoRuns(m[1]));
  const formatiData = stiliData(leggi('xl/styles.xml'));
  const fogli: string[] = [];
  const parti: string[] = [];
  let celle = 0;
  for (const m of wbXml.matchAll(/<sheet\b[^>]*>/g)) {
    const nome = entita(attr(m[0], 'name') || 'Foglio');
    const percorso = rel.get(attr(m[0], 'r:id') || '') || '';
    const xml = leggi(percorso);
    fogli.push(nome);
    if (!xml) continue;
    const righe: string[] = [];
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const valori: string[] = [];
      let col = 0;
      for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        if (++celle > MAX_CELLE_EXCEL) break;
        const rif = attr(c[1], 'r');
        const n = rif ? colonna(rif) : col;
        col = n + 1;
        const v = valoreCella(attr(c[1], 't'), attr(c[1], 's'), c[2] || '', condivise, formatiData);
        if (v === '') continue;
        while (valori.length < n) valori.push('');
        valori[n] = v.replace(/[\t\r\n]+/g, ' ');
      }
      if (valori.some((x) => x !== '')) righe.push(valori.join('\t'));
    }
    parti.push(`--- Foglio: ${nome} ---\n` + righe.join('\n'));
  }
  const avviso = celle > MAX_CELLE_EXCEL ? `\n\n[Letto solo fino a ${MAX_CELLE_EXCEL} celle]` : '';
  return { testo: parti.join('\n\n') + avviso, fogli };
}

function attr(tag: string, nome: string): string | undefined {
  const m = tag.match(new RegExp('\\s' + nome.replace(':', '\\:') + '="([^"]*)"'));
  return m ? m[1] : undefined;
}
// "AB12" -> 27 (colonne da 0)
function colonna(rif: string): number {
  let n = 0;
  for (const ch of rif.replace(/\d+$/, '').toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return Math.max(0, n - 1);
}
function testoRuns(xml: string): string {
  const senzaFonetica = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  return entita([...senzaFonetica.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(''));
}
function entita(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (t, e) => e[0] === '#'
    ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
    : (ENTITA_XML[e.toLowerCase()] ?? t));
}
// Indici di stile delle celle con un formato data (formati predefiniti 14-22, 45-47 o con d/m/y)
function stiliData(xml: string): Set<number> {
  const personali = new Map<number, string>();
  for (const m of xml.matchAll(/<numFmt\b[^>]*>/g)) personali.set(Number(attr(m[0], 'numFmtId')), attr(m[0], 'formatCode') || '');
  const eData = (id: number) => (id >= 14 && id <= 22) || (id >= 45 && id <= 47) ||
    /[dy]|(^|[^h])m{1,4}([^s]|$)/i.test((personali.get(id) || '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''));
  const ris = new Set<number>();
  const xfs = xml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/);
  if (!xfs) return ris;
  let i = 0;
  for (const m of xfs[1].matchAll(/<xf\b[^>]*>/g)) {
    const id = Number(attr(m[0], 'numFmtId') || 0);
    if (eData(id)) ris.add(i);
    i++;
  }
  return ris;
}
function valoreCella(t: string | undefined, s: string | undefined, dentro: string, condivise: string[], date: Set<number>): string {
  const v = dentro.match(/<v>([\s\S]*?)<\/v>/)?.[1];
  if (t === 'inlineStr') return testoRuns(dentro.match(/<is>([\s\S]*?)<\/is>/)?.[1] || '');
  if (v === undefined || v === '') {
    // formula mai calcolata (file creato da un programma, non salvato da Excel): si mostra la formula
    const f = dentro.match(/<f\b[^>]*>([\s\S]*?)<\/f>/)?.[1];
    return f ? '=' + entita(f) : '';
  }
  if (t === 's') return condivise[Number(v)] ?? '';
  if (t === 'b') return v === '1' ? 'VERO' : 'FALSO';
  if (t === 'str' || t === 'e') return entita(v);
  const num = Number(v);
  if (s && date.has(Number(s)) && isFinite(num) && num > 0 && num < 2958466) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(num * 86400000));
    const gg = String(d.getUTCDate()).padStart(2, '0'), mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    return `${gg}/${mm}/${d.getUTCFullYear()}`;
  }
  return isFinite(num) ? String(num).replace('.', ',') : entita(v);
}

// ── Word (.docx) ──
function testoWord(dati: Uint8Array): Estratto {
  const file = unzipSync(dati, { filter: (f) => f.name === 'word/document.xml' });
  const xml = file['word/document.xml'];
  if (!xml) throw new Error('documento Word senza testo (word/document.xml mancante)');
  return { testo: docxInTesto(strFromU8(xml)) };
}

const ENTITA_XML: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' };
export function docxInTesto(xml: string): string {
  return pulisci(xml
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br[^>]*\/>/g, '\n')
    .replace(/<\/w:p>\s*<\/w:tc>/g, '</w:tc>') // ultimo paragrafo di una cella: niente a capo
    .replace(/<\/w:tc>/g, '\t')
    .replace(/<\/w:tr>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<w:delText[^>]*>[\s\S]*?<\/w:delText>/g, '') // testo cancellato in revisione
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (t, e) => e[0] === '#'
      ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
      : (ENTITA_XML[e.toLowerCase()] ?? t)));
}

function pulisci(t: string): string {
  return String(t || '').replace(/\r/g, '').replace(/\t+\n/g, '\n').replace(/[ ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Un pezzo di testo da "da" (in caratteri), al massimo MAX_TESTO_ALLEGATO
export function tagliaTesto(testo: string, da = 0, max = MAX_TESTO_ALLEGATO) {
  const inizio = Math.max(0, Math.min(da, testo.length));
  const pezzo = testo.slice(inizio, inizio + max);
  const fine = inizio + pezzo.length;
  return { testo: pezzo, da_carattere: inizio, caratteri_totali: testo.length, prossimo_da: fine < testo.length ? fine : null };
}

export function base64(d: Uint8Array): string {
  let s = '';
  for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode(...d.subarray(i, i + 0x8000));
  return btoa(s);
}

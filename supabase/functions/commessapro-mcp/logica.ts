// Logica pura dell'MCP di CommessaPro: niente rete, niente librerie.
// Serve a trovare la commessa da una frase dettata e a preparare la riga
// di appunti_commessa. Si prova anche in Node (tipi tolti al volo).

export type Sopralluogo = {
  id: string; commessa?: string; titolo?: string; cliente?: string;
  indirizzo?: string; data?: string; cantiereId?: string;
  archiviato?: boolean; eliminato?: boolean;
  note?: string; piano?: string; mq?: string; accesso?: string;
  ambienti?: unknown[]; foto?: { url?: string; sketch?: boolean }[]; sviluppo?: unknown;
};
export type Cantiere = {
  id: string; sopralluogoId?: string; stato?: string; dataFine?: string;
  fisso?: boolean; eliminato?: boolean;
};
export type Risultato = {
  sopralluogo_id: string; commessa: string; nome: string; cliente: string;
  indirizzo: string; data_sopralluogo: string; cantiere: string; archiviata: boolean;
};

export const MAX_RISULTATI = 8;

// minuscole, senza accenti e punteggiatura: "Città-Giardino" -> "citta giardino"
export function normalizza(s: unknown): string {
  return String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

// Parole che a voce si dicono ma non aiutano a trovare la commessa
const PAROLE_VUOTE = new Set(['il','lo','la','i','gli','le','un','una','di','del','della','dei','delle',
  'da','dal','dalla','in','nel','nella','a','al','alla','per','su','sul','sulla','e','ed','con',
  'commessa','cantiere','lavoro','lavori','sopralluogo','via','viale','piazza','p']);

function parole(testo: string): string[] {
  return normalizza(testo).split(' ').filter(p => p && !PAROLE_VUOTE.has(p));
}

// Numero commessa detto a voce: "88", "P0088", "p 88", "0088/26" -> "88"
function numeroCommessa(s: string): string {
  const m = normalizza(s).match(/^p?\s*0*(\d{1,4})(?:\s+\d{2})?$/);
  return m ? m[1] : '';
}

export function nomeCommessa(s: Sopralluogo): string {
  return [s.commessa, s.titolo || s.cliente].filter(Boolean).join(' · ');
}

function statoCantiere(c?: Cantiere): string {
  if (!c) return 'nessun cantiere';
  if (c.stato === 'Completato') return 'cantiere completato' + (c.dataFine ? ' il ' + dataIt(c.dataFine) : '');
  return 'cantiere ' + (c.stato || 'in corso').toLowerCase();
}

export function dataIt(iso?: string): string {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

// Cerca tra i sopralluoghi (ogni commessa nasce da un sopralluogo).
// Ogni parola cercata deve comparire in codice, nome, cliente o indirizzo.
// Prima le commesse con il codice uguale, poi quelle non archiviate, poi le piu' recenti.
export function cercaCommesse(sops: Sopralluogo[], cants: Cantiere[], testo: string, max = MAX_RISULTATI): Risultato[] {
  const vivi = (sops || []).filter(s => s && s.id && !s.eliminato);
  const cantPerSop = new Map<string, Cantiere>();
  for (const c of cants || []) {
    if (!c || c.eliminato || c.fisso || !c.sopralluogoId) continue;
    const prima = cantPerSop.get(c.sopralluogoId);
    if (!prima || prima.stato === 'Completato') cantPerSop.set(c.sopralluogoId, c);
  }
  const cercate = parole(testo);
  const numCercato = numeroCommessa(testo);
  const trovati: { s: Sopralluogo; punti: number }[] = [];
  for (const s of vivi) {
    const numSop = numeroCommessa(String(s.commessa || '').split(/[\s/]/)[0] || '');
    const codiceUguale = !!numCercato && numSop === numCercato;
    const pagliaio = ' ' + normalizza([s.commessa, s.titolo, s.cliente, s.indirizzo].join(' ')) + ' ';
    const tutte = cercate.length > 0 && cercate.every(p => pagliaio.includes(p));
    if (!codiceUguale && !tutte && cercate.length) continue;
    let punti = 0;
    if (codiceUguale) punti += 100;
    if (!s.archiviato) punti += 10;
    if (cantPerSop.get(s.id) && cantPerSop.get(s.id)!.stato !== 'Completato') punti += 5;
    trovati.push({ s, punti });
  }
  trovati.sort((a, b) => b.punti - a.punti || String(b.s.data || '').localeCompare(String(a.s.data || '')));
  return trovati.slice(0, max).map(({ s }) => ({
    sopralluogo_id: s.id,
    commessa: s.commessa || '',
    nome: nomeCommessa(s),
    cliente: s.cliente || '',
    indirizzo: s.indirizzo || '',
    data_sopralluogo: dataIt(s.data),
    cantiere: statoCantiere(cantPerSop.get(s.id)),
    archiviata: !!s.archiviato,
  }));
}

export type Richiesta = {
  sopralluogo_id?: string; tipo?: string; testo?: string; testo_originale?: string;
  scadenza?: string; calendario_evento_id?: string;
};
export type Riga = {
  sopralluogo_id: string | null; tipo: 'NOTA' | 'DA_FARE' | 'DA_SMISTARE'; testo: string;
  testo_originale: string | null; scadenza: string | null; fonte: 'CHAT';
  calendario_evento_id: string | null;
};

// Prepara la riga da inserire. Senza commessa (o commessa non trovata) va in DA_SMISTARE:
// resta in attesa di essere assegnata a una commessa. Restituisce un errore leggibile, mai un'eccezione.
export function preparaAppunto(r: Richiesta, sops: Sopralluogo[]): { riga?: Riga; errore?: string; nome?: string } {
  const testo = String(r.testo || '').trim();
  if (!testo) return { errore: 'Il testo dell\'appunto e\' vuoto.' };
  if (testo.length > 2000) return { errore: 'Appunto troppo lungo (massimo 2000 caratteri).' };
  let scadenza: string | null = null;
  if (r.scadenza) {
    const m = String(r.scadenza).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
    if (!m || !d || d.getUTCMonth() !== +m[2] - 1) return { errore: 'Scadenza non valida: serve una data AAAA-MM-GG.' };
    scadenza = r.scadenza;
  }
  const id = String(r.sopralluogo_id || '').trim();
  let sop: Sopralluogo | undefined;
  if (id) {
    sop = (sops || []).find(s => s && s.id === id && !s.eliminato);
    if (!sop) return { errore: 'Commessa non trovata (sopralluogo_id ' + id + '). Usa cerca_commessa, o salva senza commessa per metterlo in Da smistare.' };
  }
  const tipo = !sop ? 'DA_SMISTARE' : (r.tipo === 'DA_FARE' ? 'DA_FARE' : 'NOTA');
  const orig = String(r.testo_originale || '').trim();
  return {
    nome: sop ? nomeCommessa(sop) : '',
    riga: {
      sopralluogo_id: sop ? sop.id : null,
      tipo,
      testo,
      testo_originale: orig ? orig.slice(0, 4000) : null,
      scadenza,
      fonte: 'CHAT',
      calendario_evento_id: String(r.calendario_evento_id || '').trim() || null,
    },
  };
}

// Scheda del sopralluogo per Claude (dal 31/12/2026, richiesta di Andrea): serve a capire dalle
// note quali fornitori interpellare e a scrivere la richiesta d'offerta. Sola lettura.
// Mai il referente del cliente, la sua mail o il telefono: la richiesta va a un fornitore.
// `cliente` nel record e' "CLIENTE - Referente": qui resta solo l'ente.
export const MAX_NOTE_SCHEDA = 6000;

export function enteCliente(cliente?: string): string {
  return String(cliente || '').split(' - ')[0].trim();
}

export function schedaSopralluogo(s: Sopralluogo) {
  const foto = Array.isArray(s.foto) ? s.foto.filter(f => f && f.url) : [];
  const note = String(s.note || '').trim();
  return {
    sopralluogo_id: s.id,
    commessa: s.commessa || '',
    titolo: s.titolo || '',
    cliente: enteCliente(s.cliente),
    indirizzo: s.indirizzo || '',
    data_sopralluogo: dataIt(s.data),
    note: note.slice(0, MAX_NOTE_SCHEDA),
    note_tagliate: note.length > MAX_NOTE_SCHEDA,
    cantiere: {
      piano: s.piano || '', superficie_mq: s.mq || '', accesso: s.accesso || '',
      ambienti: Array.isArray(s.ambienti) ? s.ambienti : [],
    },
    scheda_di_sviluppo: s.sviluppo && typeof s.sviluppo === 'object' ? s.sviluppo : null,
    foto: foto.filter(f => !f.sketch).length,
    schizzi: foto.filter(f => f.sketch).length,
    archiviata: !!s.archiviato,
  };
}

// Foto e schizzi da allegare a una richiesta d'offerta (dal 31/12/2026, scelta di Andrea).
// Dal record si prende solo il percorso nel bucket Foto (l'url "public" e' un identificativo:
// il bucket e' privato e il file si scarica con il login). Per gli schizzi l'immagine finale
// (url), mai lo sfondo (bgUrl). Prima gli schizzi, poi le foto, nell'ordine dell'app.
// Nomi neutri (foto_01.jpg, schizzo_01.png): niente commessa ne' cliente nel nome del file.
// numeri: i numeri che l'app mostra sulle foto (1 = la prima); vuoto = tutte.
export const MAX_FILE_BOZZA = 15;
export const MAX_BYTE_BOZZA = 15 * 1024 * 1024;
const RADICE_FOTO = '/storage/v1/object/public/Foto/';

export type DaAllegare = { path: string; nome: string; mime: string; numero: number };

export function percorsoFoto(url?: string): string | null {
  const u = String(url || '');
  const i = u.indexOf(RADICE_FOTO);
  if (i < 0) return null;
  let p = u.slice(i + RADICE_FOTO.length).split(/[?#]/)[0];
  try { p = decodeURIComponent(p); } catch { /* resta com'e' */ }
  // solo file dei sopralluoghi, niente risalite di cartella
  if (!p.startsWith('sopralluoghi/') || p.includes('..')) return null;
  return p;
}

const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic' };

export function fotoDaAllegare(s: Sopralluogo, numeri?: number[]): { scelte: DaAllegare[]; escluse: { numero: number; motivo: string }[]; errore?: string } {
  const foto = Array.isArray(s.foto) ? s.foto : [];
  const voluti = numeri && numeri.length ? new Set(numeri) : null;
  if (voluti) {
    const fuori = [...voluti].filter((n) => !Number.isInteger(n) || n < 1 || n > foto.length);
    if (fuori.length) return { scelte: [], escluse: [], errore: `Foto ${fuori.join(', ')} inesistenti: il sopralluogo ne ha ${foto.length}.` };
  }
  const candidati: { numero: number; path: string; schizzo: boolean; est: string }[] = [];
  const escluse: { numero: number; motivo: string }[] = [];
  foto.forEach((f, i) => {
    const numero = i + 1;
    if (voluti && !voluti.has(numero)) return;
    const path = percorsoFoto(f && f.url);
    const est = path ? (path.toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '' : '';
    if (!path || !MIME[est]) { escluse.push({ numero, motivo: 'file non riconosciuto' }); return; }
    candidati.push({ numero, path, schizzo: !!(f && f.sketch), est });
  });
  candidati.sort((a, b) => Number(b.schizzo) - Number(a.schizzo) || a.numero - b.numero);
  let nf = 0, ns = 0;
  const scelte: DaAllegare[] = [];
  for (const c of candidati) {
    if (scelte.length >= MAX_FILE_BOZZA) { escluse.push({ numero: c.numero, motivo: `oltre ${MAX_FILE_BOZZA} file` }); continue; }
    const n = c.schizzo ? ++ns : ++nf;
    const est = c.est === 'jpeg' ? 'jpg' : c.est;
    scelte.push({ path: c.path, mime: MIME[c.est], numero: c.numero, nome: `${c.schizzo ? 'schizzo' : 'foto'}_${String(n).padStart(2, '0')}.${est}` });
  }
  return { scelte, escluse };
}

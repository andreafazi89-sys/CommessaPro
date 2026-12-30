// Logica pura degli strumenti di modifica (dal 30/12/2026): niente rete.
// Stesse regole delle pagine: riquadro Appunti e riquadro Preventivo di sopralluogo.html.

export const STATI_PREVENTIVO = ['DA_FARE', 'IN_LAVORAZIONE', 'INVIATO', 'ACCETTATO', 'RIFIUTATO', 'NON_SERVE', 'IN_SOSPESO'] as const;
export const NOMI_STATO: Record<string, string> = {
  DA_FARE: 'Da fare', IN_LAVORAZIONE: 'In lavorazione', INVIATO: 'Inviato', ACCETTATO: 'Accettato',
  RIFIUTATO: 'Rifiutato', NON_SERVE: 'Non serve', IN_SOSPESO: 'In sospeso',
};
// Come salvaStatoPrev() in sopralluogo.html
const CON_INVIO = ['INVIATO', 'ACCETTATO', 'RIFIUTATO', 'IN_SOSPESO', 'NON_SERVE'];
const CON_ESITO = ['ACCETTATO', 'RIFIUTATO'];

export function dataValida(s: unknown): boolean {
  const m = String(s ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

// Oggi a Roma in AAAA-MM-GG (la funzione gira in UTC)
export function oggiRoma(ora = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(ora);
}

export type StatoPrev = { stato: string; data_invio: string | null; data_esito: string | null };

// Nuova riga di preventivi_stato. Date omesse: si tiene quella gia' salvata, altrimenti
// per Inviato (invio) e Accettato/Rifiutato (esito) si mette oggi e lo si dice nella risposta.
export function preparaStato(
  attuale: StatoPrev | null,
  r: { stato?: string; data_invio?: string; data_esito?: string },
  oggi: string,
): { rec?: StatoPrev; errore?: string; note?: string[] } {
  const stato = String(r.stato || '');
  if (!(STATI_PREVENTIVO as readonly string[]).includes(stato)) return { errore: 'Stato non valido: ' + stato };
  for (const k of ['data_invio', 'data_esito'] as const) {
    if (r[k] && !dataValida(r[k])) return { errore: k.replace('_', ' ') + ' non valida: serve AAAA-MM-GG.' };
  }
  const note: string[] = [];
  let invio: string | null = null, esito: string | null = null;
  if (CON_INVIO.includes(stato)) {
    invio = r.data_invio || attuale?.data_invio || null;
    if (!invio && stato === 'INVIATO') { invio = oggi; note.push('data di invio messa a oggi'); }
  }
  if (CON_ESITO.includes(stato)) {
    esito = r.data_esito || attuale?.data_esito || null;
    if (!esito) { esito = oggi; note.push('data esito messa a oggi'); }
  }
  if (invio && invio > oggi) return { errore: 'La data di invio e\' nel futuro.' };
  if (esito && esito > oggi) return { errore: 'La data esito e\' nel futuro.' };
  if (invio && esito && esito < invio) return { errore: 'La data esito viene prima della data di invio.' };
  return { rec: { stato, data_invio: invio, data_esito: esito }, note };
}

export type Appunto = {
  id: string; sopralluogo_id: string | null; tipo: string; testo: string;
  scadenza: string | null; fatto_il: string | null; eliminato: boolean;
};

// Campi da aggiornare su un appunto. Assegnare una commessa a un Da smistare lo trasforma
// in NOTA (o DA_FARE se chiesto). Senza commessa resta per forza DA_SMISTARE (vincolo del DB).
export function preparaModifica(
  a: Appunto,
  r: { testo?: string; tipo?: string; scadenza?: string | null; sopralluogo_id?: string },
  esisteSop: (id: string) => boolean,
): { campi?: Record<string, unknown>; errore?: string } {
  const campi: Record<string, unknown> = {};
  if (r.testo !== undefined) {
    const t = String(r.testo).trim();
    if (!t) return { errore: 'Il testo non puo\' essere vuoto.' };
    if (t.length > 2000) return { errore: 'Testo troppo lungo (massimo 2000 caratteri).' };
    if (t !== a.testo) campi.testo = t;
  }
  let sop = a.sopralluogo_id;
  if (r.sopralluogo_id !== undefined && r.sopralluogo_id !== a.sopralluogo_id) {
    const id = String(r.sopralluogo_id || '').trim();
    if (!id) return { errore: 'Per togliere la commessa a un appunto usa l\'app.' };
    if (!esisteSop(id)) return { errore: 'Commessa non trovata (sopralluogo_id ' + id + '). Usa cerca_commessa.' };
    campi.sopralluogo_id = sop = id;
  }
  let tipo = a.tipo;
  if (r.tipo !== undefined) {
    if (r.tipo !== 'NOTA' && r.tipo !== 'DA_FARE') return { errore: 'Tipo non valido: NOTA o DA_FARE.' };
    tipo = r.tipo;
  } else if (a.tipo === 'DA_SMISTARE' && sop) tipo = 'NOTA';
  if (!sop) tipo = 'DA_SMISTARE';
  if (tipo !== a.tipo) campi.tipo = tipo;
  if (r.scadenza !== undefined) {
    const s = r.scadenza === null || r.scadenza === '' ? null : String(r.scadenza);
    if (s !== null && !dataValida(s)) return { errore: 'Scadenza non valida: serve AAAA-MM-GG.' };
    if (s !== a.scadenza) campi.scadenza = s;
  }
  if (!Object.keys(campi).length) return { errore: 'Nessuna modifica: i valori sono gia\' quelli salvati.' };
  return { campi };
}

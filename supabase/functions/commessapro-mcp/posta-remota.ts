// Accessi alla casella Aruba sempre dall'Europa (dal 30/12/2026).
// Claude chiama il connettore dagli Stati Uniti e Supabase fa girare la funzione nella regione
// piu' vicina a chi chiama (us-east-1): cosi' Aruba vedeva login IMAP dagli USA e ha mandato
// l'avviso di "accessi sospetti". Ora il connettore non apre mai la casella da li': passa la
// richiesta a se stesso con l'intestazione x-region = eu-west-1 (Irlanda, la stessa regione del
// database e del lettore-posta-inviata) e il login del chiamante. La copia irlandese apre la
// casella e risponde. Se l'inoltro non riesce si da' errore: mai ripiego sulla casella dagli USA.

import {
  accesso, elencoCartelle, elencoRicevute, leggiMail, raccogliContatti, salvaBozza, spostaDaControllare, testoAllegato,
  type Accesso, type FiltroRicevute, type NuovaBozza, type RichiestaAllegato, type Scarica,
} from './posta.ts';

export const REGIONE_POSTA = 'eu-west-1';
export const INTESTAZIONE_POSTA = 'x-commessapro-posta';
const NOME_FUNZIONE = 'commessapro-mcp';

// Le operazioni sulla casella che il connettore puo' chiedere. Nessuna invia o elimina mail.
export type Casella = {
  elencoRicevute(f: FiltroRicevute): ReturnType<typeof elencoRicevute>;
  leggiMail(id: string, cartella?: string): ReturnType<typeof leggiMail>;
  salvaBozza(b: NuovaBozza): ReturnType<typeof salvaBozza>;
  spostaDaControllare(ids: string[]): ReturnType<typeof spostaDaControllare>;
  raccogliContatti(giorni: number, clienti: string[]): ReturnType<typeof raccogliContatti>;
  elencoCartelle(cerca?: string): ReturnType<typeof elencoCartelle>;
  testoAllegato(r: RichiestaAllegato): ReturnType<typeof testoAllegato>;
};
type NomeAzione = keyof Casella;
const AZIONI: NomeAzione[] = ['elencoRicevute', 'leggiMail', 'salvaBozza', 'spostaDaControllare', 'raccogliContatti',
  'elencoCartelle', 'testoAllegato'];

// Casella aperta da questa copia della funzione (solo nella copia europea, o nelle prove locali).
// scarica: file del bucket Foto con il login di chi chiama (allegati delle bozze).
export function casellaLocale(a: Accesso, scarica?: Scarica): Casella {
  return {
    elencoRicevute: (f) => elencoRicevute(a, f),
    leggiMail: (id, cartella) => leggiMail(a, id, cartella),
    salvaBozza: (b) => salvaBozza(a, b, scarica),
    spostaDaControllare: (ids) => spostaDaControllare(a, ids),
    raccogliContatti: (giorni, clienti) => raccogliContatti(a, giorni, new Set(clienti)),
    elencoCartelle: (cerca) => elencoCartelle(a, cerca),
    testoAllegato: (r) => testoAllegato(a, r),
  };
}

// Casella aperta dalla copia europea: stessa interfaccia, ogni operazione e' una richiesta HTTP.
export function casellaRemota(urlProgetto: string, autorizzazione: string, invia: typeof fetch = fetch): Casella {
  const url = urlProgetto.replace(/\/+$/, '') + '/functions/v1/' + NOME_FUNZIONE;
  const chiama = async (azione: NomeAzione, argomenti: unknown[]) => {
    const r = await invia(url, {
      method: 'POST',
      headers: {
        'authorization': autorizzazione,
        'content-type': 'application/json',
        'x-region': REGIONE_POSTA,
        [INTESTAZIONE_POSTA]: '1',
      },
      body: JSON.stringify({ azione, argomenti }),
    });
    const regione = r.headers.get('x-sb-edge-region');
    let corpo: { risultato?: unknown; errore?: string } = {};
    try { corpo = await r.json(); } catch { /* corpo non JSON: errore sotto */ }
    if (!r.ok || corpo.errore !== undefined) {
      // 546: la funzione europea ha superato i limiti di calcolo o memoria di Supabase
      if (r.status === 546) throw new Error('lettura troppo pesante per il server (limite di calcolo o memoria): prova con un file piu\' piccolo o aprilo da Outlook');
      throw new Error(corpo.errore || `inoltro alla funzione europea non riuscito (HTTP ${r.status})`);
    }
    if (regione && regione !== REGIONE_POSTA) console.error(`Posta: la casella e' stata aperta da ${regione}, non da ${REGIONE_POSTA}`);
    return corpo.risultato;
  };
  // deno-lint-ignore no-explicit-any
  const c: any = {};
  for (const n of AZIONI) c[n] = (...argomenti: unknown[]) => chiama(n, argomenti);
  return c as Casella;
}

// Lato europeo: esegue una richiesta inoltrata. Chi chiama deve aver gia' passato il login;
// il controllo amministratore lo fa chi chiama questa funzione (index.ts), che passa anche
// scarica (bucket Foto con lo stesso login: valgono le policy).
export async function eseguiInoltro(req: Request, env: (k: string) => string | undefined, scarica?: Scarica): Promise<Response> {
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
  let corpo: { azione?: string; argomenti?: unknown[] };
  try { corpo = await req.json(); } catch { return json({ errore: 'Richiesta posta non valida.' }, 400); }
  const azione = corpo.azione as NomeAzione;
  if (!AZIONI.includes(azione) || !Array.isArray(corpo.argomenti)) return json({ errore: 'Operazione posta sconosciuta.' }, 400);
  // Garanzia: se Supabase non ha rispettato x-region la casella non si apre (SB_REGION c'e'
  // solo sul server Supabase, non nelle prove locali).
  const regione = env('SB_REGION');
  if (regione && regione !== REGIONE_POSTA) {
    return json({ errore: `la funzione e' partita in ${regione} invece che in ${REGIONE_POSTA}: casella non aperta per non accedere da fuori Europa` });
  }
  const a = accesso(env);
  if (!a) return json({ errore: 'Posta non configurata: mancano i segreti IMAP_UTENTE o IMAP_PASSWORD.' });
  try {
    // deno-lint-ignore no-explicit-any
    const risultato = await (casellaLocale(a, scarica)[azione] as any)(...corpo.argomenti);
    return json({ risultato });
  } catch (e) {
    return json({ errore: e instanceof Error ? e.message : String(e) });
  }
}

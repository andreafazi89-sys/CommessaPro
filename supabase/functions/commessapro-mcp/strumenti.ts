// Strumenti dell'MCP di CommessaPro (prima versione, 28/12/2026).
// Tre strumenti: cerca_commessa e leggi_appunti (sola lettura), aggiungi_appunto (solo inserimento
// in appunti_commessa). Nessuna modifica, nessuna cancellazione, mai rapportini,
// cantieri_v1, sopralluoghi_v3 o rubrica. Il client Supabase arriva gia' con il login
// dell'utente: valgono le policy RLS, e in piu' qui si accetta solo l'admin.

import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod/v4';
import { cercaCommesse, dataIt, nomeCommessa, preparaAppunto, type Cantiere, type Sopralluogo } from './logica.ts';

// deno-lint-ignore no-explicit-any
type Db = any;

const testo = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
const errore = (t: string) => ({ content: [{ type: 'text' as const, text: t }], isError: true });

// Solo chi passa scrive_appunti() (oggi l'admin): il server OAuth da' un token a
// qualsiasi utente con login, quindi il controllo va fatto qui oltre che nelle policy.
async function soloAdmin(db: Db): Promise<string | null> {
  const { data, error } = await db.rpc('scrive_appunti');
  if (error) return 'Controllo permessi non riuscito: ' + error.message;
  if (data !== true) return 'Questo collegamento e\' riservato all\'amministratore di CommessaPro.';
  return null;
}

async function leggiCommesse(db: Db): Promise<{ sops: Sopralluogo[]; cants: Cantiere[]; errore?: string }> {
  const { data, error } = await db.from('dati').select('chiave, valore').in('chiave', ['sopralluoghi_v3', 'cantieri_v1']);
  if (error) return { sops: [], cants: [], errore: 'Lettura commesse non riuscita: ' + error.message };
  const di = (k: string) => {
    const r = (data || []).find((x: { chiave: string }) => x.chiave === k);
    return Array.isArray(r?.valore) ? r.valore : [];
  };
  return { sops: di('sopralluoghi_v3'), cants: di('cantieri_v1') };
}

export function creaServer(db: Db): McpServer {
  const server = new McpServer({ name: 'commessapro', version: '0.1.0' });

  server.registerTool(
    'cerca_commessa',
    {
      title: 'Cerca commessa',
      description:
        'Cerca le commesse di CommessaPro (impresa edile) per codice (es. P0088 o 88), nome, cliente ' +
        'o indirizzo del cantiere. Restituisce al massimo 8 commesse con sopralluogo_id, codice, nome, ' +
        'cliente, indirizzo, data del sopralluogo e stato del cantiere. Testo vuoto: le piu\' recenti. ' +
        'Sola lettura.',
      inputSchema: z.object({
        testo: z.string().max(200).describe('Parole della commessa: codice, cliente, via, nome lavoro. Vuoto per le piu\' recenti.'),
      }),
      annotations: { title: 'Cerca commessa', readOnlyHint: true, openWorldHint: false },
    },
    async ({ testo: cercato }) => {
      const no = await soloAdmin(db);
      if (no) return errore(no);
      const { sops, cants, errore: e } = await leggiCommesse(db);
      if (e) return errore(e);
      const ris = cercaCommesse(sops, cants, cercato || '');
      if (!ris.length) return testo('Nessuna commessa trovata per "' + cercato + '". Si puo\' salvare l\'appunto senza commessa: finisce in Da smistare.');
      return testo(JSON.stringify({ trovate: ris.length, commesse: ris }, null, 1));
    },
  );

  server.registerTool(
    'leggi_appunti',
    {
      title: 'Leggi appunti e stato preventivo',
      description:
        'Legge gli appunti di CommessaPro. Con sopralluogo_id: stato del preventivo della commessa, ' +
        'da fare aperti (con scadenza) e ultime note. Senza sopralluogo_id: appunti "Da smistare" e ' +
        'da fare aperti di tutte le commesse, per scadenza. Sola lettura.',
      inputSchema: z.object({
        sopralluogo_id: z.string().max(100).optional().describe('Id interno da cerca_commessa. Ometti per il quadro generale.'),
      }),
      annotations: { title: 'Leggi appunti e stato preventivo', readOnlyHint: true, openWorldHint: false },
    },
    async ({ sopralluogo_id }) => {
      const no = await soloAdmin(db);
      if (no) return errore(no);
      const { sops, errore: e } = await leggiCommesse(db);
      if (e) return errore(e);
      const nomi = new Map(sops.filter(s => s && s.id).map(s => [s.id, nomeCommessa(s)]));
      const campi = 'id, sopralluogo_id, tipo, testo, scadenza, creato_il';
      const riga = (a: { sopralluogo_id: string | null; tipo: string; testo: string; scadenza: string | null; creato_il: string }) => ({
        commessa: a.sopralluogo_id ? (nomi.get(a.sopralluogo_id) || a.sopralluogo_id) : '',
        tipo: a.tipo, testo: a.testo, scadenza: dataIt(a.scadenza || ''), scritto_il: dataIt(a.creato_il),
      });
      const id = String(sopralluogo_id || '').trim();
      if (id) {
        if (!nomi.has(id)) return errore('Commessa non trovata (sopralluogo_id ' + id + '). Usa cerca_commessa.');
        const [ap, pr] = await Promise.all([
          db.from('appunti_commessa').select(campi).eq('sopralluogo_id', id).eq('eliminato', false).is('fatto_il', null)
            .order('creato_il', { ascending: false }).limit(30),
          db.from('preventivi_stato').select('stato, data_invio, data_esito').eq('sopralluogo_id', id).maybeSingle(),
        ]);
        if (ap.error) return errore('Lettura appunti non riuscita: ' + ap.error.message);
        const lista = ap.data || [];
        const daFare = lista.filter((a: { tipo: string }) => a.tipo === 'DA_FARE')
          .sort((a: { scadenza: string | null }, b: { scadenza: string | null }) => String(a.scadenza || '9').localeCompare(String(b.scadenza || '9')));
        return testo(JSON.stringify({
          commessa: nomi.get(id),
          preventivo: pr.data ? { stato: pr.data.stato, inviato_il: dataIt(pr.data.data_invio || ''), esito_il: dataIt(pr.data.data_esito || '') } : 'nessuno stato',
          da_fare_aperti: daFare.map(riga),
          ultime_note: lista.filter((a: { tipo: string }) => a.tipo === 'NOTA').slice(0, 10).map(riga),
        }, null, 1));
      }
      const { data, error } = await db.from('appunti_commessa').select(campi).eq('eliminato', false).is('fatto_il', null)
        .in('tipo', ['DA_FARE', 'DA_SMISTARE']).order('creato_il', { ascending: false }).limit(60);
      if (error) return errore('Lettura appunti non riuscita: ' + error.message);
      const lista = data || [];
      return testo(JSON.stringify({
        da_smistare: lista.filter((a: { tipo: string }) => a.tipo === 'DA_SMISTARE').map(riga),
        da_fare_aperti: lista.filter((a: { tipo: string }) => a.tipo === 'DA_FARE')
          .sort((a: { scadenza: string | null }, b: { scadenza: string | null }) => String(a.scadenza || '9').localeCompare(String(b.scadenza || '9')))
          .map(riga),
      }, null, 1));
    },
  );

  server.registerTool(
    'aggiungi_appunto',
    {
      title: 'Aggiungi appunto alla commessa',
      description:
        'Aggiunge un appunto a una commessa di CommessaPro: NOTA (diario) o DA_FARE (con scadenza ' +
        'facoltativa). Serve il sopralluogo_id preso da cerca_commessa. Se la commessa non e\' certa, ' +
        'ometti sopralluogo_id: l\'appunto va in "Da smistare". ' +
        'testo_originale e\' la frase cosi\' come e\' stata dettata. Solo aggiunta: non modifica ne\' ' +
        'cancella nulla.',
      inputSchema: z.object({
        sopralluogo_id: z.string().max(100).optional().describe('Id interno restituito da cerca_commessa. Ometti se la commessa non e\' certa.'),
        tipo: z.enum(['NOTA', 'DA_FARE']).default('NOTA').describe('NOTA per il diario, DA_FARE per una cosa da fare.'),
        testo: z.string().min(1).max(2000).describe('Appunto pulito e breve, in italiano.'),
        testo_originale: z.string().max(4000).optional().describe('La frase dettata, parola per parola.'),
        scadenza: z.string().optional().describe('Solo per DA_FARE: data AAAA-MM-GG.'),
        calendario_evento_id: z.string().max(300).optional().describe('Id dell\'evento Google Calendar, se ne e\' stato creato uno per la scadenza.'),
      }),
      annotations: {
        title: 'Aggiungi appunto alla commessa',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const no = await soloAdmin(db);
      if (no) return errore(no);
      const { sops, errore: e } = await leggiCommesse(db);
      if (e) return errore(e);
      const { riga, errore: e2, nome } = preparaAppunto(args, sops);
      if (e2 || !riga) return errore(e2 || 'Appunto non valido.');
      const { data, error } = await db.from('appunti_commessa').insert(riga).select('id, tipo, scadenza').single();
      if (error) {
        if (error.code === '23503') return errore('La commessa indicata non esiste piu\' nei sopralluoghi. Appunto non salvato.');
        return errore('Appunto non salvato: ' + error.message);
      }
      const dove = riga.tipo === 'DA_SMISTARE' ? 'in Da smistare (senza commessa)' : 'nella commessa ' + nome;
      const cosa = riga.tipo === 'DA_FARE' ? 'Da fare' : riga.tipo === 'NOTA' ? 'Nota' : 'Appunto';
      const quando = data?.scadenza ? ', scadenza ' + dataIt(data.scadenza) : '';
      return testo(cosa + ' salvato ' + dove + quando + '. Id ' + data?.id + '.');
    },
  );

  return server;
}

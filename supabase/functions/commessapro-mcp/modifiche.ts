// Strumenti di modifica dell'MCP di CommessaPro (dal 30/12/2026, richiesta di Andrea).
// segna_fatto, modifica_appunto, elimina_appunto su appunti_commessa; cambia_stato_preventivo
// su preventivi_stato (lo storico lo scrive il trigger). Tutti con destructiveHint: Claude chiede
// sempre conferma. Solo admin (scrive_appunti() / modifica_preventivi()) oltre alle RLS.
// Mai rapportini, mai dati, mai cancellazioni vere (elimina = eliminato true, come l'app).

import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod/v4';
import { dataIt, nomeCommessa, type Sopralluogo } from './logica.ts';
import { NOMI_STATO, STATI_PREVENTIVO, oggiRoma, preparaModifica, preparaStato, type Appunto, type StatoPrev } from './modifiche-logica.ts';

// deno-lint-ignore no-explicit-any
type Db = any;

const testo = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
const errore = (t: string) => ({ content: [{ type: 'text' as const, text: t }], isError: true });
const SCRITTURA = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

async function permesso(db: Db, funzione: string): Promise<string | null> {
  const { data, error } = await db.rpc(funzione);
  if (error) return 'Controllo permessi non riuscito: ' + error.message;
  if (data !== true) return 'Questo collegamento e\' riservato all\'amministratore di CommessaPro.';
  return null;
}

async function sopralluoghi(db: Db): Promise<{ sops: Sopralluogo[]; errore?: string }> {
  const { data, error } = await db.from('dati').select('valore').eq('chiave', 'sopralluoghi_v3').maybeSingle();
  if (error) return { sops: [], errore: 'Lettura commesse non riuscita: ' + error.message };
  return { sops: Array.isArray(data?.valore) ? data.valore : [] };
}

const CAMPI = 'id, sopralluogo_id, tipo, testo, scadenza, fatto_il, eliminato';

async function appunto(db: Db, id: string): Promise<{ a?: Appunto; errore?: string }> {
  const { data, error } = await db.from('appunti_commessa').select(CAMPI).eq('id', id).maybeSingle();
  if (error) return { errore: 'Lettura appunto non riuscita: ' + error.message };
  if (!data || data.eliminato) return { errore: 'Appunto non trovato (id ' + id + '). Usa leggi_appunti per vedere gli id.' };
  return { a: data };
}

function descrivi(a: Appunto, sops: Sopralluogo[]): string {
  const s = sops.find((x) => x.id === a.sopralluogo_id);
  const dove = s ? nomeCommessa(s) : 'Da smistare';
  const tipo = a.tipo === 'DA_FARE' ? 'Da fare' : a.tipo === 'NOTA' ? 'Nota' : 'Da smistare';
  return `${tipo} "${a.testo}" (${dove}${a.scadenza ? ', scadenza ' + dataIt(a.scadenza) : ''})`;
}

const idAppunto = z.string().uuid().describe('Id dell\'appunto, da leggi_appunti.');

export function registraModifiche(server: McpServer, db: Db): void {
  server.registerTool(
    'segna_fatto',
    {
      title: 'Segna da fare come fatto',
      description: 'Segna un appunto di CommessaPro come fatto (oggi), o lo riapre con fatto=false. ' +
        'Id da leggi_appunti. Non cancella nulla.',
      inputSchema: z.object({ id: idAppunto, fatto: z.boolean().default(true).describe('false per riaprirlo.') }),
      annotations: { title: 'Segna da fare come fatto', ...SCRITTURA, idempotentHint: true },
    },
    async ({ id, fatto }) => {
      const no = await permesso(db, 'scrive_appunti');
      if (no) return errore(no);
      const { a, errore: e } = await appunto(db, id);
      if (e || !a) return errore(e!);
      const { sops } = await sopralluoghi(db);
      if (fatto === !!a.fatto_il) return testo((fatto ? 'Era gia\' fatto: ' : 'Era gia\' aperto: ') + descrivi(a, sops) + '.');
      const { error } = await db.from('appunti_commessa').update({ fatto_il: fatto ? new Date().toISOString() : null }).eq('id', id);
      if (error) return errore('Non salvato: ' + error.message);
      return testo((fatto ? 'Segnato fatto: ' : 'Riaperto: ') + descrivi(a, sops) + '.');
    },
  );

  server.registerTool(
    'modifica_appunto',
    {
      title: 'Correggi appunto o assegnalo a una commessa',
      description: 'Corregge un appunto di CommessaPro: testo, tipo (NOTA o DA_FARE), scadenza (null per ' +
        'toglierla) o commessa (sopralluogo_id da cerca_commessa, per smistare un "Da smistare"). Passa ' +
        'solo i campi da cambiare. La frase dettata originale resta com\'era.',
      inputSchema: z.object({
        id: idAppunto,
        testo: z.string().max(2000).optional(),
        tipo: z.enum(['NOTA', 'DA_FARE']).optional(),
        scadenza: z.string().nullable().optional().describe('AAAA-MM-GG, null per toglierla.'),
        sopralluogo_id: z.string().max(100).optional().describe('Commessa a cui assegnarlo.'),
      }),
      annotations: { title: 'Correggi appunto o assegnalo a una commessa', ...SCRITTURA, idempotentHint: true },
    },
    async ({ id, ...r }) => {
      const no = await permesso(db, 'scrive_appunti');
      if (no) return errore(no);
      const { a, errore: e } = await appunto(db, id);
      if (e || !a) return errore(e!);
      const { sops, errore: e2 } = await sopralluoghi(db);
      if (e2) return errore(e2);
      const vivi = new Set(sops.filter((s) => s && s.id && !s.eliminato).map((s) => s.id));
      const { campi, errore: e3 } = preparaModifica(a, r, (x) => vivi.has(x));
      if (e3 || !campi) return errore(e3!);
      const primaTxt = descrivi(a, sops);
      const { data, error } = await db.from('appunti_commessa').update(campi).eq('id', id).select(CAMPI).single();
      if (error) return errore('Non salvato: ' + error.message);
      return testo('Prima: ' + primaTxt + '.\nOra: ' + descrivi(data, sops) + '.');
    },
  );

  server.registerTool(
    'elimina_appunto',
    {
      title: 'Elimina appunto',
      description: 'Elimina un appunto di CommessaPro (id da leggi_appunti). Come nell\'app: sparisce ' +
        'dagli elenchi ma resta nel database e nel backup, recuperabile su richiesta.',
      inputSchema: z.object({ id: idAppunto }),
      annotations: { title: 'Elimina appunto', ...SCRITTURA, idempotentHint: true },
    },
    async ({ id }) => {
      const no = await permesso(db, 'scrive_appunti');
      if (no) return errore(no);
      const { a, errore: e } = await appunto(db, id);
      if (e || !a) return errore(e!);
      const { sops } = await sopralluoghi(db);
      const { error } = await db.from('appunti_commessa').update({ eliminato: true }).eq('id', id);
      if (error) return errore('Non eliminato: ' + error.message);
      return testo('Eliminato: ' + descrivi(a, sops) + '.');
    },
  );

  server.registerTool(
    'cambia_stato_preventivo',
    {
      title: 'Cambia stato del preventivo',
      description: 'Cambia lo stato del preventivo di una commessa di CommessaPro (sopralluogo_id da ' +
        'cerca_commessa): ' + STATI_PREVENTIVO.join(', ') + '. Date AAAA-MM-GG facoltative: se mancano ' +
        'si tiene quella salvata, altrimenti oggi (invio per INVIATO, esito per ACCETTATO e RIFIUTATO). ' +
        'Ogni cambio resta nello storico.',
      inputSchema: z.object({
        sopralluogo_id: z.string().max(100),
        stato: z.enum(STATI_PREVENTIVO),
        data_invio: z.string().optional(),
        data_esito: z.string().optional(),
      }),
      annotations: { title: 'Cambia stato del preventivo', ...SCRITTURA, idempotentHint: true },
    },
    async ({ sopralluogo_id, ...r }) => {
      const no = await permesso(db, 'modifica_preventivi');
      if (no) return errore(no);
      const { sops, errore: e } = await sopralluoghi(db);
      if (e) return errore(e);
      const sop = sops.find((s) => s && s.id === sopralluogo_id && !s.eliminato);
      if (!sop) return errore('Commessa non trovata (sopralluogo_id ' + sopralluogo_id + '). Usa cerca_commessa.');
      const { data: prima, error: e1 } = await db.from('preventivi_stato').select('stato, data_invio, data_esito')
        .eq('sopralluogo_id', sopralluogo_id).maybeSingle();
      if (e1) return errore('Lettura stato non riuscita: ' + e1.message);
      const { rec, errore: e2, note } = preparaStato(prima as StatoPrev | null, r, oggiRoma());
      if (e2 || !rec) return errore(e2!);
      const { error } = await db.from('preventivi_stato').upsert({ sopralluogo_id, ...rec }, { onConflict: 'sopralluogo_id' });
      if (error) return errore('Stato non salvato: ' + error.message);
      const fmt = (p: StatoPrev | null) => !p ? 'nessuno stato' : NOMI_STATO[p.stato] +
        (p.data_invio ? ', inviato il ' + dataIt(p.data_invio) : '') + (p.data_esito ? ', esito il ' + dataIt(p.data_esito) : '');
      return testo(`Preventivo ${nomeCommessa(sop)}: prima ${fmt(prima)}, ora ${fmt(rec)}` +
        (note && note.length ? ' (' + note.join(', ') + ')' : '') + '.');
    },
  );
}

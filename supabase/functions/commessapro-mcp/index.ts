// Edge Function "commessapro-mcp": connettore MCP di CommessaPro per Claude.
// Accesso protetto con il server OAuth 2.1 di Supabase Auth: Claude chiede il login
// CommessaPro (pagina oauth-consent.html), poi ogni chiamata arriva con il token
// dell'utente e passa dalle policy RLS. Gli strumenti sono in strumenti.ts.
// Impostazioni: supabase/config.toml (verify_jwt = false, il controllo lo fa withSupabase).
// Le operazioni sulla casella Aruba girano sempre nella copia europea (posta-remota.ts):
// una richiesta con l'intestazione INTESTAZIONE_POSTA e' un inoltro, non una chiamata MCP.

import { pipeline } from '@supabase/middleware';
import { withOAuthProtectedResource, withSupabase } from '@supabase/server';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { creaServer } from './strumenti.ts';
import { casellaRemota, eseguiInoltro, INTESTAZIONE_POSTA } from './posta-remota.ts';

const env = (k: string) => Deno.env.get(k);

export default {
  fetch: pipeline(
    [withOAuthProtectedResource(), withSupabase({ auth: 'user' })],
    async (req, { supabase }) => {
      if (req.headers.get(INTESTAZIONE_POSTA)) {
        // Anche qui solo l'amministratore: la richiesta potrebbe non venire dal connettore.
        const { data, error } = await supabase.rpc('scrive_appunti');
        if (error || data !== true) {
          return new Response(JSON.stringify({ errore: 'Posta riservata all\'amministratore di CommessaPro.' }), {
            status: 403, headers: { 'content-type': 'application/json' },
          });
        }
        // File del bucket Foto per gli allegati delle bozze: con il login di chi chiama, solo sopralluoghi/
        const scarica = async (path: string) => {
          if (!path.startsWith('sopralluoghi/') || path.includes('..')) return null;
          const { data: file, error: e } = await supabase.storage.from('Foto').download(path);
          if (e || !file) return null;
          return new Uint8Array(await file.arrayBuffer());
        };
        return eseguiInoltro(req, env, scarica);
      }
      const autorizzazione = req.headers.get('authorization') || '';
      const urlProgetto = env('SUPABASE_URL') || '';
      const handler = createMcpHandler(
        () => creaServer(supabase, () => casellaRemota(urlProgetto, autorizzazione)),
        { onerror: (error) => console.error('MCP: richiesta non riuscita', error) },
      );
      return handler.fetch(req);
    },
  ),
};

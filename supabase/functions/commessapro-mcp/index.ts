// Edge Function "commessapro-mcp": connettore MCP di CommessaPro per Claude.
// Accesso protetto con il server OAuth 2.1 di Supabase Auth: Claude chiede il login
// CommessaPro (pagina oauth-consent.html), poi ogni chiamata arriva con il token
// dell'utente e passa dalle policy RLS. Gli strumenti sono in strumenti.ts.
// Impostazioni: supabase/config.toml (verify_jwt = false, il controllo lo fa withSupabase).

import { pipeline } from '@supabase/middleware';
import { withOAuthProtectedResource, withSupabase } from '@supabase/server';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { creaServer } from './strumenti.ts';

export default {
  fetch: pipeline(
    [withOAuthProtectedResource(), withSupabase({ auth: 'user' })],
    async (req, { supabase }) => {
      const handler = createMcpHandler(
        () => creaServer(supabase),
        { onerror: (error) => console.error('MCP: richiesta non riuscita', error) },
      );
      return handler.fetch(req);
    },
  ),
};

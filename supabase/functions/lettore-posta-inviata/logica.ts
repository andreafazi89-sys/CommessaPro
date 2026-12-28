// Parti pure del lettore (nessuna rete): si provano in locale con
// node --experimental-strip-types.

// Nomi possibili della Posta inviata, se il server non la segnala come \Sent
const NOMI_INVIATA = ['sent', 'inbox.sent', 'posta inviata', 'inbox.posta inviata',
  'inviata', 'inviati', 'sent items', 'elementi inviati', 'sent messages'];

type Cartella = { path: string; name?: string; specialUse?: string };

// Sceglie la cartella da leggere: quella indicata nei segreti (IMAP_CARTELLA), poi quella
// che il server segnala come Posta inviata, poi per nome.
export function cartellaInviata(cartelle: Cartella[], preferita?: string | null): string | null {
  if (preferita) {
    const c = cartelle.find((x) => x.path === preferita);
    return c ? c.path : null;
  }
  const speciale = cartelle.find((x) => x.specialUse === '\\Sent');
  if (speciale) return speciale.path;
  const perNome = cartelle.find((x) =>
    NOMI_INVIATA.includes(x.path.toLowerCase()) || NOMI_INVIATA.includes((x.name || '').toLowerCase()));
  return perNome ? perNome.path : null;
}

// Cartelle da non leggere mai: bozze (un preventivo non ancora spedito), cestino,
// spam, posta in uscita. Le altre (Posta inviata, cartelle delle commesse, Posta in arrivo)
// si leggono tutte, perche' Andrea sposta le mail inviate nella cartella della commessa.
const USI_ESCLUSI = ['\\Drafts', '\\Trash', '\\Junk'];
const NOMI_ESCLUSI = ['drafts', 'bozze', 'trash', 'cestino', 'deleted items', 'deleted messages',
  'elementi eliminati', 'posta eliminata', 'junk', 'spam', 'posta indesiderata', 'junk e-mail',
  'outbox', 'posta in uscita'];

type CartellaImap = Cartella & { flags?: Set<string> | string[] };

export function cartellaEsclusa(c: CartellaImap): boolean {
  const flags = c.flags ? [...c.flags] : [];
  if (flags.some((f) => /^\\noselect$|^\\nonexistent$/i.test(f))) return true;
  if (c.specialUse && USI_ESCLUSI.includes(c.specialUse)) return true;
  const nomi = [c.path, c.name || ''].map((x) => x.toLowerCase());
  return nomi.some((n) => NOMI_ESCLUSI.includes(n) || NOMI_ESCLUSI.some((e) => n.endsWith('.' + e) || n.endsWith('/' + e)));
}

// Ordine di lettura: prima la Posta inviata (se una mail e' sia li' sia in una cartella
// commessa conta una volta sola), poi le altre.
export function cartelleDaLeggere(cartelle: CartellaImap[], inviata: string | null): string[] {
  const altre = cartelle.filter((c) => !cartellaEsclusa(c) && c.path !== inviata).map((c) => c.path);
  return inviata ? [inviata, ...altre] : altre;
}

type Parte = {
  type?: string;
  parameters?: Record<string, string>;
  dispositionParameters?: Record<string, string>;
  childNodes?: Parte[];
};

// Nomi degli allegati letti dalla struttura della mail (BODYSTRUCTURE): il contenuto
// dei file non viene mai scaricato.
export function nomiAllegati(parte: Parte | undefined | null): string[] {
  if (!parte) return [];
  const nomi: string[] = [];
  const nome = parte.dispositionParameters?.filename || parte.parameters?.name;
  if (nome) nomi.push(nome);
  for (const figlio of parte.childNodes || []) nomi.push(...nomiAllegati(figlio));
  return nomi;
}

// Interessa solo una mail con almeno un allegato PREV... (il resto lo decide il database)
export function haPreventivo(nomi: string[]): boolean {
  return nomi.some((n) => /PREV/i.test(n));
}

type Indirizzo = { address?: string };
export function indirizzi(...liste: (Indirizzo[] | undefined)[]): string[] {
  const tutti = liste.flatMap((l) => l || []).map((a) => (a.address || '').trim().toLowerCase()).filter(Boolean);
  return [...new Set(tutti)];
}

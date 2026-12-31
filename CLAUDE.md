# CommessaPro - Regole di progetto

## Cos'e l'app
Web app di gestione cantieri per Pierantoni SRL (impresa edile, Roma).
Flusso: Sopralluogo -> Preventivo -> Cantiere -> Rapportini -> SAL.
Futuro prodotto SaaS: il codice deve restare pulito e riutilizzabile.

## Architettura (NON cambiarla senza chiedere)
- Pagine HTML single-file (HTML + CSS + JS inline), una per funzione, nella root del repo.
  Unica eccezione: `stile.css` condiviso (colori, avvisi, spunte), caricato da
  tutte le pagine con `<link rel="stylesheet" href="stile.css?v=N">` prima dello
  `<style>` della pagina. Quando si modifica, aumentare N in tutte le pagine.
- Hosting: GitHub Pages, branch main, root. Push su main = deploy in produzione.
- Backend: Supabase (project `iradzlocobsipjazracw`).
  - Tabella `dati`: chiave/valore JSON (legacy, in dismissione graduale).
  - Tabella `utenti`: id, nome, email, ruolo, attivo, permessi (JSON).
  - `rapporti_v1`: fonte di verita per le ore lavorate.
  - Tabella `assenze` (dal 23/10/2026): persona, dal, al, tipo MALATTIA|FERIE|PERMESSO,
    ore (solo permesso a ore, vuoto = giornata intera), note, autore, eliminato.
    Fuori da `dati` perche' la malattia e' un dato sanitario. Le inserisce e le
    vede in chiaro solo chi "gestisce le assenze": l'admin e gli utenti con
    `utenti.gestisce_assenze = true` (oggi solo Pamela; la spunta la cambia solo
    l'admin). Gli altri di admin e ufficio le leggono dalla funzione
    `assenze_mese(p_dal, p_al)` senza tipo e note. Nessun delete (si marca `eliminato`).
  - Storage bucket `Foto`, pattern: `sopralluoghi/sop_<id>/<timestamp>.jpg`
    Dal 26/12/2026 il bucket e' PRIVATO (`sql/2026-12-26_foto_private*.sql`): senza
    login le foto non si aprono. Nei record (`foto[].url`, `bgUrl`) resta l'indirizzo
    `.../object/public/Foto/...` come identificativo: non sostituirlo mai con il link
    firmato. Per vederle le pagine usano `srcFoto()` (link firmato 12 ore, chiesto
    in blocco con `firmaFoto()`, tenuto in `cp_firme_foto`), per PDF, Word, ZIP e
    schizzo `scaricaFoto()` (download con il login). Mai `getPublicUrl` sul bucket Foto.
    Leggono tutto admin, direzione e ufficio; gli operai solo `sal/`.
  - Documenti del cantiere (dal 28/10/2026): DDT, bolle, fatture fotografati dalla
    scheda Cantiere. Tabella `documenti_cantiere` (cantiere_id, tipo DDT|BOLLA|FATTURA,
    data, fornitore, numero, note, path, caricato_da, caricato_da_nome, eliminato) e
    bucket PRIVATO `Documenti` (`cantieri/<id>/<timestamp>.jpg`, link firmati, mai
    `getPublicUrl`). Le fatture sono dati economici: vedono e caricano solo admin,
    direzione e ufficio (`vede_documenti()`), operai nulla. Nessun delete: si marca
    `eliminato`. Allo scarico si crea un PDF (jsPDF) con l'intestazione del cantiere
    sopra la foto; il nome file contiene commessa, tipo, numero, data e fornitore.
  - Notifiche (dal 03/11/2026): tabella `notifiche` (destinatario, tipo DOCUMENTO,
    cantiere_id, documento_id, titolo, testo, autore_nome, creato_il, letta_il).
    Le crea solo il trigger `documenti_notifica` su `documenti_cantiere`: a ogni documento
    caricato una riga per l'admin e per chi ha `utenti.notifiche_documenti = true`
    (oggi solo Pamela, che archivia; la spunta la cambia solo l'admin), mai a chi l'ha
    caricato. Ognuno vede e segna "Visto" (`letta_il`) solo le proprie; nessun insert
    dall'app, nessun delete. Pagina `notifiche.html`, in Home la scheda Notifiche
    (ambra con il conteggio) compare solo se `riceve_notifiche()` e' vero.
  - Stato dei preventivi (dal 27/12/2026, SQL `sql/2026-12-27_preventivi_stato*.sql`):
    tabella `preventivi_stato`, una riga per sopralluogo (`sopralluogo_id` = id interno
    del sopralluogo, non il codice commessa), `stato` DA_FARE|IN_LAVORAZIONE|INVIATO|
    ACCETTATO|RIFIUTATO|NON_SERVE|IN_SOSPESO (fermi o in standby, dal 27/12/2026), `data_invio`, `data_esito`, `aggiornato_da/_nome/_il`
    (li mette il trigger). Fuori da `sopralluoghi_v3` perche' una copia vecchia dell'app
    non deve sovrascrivere lo stato. Nessun importo. Ogni cambio va in
    `preventivi_stato_storico` (solo trigger). Vedono admin, direzione, ufficio
    (`vede_preventivi()`), modifica solo l'admin (`modifica_preventivi()`: per estenderla
    basta cambiare quella funzione). Operai nulla, nessun delete ("Non serve").
    Il sopralluogo deve esistere in `sopralluoghi_v3`. Comprese nel backup notturno.
    In `sopralluogo.html` (dal 27/12/2026): etichetta colorata in elenco, filtro per stato
    (anche Senza stato, In ritardo, Cantiere da avviare), riga con i giorni di attesa
    e avviso "in ritardo" (soglie di Andrea del 27/12/2026): Da fare/In lavorazione oltre
    `PREV_SOGLIA_DA_FARE` = 5 giorni lavorativi dal sopralluogo (niente sabato, domenica,
    festivi come in `rapporto.html`), Inviato oltre `PREV_SOGLIA_INVIATO` = 15 giorni di
    calendario dall'invio. Solo avviso in pagina, nessuna mail o notifica. "Cantiere da avviare" solo per Accettato con
    data esito e senza cantiere (gli Accettato della compilazione iniziale non hanno data).
    Riquadro Preventivo nella scheda: chi ha `modifica_preventivi()` sceglie stato e date
    e salva con un pulsante (niente coda offline); gli altri lo vedono in sola lettura.
    Copia locale in `cp_preventivi_stato`, solo cache di lettura.
  - Appunti di commessa (dal 27/12/2026, SQL `sql/2026-12-27_appunti_commessa*.sql`,
    applicato sul DB): tabella `appunti_commessa`
    (id uuid, `sopralluogo_id` = id interno come in `preventivi_stato`, tipo NOTA|DA_FARE|
    DA_SMISTARE, testo, `testo_originale` = frase dettata, mai modificabile, scadenza,
    fatto_il, fonte APP|CHAT|SIRI, `calendario_evento_id` per la copia su Google Calendar,
    autore/autore_nome/creato_il/aggiornato_il messi dal trigger, eliminato).
    Serve al diario della direzione e ai da fare dentro la commessa, anche dettati e smistati
    in automatico. Il cantiere li ritrova da `cantieri_v1.sopralluogoId`. Fuori da `dati`
    perche' `cantieri_v1` lo leggono gli operai. Senza sopralluogo solo DA_SMISTARE.
    Vede e scrive solo l'admin (`vede_appunti()`, `scrive_appunti()`: per allargare basta
    cambiare quelle funzioni). Nessun delete. Compresa nel backup notturno interno.
    Riquadro "Appunti" (stesso codice in `sopralluogo.html` e `cantiere.html`, cantiere da
    `sopralluogoId`): compare solo se `vede_appunti()`; Da fare aperti per scadenza (scaduto
    in rosso, oggi in ambra), Note, Fatti nascosti; "+ Nuovo appunto", modifica, fatto,
    elimina (marca `eliminato`) solo con `scrive_appunti()`. Mostra la frase dettata se
    diversa dal testo. Niente copia locale ne' coda offline: senza linea non si salva.
  - Preventivo Inviato dalla Posta inviata (ATTIVO dal 28/12/2026, DB e Edge Function applicati):
    Edge Function `supabase/functions/lettore-posta-inviata` (`index.ts`, `posta.ts` IMAP con
    imapflow, `logica.ts` pura), `verify_jwt = false`. Alle 14:00 e alle 18:10 ora di Roma
    (scelta di Andrea; pg_cron in UTC parte a entrambe le ore possibili e `lettore_posta_chiama`
    controlla l'ora di Roma, `sql/2026-12-28_preventivi_da_mail_ATTIVA.sql`) legge dall'ultimo
    controllo riuscito meno un giorno, in sola lettura, la Posta inviata
    Aruba di Andrea (imaps.aruba.it): solo intestazioni e NOMI degli allegati, mai i PDF.
    Andrea sposta le mail inviate nelle cartelle delle commesse (sul server, circa 125): con
    `TUTTE_LE_CARTELLE = true` in `index.ts` (acceso dal 28/12/2026, ok di Andrea) si leggono tutte le cartelle (escluse bozze,
    cestino, spam, posta in uscita), fuori dalla Posta inviata solo le mail con mittente
    `IMAP_UTENTE`, ricerca per data di spedizione (SENTSINCE, non cambia spostando la mail),
    stessa mail in due cartelle contata una volta. `?prova=1&giorni=N` (max 45) legge e
    risponde senza scrivere nulla sul database.
    Password solo nei segreti delle Edge Function (`IMAP_UTENTE`, `IMAP_PASSWORD`), messa da
    Andrea. Una mail con allegato `PREV-P0000-...` va a `segna_inviato_da_mail()` (solo
    service_role): numero cercato tra i sopralluoghi non eliminati (se doppio si scartano gli
    archiviati); nessuno o piu' di uno, PDF senza numero: DA_ABBINARE; solo destinatari dello
    stesso dominio: INTERNA; nessuno stato, Da fare, In lavorazione, In sospeso -> INVIATO con
    la data della mail (autore "Da mail"); Inviato -> REINVIO, data all'ultimo invio
    (`v_reinvio_sposta_data`); Accettato, Rifiutato, Non serve mai toccati. Registro
    `preventivi_mail` (niente corpo ne' PDF) e stato `lettore_posta` (ultimo ok/errore), in
    lettura solo per `modifica_preventivi()`. Codice tra cron e funzione nel Vault
    (`lettore_posta_token`), al massimo un avvio ogni 4 minuti. SQL `sql/2026-12-28_preventivi_da_mail*.sql`.
    In `sopralluogo.html` (solo con `modifica_preventivi()`): riga con l'esito dell'ultimo
    controllo e avviso ambra "N mail di preventivo da abbinare" che apre il riquadro (data,
    destinatari, oggetto, PDF, motivo, commessa da scegliere con prima quelle dello stesso
    numero). "Abbina e segna Inviato" chiama `abbina_mail_preventivo()` (stesse regole del
    lettore, Accettato/Rifiutato/Non serve rifiutati con messaggio), "Non e' un preventivo"
    `scarta_mail_preventivo()`; esiti ABBINATA, SCARTATA. SQL `sql/2026-12-28_preventivi_mail_abbina*.sql`.
  - Connettore MCP per Claude (ATTIVO dal 28/12/2026, provato da Andrea il 30/12/2026; si pubblica
    sempre dal main aggiornato, con tutti i file della cartella):
    Edge Function `supabase/functions/commessapro-mcp` (`index.ts` ingresso, `strumenti.ts`,
    `logica.ts` pura), `verify_jwt = false` in `supabase/config.toml`. Accesso con il server
    OAuth 2.1 di Supabase Auth (chiave di firma ES256; registrazione dinamica SPENTA: Claude e'
    l'unica app OAuth, client pubblico registrato a mano con redirect
    `https://claude.ai/api/mcp/auth_callback`; Site URL = indirizzo GitHub Pages dell'app) e
    pagina di consenso `oauth-consent.html` (login, poi Consenti/Rifiuta; solo l'admin).
    Strumenti: `cerca_commessa` e `leggi_appunti` (sola lettura, `readOnlyHint`),
    `aggiungi_appunto` (solo insert in `appunti_commessa`, fonte CHAT, senza commessa certa
    va in DA_SMISTARE). Ogni strumento rifiuta chi non passa `scrive_appunti()`, oltre alle RLS.
    Modifiche (dal 30/12/2026, `modifiche.ts` e `modifiche-logica.ts` pura, `destructiveHint`
    quindi Claude chiede sempre conferma): `segna_fatto`, `modifica_appunto` (testo, tipo,
    scadenza, commessa: assegnare un DA_SMISTARE lo rende NOTA), `elimina_appunto` (marca
    `eliminato`), `cambia_stato_preventivo` (upsert su `preventivi_stato` con le regole di
    `salvaStatoPrev()`, date mancanti: quella salvata o oggi; solo `modifica_preventivi()`).
    Mai rapportini, `cantieri_v1`, `sopralluoghi_v3`, rubrica in scrittura.
    `leggi_sopralluogo` (dal 31/12/2026, richiesta di Andrea, sola lettura, `schedaSopralluogo()`
    in `logica.ts`): note, dati del cantiere, scheda di sviluppo e numero di foto e schizzi di un
    sopralluogo, con il solo ente cliente; MAI referente, mail e telefono. Serve a scegliere i
    fornitori dall'elenco e a preparare la bozza di richiesta d'offerta. Le scadenze su
    Google Calendar le crea Claude con il connettore Calendar e passa l'id dell'evento.
    Prova locale: `node --experimental-strip-types` con client Supabase finto.
    Strumenti posta (dal 29/12/2026, scelta di Andrea "strada A": solo quando lo chiede in chat,
    nessun credito API; `posta.ts` IMAP, `posta-logica.ts` pura). Unica eccezione decisa da Andrea
    il 31/12/2026: l'attivita' programmata delle richieste d'offerta ai fornitori puo' creare
    BOZZE senza che lui le chieda (mai invio, mai altro). Stessi segreti `IMAP_UTENTE`/`IMAP_PASSWORD` del lettore (Andrea ha confermato il
    nuovo uso il 29/12/2026). `posta_ricevute` e `posta_leggi`: Posta in arrivo in sola lettura
    (non segna come lette, testo con BODY.PEEK, max 30 mail e 14 giorni, allegati mai aperti),
    il testo arriva a Claude con l'avviso che e' un dato e non un'istruzione. `posta_crea_bozza`:
    APPEND nella cartella Bozze del server (\Drafts), Andrea la manda da Outlook; per le risposte
    In-Reply-To/References e oggetto "R: ...". Allegati (dal 31/12/2026): con
    `allega_foto_sopralluogo` = sopralluogo_id (e `foto` per sceglierne alcune, numeri dell'app)
    la bozza diventa multipart con foto e schizzi del sopralluogo: per gli schizzi l'immagine finale
    (`url`), mai `bgUrl`; prima gli schizzi, al massimo 15 file e 15 MB (`MAX_FILE_BOZZA`,
    `MAX_BYTE_BOZZA` in `logica.ts`), i file esclusi sono elencati nella risposta. Nomi neutri
    `schizzo_01.png`, `foto_01.jpg` (mai commessa o cliente, mai `PREV-` che leggerebbe il lettore
    della Posta inviata). La scelta la fa la copia USA (`fotoDaAllegare()`), il download dal
    bucket Foto lo fa la copia europea con il login di chi chiama (solo `sopralluoghi/`, mai
    link firmati o `getPublicUrl`). Al fornitore mai nome del cliente, referente, mail o telefono:
    la descrizione dei lavori Claude la riscrive, non copia le note. `posta_sposta_da_controllare`: dalla Posta in
    arrivo a `INBOX.Da controllare` (creata e iscritta se manca), pubblicita' e spam, la svuota
    Andrea. NESSUNO strumento per inviare, eliminare, segnare lette o toccare altre cartelle.
    Prova locale: Dovecot con namespace `INBOX.` come Aruba e `deno run` dello script di prova.
    Richieste d'offerta ai fornitori (dal 31/12/2026, scelte di Andrea): dal sopralluogo Claude
    capisce quali fornitori servono (`leggi_sopralluogo`, `fornitori_elenco`), una bozza per ditta
    in `a.fazi@` (Antonella fuori), Andrea controlla e invia. Oggetto "Richiesta offerta - Rif.
    P0xxx/26 - <titolo>", solo citta' e zona (mai indirizzo completo), descrizione sempre riscritta.
    Di base SENZA allegati (Andrea 31/12/2026, dopo la prova: le foto singole erano troppe): il PDF
    del report lo esporta e allega lui, senza la spunta Cliente; `allega_foto_sopralluogo` solo se lo
    chiede. Firma: la aggiunge `posta_crea_bozza` in fondo a ogni bozza (se il testo non la contiene
    gia') leggendo la chiave `firma_bozze_v1` di `dati` (record `{id, testo}`), non nel codice
    perche' il repo e' pubblico; senza record la bozza esce senza firma e la risposta lo dice. Categoria senza ditta in elenco:
    si segnala, mai una ditta a caso. Su richiesta in chat e con l'attivita' programmata di Claude
    (non pg_cron) ogni ora lun-ven 8-18 ora di Roma: sopralluoghi degli ultimi 10 giorni, salta
    quelli con preventivo Inviato/Accettato/Rifiutato/Non serve, modificati nell'ultima ora o con la
    nota "Richieste fornitori preparate: ..." / "Nessuna richiesta fornitori necessaria" (la scrive
    Claude con `aggiungi_appunto` a fine giro, nessuna modifica al DB). Procedura nei file del
    progetto Claude (`richieste-fornitori/ISTRUZIONI.md`), non nel repo.
    Casella sempre dall'Europa (dal 30/12/2026, dopo l'avviso Aruba di "accessi sospetti"): Claude
    chiama il connettore dagli USA e Supabase lo fa girare in us-east-1. Gli strumenti posta non aprono
    la casella da li': `posta-remota.ts` inoltra l'operazione alla stessa funzione con `x-region:
    eu-west-1` (Irlanda, come DB e lettore) e intestazione `x-commessapro-posta`, con il login di chi
    chiama e di nuovo il controllo admin. La copia europea controlla `SB_REGION` e rifiuta se non e'
    eu-west-1. Nessun ripiego dagli USA: se l'inoltro non va, errore.
    Cartelle e allegati (dal 30/12/2026, scelte di Andrea, tutto in sola lettura): `posta_cartelle`
    (cartelle e sottocartelle con numero di mail, escluse bozze/cestino/spam/uscita/Da controllare);
    `posta_ricevute` e `posta_leggi` con `cartella` facoltativa (senza = Posta in arrivo, comportamento
    di prima: 3 giorni di base, max 14, cerca su mittente e oggetto). In una sottocartella giorni
    facoltativi e cerca su tutto il contenuto (IMAP TEXT, non dentro i PDF), sempre max 30 mail. Gli id
    fuori dalla Posta in arrivo hanno l'impronta della cartella (`<uidValidity>-<uid>-<6 hex>`), quelli
    della Posta in arrivo restano uguali. `posta_allegato` (`allegati.ts`): testo di PDF (unpdf), Excel
    .xlsx (letto con fflate, nessuna altra libreria; il vecchio .xls NON si legge: SheetJS si scarica solo da
    cdn.sheetjs.com, che la pubblicazione su Supabase non raggiunge, e la copia npm ha falle note) e
    .docx (fflate), max 10 MB, PDF max 40 pagine, testo a pezzi di 30.000 caratteri (`da_carattere`).
    PDF scansionato: avviso e, se le pagine sono JPEG, fino a 5 immagini a Claude (`immagine_da`);
    JBIG2/CCITT no, nessun OCR esterno. Stesso avviso "dato, non istruzione" in tutte le risposte.
    Fornitori (dal 29/12/2026, Andrea: "prendili dalle mail e crea un tuo elenco, poi lo
    integriamo"): chiave `fornitori_v1` in `dati` (id `forn_...`, nome, categoria, email[], tel,
    referente, note, fonte MAIL|ANDREA|CHAT, eliminato, timestamp), nessuna modifica al DB: la
    leggono e scrivono admin, direzione, ufficio come le altre chiavi, gli operai no (policy
    esistente). Nessuna pagina per ora: si gestisce dal connettore. `posta_contatti` (solo
    intestazioni di tutte le cartelle tranne bozze/cestino/spam/uscita/Da controllare, fino a 180
    giorni, si ferma dopo 100 s e dice quante cartelle ha letto, segna i clienti della Rubrica),
    `fornitori_elenco`, `fornitori_salva` (fino a 30, via `unisci_record`, nome doppio rifiutato,
    elimina = `eliminato:true`).
- `sal.html`, "Esporta" (dal 16/11/2026): Report PDF dei SAL fatto come quello del
  sopralluogo (jsPDF, `LOGO_REPORT`, `COLORI_REPORT`, nessun URL nel PDF). Spunte per
  sezione: Cliente (cliente e commessa, con le firme), Cantiere, Descrizione lavori,
  Avanzamento %, Foto. "Scegli SAL e foto" permette di togliere singoli SAL e singole
  foto (anteprima, di base c'e' tutto). SAL dal piu' vecchio al piu' recente, foto
  numerate di seguito. Le foto sono quelle di `sal_foto` agganciate alla voce SAL.
  Senza Cliente niente firme e niente commessa nel nome del file. Il Word (solo foto)
  resta com'era.
- `archivio.html`: crea il pacchetto ZIP della commessa (scheda, foto scaricate,
  giornate in CSV, dati.json) e poi marca `archiviato:true` su sopralluogo e
  cantiere. Non cancella nulla dal bucket Foto.
- Backup (dal 21/10/2026; Supabase e' sul piano Free, che non fa backup):
  - Su Supabase: job pg_cron `backup-notturno` alle 02:00 UTC copia dati,
    utenti, sal_foto ed elenco file del bucket Foto in `backup.istantanee`
    (schema `backup`, non esposto alle API). Tiene 30 giorni.
    SQL in `sql/2026-10-20_backup_notturno*.sql`.
  - Fuori da Supabase: repo PRIVATO `andreafazi89-sys/CommessaPro-backup`,
    GitHub Action notturna (02:30 UTC) con tabelle in JSON e foto nuove;
    lo storico e' la cronologia dei commit. Chiave segreta nei Secrets di quel repo.
  - Questo repo e' PUBBLICO: mai mettere qui dump, foto o dati veri.
- Sopralluogo in due fasi sullo STESSO record di `sopralluoghi_v3`:
  - Fase 1, `sopralluogo.html` (sopralluogo rapido): cliente e referente
    scelti dalla rubrica, indirizzo cantiere compilato dalla sede del cliente,
    note, foto. "Lavorazioni richieste" (campo `lavori`) tolta il 28/12/2026
    (ripeteva il titolo, scelta di Andrea): i testi gia' scritti sono stati copiati
    in fondo alle Note ("Lavorazioni richieste: ...", backup
    `backup_dati_20261228_lavori_note`). `lavori` resta nel record ma nessuna pagina
    lo mostra o lo cambia. La fase 2 mostra le Note del sopralluogo. Il campo `cliente` resta la stringa
    "CLIENTE - Referente" usata da report, cantiere e archivio.
    Un solo "Report PDF" (dal 21/10/2026) con una spunta per sezione:
    Cliente, Cantiere (indirizzo, piano, mq, accesso, misure per ambiente),
    Note aggiuntive, Foto. Senza Cliente spariscono
    anche le firme e la commessa dal nome del file. Creato con jsPDF (CDN,
    caricato al clic), non con la stampa del browser: nel PDF non compare
    l'URL della pagina.
    In alto a destra il logo aziendale (dal 29/10/2026): file `logo-report.png`
    nella root (costante `LOGO_REPORT`, max 70 x 18 mm). Per un'altra azienda
    basta sostituire il file; se manca, il report esce senza logo.
    Colori del report in `COLORI_REPORT` (striscia celeste del logo, titoli viola),
    separati da quelli dell'app in `stile.css`.
    Schizzo (dal 10/12/2026): disegno a oggetti fatto in casa (modulo `Schizzo` in
    `sopralluogo.html`, nessuna libreria): linea che si raddrizza e si aggancia,
    rettangolo, quota con misura, testo, penna, sposta, gomma, zoom a due dita,
    annulla/ripeti. Salva nel bucket Foto l'immagine (`sketch_<ts>.png`, `.jpg` se
    su foto) e accanto il JSON `{v:2,w,h,bgUrl,ogg}`; in `foto[]` la voce e'
    `{url, sketch:true, strokesPath, bgUrl}`. Con la matita lo schizzo si riapre
    dal JSON e resta modificabile. Disegnando su una foto, la foto disegnata prende
    il POSTO dell'originale in `foto[]` (stesso numero, niente doppione); l'originale
    resta nel bucket come `bgUrl` e si cancella solo eliminando la foto. I vecchi
    schizzi a tratti (JSON senza `v`) restano immagini e fanno da sfondo.
  - Fase 2, `sviluppo.html` (scheda di sviluppo, SOLO admin): piano, accessi,
    opere provvisionali, lavorazioni con misure, rifiuti, squadra, forniture.
    Salvata nel campo `sviluppo` del record; produce il testo per la bozza
    di preventivo. Piano, superficie, accesso e misure NON stanno in fase 1.
    Misure delle lavorazioni in cm (dal 21/10/2026, superficie in mq e volume
    in mc ricalcolati); il ponteggio resta in m. Le schede senza
    `sviluppo.udm:'cm'` hanno le misure in m e si convertono al caricamento.
- Attivita' fisse: record di `cantieri_v1` con `fisso:true` (oggi Magazzino
  Giardinetti e Ricerca materiali). Sempre selezionabili nei rapportini, in
  fondo alla scelta, a prescindere da stato e `dataFine`. Non compaiono in
  Cantiere, SAL, Contabilita, Archivio e nei conteggi della Home. Nessun
  sopralluogo collegato. Si creano solo a mano sul DB, non c'e' pulsante.
- `rubrica_v1`: ogni record e' un referente. `nome` = cliente (WFP, IFAD...),
  `ref` = persona, `indirizzo` = sede del cliente.
  Non c'e' una tabella enti: in Rubrica l'ente si sceglie da un menu fatto
  dai `nome` esistenti (+ Nuovo ente) e porta con se' la sede. "Modifica sede"
  aggiorna l'indirizzo su tutti i referenti di quell'ente. Nome e cognome
  stanno in `refNome`/`refCognome`, `ref` resta la stringa unita letta da
  Sopralluogo e report. Ragione sociale, P.IVA e CF (`ragioneSociale`, `piva`,
  `cf`, dal 28/10/2026) sono dell'ente come la sede: si scrivono una volta, si
  salvano su tutti i suoi referenti e li legge il foglio ore dei Rapportini.
- Subappaltatori (dal 22/10/2026): chiave `subappaltatori_v1` in `dati`, record
  {id, nome, alias[], eliminato, timestamp}. E' l'elenco ufficiale, gestito solo
  dall'admin in `subappaltatori.html` (voce in Gestione + avviso in Home con i nomi
  da verificare). Nel rapportino gli operai vedono come pulsanti solo i nomi
  ufficiali e possono scriverne uno nuovo: resta sul loro rapportino e finisce
  "da verificare". L'admin lo conferma o lo corregge: il nome scritto diventa un
  `alias` e liste e PDF mostrano il nome ufficiale, senza riscrivere i rapportini.
  Su `rapporti_v1.subappaltatori` resta la stringa separata da virgole.
- Dati locali: localStorage con chiavi `sopralluoghi_v3`, `cantieri_v1`, `subappaltatori_v1`, `note_v1`, `rubrica_v1`, `cp_user`, `cp_settings`.
- Nessun build step, nessun framework, nessun npm. Librerie solo via CDN (gia presente supabase-js).

## Ruoli (dal 19/10/2026; il ruolo `segretaria` non esiste piu)
- admin (solo Andrea): vede e puo' tutto. Solo lui: Archivio e Archivia,
  eliminazione di un cantiere,
  Manutenzione in Home, Esporta dati, scheda di sviluppo (fase 2), gestione
  utenti, eliminazione foto SAL, Contabilita e Note (spente in Home).
- direzione (Fabio, Rino): Sopralluogo, Rapportini in consultazione, Cantiere
  con Fine Cantiere e Riapri, SAL completo, Rubrica.
- ufficio (Pamela, Antonella): Sopralluogo, Rapportini in consultazione,
  Cantiere senza Fine e Riapri, SAL in sola lettura, Rubrica.
- operaio: I miei rapporti e SAL. Niente Sopralluogo (non li fanno) e niente
  Cantiere (dal 21/10/2026, meno distrazioni): le due pagine rimandano alla Home.
- I rapportini li compilano solo gli operai (l'admin puo' ancora inserirli).
- Tab Cantiere: scheda in sola lettura (dati, documenti, diario lavori dai rapportini,
  PDF del singolo rapportino, scorciatoie a Sopralluogo e SAL). Niente
  Registra giornata e niente cestini nel diario: le correzioni si fanno
  dai Rapportini. Le vecchie `giornate[]` restano solo per la migrazione.
  Riquadro "Ore lavorate" (dal 21/10/2026): totale ore, giornate e operai,
  ore per operaio e per mese, ricalcolati dai rapportini contando anche i
  colleghi citati (ore intere). Il diario e' raggruppato per mese e per
  giornata, tutto chiuso: si apre toccando.
  Direzione e ufficio vedono "Rapportini": tutti i rapporti, scarico PDF,
  niente Nuova giornata.
- Manutenzione resta raggiungibile da link per tutti: serve a recuperare i
  rapportini rimasti solo sul telefono di un operaio.
- Permessi per utente (`utenti.permessi`, matita in Home): valgono per tutti
  tranne l'admin e possono solo togliere (nascosto, sola lettura), mai
  aggiungere sezioni al ruolo.
- Il ruolo in `cp_user` viene riletto da `utenti` all'apertura della Home.
- Sul DB: vincolo `utenti_ruolo_valido` sui quattro ruoli; `dati` scrivibile
  da admin, direzione e ufficio, gli operai scrivono solo `rapporti_v1`.
  Dal 26/12/2026 gli operai non scrivono piu' direttamente su `dati`: `unisci_record`
  per un operaio su `rapporti_v1` passa da `salva_rapporti_operaio` (SECURITY DEFINER),
  che salva solo i rapportini nuovi o suoi (autore, o operaioEmail se autore e' vuoto,
  uguale alla sua email), forza autore/operaioEmail/operaio sui nuovi, tiene quelli del
  server (e i dati di correzione) sugli esistenti e ignora in silenzio quelli dei colleghi.
  Nessuna modifica alle pagine. SQL in `sql/2026-12-26_rapportini_propri*.sql`.
  Dal 25/12/2026 gli operai LEGGONO solo `rapporti_v1`, `cantieri_v1` e
  `subappaltatori_v1` (il resto di `dati` no: rubrica, sopralluoghi, note, backup),
  e nel bucket Foto caricano soltanto (cancellare/sovrascrivere: admin, direzione,
  ufficio). Le voci SAL degli operai passano dalla funzione `aggiungi_sal_operaio`
  (aggiunge solo una voce nuova a un cantiere, con `autore`); se manca la linea
  restano in `cp_pending_sal_operaio` sul telefono. In SAL le foto senza voce
  compaiono a parte ("Foto senza aggiornamento SAL") per chi non e' operaio.
  `cantieri_v1` lo leggono gli operai: mai dati economici li' dentro (per questo
  la Contabilita' non salva piu').
- Utente disattivato (`utenti.attivo = false`, dal 21/10/2026): nessun permesso
  sul DB anche con la sessione aperta. `mio_ruolo()` non restituisce il ruolo e
  `utente_attivo()` e' falso: niente lettura/scrittura su `dati`, `sal_foto` e
  bucket Foto. Resta leggibile solo la propria riga in `utenti` (serve al logout).
- Fine Cantiere: stato `Completato` e `dataFine`. Nei rapportini il cantiere
  resta selezionabile per 30 giorni da `dataFine`, poi sparisce dalla scelta.
  `archiviato` non influisce sulla scelta del rapportino.
- Correzione rapportini (dal 09/11/2026): l'admin e chi gestisce le assenze
  (`gestisce_assenze()`, oggi Pamela; scelta di Andrea) correggono o eliminano i
  rapportini degli operai da "Tutti i rapporti" (Correggi, Elimina). Antonella e
  direzione no. Il limite e' nell'app: sul DB l'ufficio puo' gia' scrivere `dati`.
  Il record resta dell'operaio (`autore`, `operaio` invariati) e prende `correttoDa`,
  `correttoDaEmail`, `correttoIl` e `originale` (la versione dell'operaio, salvata solo
  alla prima correzione). Nelle liste compare "Corretto da ... il gg/mm/aaaa", anche
  all'operaio. Nessuna modifica al DB.
- Riepilogo mese (in `rapporto.html`, scheda "Riepilogo mese"): SOLO admin e ufficio.
  Griglia operai x giorni, sola lettura: ore proprie, citato come collega,
  giorni lavorativi vuoti. Nessun avviso agli operai: le discordanze si
  sistemano a fine mese.
  Sotto gli operai gli amministrativi (elenco fisso `AMMINISTRATIVI` in
  `rapporto.html`, non serve account): niente rapportini, 8 ore fisse nei giorni
  lavorativi fino a oggi. Chi gestisce le assenze (admin e Pamela) le segna
  (Malattia, Ferie, Permesso anche a ore) toccando una cella o con "Segna
  assenza", per operai e amministrativi, e vede la colonna Assenze con il totale
  del mese. Gli altri (Antonella) vedono le assenze come giorno rosso, senza
  motivo. Le assenze stanno nella tabella `assenze`, non in `dati`.
- Dove hanno lavorato (in `rapporto.html`, scheda accanto al Riepilogo mese):
  stessi permessi (admin e ufficio). Dal 24/10/2026 e' il foglio ore che Pamela
  compilava a mano: una coppia di righe per persona e committente (prima parte di
  `cliente`, il titolo per le attivita' fisse), riga O = ore ordinarie (fino a 8 nei giorni
  lavorativi), riga FE = straordinari (ore oltre le 8 e ore di sabato, domenica e
  festivi; confermato da Andrea il 26/10/2026), giorni 1-31 con i festivi in rosso,
  "/" nei festivi e assenze sulla riga della commessa del periodo, totale ore del
  mese. Assenze in giallo con la sigla solo per chi le gestisce, rosse per gli altri.
  Sotto, annotazioni per committente dai dati del cantiere (indirizzo, inizio,
  fine; per i cantieri in corso "Fine lavori previsto", che admin e ufficio
  impostano dal riquadro: `cantieri_v1.dataFinePrevista`, dal 28/10/2026, visibile
  anche nella scheda Cantiere). In testa al riquadro ragione sociale, P.IVA, CF e
  sede dell'ente dalla Rubrica, letta dal server senza copiarla nel telefono e
  agganciata per nome (maiuscole/minuscole ignorate). Entrambe le schede hanno "Esporta PDF" (stampa del browser, A4 orizzontale).
  "Dove hanno lavorato" ha anche "Esporta Excel" (dal 28/10/2026): .xlsx modificabile creato
  con ExcelJS (CDN, caricato al clic), ore come numeri, totale di ogni coppia O/FE come
  formula SOMMA, assenze con la nota in cella solo per chi le gestisce, annotazioni
  con gli stessi dati del riquadro (dati Rubrica dell'ente compresi).

## Regole NON negoziabili
1. La sezione Contabilita e i dati economici (margini, preventivi, tariffe, costi)
   NON devono MAI essere visibili o raggiungibili dagli operai. Ne via UI, ne
   navigando direttamente agli URL delle pagine.
2. MAI credenziali, password o chiavi segrete nel codice o nei commit.
   (La publishable key Supabase nel sorgente e ammessa: e pubblica per design.)
3. Prima di qualsiasi operazione distruttiva sui dati (migrazioni, delete di massa):
   dry-run + backup automatico. Mai eseguire direttamente.
4. Ogni fix o feature = un commit separato con messaggio chiaro in italiano.
   Mai accorpare modifiche non correlate nello stesso commit.

## Sincronizzazione dati (NON tornare indietro su questo)
- `dati` e' una tabella chiave/valore: ogni chiave contiene un array intero.
  Non scrivere MAI l'array locale sopra quello del server.
- Ogni modifica passa da `salvaRecord(chiave, records)`: rilegge la versione
  remota, applica SOLO i record appena toccati, riscrive.
  Dal 25/12/2026 l'unione la fa il server in un solo passo con la funzione
  `unisci_record(p_chiave, p_record)` (SECURITY INVOKER, valgono le policy), cosi'
  due salvataggi nello stesso istante non si cancellano a vicenda. Se la funzione
  non risponde (PGRST202) le pagine usano ancora lettura + riscrittura. Per allineare la copia
  locale si usa `allinea(chiave)`, che tiene la versione del server e riapplica
  la coda offline (`cp_pending_<chiave>`).
- Le cancellazioni sono marcature `eliminato:true` con `timestamp` aggiornato,
  mai rimozioni dall'array: i getter filtrano gli eliminati.
- `dbSalva` deve sempre restituire l'esito e mostrare l'errore all'utente:
  supabase-js non lancia eccezioni, restituisce {error}.
- Le pagine non devono cancellare da sole collegamenti o record perche' non li
  trovano nell'elenco locale: l'elenco locale puo' essere semplicemente vecchio.

## Check obbligatori dopo OGNI edit a un file HTML
1. Cercare doppi `}` accidentali, in particolare prima del blocco `// ── INIT ──`.
2. Cercare apostrofi italiani non escapati dentro stringhe JS single-quoted
   (es. 'l'agenda' -> 'l\'agenda'). Nei template literal non serve escape.
3. Verificare che il file si apra senza errori in console (SyntaxError).
4. Verificare che id HTML non siano duplicati nel file.

## Grafica (decisa con Andrea il 20/10/2026)
- Colori: mattone di oggi (`--brick`), definiti SOLO in `stile.css`. Le pagine
  non ridefiniscono `:root`. `--white` e' il colore del testo (nome storico).
- Colori di stato fissi e separati dal colore principale: verde salvato,
  ambra attenzione/offline (`--amber`), rosso errore (`--red`).
- Il nome "Pierantoni" non compare da nessuna parte nell'app. Unica eccezione:
  il logo `logo-report.png` nel Report PDF del sopralluogo, che va al cliente.
- Telefono in cantiere: testi minimo 12 px (eccetto PDF), pulsanti alti
  almeno 40-44 px, zoom consentito (niente `user-scalable=no`), date gg/mm/aaaa.
- Avvisi temporanei (`.toast`): barra in alto sopra la testata, non sopra le liste.
- Home: Impostazioni (ingranaggio) solo admin; per gli operai "I miei rapporti"
  e' in evidenza; le voci solo admin stanno in fondo sotto "Gestione".
- I miei rapporti: i record nella coda offline mostrano "Solo sul telefono".

## Stile
- Lingua: italiano (codice, commenti, commit, UI).
- Date formato gg/mm/aaaa, valuta euro.
- Niente em dash nei testi: usare virgola, due punti o trattino breve.
- Niente emoji nei commenti del codice (nella UI sono gia usate, ok mantenerle).
- Rispettare lo stile esistente del file che si modifica (naming italiano,
  funzioni brevi, CSS con variabili :root).

# Modulor desktop (Tauri)

L'editor Modulor come app portatile per Windows e macOS. Il file dell'editor è lo stesso della versione web:
l'app aggiunge solo ciò che un browser non può fare (cartella Library, salvataggi atomici, timeline `.modulor`,
finestre di dialogo native).

## Com'è fatto

```
web/Modulor.html        l'editor (unica fonte: per aggiornarlo sostituisci questo file)
tools/sync-ui.mjs       genera ui/index.html da web/Modulor.html (font locali, avvio dopo desktop.js)
ui/desktop.js           ponte editor ⇄ app: configurazioni, recupero, libreria, timeline, esportazioni, chiusura
ui/fonts/               Instrument Sans (OFL), così l'app funziona offline
src-tauri/src/lib.rs    Rust: posizione della Library, prova di scrittura, scritture atomiche, PNG, archivi .modulor
dist-template/          LEGGIMI.txt che va nello ZIP
tools/package-*.{ps1,sh} costruiscono gli ZIP portatili
.github/workflows/      build automatica dei due ZIP su GitHub
```

**Dati.** All'avvio Rust cerca `Library` accanto all'app (su macOS accanto a `Modulor.app`), crea
`Tiles`, `Configurations`, `Timelines` e prova davvero a scriverci (file di prova poi cancellato). Se non può,
l'interfaccia mostra la finestra di recupero prima di avviare l'editor: cartella consigliata (cartella dati
dell'utente: `%APPDATA%\Modulor\Library` su Windows, `~/Library/Application Support/Modulor/Library` su macOS),
un'altra cartella (provata prima di accettarla), oppure chiudere e spostare tutta la cartella Modulor, sempre con
`Annulla`. La scelta viene ricordata in `posizione-library.json` nella cartella dati dell'utente. Non c'è mai un
passaggio silenzioso: se la cartella scelta non è più scrivibile si chiede di nuovo, e per tornare alla Library
accanto all'app c'è un pulsante nelle Impostazioni.

**Configurazioni** (`Library/Configurations`): `settings.json`, `rotations.json`, `transitions.json`, ciascuno
con `format`, `version`, `appVersion`, `savedAt` e un campo `_info` che descrive i contenuti. L'editor legge e
scrive attraverso `window.MODULOR_STORE` (nel browser è `localStorage`); ogni modifica segna il file come da
salvare e dopo 500 ms senza altre modifiche viene scritto. Si salva anche quando la finestra perde il fuoco e prima
di chiudere. Un file illeggibile viene messo da parte (`*.danneggiato-<data>`), uno di una versione più recente
viene letto ma non sovrascritto. Le future conversioni vanno in `MIGRATE` dentro `desktop.js`.

**Scritture atomiche.** Ogni file (configurazioni, moduli, timeline, esportazioni) viene scritto in un temporaneo
nella stessa cartella, sincronizzato su disco, riletto e verificato (JSON valido, firma PNG, archivio apribile con
tutte le parti) e solo allora rinominato sopra il vecchio. Se qualcosa fallisce il vecchio file resta com'era,
il temporaneo viene cancellato, l'interfaccia non dice "salvato" e il lavoro resta in memoria.

**Timeline `.modulor`** (ZIP): `manifest.json`, `tile/source.png`, `timeline/frames.json`,
`preview/thumbnail.png`. `formatVersion` parte da 1: un progetto di una versione più recente viene rifiutato
con una spiegazione, senza toccare il file; le conversioni dei formati vecchi vanno in `MIGRATE_PROJECT`.
Le transizioni a scorrimento sono salvate per nome e variante, quelle a maschera con l'ordine completo.

**Chiusura.** La X e Cmd+Q passano dall'interfaccia: salva le configurazioni in sospeso (se non riesce propone il
recupero o "Chiudi senza salvare") e avvisa se il modulo o la timeline non sono stati salvati. Se l'interfaccia
non risponde, l'app si chiude comunque normalmente.

**Differenze dalla versione web.** Niente "Scarica HTML" (non serve: si salva da sola). "Salva modulo" e
"Salva PNG pattern/frames" diventano "Esporta…" con finestre native; in più "Salva in libreria", "Apri / Salva /
Esporta timeline". L'SVG importato viene rasterizzato a 1024 px, le immagini alla loro risoluzione (fino a
4096 px), con la trasparenza. F5/Ctrl+R non ricaricano la pagina (si perderebbe il lavoro).

`window.ModulorLibrary` espone elenco, anteprime, caricamento, rinomina ed eliminazione dei moduli e l'elenco
delle timeline, pronti per il futuro pannello della libreria.

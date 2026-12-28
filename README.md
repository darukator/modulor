# Modulor Desktop

**Editor Modulor come applicazione portatile per Windows e macOS**, basata su Tauri.


L'applicazione utilizza lo stesso editor della versione web: `web/Modulor.html` rimane l'unica fonte dell'interfaccia. La versione desktop aggiunge le funzionalità che un browser non può gestire direttamente, tra cui la cartella Library, i salvataggi atomici, le timeline `.modulor` e le finestre di dialogo native.

---

## Indice

- [Installazione](#installazione)
- [Panoramica del progetto](#panoramica-del-progetto)
- [Struttura dei file](#struttura-dei-file)
- [Funzionamento](#funzionamento)
  - [Library e gestione dei dati](#library-e-gestione-dei-dati)
  - [Configurazioni](#configurazioni)
  - [Scritture atomiche](#scritture-atomiche)
  - [Timeline `.modulor`](#timeline-modulor)
  - [Chiusura dell'applicazione](#chiusura-dellapplicazione)

---

## Installazione 

Non richiede installazione: lo ZIP contiene già l'applicazione e i file necessari per utilizzarla. È sufficiente estrarre l'archivio e avviare Modulor dalla cartella estratta.


---

## Panoramica del progetto

Modulor Desktop distribuisce l'editor come applicazione portatile. L'interfaccia è condivisa con la versione web, ma offre alcune funzionalità in più:

- archiviazione locale dei moduli e delle configurazioni;
- recupero quando la cartella Library non è accessibile;
- salvataggi verificati e atomici;
- apertura, salvataggio ed esportazione delle timeline;

## Struttura dei file

```text
web/
└── Modulor.html          editor: unica fonte dell'interfaccia

tools/
├── sync-ui.mjs           genera ui/index.html da web/Modulor.html
├── package-windows.ps1   crea il pacchetto portatile per Windows
└── package-macos.sh      crea il pacchetto portatile per macOS

ui/
├── desktop.js            ponte tra editor e app desktop
├── index.html            interfaccia generata
└── fonts/                Instrument Sans (OFL), disponibile offline

src-tauri/
└── src/lib.rs            gestione Library, scritture, PNG e archivi .modulor

dist-template/
└── LEGGIMI.txt           file incluso nello ZIP

.github/
└── workflows/            build automatica dei pacchetti per Windows e macOS
```

`tools/sync-ui.mjs` genera `ui/index.html` a partire da `web/Modulor.html`, includendo i font locali e l'avvio dopo `desktop.js`.

> [!IMPORTANT]
> Per aggiornare l'editor, modifica `web/Modulor.html`: è l'unica fonte dell'interfaccia. Poi esegui `npm run sync-ui` per rigenerare `ui/index.html`.

---

## Funzionamento

### Library e gestione dei dati

All'avvio, Rust cerca una cartella `Library` accanto all'applicazione (su macOS, accanto a `Modulor.app`).

Se la cartella è disponibile, crea le sottocartelle:

```text
Library/
├── Tiles/
├── Configurations/
└── Timelines/
```

L'app prova anche a scrivere realmente nella cartella, creando e poi cancellando un file di test.

Se la scrittura non è possibile, prima di avviare l'editor viene mostrata una finestra di recupero con tre possibilità:

1. **Cartella consigliata:** usa la cartella dati dell'utente.
   - Windows: `%APPDATA%\Modulor\Library`
   - macOS: `~/Library/Application Support/Modulor/Library`
2. **Scegli un'altra cartella:** la cartella viene verificata prima di essere accettata.
3. **Annulla:** chiude la procedura, così puoi spostare l'intera cartella Modulor.

La scelta viene salvata in `posizione-library.json`, nella cartella dati dell'utente.

Non ci sono cambi di posizione silenziosi: se la cartella selezionata non è più scrivibile, l'app chiede nuovamente dove salvare. Nelle **Impostazioni** è inoltre disponibile un pulsante per tornare alla Library accanto all'applicazione.

### Configurazioni

Le configurazioni sono conservate in `Library/Configurations`:

| File | Contenuto |
|---|---|
| `settings.json` | Impostazioni |
| `rotations.json` | Rotazioni |
| `transitions.json` | Transizioni |

Ogni file contiene i campi `format`, `version`, `appVersion`, `savedAt` e `_info`, che descrive il contenuto.

L'editor legge e scrive i dati tramite `window.MODULOR_STORE`:

- nell'app desktop, i dati vengono gestiti dalla Library;
- nel browser, viene utilizzato `localStorage`.

Ogni modifica contrassegna il file come da salvare. Dopo **500 ms senza ulteriori modifiche**, il file viene scritto. Il salvataggio avviene anche quando la finestra perde il fuoco e prima della chiusura dell'app.

Gestione dei file non standard:

- un file illeggibile viene messo da parte con un nome del tipo `*.danneggiato-<data>`;
- un file creato da una versione più recente viene letto, ma non sovrascritto;
- le future conversioni di formato vanno implementate in `MIGRATE`, dentro `desktop.js`.

### Scritture atomiche

Tutti i file — configurazioni, moduli, timeline ed esportazioni — vengono salvati con una procedura atomica:

1. Il contenuto viene scritto in un file temporaneo nella stessa cartella.
2. Il file viene sincronizzato su disco.
3. Il contenuto viene riletto e verificato.
4. Solo se la verifica riesce, il file temporaneo viene rinominato al posto del precedente.

Le verifiche dipendono dal tipo di file:

- **JSON:** deve essere valido;
- **PNG:** deve avere una firma PNG valida;
- **Archivio `.modulor`:** deve essere apribile e contenere tutte le parti previste.

Se un passaggio fallisce:

- il file precedente rimane intatto;
- il file temporaneo viene eliminato;
- l'interfaccia non segnala il salvataggio come completato;
- il lavoro resta disponibile in memoria.

### Timeline `.modulor`

Le timeline vengono salvate in archivi ZIP con estensione `.modulor`.

Struttura dell'archivio:

```text
progetto.modulor
├── manifest.json
├── tile/
│   └── source.png
├── timeline/
│   └── frames.json
└── preview/
    └── thumbnail.png
```

La versione iniziale del formato è `formatVersion: 1`.

- Un progetto creato con una versione più recente viene rifiutato con una spiegazione, senza modificare il file.
- Le conversioni dei formati precedenti vanno implementate in `MIGRATE_PROJECT`.
- Le transizioni a scorrimento vengono salvate per nome e variante.
- Le transizioni a maschera vengono salvate mantenendo l'ordine completo.

### Chiusura dell'applicazione

La chiusura tramite **X** o `Cmd + Q` passa dall'interfaccia.

Prima di chiudere, l'app:

1. prova a salvare le configurazioni in sospeso;
2. se il salvataggio non riesce, propone il recupero oppure **Chiudi senza salvare**;
3. avvisa se il modulo o la timeline non sono stati salvati.

Se l'interfaccia non risponde, l'applicazione può comunque chiudersi normalmente.

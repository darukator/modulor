//! Modulor desktop: tutto ciò che il browser non sa fare da solo.
//!
//! - trova la cartella `Library` accanto all'app (anche se la cartella Modulor viene spostata),
//!   controlla che sia scrivibile e, solo se l'utente lo sceglie, usa una posizione alternativa;
//! - scrive ogni file in modo atomico (file temporaneo -> verifica -> sostituzione), così un
//!   salvataggio fallito non lascia mai file a metà e non distrugge il salvataggio precedente;
//! - configurazioni JSON, moduli PNG in `Library/Tiles`, progetti `.modulor` (ZIP) in `Library/Timelines`;
//! - esportazioni PNG / .modulor in qualsiasi cartella scelta dall'utente.

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::Serialize;
use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;
use tauri::{Emitter, Manager, RunEvent, State};

const SUBDIRS: [&str; 4] = ["Tiles", "Configurations", "Timelines", "Frames"];
const PNG_SIG: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
static SEQ: AtomicU64 = AtomicU64::new(0);
/// l'interfaccia è pronta a gestire la chiusura (salvataggi in sospeso, lavoro non salvato)
static FRONTEND_READY: AtomicBool = AtomicBool::new(false);
/// l'interfaccia ha confermato che si può uscire
static QUIT_OK: AtomicBool = AtomicBool::new(false);

/* ------------------------------------------------------------------ stato della Library */

struct Lib {
    /// cartella Library in uso (None = nessuna cartella scrivibile: si lavora solo in memoria)
    active: Option<PathBuf>,
    /// Library accanto all'app (posizione preferita)
    portable: PathBuf,
    /// cartella alternativa scelta in passato dall'utente (ricordata in `memo`)
    remembered: Option<PathBuf>,
    /// alternativa proposta: la cartella dati dell'utente del sistema operativo
    suggested: PathBuf,
    /// file in cui si ricorda l'alternativa scelta
    memo: PathBuf,
    /// macOS sta eseguendo l'app da una copia temporanea di sola lettura (App Translocation)
    translocated: bool,
    problem: Option<String>,
    notice: Option<String>,
}
struct AppState(Mutex<Lib>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LibInfo {
    active: Option<String>,
    portable: String,
    using_alternative: bool,
    portable_writable: Option<bool>,
    suggested: String,
    translocated: bool,
    problem: Option<String>,
    notice: Option<String>,
    platform: String,
    app_version: String,
}

fn s(p: &Path) -> String {
    p.to_string_lossy().to_string()
}
fn io(ctx: &str, e: impl std::fmt::Display) -> String {
    format!("{ctx}: {e}")
}

/// Cartella che contiene l'app: su Windows quella di Modulor.exe, su macOS quella che contiene Modulor.app.
fn portable_root() -> PathBuf {
    let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("."));
    #[cfg(target_os = "macos")]
    for a in exe.ancestors() {
        if a.extension().map(|e| e.eq_ignore_ascii_case("app")).unwrap_or(false) {
            if let Some(p) = a.parent() {
                return p.to_path_buf();
            }
        }
    }
    exe.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| PathBuf::from("."))
}

/// Crea le sottocartelle e verifica davvero di poter scrivere (file di prova, poi cancellato).
fn prepare(lib: &Path) -> Result<(), String> {
    for d in SUBDIRS {
        fs::create_dir_all(lib.join(d)).map_err(|e| io(&format!("Impossibile creare {}", s(&lib.join(d))), e))?;
    }
    for d in ["", "Configurations"] {
        let dir = if d.is_empty() { lib.to_path_buf() } else { lib.join(d) };
        let t = dir.join(format!(".modulor-prova-{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::SeqCst)));
        let w = (|| -> std::io::Result<Vec<u8>> {
            let mut f = fs::File::create(&t)?;
            f.write_all(b"modulor")?;
            f.sync_all()?;
            drop(f);
            fs::read(&t)
        })();
        let _ = fs::remove_file(&t);
        match w {
            Ok(b) if b == b"modulor" => {}
            Ok(_) => return Err(format!("La prova di scrittura in {} non ha dato il risultato atteso", s(&dir))),
            Err(e) => return Err(io(&format!("Nessun permesso di scrittura in {}", s(&dir)), e)),
        }
    }
    Ok(())
}

fn read_memo(memo: &Path) -> Option<PathBuf> {
    let t = fs::read_to_string(memo).ok()?;
    let v: serde_json::Value = serde_json::from_str(&t).ok()?;
    v.get("library")?.as_str().map(PathBuf::from)
}

fn init_lib(app: &tauri::AppHandle) -> Lib {
    let portable = portable_root().join("Library");
    let base = app
        .path()
        .data_dir()
        .map(|d| d.join("Modulor"))
        .unwrap_or_else(|_| std::env::temp_dir().join("Modulor"));
    let memo = base.join("posizione-library.json");
    let remembered = read_memo(&memo);
    let mut lib = Lib {
        active: None,
        translocated: s(&portable).contains("/AppTranslocation/"),
        portable,
        remembered: remembered.clone(),
        suggested: base.join("Library"),
        memo,
        problem: None,
        notice: None,
    };
    // Nessun passaggio silenzioso tra posizioni: se l'utente aveva scelto un'alternativa si usa quella;
    // se non è più scrivibile si chiede di nuovo, anche se la Library accanto all'app funzionerebbe.
    if let Some(r) = remembered {
        match prepare(&r) {
            Ok(()) => lib.active = Some(r),
            Err(e) => lib.problem = Some(format!("La cartella scelta in precedenza non è più scrivibile. {e}")),
        }
    } else {
        match prepare(&lib.portable) {
            Ok(()) => lib.active = Some(lib.portable.clone()),
            Err(e) => lib.problem = Some(e),
        }
    }
    lib
}

fn info(l: &Lib, check_portable: bool) -> LibInfo {
    let using_alternative = l.active.as_ref().map(|a| a != &l.portable).unwrap_or(false);
    LibInfo {
        active: l.active.as_deref().map(s),
        portable: s(&l.portable),
        using_alternative,
        portable_writable: if check_portable && using_alternative { Some(prepare(&l.portable).is_ok()) } else { None },
        suggested: s(&l.suggested),
        translocated: l.translocated,
        problem: l.problem.clone(),
        notice: l.notice.clone(),
        platform: std::env::consts::OS.to_string(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
    }
}

fn active(st: &State<AppState>) -> Result<PathBuf, String> {
    st.0.lock().unwrap().active.clone().ok_or_else(|| "NOLIB".to_string())
}

/* ------------------------------------------------------------------ scrittura atomica */

/// Scrive in un file temporaneo nella stessa cartella, lo verifica, poi sostituisce il file finale.
/// Se qualcosa va storto il file precedente resta intatto e il temporaneo viene rimosso.
fn atomic_write(path: &Path, bytes: &[u8], check: &dyn Fn(&Path) -> Result<(), String>) -> Result<(), String> {
    let dir = path.parent().ok_or("Percorso non valido")?;
    let name = path.file_name().ok_or("Percorso non valido")?.to_string_lossy().to_string();
    let tmp = dir.join(format!(".{name}.{}-{}.tmp", std::process::id(), SEQ.fetch_add(1, Ordering::SeqCst)));
    let r = (|| -> Result<(), String> {
        let mut f = fs::File::create(&tmp).map_err(|e| io(&format!("Impossibile scrivere in {}", s(dir)), e))?;
        f.write_all(bytes).map_err(|e| io("Scrittura interrotta", e))?;
        f.sync_all().map_err(|e| io("Scrittura non completata", e))?;
        drop(f);
        let back = fs::metadata(&tmp).map_err(|e| io("Verifica non riuscita", e))?;
        if back.len() != bytes.len() as u64 {
            return Err("Il file scritto non ha la dimensione attesa".into());
        }
        check(&tmp)?;
        fs::rename(&tmp, path).map_err(|e| io(&format!("Impossibile sostituire {}", s(path)), e))
    })();
    if r.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    r
}
fn check_json(p: &Path) -> Result<(), String> {
    let t = fs::read_to_string(p).map_err(|e| io("Verifica non riuscita", e))?;
    serde_json::from_str::<serde_json::Value>(&t).map(|_| ()).map_err(|e| io("JSON non valido", e))
}
fn check_png(p: &Path) -> Result<(), String> {
    let mut h = [0u8; 8];
    fs::File::open(p).and_then(|mut f| f.read_exact(&mut h)).map_err(|e| io("Verifica non riuscita", e))?;
    if h == PNG_SIG { Ok(()) } else { Err("Il file scritto non è un PNG valido".into()) }
}
fn check_project(p: &Path) -> Result<(), String> {
    read_project(p).map(|_| ())
}
fn no_check(_: &Path) -> Result<(), String> {
    Ok(())
}

/* ------------------------------------------------------------------ nomi sicuri */

fn clean_name(n: &str) -> Result<String, String> {
    let t: String = n.chars().filter(|c| !c.is_control() && !r#"<>:"/\|?*"#.contains(*c)).collect();
    let mut t = t.trim().trim_matches('.').trim().to_string();
    if t.chars().count() > 80 {
        t = t.chars().take(80).collect::<String>().trim().to_string();
    }
    if t.is_empty() {
        return Err("Nome non valido".into());
    }
    let up = t.to_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "LPT1", "LPT2", "LPT3"];
    if reserved.contains(&up.as_str()) {
        t = format!("_{t}");
    }
    Ok(t)
}
/// Un file dentro una sottocartella della Library: niente separatori, niente "..".
fn in_dir(dir: &Path, file: &str) -> Result<PathBuf, String> {
    if file.is_empty() || file.contains('/') || file.contains('\\') || file.contains("..") || file.contains(':') {
        return Err("Nome di file non valido".into());
    }
    Ok(dir.join(file))
}
fn config_name_ok(n: &str) -> bool {
    n.ends_with(".json") && n.len() < 64 && n.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '.')
}
fn mtime(m: &fs::Metadata) -> u64 {
    m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0)
}
fn b64(data: &str) -> Result<Vec<u8>, String> {
    B64.decode(data.trim()).map_err(|e| io("Dati non validi", e))
}

/* ------------------------------------------------------------------ comandi: Library */

#[tauri::command]
fn library_info(st: State<AppState>) -> LibInfo {
    info(&st.0.lock().unwrap(), true)
}

/// L'utente ha scelto un'altra posizione: si prova davvero a scriverci prima di accettarla.
#[tauri::command]
fn library_choose(path: String, st: State<AppState>) -> Result<LibInfo, String> {
    let mut l = st.0.lock().unwrap();
    let p = PathBuf::from(&path);
    if !p.is_dir() {
        fs::create_dir_all(&p).map_err(|e| io(&format!("Impossibile creare {}", s(&p)), e))?;
    }
    // la cartella consigliata o una Library esistente si usano così come sono;
    // qualsiasi altra cartella (Documenti, Scrivania...) riceve una sottocartella "Modulor Library"
    let direct = p == l.suggested || p == l.portable || p.join("Configurations").is_dir() || p.join("Tiles").is_dir();
    let target = if direct { p } else { p.join("Modulor Library") };
    prepare(&target)?;
    l.notice = None;
    if target == l.portable {
        let _ = fs::remove_file(&l.memo);
        l.remembered = None;
    } else {
        let doc = serde_json::json!({
            "info": "Cartella Library scelta in Modulor perché quella accanto all'app non era scrivibile.",
            "library": s(&target)
        });
        let saved = l.memo.parent().map(fs::create_dir_all).transpose().ok().and_then(|_| {
            atomic_write(&l.memo, serde_json::to_string_pretty(&doc).unwrap().as_bytes(), &check_json).ok()
        });
        if saved.is_none() {
            l.notice = Some("Modulor userà questa cartella finché resta aperto, ma non è riuscito a ricordarla per i prossimi avvii.".into());
        }
        l.remembered = Some(target.clone());
    }
    l.active = Some(target);
    l.problem = None;
    Ok(info(&l, true))
}

/// Torna alla Library accanto all'app (solo su richiesta esplicita dalle Impostazioni).
#[tauri::command]
fn library_use_portable(st: State<AppState>) -> Result<LibInfo, String> {
    let mut l = st.0.lock().unwrap();
    prepare(&l.portable)?;
    let _ = fs::remove_file(&l.memo);
    l.remembered = None;
    l.active = Some(l.portable.clone());
    l.problem = None;
    l.notice = None;
    Ok(info(&l, true))
}

/* ------------------------------------------------------------------ comandi: configurazioni */

#[tauri::command]
fn config_read(name: String, st: State<AppState>) -> Result<Option<String>, String> {
    if !config_name_ok(&name) {
        return Err("Nome di configurazione non valido".into());
    }
    let p = active(&st)?.join("Configurations").join(&name);
    match fs::read_to_string(&p) {
        Ok(t) => Ok(Some(t)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(io(&format!("Impossibile leggere {}", s(&p)), e)),
    }
}

#[tauri::command]
async fn config_write(name: String, content: String, st: State<'_, AppState>) -> Result<(), String> {
    if !config_name_ok(&name) {
        return Err("Nome di configurazione non valido".into());
    }
    serde_json::from_str::<serde_json::Value>(&content).map_err(|e| io("JSON non valido", e))?;
    let dir = active(&st)?.join("Configurations");
    fs::create_dir_all(&dir).map_err(|e| io(&format!("Impossibile creare {}", s(&dir)), e))?;
    atomic_write(&dir.join(&name), content.as_bytes(), &check_json)
}

/// Un file di configurazione illeggibile non viene sovrascritto: lo si mette da parte con un altro nome.
#[tauri::command]
fn config_set_aside(name: String, st: State<AppState>) -> Result<String, String> {
    if !config_name_ok(&name) {
        return Err("Nome di configurazione non valido".into());
    }
    let dir = active(&st)?.join("Configurations");
    let stamp = std::time::SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let to = dir.join(format!("{}.danneggiato-{stamp}", name.trim_end_matches(".json")));
    fs::rename(dir.join(&name), &to).map_err(|e| io("Impossibile mettere da parte il file danneggiato", e))?;
    Ok(s(&to))
}

/* ------------------------------------------------------------------ comandi: moduli (Library/Tiles) */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TileEntry {
    name: String,
    file: String,
    path: String,
    size: u64,
    modified: u64,
}
fn tile_entry(p: &Path) -> Option<TileEntry> {
    let m = fs::metadata(p).ok()?;
    Some(TileEntry {
        name: p.file_stem()?.to_string_lossy().to_string(),
        file: p.file_name()?.to_string_lossy().to_string(),
        path: s(p),
        size: m.len(),
        modified: mtime(&m),
    })
}

#[tauri::command]
async fn tiles_list(st: State<'_, AppState>) -> Result<Vec<TileEntry>, String> {
    let dir = active(&st)?.join("Tiles");
    let mut v: Vec<TileEntry> = fs::read_dir(&dir)
        .map_err(|e| io(&format!("Impossibile leggere {}", s(&dir)), e))?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().map(|x| x.eq_ignore_ascii_case("png")).unwrap_or(false))
        .filter(|p| !p.file_name().map(|n| n.to_string_lossy().starts_with('.')).unwrap_or(true))
        .filter_map(|p| tile_entry(&p))
        .collect();
    v.sort_by(|a, b| b.modified.cmp(&a.modified));
    Ok(v)
}

/// Salva un modulo (PNG). Se esiste già e `overwrite` è falso risponde "EXISTS".
#[tauri::command]
async fn tile_save(name: String, png: String, overwrite: bool, st: State<'_, AppState>) -> Result<TileEntry, String> {
    let bytes = b64(&png)?;
    if bytes.len() < 8 || bytes[..8] != PNG_SIG {
        return Err("Il modulo deve essere un PNG".into());
    }
    let p = active(&st)?.join("Tiles").join(format!("{}.png", clean_name(&name)?));
    if p.exists() && !overwrite {
        return Err("EXISTS".into());
    }
    atomic_write(&p, &bytes, &check_png)?;
    tile_entry(&p).ok_or_else(|| "Modulo salvato ma non leggibile".into())
}

#[tauri::command]
async fn tile_read(file: String, st: State<'_, AppState>) -> Result<String, String> {
    let p = in_dir(&active(&st)?.join("Tiles"), &file)?;
    fs::read(&p).map(|b| B64.encode(b)).map_err(|e| io(&format!("Impossibile leggere {}", s(&p)), e))
}

#[tauri::command]
fn tile_delete(file: String, st: State<AppState>) -> Result<(), String> {
    let p = in_dir(&active(&st)?.join("Tiles"), &file)?;
    fs::remove_file(&p).map_err(|e| io(&format!("Impossibile eliminare {}", s(&p)), e))
}

#[tauri::command]
fn tile_rename(file: String, name: String, st: State<AppState>) -> Result<TileEntry, String> {
    let dir = active(&st)?.join("Tiles");
    let from = in_dir(&dir, &file)?;
    let to = dir.join(format!("{}.png", clean_name(&name)?));
    if to.exists() && to != from {
        return Err("EXISTS".into());
    }
    fs::rename(&from, &to).map_err(|e| io("Impossibile rinominare il modulo", e))?;
    tile_entry(&to).ok_or_else(|| "Modulo rinominato ma non leggibile".into())
}

/* ------------------------------------------------------------------ comandi: timeline (.modulor) */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Project {
    manifest: String,
    frames: String,
    tile: String,
    thumb: Option<String>,
    path: String,
}

fn read_entry(z: &mut zip::ZipArchive<fs::File>, name: &str) -> Result<Vec<u8>, String> {
    let mut f = z.by_name(name).map_err(|_| format!("Nel progetto manca {name}"))?;
    let mut v = Vec::new();
    f.read_to_end(&mut v).map_err(|e| io(&format!("Impossibile leggere {name}"), e))?;
    Ok(v)
}
fn read_project(p: &Path) -> Result<Project, String> {
    let f = fs::File::open(p).map_err(|e| io(&format!("Impossibile aprire {}", s(p)), e))?;
    let mut z = zip::ZipArchive::new(f).map_err(|_| "Il file non è un progetto Modulor valido (archivio danneggiato)".to_string())?;
    let manifest = String::from_utf8(read_entry(&mut z, "manifest.json")?).map_err(|_| "manifest.json non è testo valido")?;
    serde_json::from_str::<serde_json::Value>(&manifest).map_err(|e| io("manifest.json non valido", e))?;
    let frames = String::from_utf8(read_entry(&mut z, "timeline/frames.json")?).map_err(|_| "frames.json non è testo valido")?;
    serde_json::from_str::<serde_json::Value>(&frames).map_err(|e| io("frames.json non valido", e))?;
    let tile = read_entry(&mut z, "tile/source.png")?;
    if tile.len() < 8 || tile[..8] != PNG_SIG {
        return Err("Il modulo dentro il progetto non è un PNG valido".into());
    }
    let thumb = read_entry(&mut z, "preview/thumbnail.png").ok().map(|b| B64.encode(b));
    Ok(Project { manifest, frames, tile: B64.encode(tile), thumb, path: s(p) })
}
fn build_project(manifest: &str, frames: &str, tile: &[u8], thumb: Option<&[u8]>) -> Result<Vec<u8>, String> {
    use zip::write::SimpleFileOptions;
    let z = |e: zip::result::ZipError| io("Impossibile creare il progetto", e);
    let text = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let png = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    w.start_file("manifest.json", text).map_err(z)?;
    w.write_all(manifest.as_bytes()).map_err(|e| io("Scrittura", e))?;
    w.start_file("tile/source.png", png).map_err(z)?;
    w.write_all(tile).map_err(|e| io("Scrittura", e))?;
    w.start_file("timeline/frames.json", text).map_err(z)?;
    w.write_all(frames.as_bytes()).map_err(|e| io("Scrittura", e))?;
    if let Some(t) = thumb {
        w.start_file("preview/thumbnail.png", png).map_err(z)?;
        w.write_all(t).map_err(|e| io("Scrittura", e))?;
    }
    Ok(w.finish().map_err(z)?.into_inner())
}

/// Salva un progetto: in `Library/Timelines/<name>.modulor` oppure, se c'è `path`, in quel file (esportazione).
#[tauri::command]
async fn timeline_write(
    path: Option<String>,
    name: Option<String>,
    overwrite: bool,
    manifest: String,
    frames: String,
    tile: String,
    thumb: Option<String>,
    st: State<'_, AppState>,
) -> Result<String, String> {
    serde_json::from_str::<serde_json::Value>(&manifest).map_err(|e| io("manifest non valido", e))?;
    serde_json::from_str::<serde_json::Value>(&frames).map_err(|e| io("timeline non valida", e))?;
    let tile = b64(&tile)?;
    if tile.len() < 8 || tile[..8] != PNG_SIG {
        return Err("Il modulo della timeline deve essere un PNG".into());
    }
    let thumb = match thumb { Some(t) => Some(b64(&t)?), None => None };
    let dest = match path {
        Some(p) => PathBuf::from(p),
        None => {
            let n = clean_name(name.as_deref().unwrap_or("Timeline"))?;
            active(&st)?.join("Timelines").join(format!("{n}.modulor"))
        }
    };
    if dest.exists() && !overwrite {
        return Err("EXISTS".into());
    }
    let bytes = build_project(&manifest, &frames, &tile, thumb.as_deref())?;
    atomic_write(&dest, &bytes, &check_project)?;
    Ok(s(&dest))
}

#[tauri::command]
async fn timeline_read(path: String) -> Result<Project, String> {
    read_project(Path::new(&path))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TimelineEntry {
    name: String,
    file: String,
    path: String,
    modified: u64,
    thumb: Option<String>,
    manifest: Option<String>,
}

#[tauri::command]
async fn timelines_list(st: State<'_, AppState>) -> Result<Vec<TimelineEntry>, String> {
    let dir = active(&st)?.join("Timelines");
    let mut v: Vec<TimelineEntry> = fs::read_dir(&dir)
        .map_err(|e| io(&format!("Impossibile leggere {}", s(&dir)), e))?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().map(|x| x.eq_ignore_ascii_case("modulor")).unwrap_or(false))
        .filter(|p| !p.file_name().map(|n| n.to_string_lossy().starts_with('.')).unwrap_or(true))
        .map(|p| {
            let (thumb, manifest) = match read_project(&p) {
                Ok(pr) => (pr.thumb, Some(pr.manifest)),
                Err(_) => (None, None),
            };
            TimelineEntry {
                name: p.file_stem().map(|x| x.to_string_lossy().to_string()).unwrap_or_default(),
                file: p.file_name().map(|x| x.to_string_lossy().to_string()).unwrap_or_default(),
                path: s(&p),
                modified: fs::metadata(&p).map(|m| mtime(&m)).unwrap_or(0),
                thumb,
                manifest,
            }
        })
        .collect();
    v.sort_by(|a, b| b.modified.cmp(&a.modified));
    Ok(v)
}

#[tauri::command]
fn timeline_delete(file: String, st: State<AppState>) -> Result<(), String> {
    let p = in_dir(&active(&st)?.join("Timelines"), &file)?;
    fs::remove_file(&p).map_err(|e| io(&format!("Impossibile eliminare {}", s(&p)), e))
}

/* ------------------------------------------------------------------ comandi: esportazioni */

/// Scrive un file esportato (PNG) dove ha scelto l'utente, sempre in modo atomico.
#[tauri::command]
async fn export_write(path: String, data: String) -> Result<String, String> {
    let bytes = b64(&data)?;
    let p = PathBuf::from(&path);
    if let Some(d) = p.parent() { fs::create_dir_all(d).map_err(|e| io("Impossibile creare la cartella", e))?; }
    let png = p.extension().map(|e| e.eq_ignore_ascii_case("png")).unwrap_or(false);
    let check: &dyn Fn(&Path) -> Result<(), String> = if png { &check_png } else { &no_check };
    atomic_write(&p, &bytes, check)?;
    Ok(s(&p))
}

#[tauri::command]
fn dir_writable(path: String) -> bool {
    let d = PathBuf::from(path);
    let t = d.join(format!(".modulor-prova-{}", std::process::id()));
    let ok = fs::write(&t, b"x").is_ok();
    let _ = fs::remove_file(&t);
    ok
}

/* ------------------------------------------------------------------ chiusura */

#[tauri::command]
fn frontend_ready() {
    FRONTEND_READY.store(true, Ordering::SeqCst);
}

/// Chiamato dall'interfaccia dopo aver salvato (o dopo che l'utente ha scelto di chiudere comunque).
#[tauri::command]
fn app_quit(app: tauri::AppHandle) {
    QUIT_OK.store(true, Ordering::SeqCst);
    app.exit(0);
}

/* ------------------------------------------------------------------ avvio */

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let lib = init_lib(app.handle());
            app.manage(AppState(Mutex::new(lib)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            library_info,
            library_choose,
            library_use_portable,
            config_read,
            config_write,
            config_set_aside,
            tiles_list,
            tile_save,
            tile_read,
            tile_delete,
            tile_rename,
            timeline_write,
            timeline_read,
            timelines_list,
            timeline_delete,
            export_write,
            dir_writable,
            frontend_ready,
            app_quit
        ])
        .build(tauri::generate_context!())
        .expect("errore all'avvio di Modulor")
        .run(|app, event| {
            // Cmd+Q su macOS (o una chiusura dal sistema): prima l'interfaccia salva ciò che è in sospeso.
            // Se l'interfaccia non risponde (FRONTEND_READY falso) si esce normalmente, così l'app non resta mai bloccata.
            if let RunEvent::ExitRequested { api, code, .. } = event {
                if code.is_none() && FRONTEND_READY.load(Ordering::SeqCst) && !QUIT_OK.load(Ordering::SeqCst) {
                    if app.get_webview_window("main").is_some() {
                        api.prevent_exit();
                        let _ = app.emit("modulor-quit-requested", ());
                    }
                }
            }
        });
}

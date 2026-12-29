// Genera ui/index.html dalla versione web di Modulor (web/Modulor.html), che resta l'unica fonte dell'editor.
// Cambia solo tre cose: font locali (offline), il codice dell'editor parte dopo desktop.js, desktop.js incluso.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let s = readFileSync(join(root, 'web', 'Modulor.html'), 'utf8');
const swap = (re, to, what) => {
  const m = s.match(re);
  if (!m) { console.error('sync-ui: non trovo ' + what + ' in web/Modulor.html'); process.exit(1); }
  s = s.replace(re, to);
};
swap(/<link href="https:\/\/fonts\.googleapis\.com[^>]*>/, '<link rel="stylesheet" href="fonts/fonts.css">', 'il link ai font');
swap(/<script>\s*const SRC=/, '<script type="text/modulor" id="appsrc">\nconst SRC=', 'lo script principale');
swap(/<\/head>/, '<script src="desktop.js"></script>\n</head>', '</head>');
// differenze della sola app: guida con la libreria, pulsante "Salva modulo"
const guida = readFileSync(join(root, 'tools', 'guida-desktop.html'), 'utf8');
swap(/<p>Nel layout[\s\S]*?(?=<\/div><\/dialog>)/, () => guida, 'la guida');
swap(/id="savet" hidden/, 'id="savet"', 'il pulsante Salva modulo');
swap(/\$\('savem'\)\.hidden=a;/, "$$('savem').hidden=a;$$('savet').hidden=a;", 'il cambio di layout');
writeFileSync(join(root, 'ui', 'index.html'), s);
console.log('ui/index.html aggiornato');

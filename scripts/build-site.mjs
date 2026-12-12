// Builds what GitHub Pages serves from this repository: gallery.json (made from sets/), the sets themselves, removed.json
// and a plain index.html without scripts. Usage: node scripts/build-site.mjs <out>   (default _site)
import { mkdirSync, cpSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { buildGallery, readSets } from './lib/gallery.mjs';
import { GALLERY_URL } from './lib/config.mjs';

const root = process.cwd();
const out = process.argv[2] || '_site';
mkdirSync(join(out, 'sets'), { recursive: true });
const gallery = buildGallery(readSets(join(root, 'sets')));
writeFileSync(join(out, 'gallery.json'), JSON.stringify(gallery) + '\n');
if (existsSync(join(root, 'sets'))) cpSync(join(root, 'sets'), join(out, 'sets'), { recursive: true, filter: s => !s.endsWith('.gitkeep') });
writeFileSync(join(out, 'removed.json'), existsSync(join(root, 'removed.json')) ? JSON.stringify(JSON.parse(readFileSync(join(root, 'removed.json'), 'utf8'))) + '\n' : '[]\n');
writeFileSync(join(out, '.nojekyll'), '');
writeFileSync(join(out, 'index.html'), `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="robots" content="noindex"><title>Данные галереи наборов Papka</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;color:#0f172a}a{color:#2563eb}</style></head>
<body><h1>Данные галереи наборов Papka</h1>
<p>Здесь лежат файлы, из которых собирается <a href="${GALLERY_URL}">галерея наборов ссылок</a>: gallery.json, наборы в папке sets/ и журнал снятых наборов removed.json.</p>
<p>Наборов сейчас: ${gallery.count}.</p></body></html>
`);
console.log(`${out}: gallery.json with ${gallery.count} sets`);

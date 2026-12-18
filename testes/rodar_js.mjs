// Roda o núcleo JavaScript (sem navegador): lê a consulta e as portarias como se fossem enviadas por upload.
// Uso: node testes/rodar_js.mjs <pasta com consulta_siout.csv e portarias_fisicas.xlsx> <casos.json> <saida.json>
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { Repositorio } from '../docs/js/nucleo/dados.js';
import { calcularBalanco } from '../docs/js/nucleo/balanco.js';
import { lerConsultaSiout, lerPortariasFisicasCsv, montarBase } from '../docs/js/nucleo/usos.js';

globalThis.XLSX = createRequire(import.meta.url)('../docs/vendor/xlsx/xlsx.full.min.js');
const [, , pasta, casosArq, saidaArq] = process.argv;
const regras = JSON.parse(await readFile(new URL('../docs/config/regras_balanco.json', import.meta.url)));
const repo = new Repositorio(new URL('../docs/dados/', import.meta.url).pathname, async (url) => JSON.parse(await readFile(url)));

let t = Date.now();
const siout = await lerConsultaSiout(new Blob([await readFile(`${pasta}/consulta_siout.csv`)]));
console.log(`consulta SIOUT lida em ${((Date.now() - t) / 1000).toFixed(1)} s:`, JSON.stringify(siout.meta));
t = Date.now();
const fisicas = await lerPortariasFisicasCsv(new Blob([await readFile(new URL('../docs/dados/portarias_fisicas.csv', import.meta.url).pathname)]));
console.log(`portarias físicas lidas em ${((Date.now() - t) / 1000).toFixed(1)} s:`, JSON.stringify(fisicas.meta));
const base = montarBase(siout, fisicas);

const { casos } = JSON.parse(await readFile(casosArq));
const saida = [];
t = Date.now();
for (const c of casos) {
  try {
    const r = await calcularBalanco(c, repo, regras, base);
    saida.push({ ok: true, resumo: r.resumo, n_alertas: r.alertas.length });
  } catch (e) {
    saida.push({ ok: false, erro: e.message });
  }
}
await writeFile(saidaArq, JSON.stringify(saida));
console.log(`${casos.length} casos em ${((Date.now() - t) / 1000).toFixed(1)} s`);

// Roda o núcleo JavaScript (sem navegador) lendo os dados direto do disco.
import { readFile, writeFile } from 'node:fs/promises';
import { Repositorio } from '../docs/js/nucleo/dados.js';
import { calcularBalanco } from '../docs/js/nucleo/balanco.js';

const [, , pastaDados, casosArq, saidaArq] = process.argv;
const regras = JSON.parse(await readFile(new URL('../docs/config/regras_balanco.json', import.meta.url)));
const repo = new Repositorio(pastaDados.replace(/\/?$/, '/'), async (url) => JSON.parse(await readFile(url)));
const { casos } = JSON.parse(await readFile(casosArq));
const saida = [];
const t0 = Date.now();
for (const c of casos) {
  try {
    const r = await calcularBalanco(c, repo, regras);
    saida.push({ ok: true, resumo: r.resumo, n_alertas: r.alertas.length });
  } catch (e) {
    saida.push({ ok: false, erro: e.message });
  }
}
await writeFile(saidaArq, JSON.stringify(saida));
console.log(`${casos.length} casos em ${((Date.now() - t0) / 1000).toFixed(1)} s`);

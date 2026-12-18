// Pior caso: pontos na foz das maiores bacias (muitas minibacias a montante), com a base enviada por upload.
// Uso: node testes/estresse.mjs <pasta com consulta_siout.csv e portarias_fisicas.xlsx>
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { Repositorio } from '../docs/js/nucleo/dados.js';
import { calcularBalanco } from '../docs/js/nucleo/balanco.js';
import { lerConsultaSiout, lerPortariasFisicasCsv, montarBase } from '../docs/js/nucleo/usos.js';

globalThis.XLSX = createRequire(import.meta.url)('../docs/vendor/xlsx/xlsx.full.min.js');
const pasta = process.argv[2];
const regras = JSON.parse(await readFile(new URL('../docs/config/regras_balanco.json', import.meta.url)));
const repo = new Repositorio(new URL('../docs/dados/', import.meta.url).pathname, async (u) => JSON.parse(await readFile(u)));
const base = montarBase(await lerConsultaSiout(new Blob([await readFile(`${pasta}/consulta_siout.csv`)])),
  await lerPortariasFisicasCsv(new Blob([await readFile(new URL('../docs/dados/portarias_fisicas.csv', import.meta.url).pathname)])));

const pontos = { 'Taquari-Antas': [-29.9405, -51.736], 'Baixo Jacuí': [-29.947, -51.312], Camaquã: [-31.2705, -51.7415], 'Mirim São Gonçalo': [-32.014, -52.43025] };
for (const [nome, [lat, lon]] of Object.entries(pontos)) {
  const t0 = Date.now();
  const r = await calcularBalanco({ latitude: lat, longitude: lon }, repo, regras, base);
  const t1 = Date.now();
  const t = r._montante.pecasPorTile;
  console.log(`${nome.padEnd(20)} minibacia ${r.resumo['2. Minibacia selecionada']}: ${r._montante.linhas.size} feições a montante em ${t.size} quadrículas, ` +
    `${r.resumo['9. Total de Usos Considerados']} usos, janeiro ${r.resumo['13. Vazão total demandada nas bacias a montante em janeiro (m³/s)']} m³/s | ${t1 - t0} ms`);
}

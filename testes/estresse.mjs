// Pior caso: pontos na foz das maiores bacias (muitas minibacias a montante).
import { readFile } from 'node:fs/promises';
import { Repositorio } from '../docs/js/nucleo/dados.js';
import { calcularBalanco, carregarAreaMontante } from '../docs/js/nucleo/balanco.js';
import { distanciaAoPoligono, quadriculasDaCaixa } from '../docs/js/nucleo/geometria.js';

const regras = JSON.parse(await readFile(new URL('../docs/config/regras_balanco.json', import.meta.url)));
const repo = new Repositorio('docs/dados/', async (u) => JSON.parse(await readFile(u)));
const indice = await repo.indice();

for (const cod of ['G040', 'G070', 'U050', 'L030', 'L040']) {
  const info = indice.bacias.find((b) => b.cod === cod);
  const tab = await repo.bacia(cod);
  let top = 0;
  for (let r = 0; r < tab.n; r++) if ((tab.area[r] ?? 0) > (tab.area[top] ?? 0)) top = r;
  // procura um ponto dentro da feição de maior área, varrendo uma grade na sua caixa
  const [x0, y0, x1, y1] = [tab.bb[4 * top] / 100, tab.bb[4 * top + 1] / 100, tab.bb[4 * top + 2] / 100, tab.bb[4 * top + 3] / 100];
  const feicoes = [];
  for (const [ix, iy] of quadriculasDaCaixa([x0, y0, x1, y1], indice.grade)) {
    for (const f of await repo.quadricula(ix, iy)) if (f.b === info.idx && f.row === top) feicoes.push(f);
  }
  let ponto = null;
  for (let i = 1; i < 40 && !ponto; i++) for (let j = 1; j < 40 && !ponto; j++) {
    const lon = x0 + ((x1 - x0) * i) / 40, lat = y0 + ((y1 - y0) * j) / 40;
    if (feicoes.some((f) => distanciaAoPoligono(lon, lat, f.polys).contem)) ponto = { lon, lat };
  }
  if (!ponto) { console.log(cod, 'sem ponto interior encontrado'); continue; }
  console.log('PONTO', cod, ponto.lat, ponto.lon);
  const t0 = Date.now();
  const r = await calcularBalanco({ latitude: ponto.lat, longitude: ponto.lon }, repo, regras);
  const t1 = Date.now();
  let poligonos = 0, quadriculas = 0;
  await carregarAreaMontante(repo, r, (polis) => { poligonos += polis.length; quadriculas++; });
  const t2 = Date.now();
  console.log(`${info.nome.padEnd(22)} minibacia ${r.resumo['2. Minibacia selecionada']}: área ${r.resumo['3. Área de Drenagem da Minibacia selecionada (km²)']} km², ` +
    `${r._montante.linhas.size} feições a montante, ${r.resumo['8. Total de Usos Considerados']} usos | cálculo ${t1 - t0} ms, área ${t2 - t1} ms (${quadriculas} quadrículas, ${poligonos} polígonos)`);
}

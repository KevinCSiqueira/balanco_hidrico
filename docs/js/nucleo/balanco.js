// Balanço hídrico por minibacia — mesma lógica do notebook do Colab, agora no navegador.
import { distanciaAoPoligono, quadriculaDoPonto, quadriculasDaCaixa } from './geometria.js';
import { ErroDeNegocio, emParalelo } from './dados.js';
import { Regras, normalizar } from './regras.js';
import { indexarBase, NOMES_CORRECAO } from './usos.js';

export const RAIO_MAX_M = 100;      // limites ligados à sobreposição de 0,0015° entre as quadrículas
export const TOLERANCIA_MAX_M = 100;

const alerta = (nivel, titulo, detalhe = '') => ({ nivel, titulo, detalhe });
const soDigitos = (v) => String(v ?? '').replace(/\D/g, '');
const arred = (v, casas) => (v === null || v === undefined || !Number.isFinite(v) ? null : Number(v.toFixed(casas)));
const numeroOuNulo = (v) => {
  const n = Number(String(v ?? '').trim().replace(',', '.'));
  return String(v ?? '').trim() === '' || !Number.isFinite(n) ? null : n;
};
const rotulo = (dic, i) => (dic[i] ? dic[i][0] : '');

export function validarParametros(p, indice) {
  const lat = numeroOuNulo(p.latitude), lon = numeroOuNulo(p.longitude);
  if (lat === null || lon === null) {
    throw new ErroDeNegocio('Informe latitude e longitude em graus decimais (ex.: -29.6073 e -56.4926).');
  }
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new ErroDeNegocio('Coordenadas fora do intervalo válido.');
  if (lat >= -58 && lat <= -48 && lon >= -35 && lon <= -26) {
    throw new ErroDeNegocio('Latitude e longitude parecem estar invertidas.');
  }
  const criterio = p.criterio_minibacia || 'contem';
  if (!['contem', 'maior_area'].includes(criterio)) throw new ErroDeNegocio('Critério de minibacia inválido.');
  const raio = numeroOuNulo(p.raio_candidatas_m) ?? 50;
  const tolerancia = numeroOuNulo(p.tolerancia_m) ?? 10;
  if (raio < 0 || raio > RAIO_MAX_M) throw new ErroDeNegocio(`O raio de candidatas deve estar entre 0 e ${RAIO_MAX_M} m.`);
  if (tolerancia < 0 || tolerancia > TOLERANCIA_MAX_M) {
    throw new ErroDeNegocio(`A tolerância deve estar entre 0 e ${TOLERANCIA_MAX_M} m.`);
  }
  const manual = numeroOuNulo(p.minibacia_manual);
  return { lat, lon, criterio, raio, tolerancia, manual: manual === null ? null : Math.round(manual), processo: String(p.processo || '').trim() };
}

/** Candidatas por distância: devolve { bacia: Map(idx -> [{row, dist, contem, f}]) } a partir da quadrícula do ponto. */
async function acharCandidatas(repo, indice, p) {
  const [ix, iy] = quadriculaDoPonto(p.lon, p.lat, indice.grade);
  const feicoes = await repo.quadricula(ix, iy);
  const porBacia = new Map();
  for (const f of feicoes) {
    const { dist, contem } = distanciaAoPoligono(p.lon, p.lat, f.polys);
    if (dist <= p.raio) {
      if (!porBacia.has(f.b)) porBacia.set(f.b, []);
      porBacia.get(f.b).push({ row: f.row, dist, contem, f });
    }
  }
  return porBacia;
}

function escolherMinibacia(cand, tab, criterio, manual) {
  if (manual !== null) return manual;
  if (criterio === 'maior_area') {
    let melhor = cand[0];
    for (const c of cand) if ((tab.area[c.row] ?? -Infinity) > (tab.area[melhor.row] ?? -Infinity)) melhor = c;
    return tab.mini[melhor.row];
  }
  const contem = cand.filter((c) => c.contem);
  const base = contem.length ? contem : [...cand].sort((a, b) => a.dist - b.dist);
  return tab.mini[base[0].row];
}

/** Menor distância (m) do ponto às peças (feições) de uma quadrícula; Infinity se nenhuma estiver a até `limite` m. */
function distanciaAsPecas(lon, lat, pecas, limite) {
  const m = limite / 80000 + 1e-9;      // graus; conservador nos dois eixos
  let melhor = Infinity;
  for (const pc of pecas) {
    const b = pc.bbox;
    if (lon < b[0] - m || lon > b[2] + m || lat < b[1] - m || lat > b[3] + m) continue;
    const d = distanciaAoPoligono(lon, lat, pc.polys).dist;
    if (d < melhor) { melhor = d; if (d === 0) break; }
  }
  return melhor;
}

/** Registros (índices) a até `tol` metros da área a montante, na quadrícula dada -> saida.set(indice, distância). */
function testarPontos(indices, tab, pecas, tol, saida) {
  for (const i of indices) {
    const d = distanciaAsPecas(tab.lo[i], tab.la[i], pecas, tol);
    if (d <= tol) saida.set(i, d);
  }
}

export async function calcularBalanco(params, repo, regrasJson, base, aoProgredir = () => {}) {
  const indice = await repo.indice();
  if (!base?.siout) throw new ErroDeNegocio('Carregue a consulta do SIOUT (arquivo .csv) antes de calcular o balanço.');
  const dic = base.dic;
  const p = validarParametros(params, indice);
  const regras = new Regras(regrasJson);
  const alertas = [];
  if (!base.fisicas) {
    alertas.push(alerta('aviso', 'Portarias físicas não carregadas',
      'Somente a consulta do SIOUT foi usada. Os usos autorizados por portaria física não estão na soma.'));
  }

  // 1) Bacia e minibacia -------------------------------------------------------
  aoProgredir('Localizando a minibacia…');
  const porBacia = await acharCandidatas(repo, indice, p);
  const idxBacias = [...porBacia.keys()].filter((b) => indice.bacias.some((x) => x.idx === b)).sort((a, b) => a - b);
  if (!idxBacias.length) {
    throw new ErroDeNegocio(`Ponto fora das bacias (nenhuma minibacia a até ${p.raio} m). Confira as coordenadas ou aumente o raio.`);
  }
  const infoBacia = indice.bacias.find((x) => x.idx === idxBacias[0]);
  const cand = porBacia.get(idxBacias[0]).sort((a, b) => a.row - b.row);
  aoProgredir(`Baixando a tabela da bacia ${infoBacia.nome}…`);
  const tab = await repo.bacia(infoBacia.cod);

  const mini = escolherMinibacia(cand, tab, p.criterio, p.manual);
  const minisCand = new Set(cand.map((c) => tab.mini[c.row]));
  if (minisCand.size > 1 && p.manual === null) {
    alertas.push(alerta('aviso', `Ponto próximo ao limite entre ${minisCand.size} minibacias`,
      `Foi usada a minibacia ${mini} (critério: '${p.criterio}'). O resultado depende dessa escolha: confira a posição ` +
      "do ponto no SIOUT/QGIS e, se necessário, force a minibacia na aba 'Minibacias candidatas'."));
  }

  const linhasMini = tab.porMini.get(mini);
  if (!linhasMini) throw new ErroDeNegocio(`A minibacia ${mini} não existe na bacia ${infoBacia.nome}.`);
  const infoCand = new Map(cand.map((c) => [c.row, c]));
  const ordenadas = [...linhasMini].sort((a, b) => {
    const ca = infoCand.get(a), cb = infoCand.get(b);
    const contemA = ca?.contem ? 1 : 0, contemB = cb?.contem ? 1 : 0;
    if (contemA !== contemB) return contemB - contemA;
    return (ca?.dist ?? Infinity) - (cb?.dist ?? Infinity);
  });
  const linha = ordenadas[0];
  if (!infoCand.has(linha)) {
    alertas.push(alerta('aviso', `A minibacia ${mini} não está junto ao ponto informado`,
      'Foi usada a primeira feição dessa minibacia na base. Confira se o código foi digitado corretamente.'));
  }
  const qrefs = [...new Set(linhasMini.map((r) => tab.qref[r]).filter((v) => v !== null).map((v) => arred(v, 6)))];
  if (linhasMini.length > 1 && qrefs.length > 1) {
    alertas.push(alerta('aviso', `A minibacia ${mini} está dividida em ${linhasMini.length} feições com Qref01 diferentes`,
      `Valores: ${qrefs.sort((a, b) => a - b).map((v) => `${v} m³/s`).join('; ')}. Foi usada a feição mais próxima do ponto ` +
      `(Qref01 = ${arred(tab.qref[linha], 6)} m³/s). Vale confirmar com a equipe responsável pela base hidrológica qual feição é a correta.`));
  }

  // 2) Área a montante (busca em largura no grafo de drenagem) ----------------
  const vistas = new Set();
  const fila = [mini];
  while (fila.length) {
    const atual = fila.shift();
    if (vistas.has(atual)) continue;
    vistas.add(atual);
    for (const m of tab.montantes.get(atual) ?? []) fila.push(m);
  }
  const linhasMontante = new Set();
  let caixa = [Infinity, Infinity, -Infinity, -Infinity];
  for (const m of vistas) {
    for (const r of tab.porMini.get(m) ?? []) {
      linhasMontante.add(r);
      caixa = [Math.min(caixa[0], tab.bb[4 * r] / 100), Math.min(caixa[1], tab.bb[4 * r + 1] / 100),
        Math.max(caixa[2], tab.bb[4 * r + 2] / 100), Math.max(caixa[3], tab.bb[4 * r + 3] / 100)];
    }
  }

  // 3) Polígonos da área e usos dentro dela -----------------------------------------
  const grade = indice.grade;
  const quadriculas = quadriculasDaCaixa(caixa, grade);
  const pecasPorTile = new Map();
  let baixadas = 0;
  await emParalelo(quadriculas, 6, async ([ix, iy]) => {
    const feicoes = await repo.quadricula(ix, iy);
    const sel = feicoes.filter((f) => f.b === infoBacia.idx && linhasMontante.has(f.row));
    if (sel.length) pecasPorTile.set(`${ix}_${iy}`, sel);
    aoProgredir(`Baixando os polígonos da área a montante (${++baixadas}/${quadriculas.length})…`);
  });
  aoProgredir('Somando os usos…');
  const indicePontos = indexarBase(base, grade);
  const distS = new Map(), distF = new Map();            // índice do registro -> menor distância à área (m)
  for (const [chave, pecas] of pecasPorTile) {
    const nesta = indicePontos.get(chave);
    if (!nesta) continue;
    testarPontos(nesta.s, base.siout, pecas, p.tolerancia, distS);
    if (base.fisicas) testarPontos(nesta.f, base.fisicas, pecas, p.tolerancia, distF);
  }
  const ordenados = (m) => [...m.keys()].sort((a, b) => a - b);   // mantém a ordem original da planilha

  const tabelas = regras.tabelasSiout(dic.siout);
  const S = base.siout, F = base.fisicas;
  const usos = [];
  const contagemArea = { iv: new Array(dic.siout.iv.length).fill(0), fo: new Array(dic.siout.fo.length).fill(0), st: new Array(dic.siout.st.length).fill(0) };
  let nAreaS = 0, recIv = 0, recFo = 0, recSt = 0, nSelS = 0;

  for (const k of ordenados(distS)) {
    const d = distS.get(k);
    nAreaS++;
    contagemArea.iv[S.iv[k]]++; contagemArea.fo[S.fo[k]]++; contagemArea.st[S.st[k]]++;
    const okI = tabelas.iv[S.iv[k]], okF = tabelas.fo[S.fo[k]], okS = tabelas.st[S.st[k]];
    if (!okI) recIv++;
    if (!okF) recFo++;
    if (!okS) recSt++;
    if (okI && okF && okS) {
      nSelS++;
      usos.push({
        origem_balanco: 'Consulta SIOUT', id_balanco: S.id[k], 'Número do cadastro': S.id[k],
        Classificação: rotulo(dic.siout.cl, S.cl[k]), 'Tipo de Intervenção': rotulo(dic.siout.iv, S.iv[k]),
        'Tipo da Fonte de Captação': rotulo(dic.siout.fo, S.fo[k]), Status: rotulo(dic.siout.st, S.st[k]),
        'Categoria de Status': regras.categoria(normalizar(rotulo(dic.siout.st, S.st[k]))),
        'Vazão média': S.vm[k], 'Vazão janeiro': S.vj[k],
        vazao_media_balanco: S.vm[k], vazao_janeiro_balanco: S.vj[k],
        incluido_por_tolerancia: d > 0, Latitude: S.la[k], Longitude: S.lo[k],
        coordenada_corrigida: NOMES_CORRECAO[S.cr[k]] ?? null,
        _unidade: S.un[k] ? rotulo(dic.siout.un, S.un[k] - 1) : null,
      });
    }
  }
  let nAreaF = 0, nSelF = 0;
  for (const k of ordenados(distF)) {
    const d = distF.get(k);
    nAreaF++;
    const deferido = normalizar(rotulo(dic.fisicas.st, F.st[k])) === 'deferido';
    if (deferido && F.vm[k] !== null) {
      nSelF++;
      usos.push({
        origem_balanco: 'Portaria física', id_balanco: F.id[k], Processo: F.id[k],
        Tipo: rotulo(dic.fisicas.ti, F.ti[k]), Classificação: rotulo(dic.fisicas.cl, F.cl[k]),
        Status: rotulo(dic.fisicas.st, F.st[k]), Vazão: F.vm[k], 'Unidade de vazão': F.un[k] ? rotulo(dic.fisicas.un, F.un[k] - 1) : 'm³/s',
        Finalidade: rotulo(dic.fisicas.fi, F.fi[k]), Município: rotulo(dic.fisicas.mu, F.mu[k]),
        Bacia: rotulo(dic.fisicas.ba, F.ba[k]), 'Recurso hidríco': rotulo(dic.fisicas.re, F.re[k]),
        vazao_media_balanco: F.vm[k], vazao_janeiro_balanco: F.vm[k],
        incluido_por_tolerancia: d > 0, Latitude: F.la[k], Longitude: F.lo[k],
        coordenada_corrigida: NOMES_CORRECAO[F.cr[k]] ?? null,
        _unidade: F.un[k] ? rotulo(dic.fisicas.un, F.un[k] - 1) : null,
      });
    }
  }

  const nTol = usos.filter((x) => x.incluido_por_tolerancia).length;
  if (nTol) {
    alertas.push(alerta('info', `${nTol} uso(s) incluído(s) apenas pela tolerância de ${p.tolerancia} m`,
      "Veja a coluna 'Só pela tolerância' nas tabelas de usos."));
  }
  alertas.push(alerta('info', `${nAreaS + nAreaF} registros no perímetro; ${usos.length} entram no balanço`,
    `Consulta SIOUT: ${nAreaS} no perímetro, ${nSelS} aceitos (recusados por tipo de intervenção: ${recIv}; por fonte de captação: ${recFo}; ` +
    `por status: ${recSt} — critérios não são excludentes). Portarias físicas: ${nAreaF} no perímetro, ${nSelF} aceitas.`));
  const naoMap = regras.naoMapeados(dic.siout, contagemArea);
  for (const [campo, valores] of Object.entries(naoMap)) {
    alertas.push(alerta('aviso', `Valores de '${campo}' sem regra definida (tratados como excluídos)`,
      `${valores.map(([v, n]) => `${v} (${n})`).join('; ')}. Ajuste em 'Regras de seleção' se necessário.`));
  }
  const semVazao = usos.filter((x) => x.vazao_janeiro_balanco === null).length;
  if (semVazao) {
    alertas.push(alerta('aviso', `${semVazao} uso(s) sem vazão de janeiro informada`, "Contam em 'Total de usos', mas entram com vazão 0 na soma."));
  }
  const unid = usos.filter((x) => x._unidade);
  if (unid.length) {
    alertas.push(alerta('aviso', `${unid.length} uso(s) com unidade de vazão diferente de m³/s`,
      `O valor foi somado como m³/s (igual ao notebook): ${unid.map((x) => `${x.id_balanco} (vazão ${x.vazao_media_balanco}, unidade ${x._unidade})`).join('; ')}. Confira na portaria.`));
  }

  const corrigidos = usos.filter((x) => x.coordenada_corrigida);
  if (corrigidos.length) {
    alertas.push(alerta('aviso', `${corrigidos.length} uso(s) com coordenadas corrigidas automaticamente`,
      corrigidos.map((x) => `${x.id_balanco} (${x.coordenada_corrigida})`).join('; ') +
      '. A correção foi feita na leitura da planilha; confira no SIOUT se necessário.'));
  }

  // 4) Resumo --------------------------------------------------------------------
  const qref01 = tab.qref[linha], perc = tab.perc[linha];
  const outorgavel = qref01 !== null && perc !== null ? qref01 * perc : null;
  const soma = (campo) => usos.reduce((t, x) => t + (x[campo] ?? 0), 0);
  const media = soma('vazao_media_balanco'), janeiro = soma('vazao_janeiro_balanco');
  const ok = outorgavel !== null && outorgavel !== 0;
  if (!ok) alertas.push(alerta('erro', 'Vazão outorgável não pôde ser calculada', 'Qref01 ou perc_out ausentes/zerados na minibacia selecionada.'));
  const resumoBruto = {
    '1. Bacia Hidrográfica': infoBacia.nome,
    '2. Minibacia selecionada': mini,
    '3. Área de Drenagem da Minibacia selecionada (km²)': tab.area[linha],
    '4. Vazão de referência (Q90/Q95)': tab.qpad_dic[tab.qpad[linha]],
    '5. Percentual Outorgável (%)': perc !== null ? perc * 100 : null,
    '6. Vazão de referência (Qref01) (m³/s)': qref01,
    '7. Vazão Outorgável na Minibacia (m³/s)': outorgavel,
    '8. Vazão Mínima Remanescente (m³/s)': qref01 !== null && outorgavel !== null ? qref01 - outorgavel : null,   // fica no curso d'água
    '9. Total de Usos Considerados': usos.length,
    '10. Vazão total média demandada nas bacias a montante (m³/s)': media,
    '11. Diferença entre Qoutorgável e demanda média (m³/s)': outorgavel !== null ? outorgavel - media : null,
    '12. Comprometimento da vazão outorgável pela demanda média (%)': ok ? (media / outorgavel) * 100 : null,
    '13. Vazão total demandada nas bacias a montante em janeiro (m³/s)': janeiro,
    '14. Comprometimento da Vazão Outorgável pela demanda de jan (%)': ok ? (janeiro / outorgavel) * 100 : null,
    '15. Diferença entre vazão outorgável e demanda em janeiro (m³/s)': outorgavel !== null ? outorgavel - janeiro : null,
  };
  const resumo = {};
  for (const [k, v] of Object.entries(resumoBruto)) {
    resumo[k] = typeof v === 'number' && !k.startsWith('2.') && !k.startsWith('9.') ? arred(v, k.includes('(%)') ? 2 : 6) : v;
  }

  // 5) Diagnóstico (opcional) -----------------------------------------------------
  const diag = p.processo ? diagnosticar(p.processo, { base, dic, regras, tabelas, pecasPorTile, grade, tolerancia: p.tolerancia }) : null;
  if (diag && !diag.localizado) {
    alertas.push(alerta('aviso', `Processo ${p.processo} não localizado nas planilhas carregadas`,
      'Confira o número ou se a consulta do SIOUT está atualizada.'));
  }

  // 6) Tabelas e dados para o mapa ---------------------------------------------------
  const melhorPorMini = new Map();
  for (const c of cand) {
    const m = tab.mini[c.row], atual = melhorPorMini.get(m);
    if (!atual || (c.contem && !atual.contem) || (c.contem === atual.contem && c.dist < atual.dist)) melhorPorMini.set(m, c);
  }
  const candidatas = [...melhorPorMini.entries()].map(([m, c]) => ({
    Mini: m, MiniJus: tab.jus[c.row] >= 0 ? tab.jus[c.row] : null, AreaDren: tab.area[c.row], Qref01: tab.qref[c.row],
    distancia_m: arred(c.dist, 1), contem_ponto: c.contem, usada: m === mini,
  })).sort((a, b) => a.distancia_m - b.distancia_m);

  const pontos = usos.map((x) => ({
    lat: x.Latitude, lon: x.Longitude, id: x.id_balanco, origem: x.origem_balanco, vazao_janeiro: x.vazao_janeiro_balanco,
    descricao: x['Tipo de Intervenção'] ?? x.Tipo ?? null, tolerancia: x.incluido_por_tolerancia,
  }));
  const quase = (x) => x;
  return {
    resumo, alertas, candidatas,
    usos_siout: usos.filter((x) => x.origem_balanco === 'Consulta SIOUT').map(quase),
    usos_fisicos: usos.filter((x) => x.origem_balanco === 'Portaria física'),
    diagnostico: diag,
    mapa: {
      ponto: { lat: p.lat, lon: p.lon }, usos: pontos, caixa,
      processo: diag ? [...diag.siout, ...diag.fisicas].filter((x) => x.lat !== null).map((x) => ({ lat: x.lat, lon: x.lon, id: x.cadastro ?? x.processo, entra: x.entra })) : [],
      candidatas: cand.map((c) => c.f.polys),
      inicial: infoCand.has(linha) ? infoCand.get(linha).f.polys : null,
    },
    entrada: base.meta, regras_versao: regrasJson.versao ?? null, geometria_em: indice.gerado_em,
    parametros: { latitude: p.lat, longitude: p.lon, criterio: p.criterio, raio_m: p.raio, tolerancia_m: p.tolerancia, minibacia_forcada: p.manual },
    _montante: { idxBacia: infoBacia.idx, linhas: linhasMontante, caixa, pecasPorTile },
  };
}

function diagnosticar(numero, { base, dic, regras, tabelas, pecasPorTile, grade, tolerancia }) {
  const alvo = soDigitos(numero);
  const res = { processo: numero, siout: [], fisicas: [], localizado: false };
  if (!alvo) return res;
  const posicao = (lon, lat) => {
    const chave = `${Math.floor((lon - grade.lon0) / grade.passo)}_${Math.floor((lat - grade.lat0) / grade.passo)}`;
    const pecas = pecasPorTile.get(chave);
    const d = pecas ? distanciaAsPecas(lon, lat, pecas, RAIO_MAX_M) : Infinity;
    if (d === 0) return ['DENTRO da área a montante', null];
    if (d <= tolerancia) return [`no limite da área (a ${d.toFixed(1)} m); incluído pela tolerância`, null];
    const t = Number.isFinite(d) ? `FORA da área a montante (a ${d.toFixed(1)} m do limite)` : `FORA da área a montante (a mais de ${RAIO_MAX_M} m do limite)`;
    return [t, t];
  };
  const S = base.siout, F = base.fisicas;
  for (let k = 0; k < S.id.length; k++) {
    if (soDigitos(S.id[k]) !== alvo) continue;
    const motivos = [];
    const iv = rotulo(dic.siout.iv, S.iv[k]), fo = rotulo(dic.siout.fo, S.fo[k]), st = rotulo(dic.siout.st, S.st[k]);
    if (!tabelas.iv[S.iv[k]]) motivos.push(`tipo de intervenção excluído ou não mapeado: '${iv}'`);
    if (!tabelas.fo[S.fo[k]]) motivos.push(`fonte de captação excluída ou não mapeada: '${fo}'`);
    if (!tabelas.st[S.st[k]]) motivos.push(`status excluído ou não mapeado: '${st}' (categoria: ${regras.categoria(normalizar(st))})`);
    const [situacao, motivo] = posicao(S.lo[k], S.la[k]);
    if (motivo) motivos.push(motivo);
    res.siout.push({ cadastro: S.id[k], intervencao: iv, fonte: fo, status: st, lat: S.la[k], lon: S.lo[k], situacao, entra: !motivos.length, motivos, observacao: NOMES_CORRECAO[S.cr[k]] ?? null });
  }
  for (let k = 0; F && k < F.id.length; k++) {
    if (soDigitos(F.id[k]) !== alvo) continue;
    const motivos = [];
    const st = rotulo(dic.fisicas.st, F.st[k]);
    if (normalizar(st) !== 'deferido') motivos.push(`status diferente de 'deferido': '${st}'`);
    if (F.vm[k] === null) motivos.push('vazão ausente ou inválida');
    const [situacao, motivo] = posicao(F.lo[k], F.la[k]);
    if (motivo) motivos.push(motivo);
    res.fisicas.push({ processo: F.id[k], nome: null, status: st, lat: F.la[k], lon: F.lo[k], situacao, entra: !motivos.length, motivos, observacao: NOMES_CORRECAO[F.cr[k]] ?? null });
  }
  for (const [origem, id, st, motivoSem] of base.sem) {                 // registros sem coordenadas utilizáveis
    if (soDigitos(id) !== alvo) continue;
    const item = { situacao: null, entra: false, motivos: [`coordenadas ausentes ou inválidas (${motivoSem})`], lat: null, lon: null, status: st, observacao: null };
    if (origem === 0) res.siout.push({ cadastro: id, intervencao: '—', fonte: '—', ...item });
    else res.fisicas.push({ processo: id, nome: null, ...item });
  }
  res.localizado = res.siout.length + res.fisicas.length > 0;
  return res;
}

/**
 * Entrega, quadrícula por quadrícula, os polígonos da área a montante (já baixados durante o cálculo).
 * Chama aoQuadricula(polígonos, feitas, total) com pequenas pausas para o mapa ir se preenchendo.
 */
export async function carregarAreaMontante(repo, resultado, aoQuadricula) {
  const lista = [...resultado._montante.pecasPorTile.values()];
  for (let i = 0; i < lista.length; i++) {
    aoQuadricula(lista[i].flatMap((f) => f.polys), i + 1, lista.length);
    await new Promise((r) => setTimeout(r));
  }
  return lista.length;
}

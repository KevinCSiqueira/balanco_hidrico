// Leitura dos arquivos enviados pelo usuário (consulta SIOUT em CSV e portarias físicas em XLSX).
// Colunas são localizadas PELO NOME do cabeçalho; coordenadas passam por verificação e correção automática.
import { lerCsv } from './csv.js';
import { ErroDeNegocio } from './dados.js';
import { normalizar } from './regras.js';

// Faixa plausível para o Rio Grande do Sul (com folga).
export const LAT_MIN = -34.5, LAT_MAX = -26.5, LON_MIN = -58.5, LON_MAX = -48.5;
export const NOMES_CORRECAO = [null, 'ponto final usado (início inválido)', 'latitude e longitude invertidas',
  'ponto final usado e invertido', 'colunas deslocadas (texto com ";" sem aspas)'];

const ehLat = (v) => v !== null && v >= LAT_MIN && v <= LAT_MAX;
const ehLon = (v) => v !== null && v >= LON_MIN && v <= LON_MAX;
const UNIDADES_OK = new Set(['m³/s', 'm3/s', '', '-']);

const chave = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’'`´]/g, '')
  .replace(/\s+/g, ' ').trim().toLowerCase();

/** Converte '0,00125', '5,6E-05', '1.234,5' ou número em número; null se não for número. */
export function numero(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  let t = String(v ?? '').trim();
  if (t === '' || t === '-') return null;
  t = t.includes(',') && t.includes('.') ? t.replace(/\./g, '').replace(',', '.') : t.replace(',', '.');
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/**
 * Escolhe as coordenadas de um registro. `pares` = [[lat, lon], ...] em ordem de preferência
 * (início, ponto final). Prefere um par correto; só depois tenta inverter. Devolve {la, lo, cr} ou null.
 */
export function escolherCoordenadas(pares) {
  for (let i = 0; i < pares.length; i++) {
    const [a, b] = pares[i];
    if (ehLat(a) && ehLon(b)) return { la: a, lo: b, cr: i === 0 ? 0 : 1 };
  }
  for (let i = 0; i < pares.length; i++) {
    const [a, b] = pares[i];
    if (ehLat(b) && ehLon(a)) return { la: b, lo: a, cr: i === 0 ? 2 : 3 };
  }
  return null;
}

/** Se o cabeçalho não tiver Latitude/Longitude, descobre o par de colunas olhando o conteúdo. */
function detectarColunasCoordenadas(amostra, nCols) {
  let melhor = null, melhorPct = 0.6;
  for (let i = 0; i < nCols - 1; i++) {
    let ok = 0, total = 0;
    for (const c of amostra) {
      const a = numero(c[i]), b = numero(c[i + 1]);
      if (a === null && b === null) continue;
      total++;
      if ((ehLat(a) && ehLon(b)) || (ehLat(b) && ehLon(a))) ok++;
    }
    if (total >= 20 && ok / total > melhorPct) { melhorPct = ok / total; melhor = i; }
  }
  return melhor;
}

class Dic {
  constructor() { this.m = new Map(); this.v = []; this.n = []; }
  cod(valor) {
    let i = this.m.get(valor);
    if (i === undefined) { i = this.v.length; this.m.set(valor, i); this.v.push(valor); this.n.push(0); }
    this.n[i]++;
    return i;
  }
  lista() { return this.v.map((v, i) => [v, this.n[i]]); }
}

/** Código de unidade: 0 = m³/s (ou vazio); senão índice+1 no dicionário de unidades "estranhas". */
function codUnidade(dicUn, texto) {
  const t = String(texto ?? '').trim();
  return UNIDADES_OK.has(normalizar(t)) ? 0 : dicUn.cod(t) + 1;
}

// --------------------------------------------------------------------------------- consulta SIOUT
export async function lerConsultaSiout(arquivo, aoProgredir = () => {}) {
  const S = { id: [], la: [], lo: [], vm: [], vj: [], un: [], cl: [], iv: [], fo: [], st: [], cr: [] };
  const dic = { iv: new Dic(), fo: new Dic(), st: new Dic(), cl: new Dic(), un: new Dic() };
  const sem = [], correcoes = [];
  let col = null, nCols = 0, amostra = [], total = 0, semCoord = 0, corrigidas = 0, deslocadas = 0;

  function prepararColunas(cab, rotuloAmostra) {
    const idx = (...nomes) => { const alvo = nomes.map(chave); return cab.findIndex((c) => alvo.includes(chave(c))); };
    col = {
      id: idx('Número do cadastro'), cl: idx('Classificação'), iv: idx('Tipo de Intervenção'),
      fo: idx('Tipo da Fonte de Captação'), st: idx('Status'), vm: idx('Vazão média'), vj: idx('Vazão janeiro'),
      un: idx('Unidade de medida da vazão'), la: idx('Latitude'), lo: idx('Longitude'),
      la2: idx('Latitude (ponto final)'), lo2: idx('Longitude (ponto final)'), end: idx('Endereço da localização'),
    };
    const faltam = Object.entries({ 'Número do cadastro': col.id, 'Tipo de Intervenção': col.iv,
      'Tipo da Fonte de Captação': col.fo, Status: col.st, 'Vazão média': col.vm, 'Vazão janeiro': col.vj }).filter(([, i]) => i < 0).map(([n]) => n);
    if (faltam.length) {
      throw new ErroDeNegocio(`O arquivo não parece ser a consulta do SIOUT: faltam as colunas ${faltam.join(', ')}.`);
    }
    if (col.la < 0 || col.lo < 0) {                               // sem cabeçalho de coordenadas: descobrir pelo conteúdo
      const i = detectarColunasCoordenadas(rotuloAmostra, cab.length);
      if (i === null) throw new ErroDeNegocio('Não encontrei as colunas de latitude e longitude na planilha.');
      col.la = i; col.lo = i + 1;
    }
  }

  function processar(c) {
    total++;
    const d = c.length > nCols ? c.length - nCols : 0;               // células a mais: ';' sem aspas dentro de algum texto
    // Com células a mais, só as colunas DEPOIS do endereço se deslocam (as anteriores ficam onde estão).
    const deslocar = (i) => {
      if (d === 0) return i;
      if (col.end >= 0) return i > col.end ? i + d : i;
      return i >= Math.min(col.la, col.lo) ? i + d : i;
    };
    const ler = (i) => (i < 0 ? '' : c[deslocar(i)] ?? '');
    const id = String(c[col.id] ?? '').trim();
    if (!id) return;
    const pares = [[numero(ler(col.la)), numero(ler(col.lo))]];
    if (col.la2 >= 0 && col.lo2 >= 0) pares.push([numero(ler(col.la2)), numero(ler(col.lo2))]);
    let r = escolherCoordenadas(pares);
    if (!r && d > 0) {                                              // última tentativa: procurar o par em qualquer posição
      for (let i = Math.min(col.la, col.lo); i < c.length - 1 && !r; i++) {
        r = escolherCoordenadas([[numero(c[i]), numero(c[i + 1])]]);
        if (r) r.cr = 4;
      }
    } else if (r && d > 0) r.cr = r.cr || 4;
    const status = String(c[col.st] ?? '');
    if (!r) {
      const vazios = [ler(col.la), ler(col.lo)].every((v) => ['', '-'].includes(String(v ?? '').trim()));
      semCoord++;
      sem.push([0, id, status, vazios ? 'sem coordenadas' : 'coordenadas inválidas']);
      return;
    }
    if (r.cr) {
      corrigidas++;
      if (r.cr === 4) deslocadas++;
      correcoes.push([0, id, r.cr]);
    }
    S.id.push(id); S.la.push(r.la); S.lo.push(r.lo);
    S.vm.push(numero(c[col.vm])); S.vj.push(numero(c[col.vj]));
    S.un.push(col.un >= 0 ? codUnidade(dic.un, c[col.un]) : 0);
    S.cl.push(dic.cl.cod(col.cl >= 0 ? String(c[col.cl] ?? '') : ''));
    S.iv.push(dic.iv.cod(String(c[col.iv] ?? '')));
    S.fo.push(dic.fo.cod(String(c[col.fo] ?? '')));
    S.st.push(dic.st.cod(status));
    S.cr.push(r.cr);
  }

  const { registros, codificacao } = await lerCsv(arquivo, (c, n) => {
    if (n === 0) { nCols = c.length; col = { cabecalho: c }; return; }
    if (col.cabecalho) {
      amostra.push(c);
      if (amostra.length < 3000) return;                            // junta uma amostra antes de decidir as colunas
      const cab = col.cabecalho; prepararColunas(cab, amostra);
      const guardadas = amostra; amostra = null;
      guardadas.forEach(processar);
      return;
    }
    processar(c);
  }, aoProgredir);
  if (col && col.cabecalho) {                                       // arquivo com menos de 3000 registros
    prepararColunas(col.cabecalho, amostra);
    amostra.forEach(processar);
  }
  if (!col) throw new ErroDeNegocio('O arquivo está vazio.');
  return {
    tabela: S, dic: { iv: dic.iv.lista(), fo: dic.fo.lista(), st: dic.st.lista(), cl: dic.cl.lista(), un: dic.un.lista() },
    sem, correcoes,
    meta: { registros: total, comCoordenadas: S.id.length, semCoordenadas: semCoord, corrigidas, deslocadas, codificacao },
  };
}

// --------------------------------------------------------------------------------- portarias físicas
/** Portarias físicas em planilha .xlsx. */
export async function lerPortariasFisicas(arquivo) {
  const XLSX = globalThis.XLSX;
  if (!XLSX) throw new ErroDeNegocio('A biblioteca de leitura de Excel não foi carregada.');
  const wb = XLSX.read(await arquivo.arrayBuffer(), { type: 'array' });
  return lerPortariasFisicasLinhas(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' }));
}

/** Portarias físicas em CSV (a versão publicada em docs/dados, sem dados pessoais). */
export async function lerPortariasFisicasCsv(blob) {
  const linhas = [];
  await lerCsv(blob, (c) => linhas.push(c));
  return lerPortariasFisicasLinhas(linhas);
}

/** Cabeçalho + linhas (arrays de células) -> tabela, dicionários e registros problemáticos. */
export function lerPortariasFisicasLinhas(linhas) {
  if (!linhas.length) throw new ErroDeNegocio('A planilha de portarias físicas está vazia.');
  const cab = linhas[0].map((c) => String(c));
  const idx = (...nomes) => { const alvo = nomes.map(chave); return cab.findIndex((c) => alvo.includes(chave(c))); };
  const col = {
    id: idx('Processo'), ti: idx('Tipo'), cl: idx('Classificação'), st: idx('Status'), vm: idx('Vazão'),
    un: idx('Unidade de vazão'), fi: idx('Finalidade'), mu: idx('Município'), ba: idx('Bacia'),
    re: idx('Recurso hidríco', 'Recurso hídrico'), la: idx('Latitude'), lo: idx('Longitude'),
  };
  const faltam = Object.entries({ Processo: col.id, Status: col.st, Vazão: col.vm, Latitude: col.la, Longitude: col.lo })
    .filter(([, i]) => i < 0).map(([n]) => n);
  if (faltam.length) throw new ErroDeNegocio(`A planilha de portarias físicas não tem as colunas: ${faltam.join(', ')}.`);

  const F = { id: [], la: [], lo: [], vm: [], un: [], st: [], ti: [], cl: [], fi: [], mu: [], ba: [], re: [], cr: [] };
  const dic = { st: new Dic(), ti: new Dic(), cl: new Dic(), fi: new Dic(), mu: new Dic(), ba: new Dic(), re: new Dic(), un: new Dic() };
  const sem = [], correcoes = [];
  const txt = (r, i) => (i >= 0 ? String(r[i] ?? '').trim() : '');
  for (const r of linhas.slice(1)) {
    const id = txt(r, col.id);
    if (!id) continue;
    const c = escolherCoordenadas([[numero(r[col.la]), numero(r[col.lo])]]);
    if (!c) { sem.push([1, id, txt(r, col.st), 'sem coordenadas ou inválidas']); continue; }
    if (c.cr) correcoes.push([1, id, c.cr]);
    F.id.push(id); F.la.push(c.la); F.lo.push(c.lo); F.vm.push(numero(r[col.vm]));
    F.un.push(col.un >= 0 ? codUnidade(dic.un, r[col.un]) : 0);
    for (const k of ['st', 'ti', 'cl', 'fi', 'mu', 'ba', 're']) F[k].push(dic[k].cod(txt(r, col[k])));
    F.cr.push(c.cr);
  }
  const d = {};
  for (const k of Object.keys(dic)) d[k] = dic[k].lista();
  return { tabela: F, dic: d, sem, correcoes, meta: { registros: linhas.length - 1, comCoordenadas: F.id.length, semCoordenadas: sem.length, corrigidas: correcoes.length } };
}

/** Junta as duas leituras no objeto `base` usado pelo cálculo (pode ser guardado no navegador). */
export function montarBase(siout, fisicas, infoArquivos) {
  return {
    versao: 1,
    siout: siout?.tabela ?? null, fisicas: fisicas?.tabela ?? null,
    dic: { siout: siout?.dic ?? null, fisicas: fisicas?.dic ?? null },
    sem: [...(siout?.sem ?? []), ...(fisicas?.sem ?? [])],
    correcoes: [...(siout?.correcoes ?? []), ...(fisicas?.correcoes ?? [])],
    meta: { siout: siout ? { ...siout.meta, ...(infoArquivos?.siout ?? {}) } : null, fisicas: fisicas ? { ...fisicas.meta, ...(infoArquivos?.fisicas ?? {}) } : null },
  };
}

/** Índice espacial simples: quadrícula -> índices dos registros que caem nela. */
export function indexarBase(base, grade) {
  if (base._indice && base._gradeIndice === grade) return base._indice;
  const mapa = new Map();
  const adicionar = (tab, campo) => {
    if (!tab) return;
    for (let i = 0; i < tab.id.length; i++) {
      const ix = Math.floor((tab.lo[i] - grade.lon0) / grade.passo), iy = Math.floor((tab.la[i] - grade.lat0) / grade.passo);
      const k = `${ix}_${iy}`;
      let e = mapa.get(k);
      if (!e) { e = { s: [], f: [] }; mapa.set(k, e); }
      e[campo].push(i);
    }
  };
  adicionar(base.siout, 's');
  adicionar(base.fisicas, 'f');
  Object.defineProperty(base, '_indice', { value: mapa, enumerable: false, writable: true });
  Object.defineProperty(base, '_gradeIndice', { value: grade, enumerable: false, writable: true });
  return mapa;
}

// Geração dos arquivos de saída (CSV e Excel) direto no navegador.

const COLUNAS_SIOUT = ['Número do cadastro', 'Classificação', 'Tipo de Intervenção', 'Tipo da Fonte de Captação', 'Status',
  'Categoria de Status', 'Vazão média', 'Vazão janeiro', 'Latitude', 'Longitude', 'incluido_por_tolerancia', 'coordenada_corrigida'];
const COLUNAS_FISICAS = ['Processo', 'Tipo', 'Classificação', 'Status', 'Vazão', 'Unidade de vazão', 'Finalidade', 'Município',
  'Bacia', 'Recurso hidríco', 'Latitude', 'Longitude', 'incluido_por_tolerancia', 'coordenada_corrigida'];

function baixar(conteudo, nome, tipo) {
  const url = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  const a = Object.assign(document.createElement('a'), { href: url, download: nome });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const celula = (v) => {
  if (v === null || v === undefined) return '';
  const t = typeof v === 'number' ? String(v).replace('.', ',') : String(v);   // vírgula decimal, como no Excel em português
  return /[;"\n]/.test(t) ? `"${t.replaceAll('"', '""')}"` : t;
};
const linhasCsv = (colunas, linhas) => [colunas.join(';'), ...linhas.map((l) => colunas.map((c) => celula(l[c])).join(';'))].join('\r\n');
const sufixo = (res) => `${res.resumo['1. Bacia Hidrográfica']}_mini${res.resumo['2. Minibacia selecionada']}`
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\W+/g, '_');   // sem acentos nem espaços

export function exportarResumoCsv(res) {
  const colunas = Object.keys(res.resumo);
  baixar('\ufeff' + linhasCsv(colunas, [res.resumo]), `resumo_hidrologico_${sufixo(res)}.csv`, 'text/csv;charset=utf-8');
}

export function exportarUsosCsv(res) {
  const colunas = ['origem_balanco', 'id_balanco', 'Classificação', 'Tipo de Intervenção', 'Tipo da Fonte de Captação', 'Tipo', 'Finalidade',
    'Status', 'vazao_media_balanco', 'vazao_janeiro_balanco', 'incluido_por_tolerancia', 'coordenada_corrigida', 'Latitude', 'Longitude'];
  baixar('\ufeff' + linhasCsv(colunas, [...res.usos_siout, ...res.usos_fisicos]), `lista_usos_considerados_${sufixo(res)}.csv`, 'text/csv;charset=utf-8');
}

export function exportarExcel(res) {
  const XLSX = window.XLSX;
  const livro = XLSX.utils.book_new();
  const folha = (nome, linhas) => XLSX.utils.book_append_sheet(livro, XLSX.utils.json_to_sheet(linhas), nome);
  const recorte = (lista, cols) => lista.map((l) => Object.fromEntries(cols.map((c) => [c, l[c] ?? null])));
  folha('Resumo', Object.entries(res.resumo).map(([Item, Valor]) => ({ Item, Valor })));
  folha('Alertas', res.alertas.map((a) => ({ Nível: a.nivel, Alerta: a.titulo, Detalhe: a.detalhe })));
  folha('Usos SIOUT', recorte(res.usos_siout, COLUNAS_SIOUT));
  folha('Portarias físicas', recorte(res.usos_fisicos, COLUNAS_FISICAS));
  folha('Minibacias candidatas', res.candidatas);
  if (res.diagnostico?.localizado) {
    const d = res.diagnostico;
    folha('Diagnóstico', [...d.siout.map((x) => ({ Origem: 'Consulta SIOUT', Processo: x.cadastro, x })),
      ...d.fisicas.map((x) => ({ Origem: 'Portaria física', Processo: x.processo, x }))]
      .map(({ Origem, Processo, x }) => ({ Origem, Processo, 'Entra no balanço': x.entra ? 'sim' : 'não', 'Situação espacial': x.situacao, Motivos: x.motivos.join('; ') })));
  }
  // Rastreabilidade: o que foi usado neste cálculo
  const pa = res.parametros, en = res.entrada ?? {};
  const arq = (e) => (e ? `${e.arquivo ?? '—'} (arquivo de ${e.modificado ? new Date(e.modificado).toLocaleDateString('pt-BR') : '—'}; ${e.registros} registros)` : 'não carregado');
  folha('Parâmetros e fontes', [
    ['Calculado em', new Date().toLocaleString('pt-BR')], ['Latitude', pa.latitude], ['Longitude', pa.longitude],
    ['Critério de escolha da minibacia', pa.criterio], ['Raio de candidatas (m)', pa.raio_m], ['Tolerância (m)', pa.tolerancia_m],
    ['Minibacia forçada', pa.minibacia_forcada ?? 'automática'], ['Consulta do SIOUT', arq(en.siout)], ['Portarias físicas', arq(en.fisicas)],
    ['Base geográfica gerada em', res.geometria_em], ['Versão das regras de seleção', res.regras_versao ?? '—'],
  ].map(([Item, Valor]) => ({ Item, Valor })));
  if (res.regras) {
    const nomes = { intervencoes: 'Tipo de intervenção', fontes: 'Fonte de captação', categorias_aceitas: 'Categoria de status' };
    folha('Regras aplicadas', Object.entries(nomes).flatMap(([g, rotulo]) =>
      Object.entries(res.regras[g]).map(([Valor, aceito]) => ({ Campo: rotulo, Valor, 'Entra no balanço': aceito ? 'sim' : 'não' }))));
  }
  XLSX.writeFile(livro, `balanco_hidrico_${sufixo(res)}.xlsx`);
}

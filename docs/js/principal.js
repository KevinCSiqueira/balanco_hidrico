// Ponto de entrada: liga formulário, mapa, abas e resultados.
import { el, formatar } from './utilitarios.js';
import { montarTabela } from './tabelas.js';
import { iniciarMapa, desenharBase, adicionarArea, definirPontoProvisorio, focar } from './mapa.js';
import { carregarRegras, regrasAtuais } from './regras.js';
import { guardar, ler, apagar } from './armazenamento.js';
import { exportarExcel, exportarResumoCsv, exportarUsosCsv } from './exportacao.js';
import { Repositorio } from './nucleo/dados.js';
import { Regras } from './nucleo/regras.js';
import { calcularBalanco, carregarAreaMontante } from './nucleo/balanco.js';
import { lerConsultaSiout, lerPortariasFisicasCsv, montarBase, NOMES_CORRECAO } from './nucleo/usos.js';

const $ = (id) => document.getElementById(id);
const form = $('form-balanco');
const repo = new Repositorio('dados/');
let resultadoAtual = null;
const partes = { siout: null, fisicas: null };   // leituras dos arquivos enviados (cada uma pode ser trocada separadamente)
let base = null;                                   // junção das duas, usada no cálculo

// ---------------------------------------------------------------- mensagens
function mensagem(texto, tipo = '') {
  const caixa = $('mensagem');
  caixa.textContent = texto;
  caixa.className = `mensagem ${tipo}`;
}

// ---------------------------------------------------------------- abas
function abrirAba(nome) {
  document.querySelectorAll('#abas button').forEach((b) => b.classList.toggle('ativa', b.dataset.aba === nome));
  document.querySelectorAll('.aba').forEach((a) => a.classList.toggle('ativa', a.id === `aba-${nome}`));
  if (nome === 'qualidade') mostrarQualidade();
}
$('abas').addEventListener('click', (e) => {
  const botao = e.target.closest('button[data-aba]');
  if (botao) abrirAba(botao.dataset.aba);
});

// ---------------------------------------------------------------- status da geometria
async function mostrarStatus() {
  try {
    const i = await repo.indice();
    $('status-dados').textContent = `${i.bacias.length} bacias · base geográfica gerada em ${i.gerado_em}`;
  } catch (e) {
    $('status-dados').textContent = 'Base geográfica não encontrada (docs/dados)';
  }
}

// ---------------------------------------------------------------- arquivos enviados
const fmtN = (n) => new Intl.NumberFormat('pt-BR').format(n);
const fmtData = (ms) => (ms ? new Date(ms).toLocaleDateString('pt-BR') : '—');

function mostrarInfoArquivo(chave) {
  const caixa = $(chave === 'siout' ? 'info-siout' : 'info-fisicas');
  const p = partes[chave];
  if (!p) {
    caixa.textContent = chave === 'siout' ? 'Nenhum arquivo carregado.' : 'Base de portarias físicas indisponível.';
    caixa.className = chave === 'siout' ? 'info-arquivo' : 'info-arquivo erro';
    return;
  }
  const m = p.meta;
  if (chave === 'fisicas') {
    caixa.textContent = `✔ Base publicada (atualizada em ${fmtData(m.modificado)}) · ${fmtN(m.registros)} registros · ${fmtN(m.comCoordenadas)} com coordenadas`;
    caixa.className = 'info-arquivo ok';
    return;
  }
  const extras = [`${fmtN(m.comCoordenadas)} com coordenadas`];
  if (m.corrigidas) extras.push(`${fmtN(m.corrigidas)} corrigidas automaticamente`);
  if (m.semCoordenadas) extras.push(`${fmtN(m.semCoordenadas)} sem coordenadas utilizáveis`);
  caixa.textContent = `✔ ${m.arquivo} (arquivo de ${fmtData(m.modificado)}) · ${fmtN(m.registros)} registros · ${extras.join(' · ')}`;
  caixa.className = 'info-arquivo ok';
}

function reconstruirBase() {
  base = partes.siout ? montarBase(partes.siout, partes.fisicas) : null;
  $('btn-calcular').disabled = !base;
}

async function carregarArquivo(chave, arquivo) {
  const caixa = $('info-siout');
  const barra = $('progresso-arquivo');
  caixa.textContent = `Lendo ${arquivo.name}…`; caixa.className = 'info-arquivo';
  barra.hidden = false;
  const progresso = (f) => { barra.firstElementChild.style.width = `${Math.round(f * 100)}%`; };
  try {
    const leitura = await lerConsultaSiout(arquivo, progresso);
    leitura.meta = { ...leitura.meta, arquivo: arquivo.name, modificado: arquivo.lastModified };
    partes[chave] = leitura;
    mostrarInfoArquivo(chave);
    reconstruirBase();
    guardar('partes', { siout: partes.siout }).catch(() => {});   // opcional (só a consulta; as portarias vêm da base publicada)
  } catch (e) {
    caixa.textContent = e.message; caixa.className = 'info-arquivo erro';
  } finally {
    barra.hidden = true; progresso(0);
  }
}

$('arq-siout').addEventListener('change', (e) => { if (e.target.files[0]) carregarArquivo('siout', e.target.files[0]); });
$('btn-esquecer').addEventListener('click', async () => {
  partes.siout = null;
  await apagar('partes').catch(() => {});
  mostrarInfoArquivo('siout');
  $('arq-siout').value = '';
  reconstruirBase();
  mensagem('Dados removidos deste navegador.');
});
async function restaurarArquivos() {
  try {
    const salvo = await ler('partes');
    if (salvo?.siout) partes.siout = salvo.siout;
  } catch { /* sem armazenamento local: tudo bem */ }
  mostrarInfoArquivo('siout');
  reconstruirBase();
}

/** As portarias físicas vêm junto com o site (docs/dados/portarias_fisicas.csv), sem upload. */
async function carregarFisicasPublicadas() {
  try {
    const indice = await repo.indice();
    const r = await fetch('dados/portarias_fisicas.csv', { cache: 'no-cache' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const leitura = await lerPortariasFisicasCsv(await r.blob());
    leitura.meta = { ...leitura.meta, arquivo: 'portarias físicas (base publicada)', modificado: indice.fisicas_em ? Date.parse(indice.fisicas_em) : null };
    partes.fisicas = leitura;
  } catch (e) {
    partes.fisicas = null;
  }
  mostrarInfoArquivo('fisicas');
  reconstruirBase();
}

// ---------------------------------------------------------------- cálculo
function lerFormulario() {
  return {
    latitude: $('latitude').value, longitude: $('longitude').value, processo: $('processo').value,
    criterio_minibacia: $('criterio').value, raio_candidatas_m: $('raio').value,
    tolerancia_m: $('tolerancia').value, minibacia_manual: $('minibacia-manual').value,
  };
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const botao = $('btn-calcular');
  botao.disabled = true;
  mensagem('Calculando…', 'carregando');
  try {
    const dados = await calcularBalanco(lerFormulario(), repo, regrasAtuais(), base, (txt) => mensagem(txt, 'carregando'));
    dados.regras = regrasAtuais();
    resultadoAtual = dados;
    desenharBase(dados.mapa);
    mostrarResultado(dados);
    mensagem('Desenhando a área a montante…', 'carregando');
    // A área é desenhada aos poucos; os números acima já estão prontos.
    carregarAreaMontante(repo, dados, (polis, feitas, total) => {
      if (resultadoAtual !== dados) return;            // o usuário já fez outro cálculo
      adicionarArea(polis);
      mensagem(`Desenhando a área a montante… (${feitas}/${total})`, 'carregando');
    }).then(() => { if (resultadoAtual === dados) mensagem(''); })
      .catch((err) => mensagem(`Resultado calculado, mas o mapa da área falhou: ${err.message}`, 'erro'));
  } catch (erro) {
    mensagem(erro.message, 'erro');
  } finally {
    botao.disabled = false;
  }
});

// ---------------------------------------------------------------- resultados
function mostrarResultado(d) {
  // Resumo
  const destaques = ['7.', '8.', '14.', '15.'];
  $('aba-resumo').replaceChildren(el('table', { classe: 'tabela-resumo' }, el('tbody', {},
    Object.entries(d.resumo).map(([rotulo, valor]) =>
      el('tr', { classe: destaques.some((p) => rotulo.startsWith(p)) ? 'destaque' : '' },
        el('td', {}, rotulo),
        el('td', {}, rotulo.startsWith('2.') ? String(valor) : formatar(valor, { percentual: rotulo.includes('(%)') })))))));

  // Alertas
  const importantes = d.alertas.filter((a) => a.nivel !== 'info').length;
  const badge = $('badge-alertas');
  badge.hidden = importantes === 0;
  badge.textContent = importantes;
  $('aba-alertas').replaceChildren(...(d.alertas.length
    ? d.alertas.map((a) => el('div', { classe: `alerta ${a.nivel}` }, el('strong', {}, a.titulo), el('span', {}, a.detalhe)))
    : [el('p', { classe: 'vazio' }, 'Nenhum alerta.')]));

  // Usos
  const col = (chave, titulo, numerico = false) => ({ chave, titulo, numerico });
  const tolerancia = { chave: 'incluido_por_tolerancia', titulo: 'Só pela tolerância', formato: (l) => formatar(l.incluido_por_tolerancia) };
  const aoClicarUso = (l) => focar(Number(l.Latitude), Number(l.Longitude));
  const soma = (lista) => lista.reduce((t, l) => t + (Number(l.vazao_janeiro_balanco) || 0), 0);

  $('aba-siout').replaceChildren(
    el('p', {}, `${d.usos_siout.length} uso(s) · soma da vazão de janeiro: ${formatar(soma(d.usos_siout))} m³/s`),
    montarTabela([col('Número do cadastro', 'Cadastro'), col('Classificação', 'Classificação'),
      col('Tipo de Intervenção', 'Intervenção'), col('Tipo da Fonte de Captação', 'Fonte'), col('Status', 'Status'),
      col('Vazão média', 'Vazão média', true), col('Vazão janeiro', 'Vazão jan.', true), tolerancia],
    d.usos_siout, { aoClicar: aoClicarUso }));

  $('aba-fisicas').replaceChildren(
    el('p', {}, `${d.usos_fisicos.length} portaria(s) · soma da vazão: ${formatar(soma(d.usos_fisicos))} m³/s`),
    montarTabela([col('Processo', 'Processo'), col('Tipo', 'Tipo'), col('Finalidade', 'Finalidade'),
      col('Município', 'Município'), col('Vazão', 'Vazão', true), col('Unidade de vazão', 'Unidade'), tolerancia],
    d.usos_fisicos, { aoClicar: aoClicarUso }));

  // Candidatas
  $('aba-candidatas').replaceChildren(
    el('p', { classe: 'dica' }, 'Minibacias a até o raio informado. Se o ponto estiver na divisa, compare as opções.'),
    montarTabela([{ chave: 'Mini', titulo: 'Mini', formato: (l) => String(l.Mini) },
      col('AreaDren', 'Área de drenagem (km²)', true), col('Qref01', 'Qref01 (m³/s)', true),
      col('distancia_m', 'Distância (m)', true), { chave: 'contem_ponto', titulo: 'Contém o ponto', formato: (l) => formatar(l.contem_ponto) },
      { chave: 'usada', titulo: 'Usada', formato: (l) => (l.usada ? '● usada' : '') },
      { chave: 'acao', titulo: '', formato: (l) => (l.usada ? '' : el('button', { type: 'button', onclick: () => usarMinibacia(l.Mini) }, 'Usar esta')) }],
    d.candidatas));

  mostrarDiagnostico(d.diagnostico);
  $('exportar').hidden = false;
  abrirAba('resumo');
}

function usarMinibacia(mini) {
  $('minibacia-manual').value = mini;
  document.querySelector('details').open = true;
  form.requestSubmit();
}

function mostrarDiagnostico(diag) {
  const raiz = $('aba-diagnostico');
  if (!diag) { raiz.replaceChildren(el('p', { classe: 'vazio' }, 'Informe um número de processo no formulário para ver o diagnóstico.')); return; }
  if (!diag.localizado) { raiz.replaceChildren(el('p', { classe: 'vazio' }, `Processo ${diag.processo} não localizado nas planilhas carregadas.`)); return; }
  const item = (origem, titulo, x) => {
    const motivos = x.motivos.filter((m) => m !== x.situacao);
    return el('div', { classe: `diag-item ${x.entra ? 'entra' : 'nao-entra'}` },
      el('div', {}, el('span', { classe: `selo ${x.entra ? 'entra' : 'nao-entra'}` }, x.entra ? 'ENTRA no balanço' : 'NÃO entra no balanço'), ` — ${origem}: ${titulo}`),
      x.situacao ? el('div', { classe: 'dica' }, `Posição: ${x.situacao}`) : null,
      x.observacao ? el('div', { classe: 'dica' }, `Obs.: coordenadas corrigidas automaticamente (${x.observacao}).`) : null,
      motivos.length ? el('ul', {}, motivos.map((m) => el('li', {}, m))) : null);
  };
  raiz.replaceChildren(
    el('p', {}, `Processo ${diag.processo}: ${diag.siout.length} linha(s) na consulta SIOUT e ${diag.fisicas.length} nas portarias físicas.`),
    ...diag.siout.map((x) => item('Consulta SIOUT', `${x.cadastro} · ${x.intervencao} · ${x.status}`, x)),
    ...diag.fisicas.map((x) => item('Portaria física', `${x.processo} · ${x.status}`, x)));
}

// ---------------------------------------------------------------- qualidade dos dados
function mostrarQualidade() {
  const raiz = $('aba-qualidade');
  if (!base) { raiz.replaceChildren(el('p', { classe: 'vazio' }, 'Carregue a consulta do SIOUT para ver a qualidade dos dados.')); return; }
  const m = base.meta.siout, f = base.meta.fisicas;
  const blocos = [el('p', {}, `Consulta do SIOUT: ${fmtN(m.registros)} registros, ${fmtN(m.comCoordenadas)} com coordenadas utilizáveis, ` +
    `${fmtN(m.semCoordenadas)} sem. ` + (f ? `Portarias físicas: ${fmtN(f.registros)} registros, ${fmtN(f.comCoordenadas)} com coordenadas.` : 'Portarias físicas não carregadas.'))];

  blocos.push(el('h3', {}, 'Coordenadas corrigidas automaticamente na leitura'));
  blocos.push(base.correcoes.length
    ? montarTabela([{ chave: 'origem', titulo: 'Origem' }, { chave: 'id', titulo: 'Registro' }, { chave: 'correcao', titulo: 'Correção aplicada' }],
      base.correcoes.map(([o, id, cr]) => ({ origem: o ? 'Portaria física' : 'Consulta SIOUT', id, correcao: NOMES_CORRECAO[cr] })))
    : el('p', { classe: 'vazio' }, 'Nenhuma.'));

  const sem = base.sem.filter((x) => x[3] === 'coordenadas inválidas' || x[0] === 1);
  blocos.push(el('h3', {}, 'Coordenadas informadas, mas inválidas e sem correção possível'));
  blocos.push(sem.length
    ? montarTabela([{ chave: 'origem', titulo: 'Origem' }, { chave: 'id', titulo: 'Registro' }, { chave: 'status', titulo: 'Status' }],
      sem.slice(0, 300).map(([o, id, st]) => ({ origem: o ? 'Portaria física' : 'Consulta SIOUT', id, status: st })))
    : el('p', { classe: 'vazio' }, 'Nenhuma.'));

  blocos.push(el('h3', {}, 'Valores sem regra definida (tratados como excluídos)'));
  const naoMap = new Regras(regrasAtuais()).naoMapeados(base.dic.siout);
  const linhas = Object.entries(naoMap).flatMap(([campo, valores]) => valores.map(([valor, n]) => ({ campo, valor, n })));
  blocos.push(linhas.length
    ? montarTabela([{ chave: 'campo', titulo: 'Campo' }, { chave: 'valor', titulo: 'Valor' }, { chave: 'n', titulo: 'Registros', numerico: true }], linhas)
    : el('p', { classe: 'vazio' }, 'Todos os valores têm regra.'));

  blocos.push(el('h3', {}, 'Registros com unidade de vazão diferente de m³/s'));
  const un = [];
  for (const [rotulo, tab, dic] of [['Consulta SIOUT', base.siout, base.dic.siout], ['Portaria física', base.fisicas, base.dic.fisicas]]) {
    if (!tab) continue;
    tab.un.forEach((u, i) => { if (u) un.push({ origem: rotulo, id: tab.id[i], vazao: tab.vm[i], unidade: dic.un[u - 1][0] }); });
  }
  blocos.push(un.length
    ? montarTabela([{ chave: 'origem', titulo: 'Origem' }, { chave: 'id', titulo: 'Registro' }, { chave: 'vazao', titulo: 'Vazão', numerico: true }, { chave: 'unidade', titulo: 'Unidade' }], un)
    : el('p', { classe: 'vazio' }, 'Nenhum.'));
  raiz.replaceChildren(...blocos);
}

// ---------------------------------------------------------------- demais botões
$('exp-xlsx').addEventListener('click', (e) => { e.preventDefault(); if (resultadoAtual) exportarExcel(resultadoAtual); });
$('exp-resumo').addEventListener('click', (e) => { e.preventDefault(); if (resultadoAtual) exportarResumoCsv(resultadoAtual); });
$('exp-usos').addEventListener('click', (e) => { e.preventDefault(); if (resultadoAtual) exportarUsosCsv(resultadoAtual); });
for (const id of ['latitude', 'longitude']) {
  $(id).addEventListener('change', () => {
    const lat = parseFloat($('latitude').value.replace(',', '.')), lon = parseFloat($('longitude').value.replace(',', '.'));
    if (!Number.isNaN(lat) && !Number.isNaN(lon)) definirPontoProvisorio(lat, lon);
  });
}

// ---------------------------------------------------------------- início
iniciarMapa((lat, lon) => {
  $('latitude').value = lat.toFixed(5);
  $('longitude').value = lon.toFixed(5);
  $('minibacia-manual').value = '';
});
mostrarStatus();
carregarRegras().catch((e) => mensagem(e.message, 'erro'));
restaurarArquivos();
carregarFisicasPublicadas();

// Ponto de entrada: liga formulário, mapa, abas e resultados.
import { el, formatar } from './utilitarios.js';
import { montarTabela } from './tabelas.js';
import { iniciarMapa, desenharBase, adicionarArea, definirPontoProvisorio, focar } from './mapa.js';
import { carregarRegras, salvarRegras, restaurarPadrao, regrasAtuais } from './regras.js';
import { exportarExcel, exportarResumoCsv, exportarUsosCsv } from './exportacao.js';
import { Repositorio } from './nucleo/dados.js';
import { Regras } from './nucleo/regras.js';
import { calcularBalanco, carregarAreaMontante } from './nucleo/balanco.js';

const $ = (id) => document.getElementById(id);
const form = $('form-balanco');
const repo = new Repositorio('dados/');
let resultadoAtual = null;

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

// ---------------------------------------------------------------- status dos dados
async function mostrarStatus() {
  try {
    const i = await repo.indice();
    $('status-dados').textContent =
      `Consulta SIOUT de ${i.consulta_siout_em.split('-').reverse().join('/')} · ${i.bacias.length} bacias · dados gerados em ${i.gerado_em}`;
  } catch (e) {
    $('status-dados').textContent = 'Dados não encontrados (rode a ferramenta de pré-processamento)';
  }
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
    const dados = await calcularBalanco(lerFormulario(), repo, regrasAtuais(), (txt) => mensagem(txt, 'carregando'));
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
  const destaques = ['7.', '13.', '14.'];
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
  if (!diag.localizado) { raiz.replaceChildren(el('p', { classe: 'vazio' }, `Processo ${diag.processo} não localizado entre os usos desta bacia.`)); return; }
  const item = (origem, titulo, x) => {
    const motivos = x.motivos.filter((m) => m !== x.situacao);
    return el('div', { classe: `diag-item ${x.entra ? 'entra' : 'nao-entra'}` },
      el('div', {}, el('span', { classe: `selo ${x.entra ? 'entra' : 'nao-entra'}` }, x.entra ? 'ENTRA no balanço' : 'NÃO entra no balanço'), ` — ${origem}: ${titulo}`),
      x.situacao ? el('div', { classe: 'dica' }, `Posição: ${x.situacao}`) : null,
      motivos.length ? el('ul', {}, motivos.map((m) => el('li', {}, m))) : null);
  };
  raiz.replaceChildren(
    el('p', {}, `Processo ${diag.processo}: ${diag.siout.length} linha(s) na consulta SIOUT e ${diag.fisicas.length} nas portarias físicas.`),
    ...diag.siout.map((x) => item('Consulta SIOUT', `${x.cadastro} · ${x.intervencao} · ${x.status}`, x)),
    ...diag.fisicas.map((x) => item('Portaria física', `${x.processo} · ${x.status}`, x)));
}

// ---------------------------------------------------------------- qualidade dos dados
async function mostrarQualidade() {
  const raiz = $('aba-qualidade');
  raiz.replaceChildren(el('p', { classe: 'vazio' }, 'Analisando…'));
  try {
    const [dic, indice, qual, sem] = await Promise.all([repo.dic(), repo.indice(), fetch('dados/qualidade.json').then((r) => r.json()), repo.semCoordenadas()]);
    const naoMap = new Regras(regrasAtuais()).naoMapeados(dic.siout);
    const blocos = [el('p', {}, `Consulta SIOUT: ${formatar(indice.n_siout)} registros com coordenadas e ${formatar(sem.filter((s) => s[0] === 0).length)} sem coordenadas. ` +
      `Portarias físicas: ${formatar(indice.n_fisicas)} com coordenadas.`)];
    blocos.push(el('h3', {}, 'Valores sem regra definida (tratados como excluídos)'));
    const linhas = Object.entries(naoMap).flatMap(([campo, valores]) => valores.map(([valor, n]) => ({ campo, valor, n })));
    blocos.push(linhas.length
      ? montarTabela([{ chave: 'campo', titulo: 'Campo' }, { chave: 'valor', titulo: 'Valor' }, { chave: 'n', titulo: 'Registros', numerico: true }], linhas)
      : el('p', { classe: 'vazio' }, 'Todos os valores têm regra.'));
    blocos.push(el('h3', {}, 'Registros com unidade de vazão diferente de m³/s'));
    const un = qual.unidades.map(([origem, id, vazao, unidade]) => ({ origem: origem ? 'Portaria física' : 'Consulta SIOUT', id, vazao, unidade }));
    blocos.push(un.length
      ? montarTabela([{ chave: 'origem', titulo: 'Origem' }, { chave: 'id', titulo: 'Registro' }, { chave: 'vazao', titulo: 'Vazão', numerico: true }, { chave: 'unidade', titulo: 'Unidade' }], un)
      : el('p', { classe: 'vazio' }, 'Nenhum.'));
    raiz.replaceChildren(...blocos);
  } catch (e) {
    raiz.replaceChildren(el('p', { classe: 'alerta erro' }, e.message));
  }
}

// ---------------------------------------------------------------- demais botões
$('btn-salvar-regras').addEventListener('click', () => {
  try { salvarRegras(); mensagem('Regras salvas neste navegador. Calcule novamente para aplicá-las.'); }
  catch (e) { mensagem('Não foi possível salvar (armazenamento do navegador bloqueado).', 'erro'); }
});
$('btn-restaurar-regras').addEventListener('click', () => { restaurarPadrao(); mensagem('Regras padrão restauradas.'); });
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

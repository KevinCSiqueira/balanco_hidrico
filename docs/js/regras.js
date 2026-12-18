// Regras de seleção dos usos: única para todos os usuários (config/regras_balanco.json), exibida somente para leitura.
import { el } from './utilitarios.js';

const GRUPOS = [
  ['intervencoes', 'Tipos de intervenção'],
  ['fontes', 'Fontes de captação'],
  ['categorias_aceitas', 'Categorias de status'],
];
let regras = null;

export const regrasAtuais = () => regras;

export async function carregarRegras() {
  const r = await fetch('config/regras_balanco.json', { cache: 'no-cache' });   // sempre a versão publicada
  if (!r.ok) throw new Error('Não foi possível carregar as regras de seleção.');
  regras = await r.json();
  document.getElementById('versao-regras').textContent = regras.versao ? `(versão ${regras.versao})` : '';
  document.getElementById('regras-conteudo').replaceChildren(...GRUPOS.map(([chave, titulo]) =>
    el('fieldset', {}, el('legend', {}, titulo),
      Object.entries(regras[chave]).map(([nome, aceito]) =>
        el('div', { classe: `item-regra ${aceito ? '' : 'nao'}` }, el('b', {}, aceito ? '✔' : '✖'), nome)))));
}

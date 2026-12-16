// Painel "Regras de seleção dos usos". O padrão vem de config/regras_balanco.json; as alterações do
// usuário ficam guardadas no próprio navegador (localStorage).
import { el } from './utilitarios.js';

const CHAVE = 'outorga.regras.v1';
const GRUPOS = [
  ['intervencoes', 'Tipos de intervenção'],
  ['fontes', 'Fontes de captação'],
  ['categorias_aceitas', 'Categorias de status'],
];
let padrao = null;
let regras = null;

function lerSalvas() {
  try { return JSON.parse(localStorage.getItem(CHAVE)); } catch { return null; }   // localStorage pode estar bloqueado
}

export function regrasAtuais() { return regras; }

export async function carregarRegras() {
  padrao = await (await fetch('config/regras_balanco.json')).json();
  const salvas = lerSalvas();
  // Mescla: se o padrão ganhar valores novos, eles aparecem mesmo para quem já salvou regras.
  regras = structuredClone(padrao);
  if (salvas) for (const [g] of GRUPOS) Object.assign(regras[g], salvas[g] ?? {});
  desenhar();
}

function desenhar() {
  const raiz = document.getElementById('regras-conteudo');
  raiz.replaceChildren(...GRUPOS.map(([chave, titulo]) =>
    el('fieldset', {}, el('legend', {}, titulo),
      Object.keys(regras[chave]).map((nome) =>
        el('label', {}, el('input', { type: 'checkbox', 'data-grupo': chave, 'data-nome': nome }), nome)))));
  raiz.querySelectorAll('input').forEach((i) => { i.checked = regras[i.dataset.grupo][i.dataset.nome]; });
  raiz.addEventListener('change', lerCaixas);
}

function lerCaixas() {
  document.querySelectorAll('#regras-conteudo input').forEach((i) => { regras[i.dataset.grupo][i.dataset.nome] = i.checked; });
}

export function salvarRegras() {
  lerCaixas();
  localStorage.setItem(CHAVE, JSON.stringify(regras));
}

export function restaurarPadrao() {
  localStorage.removeItem(CHAVE);
  regras = structuredClone(padrao);
  desenhar();
}

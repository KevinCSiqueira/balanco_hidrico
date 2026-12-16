// Monta tabelas HTML a partir de listas de objetos.
import { el, formatar } from './utilitarios.js';

/**
 * colunas: [{ chave, titulo, numerico?, formato?(linha) }]
 * opcoes.aoClicar(linha): torna as linhas clicáveis.
 */
export function montarTabela(colunas, linhas, { aoClicar } = {}) {
  if (!linhas.length) return el('p', { classe: 'vazio' }, 'Nenhum registro.');
  const cabecalho = el('tr', {}, colunas.map((c) => el('th', {}, c.titulo)));
  const corpo = linhas.map((linha) => {
    const tr = el('tr', aoClicar ? { classe: 'clicavel', onclick: () => aoClicar(linha) } : {},
      colunas.map((c) => {
        const valor = c.formato ? c.formato(linha) : formatar(linha[c.chave]);
        return valor instanceof Node
          ? el('td', {}, valor)
          : el('td', c.numerico ? { classe: 'num' } : {}, valor);
      }));
    return tr;
  });
  return el('table', {}, el('thead', {}, cabecalho), el('tbody', {}, corpo));
}

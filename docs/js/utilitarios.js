// Funções pequenas e reutilizáveis: criar elementos e formatar números.

/** Cria um elemento HTML. Textos entram sempre como texto (nunca como HTML): seguro contra injeção. */
export function el(tag, atributos = {}, ...filhos) {
  const no = document.createElement(tag);
  for (const [chave, valor] of Object.entries(atributos)) {
    if (chave === 'classe') no.className = valor;
    else if (chave.startsWith('on')) no.addEventListener(chave.slice(2), valor);
    else if (valor !== false && valor != null) no.setAttribute(chave, valor);
  }
  for (const filho of filhos.flat()) {
    if (filho == null || filho === false) continue;
    no.append(filho instanceof Node ? filho : document.createTextNode(String(filho)));
  }
  return no;
}

const fmtNumero = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 6 });
const fmtPercentual = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Formata qualquer valor para exibição em pt-BR. */
export function formatar(valor, { percentual = false } = {}) {
  if (valor === null || valor === undefined || valor === '') return '—';
  if (typeof valor === 'boolean') return valor ? 'sim' : 'não';
  if (typeof valor === 'number') return (percentual ? fmtPercentual : fmtNumero).format(valor);
  return String(valor);
}

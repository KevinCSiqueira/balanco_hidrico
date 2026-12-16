// Regras de seleção dos usos (equivalem aos dicionários do notebook).

/** Padroniza um texto para comparação: sem apóstrofos, espaços únicos, minúsculas. */
export function normalizar(valor) {
  if (valor === null || valor === undefined) return '';
  return String(valor).replace(/[’'`´ʼ\u0091\u0092]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

export class Regras {
  constructor(json) {
    this.interv = new Map(Object.entries(json.intervencoes).map(([k, v]) => [normalizar(k), v]));
    this.fonte = new Map(Object.entries(json.fontes).map(([k, v]) => [normalizar(k), v]));
    this.categoriaDeStatus = new Map();
    for (const [cat, lista] of Object.entries(json.status_categorias)) {
      for (const s of lista) this.categoriaDeStatus.set(normalizar(s), cat);
    }
    this.categoriaAceita = json.categorias_aceitas;
  }

  categoria(statusNormalizado) {
    return this.categoriaDeStatus.get(statusNormalizado) ?? null;
  }

  statusAceito(statusNormalizado) {
    const cat = this.categoria(statusNormalizado);
    return cat !== null && this.categoriaAceita[cat] === true;
  }

  /** Para um dicionário [[valor, n], ...] devolve vetores booleanos indexados pelo código. */
  tabelasSiout(dic) {
    return {
      iv: dic.iv.map(([v]) => this.interv.get(normalizar(v)) === true),
      fo: dic.fo.map(([v]) => this.fonte.get(normalizar(v)) === true),
      st: dic.st.map(([v]) => this.statusAceito(normalizar(v))),
    };
  }

  /** Valores do dicionário que nenhuma regra conhece: {campo: [[valor, n], ...]} */
  naoMapeados(dic, contagens = null) {
    const saida = {};
    const campos = [
      ['Tipo de Intervenção', 'iv', this.interv], ['Tipo da Fonte de Captação', 'fo', this.fonte],
      ['Status', 'st', this.categoriaDeStatus],
    ];
    for (const [rotulo, chave, mapa] of campos) {
      const lista = [];
      dic[chave].forEach(([valor, n], i) => {
        const nn = normalizar(valor);
        if (nn !== '' && !mapa.has(nn)) lista.push([valor, contagens ? contagens[chave][i] : n]);
      });
      const filtrada = lista.filter(([, n]) => n > 0);
      if (filtrada.length) saida[rotulo] = filtrada;
    }
    return saida;
  }
}

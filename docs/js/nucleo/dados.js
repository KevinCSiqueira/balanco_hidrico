// Acesso aos arquivos geográficos pré-processados (docs/dados). Baixados sob demanda e guardados em cache.
import { decodificarQuadricula } from './geometria.js';

export class ErroDeNegocio extends Error {}

const MAX_QUADRICULAS = 160;   // limite de quadrículas decodificadas na memória (as mais antigas saem primeiro)
const MAX_BACIAS = 3;

/** Executa fn(item) para todos os itens, com no máximo `n` execuções ao mesmo tempo. */
export async function emParalelo(itens, n, fn) {
  let proximo = 0;
  const trabalhador = async () => { while (proximo < itens.length) await fn(itens[proximo++]); };
  await Promise.all(Array.from({ length: Math.min(n, itens.length) }, trabalhador));
}

export class Repositorio {
  /**
   * base: pasta dos dados (ex.: 'dados/'). carregar: (url) => Promise<objeto JSON>;
   * por padrão usa fetch (nos testes com Node substituímos por leitura de disco).
   */
  constructor(base = 'dados/', carregar = null) {
    this.base = base;
    this.carregar = carregar || (async (url) => {
      const r = await fetch(url);
      if (!r.ok) throw new ErroDeNegocio(`Não foi possível baixar ${url} (${r.status}).`);
      return r.json();
    });
    this._json = new Map();      // arquivo -> promessa do JSON
    this._geo = new Map();       // "ix_iy" -> promessa das feições decodificadas (ordem = uso recente)
    this._bacias = new Map();    // cod -> promessa
  }

  _obter(arquivo) {
    if (!this._json.has(arquivo)) {
      const promessa = this.carregar(this.base + arquivo);
      promessa.catch(() => this._json.delete(arquivo));   // não guardar falhas
      this._json.set(arquivo, promessa);
    }
    return this._json.get(arquivo);
  }

  indice() { return this._obter('indice.json'); }

  /** Feições de uma quadrícula já decodificadas (ou [] se a quadrícula não existe). */
  async quadricula(ix, iy) {
    const indice = await this.indice();
    const chave = `${ix}_${iy}`;
    if (!indice.quadriculas.includes(chave)) return [];
    if (this._geo.has(chave)) {                           // renova a posição (mais recente)
      const p = this._geo.get(chave);
      this._geo.delete(chave); this._geo.set(chave, p);
      return p;
    }
    const promessa = this.carregar(`${this.base}geo/${chave}.json`)
      .then((cru) => decodificarQuadricula(cru, indice.grade.esc));
    promessa.catch(() => this._geo.delete(chave));
    this._geo.set(chave, promessa);
    while (this._geo.size > MAX_QUADRICULAS) this._geo.delete(this._geo.keys().next().value);
    return promessa;
  }

  /** Tabela de atributos da bacia + estruturas para percorrer a drenagem. */
  bacia(cod) {
    if (this._bacias.has(cod)) {
      const p = this._bacias.get(cod);
      this._bacias.delete(cod); this._bacias.set(cod, p);
      return p;
    }
    const promessa = this._obter(`bacia_${cod}.json`).then((t) => {
      const porMini = new Map(), montantes = new Map();
      for (let row = 0; row < t.n; row++) {
        const m = t.mini[row];
        if (m < 0) continue;
        if (!porMini.has(m)) porMini.set(m, []);
        porMini.get(m).push(row);
        const j = t.jus[row];
        if (j >= 0) {
          if (!montantes.has(j)) montantes.set(j, new Set());
          montantes.get(j).add(m);
        }
      }
      return { ...t, porMini, montantes };
    });
    promessa.catch(() => this._bacias.delete(cod));
    this._bacias.set(cod, promessa);
    while (this._bacias.size > MAX_BACIAS) {
      const antiga = this._bacias.keys().next().value;
      this._bacias.delete(antiga);
      this._json.delete(`bacia_${antiga}.json`);          // libera também o JSON bruto
    }
    return promessa;
  }
}

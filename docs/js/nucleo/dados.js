// Acesso aos arquivos pré-processados (docs/dados). Tudo é baixado sob demanda e guardado em cache.
import { decodificarQuadricula } from './geometria.js';

export class ErroDeNegocio extends Error {}

export class Repositorio {
  /**
   * base: pasta dos dados (ex.: 'dados/'). carregar: função (url) => Promise<objeto JSON>;
   * por padrão usa fetch (nos testes com Node substituímos por leitura de disco).
   */
  constructor(base = 'dados/', carregar = null) {
    this.base = base;
    this.carregar = carregar || (async (url) => {
      const r = await fetch(url);
      if (!r.ok) throw new ErroDeNegocio(`Não foi possível baixar ${url} (${r.status}).`);
      return r.json();
    });
    this._cache = new Map();
    this.bytesBaixados = 0;
  }

  _obter(arquivo) {
    if (!this._cache.has(arquivo)) {
      const promessa = this.carregar(this.base + arquivo);
      promessa.catch(() => this._cache.delete(arquivo));  // não guardar falhas
      this._cache.set(arquivo, promessa);
    }
    return this._cache.get(arquivo);
  }

  indice() { return this._obter('indice.json'); }
  dic() { return this._obter('dic.json'); }
  semCoordenadas() { return this._obter('sem_coordenadas.json'); }

  /** Feições de uma quadrícula já decodificadas (ou [] se a quadrícula não existe). */
  async quadricula(ix, iy) {
    const indice = await this.indice();
    const chave = `${ix}_${iy}`;
    if (!indice.quadriculas.includes(chave)) return [];
    const cru = await this._obter(`geo/${chave}.json`);
    if (!cru.__decodificada) {
      const dec = decodificarQuadricula(cru, indice.grade.esc);
      this._cache.set(`geo/${chave}.json`, Promise.resolve(Object.assign(dec, { __decodificada: true })));
      return dec;
    }
    return cru;
  }

  /** Tabela de atributos da bacia + estruturas para percorrer a drenagem. */
  async bacia(cod) {
    const chave = `bacia:${cod}`;
    if (!this._cache.has(chave)) {
      this._cache.set(chave, this._obter(`bacia_${cod}.json`).then((t) => {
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
      }));
    }
    return this._cache.get(chave);
  }

  usos(cod) { return this._obter(`usos_${cod}.json`); }
}

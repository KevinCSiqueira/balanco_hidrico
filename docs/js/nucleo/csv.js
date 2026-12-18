// Leitor de CSV que funciona em pedaços (aguenta arquivos de 100+ MB sem travar a página).
// Entende campos entre aspas, inclusive com ';' e quebras de linha dentro do texto.

const TAM_PEDACO = 8 * 1024 * 1024;
const ASPAS = 34, QUEBRA = 10, RETORNO = 13;

class Analisador {
  constructor(delimitador, aoRegistro) {
    this.delim = delimitador.charCodeAt(0);
    this.aoRegistro = aoRegistro;
    this.campo = '';
    this.linha = [];
    this.campoVazio = true;      // ainda não entrou nenhum caractere neste campo
    this.emAspas = false;
    this.aspaPendente = false;   // vimos uma aspa dentro de aspas e o próximo pedaço decide se fecha ou escapa
    this.pularLF = false;        // \r no fim de um pedaço: ignorar o \n que vem no início do próximo
    this.total = 0;
  }

  _fecharCampo() {
    this.linha.push(this.campo);
    this.campo = '';
    this.campoVazio = true;
  }

  _fecharLinha() {
    // linhas totalmente vazias são ignoradas
    if (!(this.linha.length === 1 && this.linha[0] === '')) {
      this.aoRegistro(this.linha, this.total++);
    }
    this.linha = [];
  }

  alimentar(texto) {
    const n = texto.length;
    let i = 0;
    if (this.pularLF) {
      if (texto.charCodeAt(0) === QUEBRA) i = 1;
      this.pularLF = false;
    }
    if (this.aspaPendente) {
      this.aspaPendente = false;
      if (texto.charCodeAt(0) === ASPAS) { this.campo += '"'; i = 1; } else this.emAspas = false;
    }
    while (i < n) {
      if (this.emAspas) {
        const j = texto.indexOf('"', i);
        if (j === -1) { this.campo += texto.slice(i); return; }
        this.campo += texto.slice(i, j);
        if (j + 1 >= n) { this.aspaPendente = true; return; }
        if (texto.charCodeAt(j + 1) === ASPAS) { this.campo += '"'; i = j + 2; } else { this.emAspas = false; i = j + 1; }
        continue;
      }
      if (texto.charCodeAt(i) === ASPAS && this.campoVazio) {   // aspa de abertura (só no início do campo)
        this.emAspas = true; this.campoVazio = false; i++;
        continue;
      }
      let j = i;
      while (j < n) {
        const c = texto.charCodeAt(j);
        if (c === this.delim || c === QUEBRA || c === RETORNO) break;
        j++;
      }
      if (j > i) { this.campo += texto.slice(i, j); this.campoVazio = false; }
      if (j >= n) return;
      const c = texto.charCodeAt(j);
      this._fecharCampo();
      if (c !== this.delim) {
        this._fecharLinha();
        if (c === RETORNO) {
          if (j + 1 < n) { if (texto.charCodeAt(j + 1) === QUEBRA) j++; } else this.pularLF = true;
        }
      }
      i = j + 1;
    }
  }

  finalizar() {
    if (this.aspaPendente) { this.aspaPendente = false; this.emAspas = false; }
    if (this.campo !== '' || this.linha.length) { this._fecharCampo(); this._fecharLinha(); }
  }
}

/** O arquivo é UTF-8 válido? Se não for, assumimos Windows-1252 (padrão da exportação do SIOUT). */
async function ehUtf8(blob) {
  const dec = new TextDecoder('utf-8', { fatal: true });
  try {
    for (let i = 0; i < blob.size; i += TAM_PEDACO) {
      dec.decode(new Uint8Array(await blob.slice(i, i + TAM_PEDACO).arrayBuffer()), { stream: true });
    }
    dec.decode();
    return true;
  } catch { return false; }
}

/**
 * Lê o CSV por pedaços e chama aoRegistro(celulas, numero) para cada registro (o 0 é o cabeçalho).
 * aoProgredir(fração 0..1) é chamado a cada pedaço.
 */
export async function lerCsv(blob, aoRegistro, aoProgredir = () => {}, delimitador = ';') {
  const codificacao = (await ehUtf8(blob)) ? 'utf-8' : 'windows-1252';
  const dec = new TextDecoder(codificacao);
  const an = new Analisador(delimitador, aoRegistro);
  for (let i = 0; i < blob.size; i += TAM_PEDACO) {
    let texto = dec.decode(new Uint8Array(await blob.slice(i, i + TAM_PEDACO).arrayBuffer()), { stream: true });
    if (i === 0 && texto.charCodeAt(0) === 0xfeff) texto = texto.slice(1);   // BOM
    an.alimentar(texto);
    aoProgredir(Math.min(1, (i + TAM_PEDACO) / blob.size));
    await new Promise((r) => setTimeout(r));                                 // devolve o controle à página
  }
  an.finalizar();
  return { registros: an.total, codificacao };
}

/** Versão para texto já em memória (usada em testes). */
export function lerCsvTexto(texto, delimitador = ';') {
  const saida = [];
  const an = new Analisador(delimitador, (c) => saida.push(c));
  an.alimentar(texto);
  an.finalizar();
  return saida;
}

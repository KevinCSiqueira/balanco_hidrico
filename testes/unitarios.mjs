// Testes do leitor de CSV e da correção de coordenadas. Rodar: node testes/unitarios.mjs
import assert from 'node:assert/strict';
import { lerCsvTexto, lerCsv } from '../docs/js/nucleo/csv.js';
import { escolherCoordenadas, lerConsultaSiout, numero } from '../docs/js/nucleo/usos.js';

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log('  ✔', nome); };
const okA = async (nome, fn) => { await fn(); n++; console.log('  ✔', nome); };

console.log('CSV');
ok('campos simples e CRLF', () => assert.deepEqual(lerCsvTexto('a;b;c\r\n1;2;3\r\n'), [['a', 'b', 'c'], ['1', '2', '3']]));
ok('; dentro de aspas', () => assert.deepEqual(lerCsvTexto('a;b\n"x; y";2\n'), [['a', 'b'], ['x; y', '2']]));
ok('aspas duplicadas e quebra de linha dentro do campo', () => assert.deepEqual(lerCsvTexto('a;b\n"diz ""oi""\nlinha2";2\n'), [['a', 'b'], ['diz "oi"\nlinha2', '2']]));
ok('campo vazio e último campo sem quebra', () => assert.deepEqual(lerCsvTexto('a;b;c\n1;;3'), [['a', 'b', 'c'], ['1', '', '3']]));
ok('aspa solta no meio de campo sem aspas é texto', () => assert.deepEqual(lerCsvTexto('a;b\n5" tubo;2\n'), [['a', 'b'], ['5" tubo', '2']]));
await okA('pedaços: o resultado não depende de onde o arquivo é cortado', async () => {
  const texto = 'id;end;v\n' + Array.from({ length: 4000 }, (_, i) => `${i};"rua ""A""; ${i}\nfundos";${i * 2}`).join('\r\n') + '\r\n';
  const blob = new Blob([texto]);
  const ref = lerCsvTexto(texto);
  const lidos = [];
  await lerCsv(blob, (c) => lidos.push(c));
  assert.deepEqual(lidos, ref);
});

console.log('Números e coordenadas');
ok('decimal com vírgula, notação científica, milhar', () => {
  assert.equal(numero('-29,6073'), -29.6073); assert.equal(numero('5,6E-05'), 5.6e-5);
  assert.equal(numero('1.234,5'), 1234.5); assert.equal(numero('-'), null); assert.equal(numero(''), null);
});
ok('par correto é mantido', () => assert.deepEqual(escolherCoordenadas([[-29.5, -51.2]]), { la: -29.5, lo: -51.2, cr: 0 }));
ok('latitude/longitude invertidas', () => assert.deepEqual(escolherCoordenadas([[-51.2, -29.5]]), { la: -29.5, lo: -51.2, cr: 2 }));
ok('início inválido: usa o ponto final', () => assert.deepEqual(escolherCoordenadas([[-54.59, -54.36], [-27.59, -54.37]]), { la: -27.59, lo: -54.37, cr: 1 }));
ok('prefere par correto do ponto final a inverter o início', () =>
  assert.deepEqual(escolherCoordenadas([[-51.99, -28.69], [-28.69, -51.99]]), { la: -28.69, lo: -51.99, cr: 1 }));
ok('irrecuperável', () => assert.equal(escolherCoordenadas([[-30.1, -19.5]]), null));

console.log('Consulta SIOUT');
const cab = ['Número do cadastro', 'Classificação', 'Tipo de Intervenção', 'Tipo da Fonte de Captação', 'Status', 'Vazão média', 'Vazão janeiro',
  'Unidade de medida da vazão', 'Endereço da localização', 'Distrito', 'E-mail', 'Latitude', 'Longitude', 'Latitude (ponto final)', 'Longitude (ponto final)'];
const linha = (id, end, la, lo, la2 = '-', lo2 = '-') => [id, 'Outorga', 'Bombeamento', 'Rio', 'Concedida', '0,5', '0,6', 'm³/s', end, 'D', 'a@b.com', la, lo, la2, lo2];
async function siout(linhas, delim = ';') {
  const texto = [cab, ...linhas].map((l) => l.join(delim)).join('\r\n');
  return lerConsultaSiout(new Blob([Buffer.from(texto, 'latin1')]));
}
await okA('linha normal', async () => {
  const r = await siout([linha('1/1', 'Rua A', '-29,5', '-51,2')]);
  assert.equal(r.tabela.id.length, 1); assert.equal(r.tabela.vj[0], 0.6); assert.equal(r.tabela.la[0], -29.5);
});
await okA(';' + ' sem aspas no endereço desloca colunas — coordenadas são recuperadas', async () => {
  const r = await siout([linha('2/2', 'Rua A; km 5; fundos', '-29,5', '-51,2'), linha('3/3', 'Rua B', '-28,1', '-50,2')]);
  assert.equal(r.tabela.id.length, 2);
  assert.equal(r.tabela.la[0], -29.5); assert.equal(r.tabela.lo[0], -51.2);
  assert.equal(r.tabela.vm[0], 0.5);            // colunas antes do endereço continuam corretas
  assert.equal(r.tabela.cr[0], 4); assert.equal(r.tabela.cr[1], 0); assert.equal(r.meta.deslocadas, 1);
});
await okA('coordenadas no ponto final / invertidas / sem coordenadas', async () => {
  const r = await siout([linha('4/4', 'x', '-54,5', '-54,3', '-27,5', '-54,3'), linha('5/5', 'x', '-51,2', '-29,5'), linha('6/6', 'x', '-', '-')]);
  assert.deepEqual(r.tabela.cr, [1, 2]); assert.equal(r.meta.semCoordenadas, 1); assert.equal(r.sem[0][3], 'sem coordenadas');
});
await okA('coluna de latitude/longitude em outra posição (cabeçalho reordenado)', async () => {
  const cab2 = [...cab.slice(0, 11), 'Longitude', 'Latitude', ...cab.slice(13)];
  const texto = [cab2, ['7/7', 'Outorga', 'Bombeamento', 'Rio', 'Concedida', '0,5', '0,6', 'm³/s', 'x', 'D', 'a@b', '-51,2', '-29,5', '-', '-']].map((l) => l.join(';')).join('\n');
  const r = await lerConsultaSiout(new Blob([texto]));
  assert.equal(r.tabela.la[0], -29.5); assert.equal(r.tabela.lo[0], -51.2);
});
await okA('sem cabeçalho de coordenadas: descobre pelo conteúdo', async () => {
  const cab3 = cab.map((c) => (/itude/.test(c) ? 'campo' + c.length + Math.random() : c));
  const linhas = Array.from({ length: 60 }, (_, i) => linha(`${i}/9`, 'x', `-29,${10 + i}`, `-51,${10 + i}`));
  const texto = [cab3, ...linhas].map((l) => l.join(';')).join('\n');
  const r = await lerConsultaSiout(new Blob([texto]));
  assert.equal(r.tabela.id.length, 60); assert.equal(r.tabela.la[0], -29.1);
});
await okA('arquivo errado dá mensagem clara', async () => {
  await assert.rejects(() => lerConsultaSiout(new Blob(['a;b\n1;2\n'])), /não parece ser a consulta do SIOUT/);
});
console.log(`\n${n} testes passaram.`);

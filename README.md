# Balanço hídrico por minibacia – versão web (DIOUT)

Mesmo cálculo do notebook do Colab, mas rodando **inteiro no navegador**, publicado como site estático
(GitHub Pages), sem servidor. Os dados geográficos (2,6 GB) foram pré-processados em arquivos pequenos
(362 MB no total, ~100 MB compactados; cada consulta baixa só o que precisa).

## Como publicar no GitHub Pages

1. Crie um repositório no GitHub e envie esta pasta inteira (inclusive `docs/dados`).
2. Em **Settings → Pages**, escolha *Deploy from a branch*, branch `main`, pasta **/docs**.
3. Após alguns minutos o site fica em `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/`.

Para testar no seu computador: `cd docs` e `python -m http.server 8000`, depois abra http://localhost:8000
(não funciona abrindo o index.html com duplo clique: o navegador bloqueia a leitura dos arquivos de dados).

## ⚠️ Antes de publicar: privacidade

O site público (e o repositório, se for público) permite baixar **todos os usos pré-processados**: número do
cadastro/processo, coordenadas, tipo de intervenção, fonte, status e vazões. Nomes, CPF e CNPJ **não** são incluídos.
Mesmo assim, converse com a chefia/encarregado de dados da SEMA (LGPD, Lei de Acesso à Informação) antes de
publicar abertamente. Alternativa: hospedar com acesso restrito (ex.: Firebase Hosting com login, ou GitHub Pages
em repositório privado, que exige plano pago).

## Como atualizar os dados (consulta SIOUT nova, portarias novas, bases hidrológicas novas)

```
pip install -r ferramentas/requirements.txt
python ferramentas/preparar_dados_web.py --pasta-dados "C:/caminho/Balanço hídrico"
```
A pasta de dados é a mesma do Colab (`consulta_siout.csv`, `portarias_fisicas.xlsx`,
`geo/mini_bacias_geojson/*.geojson`). Leva alguns minutos e regrava `docs/dados/`. Depois é só enviar ao GitHub
(`git add docs/dados && git commit && git push`). Se o nome de um GeoJSON mudar, ajuste `ferramentas/bacias.json`.
O script é retomável (`--orcamento 230` para parar após N segundos e continuar rodando de novo).

## Como funciona (para estudar)

**Ideia central:** a parte pesada (qual minibacia contém/está a ≤ 50 m de cada uso, com a distância exata em
EPSG:5880) é feita **uma vez** no pré-processamento. No navegador, o balanço vira uma busca em grafo + soma.

```
ferramentas/preparar_dados_web.py   pré-processamento (Python)
docs/index.html, css/, js/          interface
docs/js/nucleo/geometria.js         ponto-em-polígono e distância (planos locais, em metros)
docs/js/nucleo/dados.js             baixa/guarda em cache os arquivos de dados
docs/js/nucleo/regras.js            regras de seleção dos usos (dicionários do notebook)
docs/js/nucleo/balanco.js           o cálculo (equivale às células do notebook) + diagnóstico
docs/js/principal.js, mapa.js, ...  tela, mapa (Leaflet), tabelas, exportação (CSV/Excel)
docs/dados/                         dados gerados (não editar à mão)
testes/                             rodar_js.mjs e estresse.mjs (Node 18+)
```
Arquivos de dados: `bacia_<COD>.json` (atributos + caixa de cada minibacia), `usos_<COD>.json` (usos próximos à
bacia e minibacias a ≤ 50 m), `geo/<x>_<y>.json` (polígonos em quadrículas de 0,25°, coordenadas em inteiros
de 1e-5°), `dic.json`, `indice.json`, `sem_coordenadas.json`, `qualidade.json`.

## Diferenças em relação ao notebook

- Tolerância máxima 50 m e raio de candidatas máximo 100 m (limites dos dados pré-processados).
- Polígonos guardados com resolução de ~1 m; fragmentos menores que isso não existem no mapa/localização
  (os usos continuam atribuídos com as geometrias originais). Para um ponto exatamente sobre a divisa entre duas
  minibacias, a escolha pode diferir do notebook; o programa avisa quando há mais de uma candidata.
- Minibacia dividida em feições com `Qref01` diferentes: usa a mais próxima do ponto e avisa (o notebook usava a primeira).
- Unidades de vazão ≠ m³/s: somadas como no notebook, mas com alerta. Valores sem regra: excluídos, mas listados.
- Resumo com 6 casas decimais; "Percentual Outorgável" em % (50,00).
- Nomes de usuário, CPF/CNPJ não aparecem nas tabelas (dados pessoais).
- Regras de seleção editáveis na tela ficam salvas no navegador de cada pessoa (localStorage).

## Validação

Resultados comparados com o motor Python em 188 pontos de 12 bacias: idênticos nos 140 pontos internos. Pontos
colocados exatamente sobre vértices compartilhados entre minibacias podem escolher a vizinha (caso ambíguo).

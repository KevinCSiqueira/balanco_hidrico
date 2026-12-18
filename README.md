# Balanço hídrico por minibacia – versão web (DIOUT)

Mesmo cálculo do notebook do Colab, rodando **inteiro no navegador** e publicado como site estático (GitHub Pages).
O site contém a **base geográfica** (minibacias) e as **portarias físicas** (publicadas sem dados pessoais, carregadas
automaticamente). A **consulta do SIOUT** é enviada por cada usuário, na hora, direto no site: o arquivo é lido no próprio
navegador e **não é enviado a nenhum servidor**.

## Como usar

1. Abra o site. No painel **Dados de entrada**, escolha a **consulta do SIOUT (.csv)** atualizada. A leitura leva alguns
   segundos. As portarias físicas aparecem sozinhas (com a data da última atualização publicada).
2. A consulta fica guardada neste navegador/computador (IndexedDB) para as próximas visitas.
   O botão **Esquecer dados** a apaga. Para atualizar, basta escolher o arquivo novo.
3. Informe latitude/longitude (ou clique no mapa), opcionalmente um processo para diagnosticar, e **Calcular balanço**.

O Excel exportado traz, além dos resultados, as abas **Parâmetros e fontes** (arquivos usados, data, tolerância, versão
das regras e da base geográfica) e **Regras aplicadas**, para rastreabilidade do cálculo.

## Regras de seleção (iguais para todos)

O que entra no balanço (tipos de intervenção, fontes de captação, categorias de status) é definido **uma única vez**, em
`docs/config/regras_balanco.json`, e vale para todos os usuários. A tela só exibe as regras (somente leitura).
Para alterar: edite o arquivo, aumente o campo `"versao"`, faça o commit e o push. Para mover um status de categoria,
altere `status_categorias`.

## Leitura da planilha do SIOUT

- Colunas são localizadas **pelo nome** do cabeçalho (a ordem não importa). Se não existirem colunas de latitude/longitude
  com esses nomes, o programa as descobre pelo conteúdo.
- Texto livre com `;` dentro de aspas é lido corretamente. Se a extração vier **sem aspas**, o excesso de colunas é detectado
  e as coordenadas são recuperadas (as colunas anteriores ao endereço não são afetadas).
- Coordenadas erradas são **corrigidas automaticamente** quando possível (e listadas na aba *Qualidade dos dados*, nos
  *Alertas* e no Excel): início inválido → usa o *ponto final*; latitude e longitude invertidas → troca. Faixa aceita:
  lat −34,5 a −26,5; lon −58,5 a −48,5.
- Registros sem coordenadas utilizáveis ficam de fora do balanço e são contados na aba *Qualidade dos dados*.

## Como publicar no GitHub Pages

Settings → Pages → *Deploy from a branch* → branch `main`, pasta `/docs`. Para testar localmente: `cd docs` e
`python -m http.server 8000` (não funciona abrindo o index.html com duplo clique).

## Atualizar as portarias físicas (quando a planilha mudar)

```
pip install -r ferramentas/requirements.txt
python ferramentas/preparar_dados_web.py --pasta-dados "C:/caminho/Balanço hídrico" --somente-fisicas
```
Gera `docs/dados/portarias_fisicas.csv` (só as colunas necessárias: **sem nome, CPF/CNPJ, e-mail ou telefone**) e atualiza a
data no `indice.json`. Leva poucos segundos. Depois: commit e push dos dois arquivos.

## Base geográfica (só quando as minibacias mudarem)

```
python ferramentas/preparar_dados_web.py --pasta-dados "C:/caminho/Balanço hídrico"
```
Lê `geo/mini_bacias_geojson/*.geojson` e regrava `docs/dados/` (cerca de 350 MB; ~100 MB compactados), incluindo as
portarias físicas. O script é retomável (`--orcamento 230` para parar após N segundos e continuar rodando de novo).

## Como funciona (para estudar)

```
docs/index.html, css/, js/            interface
docs/js/nucleo/csv.js                 leitor de CSV em pedaços (aspas, ';' e quebras de linha dentro do texto)
docs/js/nucleo/usos.js                leitura da consulta e das portarias, correção de coordenadas, índice espacial
docs/js/nucleo/geometria.js           ponto-em-polígono e distância (planos locais, em metros)
docs/js/nucleo/dados.js               baixa/guarda em cache a base geográfica (com limite de memória)
docs/js/nucleo/regras.js              regras de seleção (equivalem aos dicionários do notebook)
docs/js/nucleo/balanco.js             o cálculo (equivale às células do notebook) + diagnóstico
docs/js/armazenamento.js              guarda os arquivos enviados no navegador (IndexedDB)
docs/dados/                           base geográfica gerada (não editar à mão)
ferramentas/preparar_dados_web.py     gera docs/dados: geometria e portarias físicas (Python)
testes/                               unitarios.mjs, rodar_js.mjs, estresse.mjs (Node 18+)
```
Fluxo do cálculo: a minibacia é localizada na quadrícula do ponto → percorre-se a drenagem a montante (grafo) →
baixam-se as quadrículas dessa área → cada registro enviado é testado contra os polígonos da área
(distância ≤ tolerância) → regras de seleção → somas.

## Limites e diferenças em relação ao notebook

- Tolerância e raio de candidatas: no máximo 100 m (sobreposição de 0,0015° entre as quadrículas).
- Polígonos guardados com resolução de ~1 m. Para um ponto exatamente sobre a divisa entre duas minibacias, a escolha
  pode diferir do notebook; o programa avisa quando há mais de uma candidata.
- Minibacia dividida em feições com `Qref01` diferentes: usa a mais próxima do ponto e avisa.
- Unidades de vazão ≠ m³/s: somadas como no notebook, com alerta. Valores sem regra: excluídos, mas listados.
- Resumo com 6 casas decimais; "Percentual Outorgável" em % (50,00).
- Novo item **8. Vazão Mínima Remanescente (m³/s)** = vazão de referência (Qref01) − vazão outorgável: o que deve permanecer no curso d'água.
- Nomes de usuário, CPF/CNPJ, e-mail e telefone da consulta não são lidos nem aparecem em nenhuma tela ou arquivo.

## Validação

Resultados comparados com o motor Python em 188 pontos de 12 bacias: idênticos nos 140 pontos internos e em 44 de 48
pontos de borda (os 4 restantes estavam exatamente sobre vértices compartilhados entre minibacias, caso ambíguo).
`node testes/unitarios.mjs` roda 18 testes do leitor de CSV e da correção de coordenadas.

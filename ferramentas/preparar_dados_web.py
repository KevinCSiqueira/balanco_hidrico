#!/usr/bin/env python3
"""Pré-processa a BASE GEOGRÁFICA do balanço hídrico para uso no navegador (GitHub Pages).

Entrada (pasta de dados, a mesma do Colab):
    geo/mini_bacias_geojson/*.geojson   e   portarias_fisicas.xlsx
Saída (docs/dados/):
    indice.json              lista de bacias, grade e metadados
    bacia_<COD>.json         tabela de atributos + caixa (bounding box) de cada minibacia
    geo/<x>_<y>.json         polígonos das minibacias em quadrículas de 0,25° (inteiros de 1e-5°, ~1 m)
    portarias_fisicas.csv    portarias físicas SEM dados pessoais (sem nome, CPF/CNPJ, e-mail, telefone)

A CONSULTA DO SIOUT não é processada aqui: cada usuário envia o arquivo atualizado direto no site.
Rode a geometria só quando as minibacias (GeoJSON) mudarem; rode --somente-fisicas quando a planilha de
portarias físicas mudar (leva poucos segundos).

Uso:
    python preparar_dados_web.py --pasta-dados "C:/.../Balanço hídrico"
    python preparar_dados_web.py --pasta-dados ... --somente-fisicas       (só as portarias físicas)
    python preparar_dados_web.py --pasta-dados ... --bacias Sinos Caí      (só algumas)
    python preparar_dados_web.py --pasta-dados ... --orcamento 240         (para após ~240 s; rode de novo para continuar)
"""
import argparse
import json
import math
import shutil
import sys
import time
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd
import shapely
from shapely.geometry import shape

AQUI = Path(__file__).resolve().parent
RAIZ = AQUI.parent
PASSO = 0.25            # lado da quadrícula, em graus
LON0, LAT0 = -58.0, -35.0
MARGEM = 0.0015         # graus de sobreposição entre quadrículas (~140 m; cobre o raio máximo de 100 m)
ESC = 100000            # coordenadas guardadas em inteiros de 1e-5 grau (~1,1 m)
TAM_LOTE = 4000         # feições por lote


def sig(v, n=9):
    """float com n algarismos significativos (None se inválido)."""
    if v is None or not math.isfinite(v):
        return None
    return float(f"{v:.{n}g}")


# --------------------------------------------------------------------------- geometria
def anel_para_lista(coords):
    """Anel (N x 2, fechado) -> [x0, y0, dx1, dy1, ...] em inteiros de 1e-5°. None se degenerado."""
    q = np.rint(np.asarray(coords)[:-1] * ESC).astype(np.int64)
    if len(q) > 1:
        manter = np.ones(len(q), bool)
        manter[1:] = np.any(q[1:] != q[:-1], axis=1)
        q = q[manter]
        if len(q) > 1 and (q[0] == q[-1]).all():
            q = q[:-1]
    if len(q) < 3:
        return None
    return [int(q[0, 0]), int(q[0, 1]), *np.diff(q, axis=0).ravel().tolist()]


def poligonos_para_lista(geom):
    """Geometria -> [[anel_externo, anel_furo, ...], ...] (só partes poligonais)."""
    saida = []
    for parte in shapely.get_parts(geom):
        if parte.geom_type != "Polygon" or parte.is_empty:
            continue
        ext = anel_para_lista(parte.exterior.coords)
        if ext is None:
            continue
        aneis = [ext] + [a for a in (anel_para_lista(i.coords) for i in parte.interiors) if a is not None]
        saida.append(aneis)
    return saida


def caixa_tile(ix, iy):
    return shapely.box(LON0 + ix * PASSO - MARGEM, LAT0 + iy * PASSO - MARGEM,
                       LON0 + (ix + 1) * PASSO + MARGEM, LAT0 + (iy + 1) * PASSO + MARGEM)


def indices_tiles(minx, miny, maxx, maxy):
    x0 = math.floor((minx - MARGEM - LON0) / PASSO)
    x1 = math.floor((maxx + MARGEM - LON0) / PASSO)
    y0 = math.floor((miny - MARGEM - LAT0) / PASSO)
    y1 = math.floor((maxy + MARGEM - LAT0) / PASSO)
    return [(ix, iy) for ix in range(x0, x1 + 1) for iy in range(y0, y1 + 1)]


# --------------------------------------------------------------------------- processamento
class Preparador:
    def __init__(self, pasta, saida, tmp, bacias, orcamento):
        self.pasta, self.saida, self.tmp = pasta, saida, tmp
        self.bacias = bacias                       # {nome: arquivo}
        self.cods = {n: a.split("_")[0] for n, a in bacias.items()}
        self.orcamento = orcamento
        self.t0 = time.time()
        for d in (saida, saida / "geo", tmp / "partes", tmp / "lotes"):
            d.mkdir(parents=True, exist_ok=True)
        self.estado_arq = tmp / "estado.json"
        self.estado = json.loads(self.estado_arq.read_text()) if self.estado_arq.exists() else {}

    def acabou_o_tempo(self):
        return self.orcamento and (time.time() - self.t0) > self.orcamento

    def salvar_estado(self):
        self.estado_arq.write_text(json.dumps(self.estado))

    # -- uma bacia, em lotes retomáveis
    def processar_bacia(self, nome):
        cod = self.cods[nome]
        est = self.estado.setdefault(cod, {"offset": 0, "lote": 0, "linhas": 0, "completo": False})
        if est["completo"]:
            return True
        arq = self.pasta / "geo" / "mini_bacias_geojson" / self.bacias[nome]
        if not arq.exists():
            print(f"  [!] {arq} não encontrado — bacia ignorada", flush=True)
            return True
        idx_bacia = list(self.bacias).index(nome)
        with open(arq, "rb") as fh:
            fh.seek(est["offset"])
            while True:
                linhas = []
                while len(linhas) < TAM_LOTE:
                    bruta = fh.readline()
                    if not bruta:
                        break
                    s = bruta.strip().rstrip(b",")
                    if s.startswith(b"{") and b'"Feature"' in s[:40]:
                        linhas.append(s)
                if not linhas:
                    est["completo"] = True
                    self.salvar_estado()
                    return True
                self.processar_lote(cod, idx_bacia, est, linhas)
                est["offset"] = fh.tell()
                est["lote"] += 1
                est["linhas"] += len(linhas)
                self.salvar_estado()
                if self.acabou_o_tempo():
                    return False

    def processar_lote(self, cod, idx_bacia, est, linhas):
        props, geoms = [], []
        for s in linhas:
            j = json.loads(s)
            props.append(j["properties"])
            geoms.append(shape(j["geometry"]))
        g = shapely.force_2d(np.array(geoms, dtype=object))
        inval = ~shapely.is_valid(g)
        if inval.any():
            g[inval] = shapely.make_valid(g[inval])
        n = len(g)
        row0 = est["linhas"]

        def col(nome, padrao=None):
            return [p.get(nome, padrao) for p in props]

        mini = [int(round(m)) if m is not None else -1 for m in col("Mini")]
        jus = [int(round(m)) if m is not None else -1 for m in col("MiniJus")]
        b = shapely.bounds(g)
        bb = np.column_stack([np.floor(b[:, 0] * 100), np.floor(b[:, 1] * 100),
                              np.ceil(b[:, 2] * 100), np.ceil(b[:, 3] * 100)]).astype(int)
        attrs = {"mini": mini, "jus": jus,
                 "area": [sig(v, 7) for v in col("AreaDren")], "qref": [sig(v, 9) for v in col("Qref01")],
                 "perc": [sig(v, 6) for v in col("perc_out")], "qpad": [str(v) for v in col("Qpadrao", "")],
                 "bb": bb.ravel().tolist()}

        # --- quadrículas
        buckets = {}
        for i in range(n):
            if g[i].is_empty:
                continue
            for ix, iy in indices_tiles(*b[i]):
                caixa = caixa_tile(ix, iy)
                x0, y0, x1, y1 = shapely.bounds(caixa)
                dentro = b[i][0] >= x0 and b[i][1] >= y0 and b[i][2] <= x1 and b[i][3] <= y1
                parte = g[i] if dentro else shapely.intersection(g[i], caixa)
                if parte.is_empty:
                    continue
                polis = poligonos_para_lista(parte)
                if polis:
                    buckets.setdefault((ix, iy), []).append(
                        f"[{idx_bacia},{row0 + i},{json.dumps(polis, separators=(',', ':'))}]")
        for (ix, iy), lista in buckets.items():
            with open(self.tmp / "partes" / f"{ix}_{iy}.txt", "a", encoding="utf-8") as fh:
                fh.write("\n".join(lista) + "\n")
        pd.to_pickle({"attrs": attrs}, self.tmp / "lotes" / f"{cod}_{est['lote']}.pkl")
        print(f"  {cod} lote {est['lote']}: {n} feições, {len(buckets)} quadrículas  "
              f"[{time.time() - self.t0:.0f}s]", flush=True)

    # -- consolidação por bacia
    def consolidar_bacia(self, nome):
        cod = self.cods[nome]
        lotes = sorted((self.tmp / "lotes").glob(f"{cod}_*.pkl"), key=lambda p: int(p.stem.split("_")[1]))
        attrs = {k: [] for k in ("mini", "jus", "area", "qref", "perc", "qpad", "bb")}
        for p in lotes:
            d = pd.read_pickle(p)
            for k in attrs:
                attrs[k] += d["attrs"][k]
        dicq = sorted(set(attrs["qpad"]))
        attrs["qpad"] = [dicq.index(v) for v in attrs["qpad"]]
        attrs.update(n=len(attrs["mini"]), qpad_dic=dicq)
        (self.saida / f"bacia_{cod}.json").write_text(json.dumps(attrs, separators=(",", ":")), encoding="utf-8")
        bb = np.array(attrs["bb"]).reshape(-1, 4)
        return {"cod": cod, "nome": nome, "linhas": attrs["n"],
                "bbox": [bb[:, 0].min() / 100, bb[:, 1].min() / 100, bb[:, 2].max() / 100, bb[:, 3].max() / 100]}

    def montar_quadriculas(self):
        total, ids = 0, []
        for p in sorted((self.tmp / "partes").glob("*.txt")):
            linhas = p.read_text(encoding="utf-8").splitlines()
            (self.saida / "geo" / f"{p.stem}.json").write_text("[" + ",".join(linhas) + "]", encoding="utf-8")
            ids.append(p.stem)
            total += len(linhas)
        return ids, total


COLUNAS_FISICAS = ["Processo", "Tipo", "Classificação", "Status", "Vazão", "Unidade de vazão", "Finalidade",
                   "Município", "Bacia", "Recurso hidríco", "Latitude", "Longitude"]


def gerar_fisicas(pasta, saida):
    """Copia as portarias físicas para docs/dados SEM dados pessoais. Devolve (registros, data do arquivo)."""
    arq = pasta / "portarias_fisicas.xlsx"
    if not arq.exists():
        raise SystemExit(f"Arquivo não encontrado: {arq}")
    df = pd.read_excel(arq, sheet_name=0, dtype=str)
    df.columns = df.columns.astype(str).str.strip()
    faltam = [c for c in ("Processo", "Status", "Vazão", "Latitude", "Longitude") if c not in df.columns]
    if faltam:
        raise SystemExit(f"A planilha de portarias físicas não tem as colunas: {', '.join(faltam)}")
    usar = [c for c in COLUNAS_FISICAS if c in df.columns]          # só estas colunas: nada de nome/CPF/CNPJ
    df[usar].to_csv(saida / "portarias_fisicas.csv", sep=";", index=False, encoding="utf-8-sig")
    return len(df), datetime.fromtimestamp(arq.stat().st_mtime).strftime("%Y-%m-%d")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pasta-dados", required=True, type=Path)
    ap.add_argument("--saida", type=Path, default=RAIZ / "docs" / "dados")
    ap.add_argument("--tmp", type=Path, default=AQUI / "tmp")
    ap.add_argument("--bacias", nargs="*", help="nomes das bacias (padrão: todas)")
    ap.add_argument("--orcamento", type=float, default=0, help="para após N segundos (retomável)")
    ap.add_argument("--limpar", action="store_true", help="apaga o estado e recomeça")
    ap.add_argument("--somente-fisicas", action="store_true", help="atualiza apenas portarias_fisicas.csv")
    a = ap.parse_args()

    if a.somente_fisicas:
        arq_indice = a.saida / "indice.json"
        if not arq_indice.exists():
            raise SystemExit("Rode primeiro o pré-processamento completo (falta docs/dados/indice.json).")
        n, data = gerar_fisicas(a.pasta_dados, a.saida)
        indice = json.loads(arq_indice.read_text(encoding="utf-8"))
        indice.update(fisicas_em=data, fisicas_registros=n)
        arq_indice.write_text(json.dumps(indice, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
        print(f"Portarias físicas atualizadas: {n} registros (arquivo de {data}).")
        return 0

    if a.limpar and a.tmp.exists():
        shutil.rmtree(a.tmp)
    todas = json.loads((AQUI / "bacias.json").read_text(encoding="utf-8"))
    bacias = {n: todas[n] for n in (a.bacias or todas)}
    p = Preparador(a.pasta_dados, a.saida, a.tmp, todas, a.orcamento)

    for nome in bacias:
        if p.estado.get(p.cods[nome], {}).get("completo"):
            continue
        print(f"Bacia {nome} ({p.cods[nome]})", flush=True)
        if not p.processar_bacia(nome):
            print("Orçamento de tempo esgotado: rode o comando de novo para continuar.", flush=True)
            return 2

    print("Consolidando...", flush=True)
    resumo_bacias = []
    for nome in bacias:
        if not p.estado.get(p.cods[nome], {}).get("completo"):
            continue
        info = p.consolidar_bacia(nome)
        resumo_bacias.append(info)
        print(f"  {nome}: {info['linhas']} minibacias", flush=True)
    ids, total = p.montar_quadriculas()

    ordem = {n: i for i, n in enumerate(todas)}
    resumo_bacias.sort(key=lambda b: ordem[b["nome"]])
    for b in resumo_bacias:
        b["idx"] = ordem[b["nome"]]
    indice = {
        "gerado_em": datetime.now().strftime("%Y-%m-%d %H:%M"),
        "grade": {"passo": PASSO, "lon0": LON0, "lat0": LAT0, "margem": MARGEM, "esc": ESC},
        "bacias": resumo_bacias, "quadriculas": ids,
    }
    if (a.pasta_dados / "portarias_fisicas.xlsx").exists():
        indice["fisicas_registros"], indice["fisicas_em"] = gerar_fisicas(a.pasta_dados, a.saida)
    (a.saida / "indice.json").write_text(json.dumps(indice, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    print(f"Pronto: {len(resumo_bacias)} bacias, {len(ids)} quadrículas, {total} polígonos.")
    return 0


if __name__ == "__main__":
    sys.exit(main())

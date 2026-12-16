#!/usr/bin/env python3
"""Pré-processa os dados do balanço hídrico para uso no navegador (GitHub Pages).

Entrada  (pasta de dados, a mesma do Colab):
    consulta_siout.csv, portarias_fisicas.xlsx, geo/mini_bacias_geojson/*.geojson
Saída    (docs/dados/):
    indice.json            lista de bacias, grade e metadados
    dic.json               dicionários de textos (tipos de intervenção, status...)
    bacia_<COD>.json       tabela de atributos + bounding box de cada minibacia
    usos_<COD>.json        usos próximos a cada bacia, com as minibacias a <= 50 m
    sem_coordenadas.json   registros sem coordenadas (para o diagnóstico)
    geo/<x>_<y>.json       polígonos das minibacias em quadrículas de 0,25°

Ideia central: a atribuição "uso -> minibacia" (com distância exata em EPSG:5880) é feita AQUI,
uma vez. No navegador, o balanço vira uma busca em grafo + soma, sem geometrias pesadas.

Uso:
    python preparar_dados_web.py --pasta-dados "C:/.../Balanço hídrico"
    python preparar_dados_web.py --pasta-dados ... --bacias Sinos Caí      (só algumas)
    python preparar_dados_web.py --pasta-dados ... --orcamento 240         (para após ~240 s; rode de novo para continuar)
"""
import argparse
import json
import math
import re
import shutil
import sys
import time
import unicodedata
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd
import shapely
from pyproj import Transformer
from shapely.geometry import shape

AQUI = Path(__file__).resolve().parent
RAIZ = AQUI.parent
PASSO = 0.25            # lado da quadrícula, em graus
LON0, LAT0 = -58.0, -35.0
MARGEM = 0.0015         # graus de sobreposição entre quadrículas (~140 m; cobre o raio máximo de 100 m)
ESC = 100000            # coordenadas guardadas em inteiros de 1e-5 grau (~1,1 m)
RAIO_PARES_M = 50.0     # máxima tolerância suportada no navegador
TAM_LOTE = 4000         # feições por lote
UNIDADES_OK = {"m³/s", "m3/s", "", "-"}


# --------------------------------------------------------------------------- texto
def normalizar(valor):
    if valor is None or (isinstance(valor, float) and valor != valor):
        return ""
    t = re.sub("[’'`´ʼ\x91\x92]", "", str(valor))
    return re.sub(r"\s+", " ", t).strip().casefold()


def para_numero(serie):
    return pd.to_numeric(serie.astype(str).str.replace(",", ".", regex=False), errors="coerce")


def sig(v, n=9):
    """float com n algarismos significativos (None se inválido)."""
    if v is None or not math.isfinite(v):
        return None
    return float(f"{v:.{n}g}")


# --------------------------------------------------------------------------- usos
def dicionario(serie):
    """Codifica uma coluna de textos em (códigos, [[valor, n], ...]) ordenado por frequência."""
    s = serie.fillna("").astype(str)
    contagem = s.value_counts()
    valores = list(contagem.index)
    mapa = {v: i for i, v in enumerate(valores)}
    return s.map(mapa).to_numpy(), [[v, int(n)] for v, n in contagem.items()]


def ler_usos(pasta):
    """Lê as duas planilhas e devolve (tabela_siout, tabela_fisicas, dic, sem_coordenadas)."""
    arq_csv = pasta / "consulta_siout.csv"
    try:
        s = pd.read_csv(arq_csv, encoding="cp1252", sep=";", dtype=str)
    except UnicodeDecodeError:
        s = pd.read_csv(arq_csv, encoding="latin1", sep=";", dtype=str)
    s.columns = s.columns.astype(str).str.strip()
    f = pd.read_excel(pasta / "portarias_fisicas.xlsx", sheet_name=0, dtype=str)
    f.columns = f.columns.astype(str).str.strip()

    s["lat"], s["lon"] = para_numero(s["Latitude"]), para_numero(s["Longitude"])
    f["lat"], f["lon"] = para_numero(f["Latitude"]), para_numero(f["Longitude"])
    s["vm"], s["vj"] = para_numero(s["Vazão média"]), para_numero(s["Vazão janeiro"])
    f["vm"] = para_numero(f["Vazão"])
    s["un_txt"] = s["Unidade de medida da vazão"].fillna("")
    f["un_txt"] = f["Unidade de vazão"].fillna("")

    sem = []
    for origem, df, col_id in ((0, s, "Número do cadastro"), (1, f, "Processo")):
        faltam = df[df["lat"].isna() | df["lon"].isna()]
        sem += [[origem, str(i), str(st)] for i, st in zip(faltam[col_id], faltam["Status"])]
        df.drop(faltam.index, inplace=True)
    s.reset_index(drop=True, inplace=True)
    f.reset_index(drop=True, inplace=True)

    dic = {"siout": {}, "fisicas": {}}
    for campo, col in (("iv", "Tipo de Intervenção"), ("fo", "Tipo da Fonte de Captação"),
                       ("st", "Status"), ("cl", "Classificação"), ("un", "un_txt")):
        s[campo], dic["siout"][campo] = dicionario(s[col])
    for campo, col in (("st", "Status"), ("ti", "Tipo"), ("cl", "Classificação"), ("fi", "Finalidade"),
                       ("mu", "Município"), ("ba", "Bacia"), ("re", "Recurso hidríco"), ("un", "un_txt")):
        if col in f.columns:
            f[campo], dic["fisicas"][campo] = dicionario(f[col])
        else:
            f[campo], dic["fisicas"][campo] = np.zeros(len(f), int), [["", 0]]
    # código de unidade: 0 = m³/s (ou vazio); senão índice+1 no dicionário (para avisar)
    for df, chave in ((s, "siout"), (f, "fisicas")):
        ok = {i for i, (v, _) in enumerate(dic[chave]["un"]) if normalizar(v) in UNIDADES_OK}
        df["un"] = [0 if c in ok else c + 1 for c in df["un"]]
    return s, f, dic, sem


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
        self.proj = Transformer.from_crs(4326, 5880, always_xy=True)
        for d in (saida, saida / "geo", tmp / "partes", tmp / "lotes"):
            d.mkdir(parents=True, exist_ok=True)
        self.estado_arq = tmp / "estado.json"
        self.estado = json.loads(self.estado_arq.read_text()) if self.estado_arq.exists() else {}

    def acabou_o_tempo(self):
        return self.orcamento and (time.time() - self.t0) > self.orcamento

    def salvar_estado(self):
        self.estado_arq.write_text(json.dumps(self.estado))

    def metrico(self, geoms):
        def f(c):
            x, y = self.proj.transform(c[:, 0], c[:, 1])
            return np.column_stack([x, y])
        return shapely.transform(geoms, f)

    # -- leitura dos usos
    def carregar_usos(self):
        print("Lendo planilhas de usos...", flush=True)
        self.s, self.f, self.dic, self.sem = ler_usos(self.pasta)
        lon = np.concatenate([self.s["lon"].to_numpy(), self.f["lon"].to_numpy()])
        lat = np.concatenate([self.s["lat"].to_numpy(), self.f["lat"].to_numpy()])
        self.n_s = len(self.s)
        self.arvore = shapely.STRtree(shapely.points(lon, lat))
        self.pts_m = self.metrico(shapely.points(lon, lat))
        print(f"  consulta SIOUT: {self.n_s} com coordenadas; portarias físicas: {len(self.f)}; "
              f"sem coordenadas: {len(self.sem)}", flush=True)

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

        # --- pares (uso, minibacia) a até 50 m, com a distância em EPSG:5880
        e = 0.0007
        caixas = shapely.box(b[:, 0] - e, b[:, 1] - e, b[:, 2] + e, b[:, 3] + e)
        ip, iu = self.arvore.query(caixas)
        pares = np.zeros((0, 3), dtype=np.int64)
        if len(ip):
            unicos = np.unique(ip)
            gm = {int(i): m for i, m in zip(unicos, self.metrico(g[unicos]))}
            dist = np.array([shapely.distance(gm[int(p)], self.pts_m[int(u)]) for p, u in zip(ip, iu)])
            ok = dist <= RAIO_PARES_M
            pares = np.column_stack([iu[ok], np.array(mini)[ip[ok]],
                                     np.ceil(dist[ok] * 10 - 1e-9).astype(np.int64)])  # decímetros, arredondando para cima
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
        pd.to_pickle({"attrs": attrs, "pares": pares}, self.tmp / "lotes" / f"{cod}_{est['lote']}.pkl")
        print(f"  {cod} lote {est['lote']}: {n} feições, {len(pares)} pares, {len(buckets)} quadrículas  "
              f"[{time.time() - self.t0:.0f}s]", flush=True)

    # -- consolidação por bacia
    def consolidar_bacia(self, nome):
        cod = self.cods[nome]
        lotes = sorted((self.tmp / "lotes").glob(f"{cod}_*.pkl"), key=lambda p: int(p.stem.split("_")[1]))
        attrs = {k: [] for k in ("mini", "jus", "area", "qref", "perc", "qpad", "bb")}
        pares = []
        for p in lotes:
            d = pd.read_pickle(p)
            for k in attrs:
                attrs[k] += d["attrs"][k]
            pares.append(d["pares"])
        pares = np.vstack(pares) if pares else np.zeros((0, 3), dtype=np.int64)
        dicq = sorted(set(attrs["qpad"]))
        attrs["qpad"] = [dicq.index(v) for v in attrs["qpad"]]
        attrs.update(n=len(attrs["mini"]), qpad_dic=dicq)
        (self.saida / f"bacia_{cod}.json").write_text(json.dumps(attrs, separators=(",", ":")), encoding="utf-8")
        np.save(self.tmp / f"pares_{cod}.npy", pares)
        bb = np.array(attrs["bb"]).reshape(-1, 4)
        return {"cod": cod, "nome": nome, "linhas": attrs["n"],
                "bbox": [bb[:, 0].min() / 100, bb[:, 1].min() / 100, bb[:, 2].max() / 100, bb[:, 3].max() / 100]}

    def gerar_usos(self, cod):
        pares = np.load(self.tmp / f"pares_{cod}.npy")
        if len(pares):  # menor distância por (uso, minibacia)
            df = pd.DataFrame(pares, columns=["u", "m", "d"]).groupby(["u", "m"], as_index=False)["d"].min()
        else:
            df = pd.DataFrame(columns=["u", "m", "d"])
        por_uso = {}
        for u, m, d in zip(df["u"], df["m"], df["d"]):
            por_uso.setdefault(int(u), []).extend([int(m), int(d)])

        def tabela(tab, deslocamento, campos, nomes):
            ids = [u - deslocamento for u in por_uso if deslocamento <= u < deslocamento + len(tab)]
            ids.sort()
            sub = tab.iloc[ids]
            saida = {nome: sub[col].tolist() if col not in ("vm", "vj", "lat", "lon") else
                     [sig(v, 9) if col in ("vm", "vj") else round(v, 6) for v in sub[col]]
                     for nome, col in zip(nomes, campos)}
            saida["pr"] = [por_uso[i + deslocamento] for i in ids]
            return saida

        s = tabela(self.s, 0, ["Número do cadastro", "lat", "lon", "vm", "vj", "un", "cl", "iv", "fo", "st"],
                   ["id", "la", "lo", "vm", "vj", "un", "cl", "iv", "fo", "st"])
        f = tabela(self.f, self.n_s, ["Processo", "lat", "lon", "vm", "un", "st", "ti", "cl", "fi", "mu", "ba", "re"],
                   ["id", "la", "lo", "vm", "un", "st", "ti", "cl", "fi", "mu", "ba", "re"])
        (self.saida / f"usos_{cod}.json").write_text(
            json.dumps({"siout": s, "fisicas": f}, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
        return len(s["id"]), len(f["id"])

    def montar_quadriculas(self):
        total, ids = 0, []
        for p in sorted((self.tmp / "partes").glob("*.txt")):
            linhas = p.read_text(encoding="utf-8").splitlines()
            (self.saida / "geo" / f"{p.stem}.json").write_text("[" + ",".join(linhas) + "]", encoding="utf-8")
            ids.append(p.stem)
            total += len(linhas)
        return ids, total


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pasta-dados", required=True, type=Path)
    ap.add_argument("--saida", type=Path, default=RAIZ / "docs" / "dados")
    ap.add_argument("--tmp", type=Path, default=AQUI / "tmp")
    ap.add_argument("--bacias", nargs="*", help="nomes das bacias (padrão: todas)")
    ap.add_argument("--orcamento", type=float, default=0, help="para após N segundos (retomável)")
    ap.add_argument("--limpar", action="store_true", help="apaga o estado e recomeça")
    a = ap.parse_args()

    if a.limpar and a.tmp.exists():
        shutil.rmtree(a.tmp)
    todas = json.loads((AQUI / "bacias.json").read_text(encoding="utf-8"))
    bacias = {n: todas[n] for n in (a.bacias or todas)}
    p = Preparador(a.pasta_dados, a.saida, a.tmp, todas, a.orcamento)
    p.carregar_usos()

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
        info["usos"] = p.gerar_usos(info["cod"])
        resumo_bacias.append(info)
        print(f"  {nome}: {info['linhas']} minibacias, usos {info['usos']}", flush=True)
    ids, total = p.montar_quadriculas()

    qual = []
    for origem, df, col_id in ((0, p.s, "Número do cadastro"), (1, p.f, "Processo")):
        ruim = df[df["un"] > 0]
        qual += [[origem, str(i), sig(v), str(u)] for i, v, u in zip(ruim[col_id], ruim["vm"], ruim["un_txt"])]
    (a.saida / "qualidade.json").write_text(json.dumps({"unidades": qual}, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    (a.saida / "dic.json").write_text(json.dumps(p.dic, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    (a.saida / "sem_coordenadas.json").write_text(json.dumps(p.sem, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    ordem = {n: i for i, n in enumerate(todas)}
    resumo_bacias.sort(key=lambda b: ordem[b["nome"]])
    for b in resumo_bacias:
        b["idx"] = ordem[b["nome"]]
    indice = {
        "gerado_em": datetime.now().strftime("%Y-%m-%d %H:%M"),
        "consulta_siout_em": datetime.fromtimestamp((a.pasta_dados / "consulta_siout.csv").stat().st_mtime).strftime("%Y-%m-%d"),
        "grade": {"passo": PASSO, "lon0": LON0, "lat0": LAT0, "margem": MARGEM, "esc": ESC},
        "raio_pares_m": RAIO_PARES_M,
        "bacias": resumo_bacias, "quadriculas": ids,
        "n_siout": p.n_s, "n_fisicas": len(p.f),
    }
    (a.saida / "indice.json").write_text(json.dumps(indice, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    print(f"Pronto: {len(resumo_bacias)} bacias, {len(ids)} quadrículas, {total} polígonos.")
    return 0


if __name__ == "__main__":
    sys.exit(main())

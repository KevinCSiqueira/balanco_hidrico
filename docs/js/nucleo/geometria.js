// Geometria planar simples para consultar as quadrículas (polígonos em inteiros de 1e-5°).
// Distâncias pequenas (<= ~100 m): usamos metros locais em torno do ponto.

/** Converte o texto JSON de uma quadrícula em feições {b, row, polys:[[anel,...],...]} com graus. */
export function decodificarQuadricula(dados, esc) {
  return dados.map(([b, row, polys]) => {
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    const decodificados = polys.map((aneis) => aneis.map((flat) => {
      const n = flat.length / 2;
      const xs = new Float64Array(n), ys = new Float64Array(n);
      let x = flat[0], y = flat[1];
      xs[0] = x / esc; ys[0] = y / esc;
      for (let i = 1; i < n; i++) {
        x += flat[2 * i]; y += flat[2 * i + 1];
        xs[i] = x / esc; ys[i] = y / esc;
      }
      for (let i = 0; i < n; i++) {
        if (xs[i] < minx) minx = xs[i]; if (xs[i] > maxx) maxx = xs[i];
        if (ys[i] < miny) miny = ys[i]; if (ys[i] > maxy) maxy = ys[i];
      }
      return { xs, ys };
    }));
    return { b, row, polys: decodificados, bbox: [minx, miny, maxx, maxy] };   // bbox: filtro rápido
  });
}

/** Metros por grau de latitude/longitude (fórmulas WGS84) na latitude dada (graus). */
function metrosPorGrau(latGraus) {
  const f = (latGraus * Math.PI) / 180;
  return {
    lat: 111132.92 - 559.82 * Math.cos(2 * f) + 1.175 * Math.cos(4 * f),
    lon: 111412.84 * Math.cos(f) - 93.5 * Math.cos(3 * f),
  };
}

/** Distância (m) do ponto ao segmento A-B, em coordenadas planas (m). */
function distSegmento(ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const c = dx * dx + dy * dy;
  let t = c === 0 ? 0 : -(ax * dx + ay * dy) / c;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(ax + t * dx, ay + t * dy);
}

/**
 * Distância (m) de um ponto a um polígono múltiplo (0 se estiver dentro ou na borda).
 * Retorna { dist, contem }.
 */
export function distanciaAoPoligono(lon, lat, polys) {
  const k = metrosPorGrau(lat);
  let melhor = Infinity;
  for (const aneis of polys) {
    let dentro = false;          // regra par-ímpar entre todos os anéis (furos incluídos)
    let dMin = Infinity;
    for (const { xs, ys } of aneis) {
      const n = xs.length;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const xi = (xs[i] - lon) * k.lon, yi = (ys[i] - lat) * k.lat;
        const xj = (xs[j] - lon) * k.lon, yj = (ys[j] - lat) * k.lat;
        if ((yi > 0) !== (yj > 0) && 0 < ((xj - xi) * (0 - yi)) / (yj - yi) + xi) dentro = !dentro;
        const d = distSegmento(xi, yi, xj, yj);
        if (d < dMin) dMin = d;
      }
    }
    if (dentro) return { dist: 0, contem: true };
    if (dMin < melhor) melhor = dMin;
  }
  return { dist: melhor, contem: melhor === 0 };
}

/** Índices (ix, iy) da quadrícula que contém o ponto. */
export function quadriculaDoPonto(lon, lat, grade) {
  return [Math.floor((lon - grade.lon0) / grade.passo), Math.floor((lat - grade.lat0) / grade.passo)];
}

/** Todas as quadrículas que tocam uma caixa [minx, miny, maxx, maxy] (graus). */
export function quadriculasDaCaixa([minx, miny, maxx, maxy], grade) {
  const x0 = Math.floor((minx - grade.margem - grade.lon0) / grade.passo);
  const x1 = Math.floor((maxx + grade.margem - grade.lon0) / grade.passo);
  const y0 = Math.floor((miny - grade.margem - grade.lat0) / grade.passo);
  const y1 = Math.floor((maxy + grade.margem - grade.lat0) / grade.passo);
  const lista = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) lista.push([x, y]);
  return lista;
}

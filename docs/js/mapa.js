// Tudo que envolve o mapa (Leaflet).
import { formatar } from './utilitarios.js';

const L = window.L;
let mapa, camadaBase, camadaArea, marcadorProvisorio, renderizadorArea;

export function iniciarMapa(aoClicar) {
  mapa = L.map('mapa').setView([-29.7, -53.2], 7);   // Rio Grande do Sul
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap' }).addTo(mapa);

  // A área a montante é desenhada em um painel próprio, com polígonos opacos e opacidade aplicada ao painel
  // inteiro: assim a sobreposição entre quadrículas vizinhas não cria listras mais escuras.
  const painel = mapa.createPane('areaMontante');
  painel.style.zIndex = 350;
  painel.style.opacity = 0.45;
  renderizadorArea = L.canvas({ pane: 'areaMontante', padding: 0.3 });
  camadaArea = L.layerGroup().addTo(mapa);
  camadaBase = L.layerGroup().addTo(mapa);

  mapa.on('click', (e) => {
    definirPontoProvisorio(e.latlng.lat, e.latlng.lng);
    aoClicar(e.latlng.lat, e.latlng.lng);
  });

  const legenda = L.control({ position: 'bottomright' });
  legenda.onAdd = () => {
    const div = L.DomUtil.create('div', 'legenda');
    div.innerHTML = [
      ['#2e7d32', 'Ponto de simulação'], ['#c62828', 'Minibacia inicial'], ['#757575', 'Área a montante'],
      ['#1565c0', 'Uso (consulta SIOUT)'], ['#6a1b9a', 'Uso (portaria física)'],
      ['#ef6c00', 'Incluído só pela tolerância'], ['#d81b60', 'Processo diagnosticado'],
    ].map(([cor, txt]) => `<div><i style="background:${cor}"></i>${txt}</div>`).join('');
    return div;
  };
  legenda.addTo(mapa);
  setTimeout(() => mapa.invalidateSize(), 200);
}

export function definirPontoProvisorio(lat, lon) {
  if (marcadorProvisorio) marcadorProvisorio.remove();
  marcadorProvisorio = L.circleMarker([lat, lon], { radius: 7, color: '#2e7d32', weight: 3, fillOpacity: .3 }).addTo(mapa);
}

export function focar(lat, lon) {
  mapa.setView([lat, lon], Math.max(mapa.getZoom(), 14));
}

function popup(linhas) {
  // Os textos vêm das planilhas: escapar antes de colocar em HTML.
  const esc = (t) => String(t ?? '—').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return linhas.map(([rotulo, valor]) => `<b>${esc(rotulo)}:</b> ${esc(valor)}`).join('<br>');
}

/** Polígonos decodificados ([[anel{xs,ys},...],...]) -> formato do Leaflet [[[ [lat,lng],... ]]]. */
function paraLeaflet(polis) {
  return polis.map((aneis) => aneis.map(({ xs, ys }) => Array.from(xs, (x, i) => [ys[i], x])));
}

/** Acrescenta ao mapa um lote de polígonos da área a montante (uma quadrícula por vez). */
export function adicionarArea(polis) {
  L.polygon(paraLeaflet(polis), {
    renderer: renderizadorArea, color: '#616161', weight: 0.6, fillColor: '#9e9e9e', fillOpacity: 1, interactive: false,
  }).addTo(camadaArea);
}

/** Desenha tudo o que não depende da área a montante e enquadra o mapa. */
export function desenharBase(dados) {
  camadaBase.clearLayers();
  camadaArea.clearLayers();
  if (marcadorProvisorio) { marcadorProvisorio.remove(); marcadorProvisorio = null; }

  for (const polis of dados.candidatas) {
    L.polygon(paraLeaflet(polis), { color: '#ef6c00', weight: 1.5, dashArray: '4 4', fill: false, interactive: false }).addTo(camadaBase);
  }
  if (dados.inicial) {
    L.polygon(paraLeaflet(dados.inicial), { color: '#c62828', weight: 2, fillColor: '#e53935', fillOpacity: .5, interactive: false }).addTo(camadaBase);
  }
  for (const u of dados.usos) {
    const cor = u.tolerancia ? '#ef6c00' : (u.origem === 'Portaria física' ? '#6a1b9a' : '#1565c0');
    L.circleMarker([u.lat, u.lon], { radius: 5, color: '#fff', weight: 1, fillColor: cor, fillOpacity: .95 })
      .bindPopup(popup([['Registro', u.id], ['Origem', u.origem], ['Descrição', u.descricao],
        ['Vazão janeiro (m³/s)', formatar(u.vazao_janeiro)], ['Pela tolerância', u.tolerancia ? 'sim' : 'não']]))
      .addTo(camadaBase);
  }
  for (const p of dados.processo) {
    L.circleMarker([p.lat, p.lon], { radius: 9, color: '#d81b60', weight: 3, fill: false })
      .bindPopup(popup([['Processo', p.id], ['Entra no balanço', p.entra ? 'sim' : 'não']]))
      .addTo(camadaBase);
  }
  L.circleMarker([dados.ponto.lat, dados.ponto.lon], { radius: 8, color: '#1b5e20', weight: 3, fillColor: '#43a047', fillOpacity: .9 })
    .bindPopup(popup([['Ponto de simulação', `${dados.ponto.lat}, ${dados.ponto.lon}`]]))
    .addTo(camadaBase);

  const [x0, y0, x1, y1] = dados.caixa;
  mapa.fitBounds([[y0, x0], [y1, x1]], { padding: [20, 20] });
}

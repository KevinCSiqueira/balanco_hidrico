// Guarda os arquivos já lidos no próprio navegador (IndexedDB), para não precisar enviar de novo a cada visita.
// Tudo é opcional: se o navegador bloquear, o programa continua funcionando (só precisa reenviar os arquivos).
const BANCO = 'outorga-balanco', LOJA = 'dados';

function abrir() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(BANCO, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(LOJA);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function transacao(modo, fn) {
  const db = await abrir();
  return new Promise((resolve, reject) => {
    const t = db.transaction(LOJA, modo);
    const pedido = fn(t.objectStore(LOJA));
    t.oncomplete = () => { db.close(); resolve(pedido?.result); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}

export const guardar = (chave, valor) => transacao('readwrite', (l) => l.put(valor, chave));
export const ler = (chave) => transacao('readonly', (l) => l.get(chave));
export const apagar = (chave) => transacao('readwrite', (l) => l.delete(chave));

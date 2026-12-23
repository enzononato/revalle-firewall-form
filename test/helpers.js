// Gera CPFs de teste validos a partir de um numero base (nunca CPFs reais).
function cpfDe(n) {
  const base = String(100000000 + n).slice(-9).split('').map(Number);
  const dv = (arr) => {
    const t = arr.length + 1;
    const s = arr.reduce((a, d, i) => a + d * (t - i), 0);
    return ((s * 10) % 11) % 10;
  };
  const d1 = dv(base);
  const d2 = dv([...base, d1]);
  return [...base, d1, d2].join('');
}

function item(n, extra = {}) {
  return { id: n, idNumber: cpfDe(n), name: `Pessoa ${n}`, position: { name: 'Analista' }, department: { name: 'TI' }, unity: { name: 'Matriz' }, active: true, ...extra };
}

// fetch falso: paginas = array de arrays; depois devolve [] (pagina vazia).
function fakeFetch(paginas, opts = {}) {
  const chamadas = [];
  const fn = async (url, init) => {
    chamadas.push({ url, init });
    const page = Number(new URL(url).searchParams.get('page'));
    if (opts.status && (!opts.naPagina || opts.naPagina === page)) {
      return { ok: opts.status < 400, status: opts.status, json: async () => ({}) };
    }
    const lista = paginas[page - 1] || [];
    return { ok: true, status: 200, json: async () => lista };
  };
  fn.chamadas = chamadas;
  return fn;
}

module.exports = { cpfDe, item, fakeFetch };

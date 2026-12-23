const test = require('node:test');
const assert = require('node:assert');
const { cpfValido, mapItem, consolidar, parseData, lerTodasPaginas, limpaErro } = require('../solides');
const { cpfDe, item, fakeFetch } = require('./helpers');

const HOJE = '2026-12-23';

test('cpfValido aceita valido e rejeita invalido', () => {
  assert.strictEqual(cpfValido('123.456.789-09'), '12345678909');
  assert.strictEqual(cpfValido('12345678900'), null);
  assert.strictEqual(cpfValido('11111111111'), null);
  assert.strictEqual(cpfValido(null), null);
});

test('mapItem mapeia campos e ignora CPF invalido', () => {
  const m = mapItem(item(1, { departament: undefined }), HOJE);
  assert.deepStrictEqual([m.cpf, m.nome_completo, m.cargo, m.setor, m.unidade, m.solides_id, m.status],
    [cpfDe(1), 'Pessoa 1', 'Analista', 'TI', 'Matriz', '1', 'ativo']);
  assert.strictEqual(mapItem({ idNumber: '123', name: 'X' }, HOJE), null);
  const t = mapItem({ idNumber: cpfDe(2), name: 'A', position: 'Motorista', departament: 'Log', unity: { name: 'U' } }, HOJE);
  assert.deepStrictEqual([t.cargo, t.setor], ['Motorista', 'Log']);
});

test('regra de ativo e demissao (dd/mm/aaaa e ISO, fuso de hoje)', () => {
  assert.strictEqual(mapItem(item(1, { dateDismissal: '01/01/2026' }), HOJE).status, 'inativo');
  assert.strictEqual(mapItem(item(1, { dateDismissal: '2026-12-23' }), HOJE).status, 'inativo');
  assert.strictEqual(mapItem(item(1, { dateDismissal: '2026-12-24T00:00:00Z' }), HOJE).status, 'ativo');
  assert.strictEqual(mapItem(item(1, { dateDismissal: '31/12/2026' }), HOJE).status, 'ativo');
  assert.strictEqual(mapItem(item(1, { dateDismissal: null }), HOJE).status, 'ativo');
  assert.strictEqual(mapItem(item(1, { active: false }), HOJE).status, 'inativo');
  assert.strictEqual(parseData('31/02/2026'), null);
  assert.strictEqual(parseData('15/03/2026'), '2026-03-15');
});

test('CPF duplicado fica ativo se algum registro estiver ativo', () => {
  const a = mapItem(item(1, { active: false, name: 'Antigo' }), HOJE);
  const b = mapItem(item(1, { id: 99, name: 'Novo' }), HOJE);
  assert.strictEqual(consolidar([a, b]).get(cpfDe(1)).status, 'ativo');
  assert.strictEqual(consolidar([b, a]).get(cpfDe(1)).nome_completo, 'Novo');
});

test('paginacao: so pagina vazia marca o fim (pagina curta no meio nao para)', async () => {
  const f = fakeFetch([[item(1), item(2)], [item(3)], [item(4)]]);
  const r = await lerTodasPaginas({ fetchFn: f, token: 'T', baseUrl: 'http://x/api/', relogio: () => new Date() });
  assert.strictEqual(r.itens.length, 4);
  assert.strictEqual(r.paginas, 3);
  assert.strictEqual(f.chamadas.length, 4);
  assert.match(f.chamadas[0].url, /^http:\/\/x\/api\/colaboradores\?status=todos&page=1&page_size=100$/);
  assert.strictEqual(f.chamadas[0].init.headers.Authorization, 'Token token=T');
});

test('401 vira token invalido; 429 e 5xx viram falha temporaria', async () => {
  const run = (status) => lerTodasPaginas({ fetchFn: fakeFetch([], { status }), token: 'SEGREDO', baseUrl: 'http://x', relogio: () => new Date() });
  await assert.rejects(run(401), /token do Solides invalido/);
  await assert.rejects(run(403), /token do Solides invalido/);
  await assert.rejects(run(429), /falha temporaria/);
  await assert.rejects(run(503), /falha temporaria/);
});

test('limpaErro remove token e CPF', () => {
  const m = limpaErro('falhou SEGREDO com 123.456.789-09 e 12345678909', 'SEGREDO');
  assert.doesNotMatch(m, /SEGREDO|12345678909|123\.456/);
});

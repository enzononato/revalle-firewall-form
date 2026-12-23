const test = require('node:test');
const assert = require('node:assert');
const { Pool } = require('pg');
const { cpfDe, item, fakeFetch } = require('./helpers');

const ADMIN = process.env.TEST_PG_ADMIN_URL || 'postgresql://postgres:postgres@localhost:5433/postgres';
const DB = 'forms_solides_teste';
let admin; let db; let createSolides;

test.before(async () => {
  admin = new Pool({ connectionString: ADMIN });
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
  await admin.query(`CREATE DATABASE ${DB}`);
  process.env.DATABASE_URL = ADMIN.replace(/\/[^/]*$/, `/${DB}`);
  process.env.PGSSL = 'false';
  delete process.env.COLABORADORES_FONTE;
  db = require('../db');
  ({ createSolides } = require('../solides'));
  await db.initDb();
});

test.after(async () => {
  if (db) await db.pool.end();
  if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
});

const novo = (fetch, extra = {}) => createSolides({
  pool: db.pool, fetch, getToken: () => 'TOK', getBaseUrl: () => 'http://x',
  log: { log() {}, warn() {} }, onSynced: db.resetColaboradoresCache, ...extra,
});
const lote = (de, ate) => Array.from({ length: ate - de + 1 }, (_, i) => item(de + i));
const contar = async (s) => Number((await db.pool.query(`SELECT COUNT(*) FROM colaboradores_solides WHERE status=$1`, [s])).rows[0].count);

test('escolha da fonte: sem sincronizacao usa a legada; depois usa colaboradores_solides', async () => {
  db.resetColaboradoresCache();
  assert.strictEqual(await db.getColaboradoresFonte(), 'legado');
  const s = novo(fakeFetch([lote(1, 10)]));
  const r = await s.sync();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(await db.getColaboradoresFonte(), 'solides'); // onSynced zerou o cache
  const achado = await db.findColaboradorBaseByCpf(cpfDe(3));
  assert.strictEqual(achado.nome_completo, 'Pessoa 3');
  assert.strictEqual(achado.ativo, true);
  assert.strictEqual(await db.findColaboradorBaseByCpf(cpfDe(500)), null);
});

test('COLABORADORES_FONTE=legado ignora o Solides', async () => {
  process.env.COLABORADORES_FONTE = 'legado';
  db.resetColaboradoresCache();
  assert.strictEqual(await db.getColaboradoresFonte(), 'legado');
  delete process.env.COLABORADORES_FONTE;
  db.resetColaboradoresCache();
  assert.strictEqual(await db.getColaboradoresFonte(), 'solides');
});

test('quem some da lista vira inativo (abaixo da trava)', async () => {
  // 10 ativos; remove 1 (<= 5, nao dispara a trava)
  const r = await novo(fakeFetch([lote(1, 9)])).sync();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.desativados, 1);
  const inativo = await db.findColaboradorBaseByCpf(cpfDe(10));
  assert.strictEqual(inativo.inativo, true);
});

test('falha no meio nao grava nada', async () => {
  const antes = await contar('ativo');
  let n = 0;
  const f = async (url) => {
    n += 1;
    if (n === 2) return { ok: false, status: 503, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => [item(900 + n), item(950 + n)] };
  };
  const r = await novo(f).sync();
  assert.strictEqual(r.ok, false);
  assert.match(r.erro, /falha temporaria/);
  assert.strictEqual(await contar('ativo'), antes);
  const extra = await db.pool.query(`SELECT 1 FROM colaboradores_solides WHERE cpf = $1`, [cpfDe(901)]);
  assert.strictEqual(extra.rowCount, 0);
  const st = await novo(fakeFetch([])).getStatus();
  assert.match(st.erro, /falha temporaria/);
  assert.ok(st.ultimo_sucesso);
});

test('401 registra "token do Solides invalido" e nao mexe na base', async () => {
  const antes = await contar('ativo');
  const r = await novo(fakeFetch([], { status: 401 })).sync();
  assert.strictEqual(r.ok, false);
  assert.match(r.erro, /token do Solides invalido/);
  assert.strictEqual(await contar('ativo'), antes);
});

test('trava contra desativacao em massa', async () => {
  // Hoje: 9 ativos (1..9). Lista nova traz so 2 deles + 1 novo => 7 a desativar (>5 e >20%).
  const r = await novo(fakeFetch([[item(1), item(2), item(50, { name: 'Novo' })]])).sync();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.erro, 'desativacao em massa suspeita');
  assert.strictEqual(r.desativados, 0);
  assert.strictEqual(await contar('ativo'), 10); // 9 antigos mantidos + 1 novo gravado
  const st = await novo(fakeFetch([])).getStatus();
  assert.strictEqual(st.erro, 'desativacao em massa suspeita');
});

test('sem token nao sincroniza', async () => {
  const r = await createSolides({ pool: db.pool, fetch: fakeFetch([]), getToken: () => '', log: { log() {}, warn() {} } }).sync();
  assert.strictEqual(r.ok, false);
});

test('so uma sincronizacao por vez', async () => {
  const s = novo(fakeFetch([lote(1, 9)]));
  const [a, b] = await Promise.all([s.sync(), s.sync()]);
  assert.ok(a.jaRodando || b.jaRodando);
});

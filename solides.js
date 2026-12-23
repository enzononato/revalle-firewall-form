// Sincronizacao da base de colaboradores a partir do Solides.
// Le todas as paginas da API, valida e grava numa transacao em "colaboradores_solides".
// Guarda so o necessario (LGPD). Nunca loga token nem CPF.

const TZ = 'America/Sao_Paulo';
const PAGE_SIZE = 100;
const MAX_PAGES = 200;
const PAGE_TIMEOUT_MS = 20 * 1000;
const TOTAL_TIMEOUT_MS = 10 * 60 * 1000;
const MASS_MIN = 5;          // so suspeita se for desativar mais que isso...
const MASS_RATIO = 0.2;      // ...e mais que 20% das ativas
const DAY_MS = 24 * 60 * 60 * 1000;

/* ── helpers puros ─────────────────────────────────────────────────────── */

function cpfValido(raw) {
  const d = String(raw == null ? '' : raw).replace(/\D+/g, '');
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return null;
  for (const n of [9, 10]) {
    let soma = 0;
    for (let i = 0; i < n; i++) soma += Number(d[i]) * (n + 1 - i);
    const dv = ((soma * 10) % 11) % 10;
    if (dv !== Number(d[n])) return null;
  }
  return d;
}

function textoDe(v) {
  if (v == null) return '';
  if (typeof v === 'object') return textoDe(v.name != null ? v.name : v.nome);
  return String(v).trim();
}

// Data civil (YYYY-MM-DD) em America/Sao_Paulo.
function hojeSp(agora) {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(agora);
  return p; // en-CA => YYYY-MM-DD
}

function horaSp(agora) {
  const h = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }).format(agora);
  return Number(h) % 24;
}

function parseData(v) {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  let y; let m; let d;
  let mt = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (mt) { d = mt[1]; m = mt[2]; y = mt[3]; } else {
    mt = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!mt) return null;
    y = mt[1]; m = mt[2]; d = mt[3];
  }
  const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (dt.getUTCFullYear() !== Number(y) || dt.getUTCMonth() !== Number(m) - 1 || dt.getUTCDate() !== Number(d)) return null;
  return `${y}-${m}-${d}`;
}

function mapItem(item, hoje) {
  if (!item || typeof item !== 'object') return null;
  const cpf = cpfValido(item.idNumber);
  if (!cpf) return null;
  const demissao = parseData(item.dateDismissal);
  const ativo = item.active !== false && (!demissao || demissao > hoje);
  return {
    cpf,
    solides_id: item.id == null ? null : String(item.id),
    nome_completo: textoDe(item.name),
    cargo: textoDe(item.position),
    setor: textoDe(item.department != null ? item.department : item.departament),
    unidade: textoDe(item.unity),
    status: ativo ? 'ativo' : 'inativo',
    data_demissao: demissao,
  };
}

// Junta registros do mesmo CPF: ativo se algum estiver ativo (e usa os dados do ativo).
function consolidar(itens) {
  const mapa = new Map();
  for (const it of itens) {
    const atual = mapa.get(it.cpf);
    if (!atual || (atual.status === 'inativo' && it.status === 'ativo')) mapa.set(it.cpf, it);
  }
  return mapa;
}

function extrairLista(corpo) {
  if (Array.isArray(corpo)) return corpo;
  if (corpo && typeof corpo === 'object') {
    for (const k of ['data', 'content', 'items', 'colaboradores', 'results']) {
      if (Array.isArray(corpo[k])) return corpo[k];
    }
  }
  return [];
}

function limpaErro(msg, token) {
  let s = String(msg || 'erro desconhecido');
  if (token) s = s.split(token).join('***');
  s = s.replace(/\d{3}\.?\d{3}\.?\d{3}-?\d{2}/g, '***');
  return s.slice(0, 200);
}

class SolidesErro extends Error {}

/* ── cliente ───────────────────────────────────────────────────────────── */

async function lerTodasPaginas({ fetchFn, token, baseUrl, relogio }) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const inicio = relogio().getTime();
  const itens = [];
  let paginas = 0;
  for (let page = 1; page <= MAX_PAGES; page++) {
    if (relogio().getTime() - inicio > TOTAL_TIMEOUT_MS) throw new SolidesErro('tempo total excedido');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), PAGE_TIMEOUT_MS);
    let res;
    try {
      res = await fetchFn(`${base}/colaboradores?status=todos&page=${page}&page_size=${PAGE_SIZE}`, {
        headers: { Authorization: `Token token=${token}`, Accept: 'application/json' },
        signal: ctl.signal,
      });
    } catch (err) {
      throw new SolidesErro(err && err.name === 'AbortError' ? 'timeout na pagina do Solides' : 'falha de rede com o Solides');
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401 || res.status === 403) throw new SolidesErro('token do Solides invalido');
    if (res.status === 429 || res.status >= 500) throw new SolidesErro(`falha temporaria do Solides (HTTP ${res.status})`);
    if (!res.ok) throw new SolidesErro(`resposta inesperada do Solides (HTTP ${res.status})`);
    let corpo;
    try { corpo = await res.json(); } catch { throw new SolidesErro('resposta do Solides nao e JSON'); }
    const lista = extrairLista(corpo);
    if (lista.length === 0) return { itens, paginas }; // so pagina vazia marca o fim
    paginas += 1;
    for (const it of lista) itens.push(it);
    if (page === MAX_PAGES) throw new SolidesErro('limite de paginas excedido');
  }
  throw new SolidesErro('limite de paginas excedido');
}

/* ── servico ───────────────────────────────────────────────────────────── */

function createSolides(deps) {
  const pool = deps.pool;
  const fetchFn = deps.fetch || globalThis.fetch;
  const relogio = deps.now || (() => new Date());
  const getToken = deps.getToken || (() => process.env.SOLIDES_TOKEN || '');
  const getBaseUrl = deps.getBaseUrl || (() => process.env.SOLIDES_BASE_URL || 'https://app.solides.com/pt-BR/api/v1');
  const aoSincronizar = deps.onSynced || (() => {});
  const log = deps.log || console;

  let rodando = false;

  async function getStatus() {
    const { rows } = await pool.query(`SELECT * FROM solides_sync_status WHERE id = 1`);
    const cont = await pool.query(`SELECT COUNT(*)::int AS n FROM colaboradores_solides`);
    return { ...(rows[0] || {}), linhas_locais: cont.rows[0].n, rodando };
  }

  async function registrarFalha(msg) {
    await pool.query(
      `INSERT INTO solides_sync_status (id, ultima_tentativa, erro) VALUES (1, $1, $2)
       ON CONFLICT (id) DO UPDATE SET ultima_tentativa = EXCLUDED.ultima_tentativa, erro = EXCLUDED.erro`,
      [relogio(), msg]
    );
  }

  async function sync() {
    if (rodando) return { ok: false, jaRodando: true };
    const token = getToken();
    if (!token) return { ok: false, erro: 'SOLIDES_TOKEN nao configurado' };
    rodando = true;
    try {
      const agora = relogio();
      const hoje = hojeSp(agora);
      let lidos;
      try {
        lidos = await lerTodasPaginas({ fetchFn, token, baseUrl: getBaseUrl(), relogio });
        if (lidos.itens.length === 0) throw new SolidesErro('Solides devolveu lista vazia');
      } catch (err) {
        const msg = limpaErro(err.message, token);
        log.warn('[solides] sincronizacao falhou:', msg);
        await registrarFalha(msg).catch(() => {});
        return { ok: false, erro: msg };
      }

      const mapeados = lidos.itens.map((i) => mapItem(i, hoje)).filter(Boolean);
      const mapa = consolidar(mapeados);
      if (mapa.size === 0) {
        const msg = 'nenhum CPF valido na resposta do Solides';
        await registrarFalha(msg).catch(() => {});
        return { ok: false, erro: msg };
      }

      const client = await pool.connect();
      let resultado;
      try {
        await client.query('BEGIN');
        const atuais = await client.query(`SELECT cpf FROM colaboradores_solides WHERE status = 'ativo'`);
        const ativosAntes = new Set(atuais.rows.map((r) => r.cpf));
        const aDesativar = [];
        for (const cpf of ativosAntes) {
          const novo = mapa.get(cpf);
          if (!novo || novo.status === 'inativo') aDesativar.push(cpf);
        }
        const suspeita = aDesativar.length > MASS_MIN && aDesativar.length > ativosAntes.size * MASS_RATIO;
        const segurar = suspeita ? new Set(aDesativar) : new Set();

        const regs = [...mapa.values()].filter((r) => !segurar.has(r.cpf));
        for (let i = 0; i < regs.length; i += 500) {
          const lote = regs.slice(i, i + 500);
          await client.query(
            `INSERT INTO colaboradores_solides
               (cpf, solides_id, nome_completo, cargo, setor, unidade, status, data_demissao, atualizado_em)
             SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::date[], $9::timestamptz[])
             ON CONFLICT (cpf) DO UPDATE SET
               solides_id = EXCLUDED.solides_id, nome_completo = EXCLUDED.nome_completo,
               cargo = EXCLUDED.cargo, setor = EXCLUDED.setor, unidade = EXCLUDED.unidade,
               status = EXCLUDED.status, data_demissao = EXCLUDED.data_demissao,
               atualizado_em = EXCLUDED.atualizado_em`,
            [
              lote.map((r) => r.cpf), lote.map((r) => r.solides_id), lote.map((r) => r.nome_completo),
              lote.map((r) => r.cargo), lote.map((r) => r.setor), lote.map((r) => r.unidade),
              lote.map((r) => r.status), lote.map((r) => r.data_demissao), lote.map(() => agora),
            ]
          );
        }

        let desativados = 0;
        const ausentes = aDesativar.filter((c) => !mapa.has(c));
        if (!suspeita && ausentes.length) {
          const r = await client.query(
            `UPDATE colaboradores_solides SET status = 'inativo', atualizado_em = $2 WHERE cpf = ANY($1::text[])`,
            [ausentes, agora]
          );
          desativados += r.rowCount;
        }
        if (!suspeita) desativados += aDesativar.length - ausentes.length;

        const ativos = [...mapa.values()].filter((r) => r.status === 'ativo').length;
        const erro = suspeita ? 'desativacao em massa suspeita' : null;
        await client.query(
          `INSERT INTO solides_sync_status (id, ultima_tentativa, ultimo_sucesso, total_lido, ativos, desativados, erro)
           VALUES (1, $1, $1, $2, $3, $4, $5)
           ON CONFLICT (id) DO UPDATE SET ultima_tentativa = EXCLUDED.ultima_tentativa,
             ultimo_sucesso = EXCLUDED.ultimo_sucesso, total_lido = EXCLUDED.total_lido,
             ativos = EXCLUDED.ativos, desativados = EXCLUDED.desativados, erro = EXCLUDED.erro`,
          [agora, lidos.itens.length, ativos, desativados, erro]
        );
        await client.query('COMMIT');
        resultado = {
          ok: true, paginas: lidos.paginas, lidos: lidos.itens.length, unicos: mapa.size,
          ativos, inativos: mapa.size - ativos, desativados, erro,
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        const msg = limpaErro(err.message, token);
        log.warn('[solides] erro ao gravar:', msg);
        await registrarFalha(msg).catch(() => {});
        return { ok: false, erro: msg };
      } finally {
        client.release();
      }
      try { aoSincronizar(); } catch { /* ignora */ }
      log.log(`[solides] sincronizado: ${resultado.unicos} unicos, ${resultado.ativos} ativos, ${resultado.desativados} desativados`);
      return resultado;
    } finally {
      rodando = false;
    }
  }

  async function precisaNoBoot() {
    const { rows } = await pool.query(`SELECT ultimo_sucesso FROM solides_sync_status WHERE id = 1`);
    const u = rows[0] && rows[0].ultimo_sucesso;
    return !u || relogio().getTime() - new Date(u).getTime() > DAY_MS;
  }

  async function tickMadrugada() {
    const agora = relogio();
    const h = horaSp(agora);
    if (h < 3 || h > 4) return false;
    const { rows } = await pool.query(`SELECT ultimo_sucesso FROM solides_sync_status WHERE id = 1`);
    const u = rows[0] && rows[0].ultimo_sucesso;
    if (u && hojeSp(new Date(u)) === hojeSp(agora)) return false;
    await sync();
    return true;
  }

  let avisou = false;
  function start() {
    if (!getToken()) {
      if (!avisou) { avisou = true; log.warn('[solides] SOLIDES_TOKEN ausente: sincronizacao automatica desligada'); }
      return null;
    }
    precisaNoBoot().then((p) => { if (p) return sync(); return null; })
      .catch((err) => log.warn('[solides] falha no boot:', limpaErro(err.message, getToken())));
    const t = setInterval(() => {
      tickMadrugada().catch((err) => log.warn('[solides] falha agendada:', limpaErro(err.message, getToken())));
    }, 30 * 60 * 1000);
    if (t.unref) t.unref();
    return t;
  }

  return { sync, getStatus, start, tickMadrugada, precisaNoBoot, estaRodando: () => rodando };
}

module.exports = {
  createSolides, cpfValido, mapItem, consolidar, parseData, hojeSp, horaSp, lerTodasPaginas, limpaErro,
};

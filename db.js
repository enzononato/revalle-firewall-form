const crypto = require('crypto');
const { Pool } = require('pg');

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  console.error('[db] DATABASE_URL nao definida. Configure a variavel de ambiente.');
  process.exit(1);
}

const useSsl = String(process.env.PGSSL || '').toLowerCase() === 'true';

const pool = new Pool({
  connectionString,
  ssl: useSsl ? { rejectUnauthorized: false } : false,
  max: Number(process.env.PG_MAX_POOL) || 25,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('error', (err) => {
  console.error('[db] erro inesperado no pool do Postgres:', err);
});

async function initDb() {
  const client = await pool.connect();
  try {
    // 1. Cria a tabela se nao existir (instalacao nova)
    await client.query(`
      CREATE TABLE IF NOT EXISTS firewall_requests (
        id                SERIAL PRIMARY KEY,
        unidade           VARCHAR(50)  NOT NULL,
        nome_completo     VARCHAR(200) NOT NULL,
        cpf               VARCHAR(11)  NOT NULL,
        cargo             VARCHAR(150) NOT NULL,
        setor             VARCHAR(50)  NOT NULL DEFAULT '',
        funcao            VARCHAR(150) NOT NULL,
        email             VARCHAR(200) NOT NULL DEFAULT '',
        urls              TEXT[]       NOT NULL,
        justificativa     TEXT         NOT NULL DEFAULT '',
        status            VARCHAR(20)  NOT NULL DEFAULT 'pending',
        token             VARCHAR(64)  NOT NULL DEFAULT '',
        motivo_reprovacao TEXT         DEFAULT NULL,
        resolved_at       TIMESTAMPTZ  DEFAULT NULL,
        created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
      )
    `);

    // 2. Adiciona colunas que podem nao existir em tabelas antigas
    await client.query(`ALTER TABLE firewall_requests ADD COLUMN IF NOT EXISTS setor             VARCHAR(50)  NOT NULL DEFAULT ''`);
    await client.query(`ALTER TABLE firewall_requests ADD COLUMN IF NOT EXISTS email             VARCHAR(200) NOT NULL DEFAULT ''`);
    await client.query(`ALTER TABLE firewall_requests ADD COLUMN IF NOT EXISTS status            VARCHAR(20)  NOT NULL DEFAULT 'pending'`);
    await client.query(`ALTER TABLE firewall_requests ADD COLUMN IF NOT EXISTS token             VARCHAR(64)  NOT NULL DEFAULT ''`);
    await client.query(`ALTER TABLE firewall_requests ADD COLUMN IF NOT EXISTS motivo_reprovacao TEXT         DEFAULT NULL`);
    await client.query(`ALTER TABLE firewall_requests ADD COLUMN IF NOT EXISTS resolved_at       TIMESTAMPTZ  DEFAULT NULL`);
    await client.query(`ALTER TABLE firewall_requests ALTER COLUMN justificativa SET DEFAULT ''`);

    // 3. Cria indices apos garantir que as colunas existem
    await client.query(`CREATE INDEX IF NOT EXISTS idx_firewall_requests_created_at ON firewall_requests (created_at DESC)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_firewall_requests_token ON firewall_requests (token) WHERE token <> ''`);

    console.log('[db] tabela firewall_requests pronta');

    // ── contract_requests ──────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS contract_requests (
        id              SERIAL PRIMARY KEY,
        revenda         VARCHAR(50)  NOT NULL,
        razao_social    VARCHAR(200) NOT NULL,
        cnpj            VARCHAR(14)  NOT NULL,
        pessoa_contato  VARCHAR(200) NOT NULL,
        telefone        VARCHAR(11)  NOT NULL,
        vigencia_inicio DATE         NOT NULL,
        vigencia_fim    DATE         DEFAULT NULL,
        dono_servico    VARCHAR(200) NOT NULL,
        setor           VARCHAR(50)  NOT NULL,
        arquivo_nome    VARCHAR(255) NOT NULL,
        arquivo_dados   BYTEA        NOT NULL,
        arquivo_token   VARCHAR(64)  NOT NULL DEFAULT '',
        created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_contract_requests_created_at ON contract_requests (created_at DESC)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_contract_requests_arquivo_token ON contract_requests (arquivo_token) WHERE arquivo_token <> ''`);

    // Migrações e tabelas para suportar múltiplos arquivos e revendas
    await client.query(`ALTER TABLE contract_requests ALTER COLUMN revenda TYPE VARCHAR(500)`);
    await client.query(`ALTER TABLE contract_requests ALTER COLUMN arquivo_nome DROP NOT NULL`);
    await client.query(`ALTER TABLE contract_requests ALTER COLUMN arquivo_dados DROP NOT NULL`);
    await client.query(`ALTER TABLE contract_requests ALTER COLUMN arquivo_token DROP NOT NULL`);
    await client.query(`ALTER TABLE contract_requests ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'ativo'`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_contract_requests_status ON contract_requests (status)`);

    // Criação da tabela contract_files
    await client.query(`
      CREATE TABLE IF NOT EXISTS contract_files (
        id              SERIAL PRIMARY KEY,
        contract_id     INTEGER REFERENCES contract_requests(id) ON DELETE CASCADE,
        arquivo_nome    VARCHAR(255) NOT NULL,
        arquivo_dados   BYTEA        NOT NULL,
        arquivo_token   VARCHAR(64)  NOT NULL DEFAULT '',
        created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_contract_files_contract_id ON contract_files (contract_id)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_contract_files_arquivo_token ON contract_files (arquivo_token) WHERE arquivo_token <> ''`);

    // Migração de arquivos antigos para a tabela contract_files
    await client.query(`
      INSERT INTO contract_files (contract_id, arquivo_nome, arquivo_dados, arquivo_token, created_at)
      SELECT id, arquivo_nome, arquivo_dados, arquivo_token, created_at
      FROM contract_requests r
      WHERE arquivo_nome IS NOT NULL AND arquivo_nome <> '' AND NOT EXISTS (
        SELECT 1 FROM contract_files f WHERE f.contract_id = r.id
      )
    `);

    console.log('[db] tabela contract_requests e contract_files prontas');

    // ── imersao_tess_requests ──────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS imersao_tess_requests (
        id          SERIAL PRIMARY KEY,
        nome        VARCHAR(200) NOT NULL,
        email       VARCHAR(200) NOT NULL,
        telefone    VARCHAR(20)  NOT NULL,
        setor       VARCHAR(100) NOT NULL,
        revenda     VARCHAR(100) NOT NULL,
        created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_imersao_tess_created_at ON imersao_tess_requests (created_at DESC)`);

    console.log('[db] tabela imersao_tess_requests pronta');

    // ── solides_treinamento_assinaturas ────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS solides_treinamento_assinaturas (
        id             SERIAL PRIMARY KEY,
        cpf            VARCHAR(11) UNIQUE NOT NULL,
        nome_completo  VARCHAR(200) NOT NULL,
        cargo          VARCHAR(150) NOT NULL DEFAULT '',
        setor          VARCHAR(100) NOT NULL DEFAULT '',
        unidade        VARCHAR(100) NOT NULL DEFAULT '',
        assinado_em    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        ip             VARCHAR(45) DEFAULT NULL,
        created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_solides_assinaturas_cpf ON solides_treinamento_assinaturas (cpf)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_solides_assinaturas_data ON solides_treinamento_assinaturas (assinado_em DESC)`);

    // ── solides_treinamento_permissoes ─────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS solides_treinamento_permissoes (
        cpf           VARCHAR(11) PRIMARY KEY,
        permitido     BOOLEAN NOT NULL DEFAULT TRUE,
        permitido_em  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_solides_perm_cpf ON solides_treinamento_permissoes (cpf)`);

    // ── treinamento_ia_assinaturas ──────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS treinamento_ia_assinaturas (
        id             SERIAL PRIMARY KEY,
        cpf            VARCHAR(11) UNIQUE NOT NULL,
        nome_completo  VARCHAR(200) NOT NULL,
        cargo          VARCHAR(150) NOT NULL DEFAULT '',
        setor          VARCHAR(100) NOT NULL DEFAULT '',
        unidade        VARCHAR(100) NOT NULL DEFAULT '',
        assinado_em    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        ip             VARCHAR(45) DEFAULT NULL,
        created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_ia_assinaturas_cpf ON treinamento_ia_assinaturas (cpf)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_ia_assinaturas_data ON treinamento_ia_assinaturas (assinado_em DESC)`);

    // ── treinamento_ia_permissoes ───────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS treinamento_ia_permissoes (
        cpf           VARCHAR(11) PRIMARY KEY,
        permitido     BOOLEAN NOT NULL DEFAULT FALSE,
        permitido_em  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_ia_perm_cpf ON treinamento_ia_permissoes (cpf)`);

    console.log('[db] tabelas de treinamento IA & Intranet prontas');

    // ── passivo_trabalhista (termo de ciencia restrito a liderancas) ────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS passivo_trabalhista_assinaturas (
        id             SERIAL PRIMARY KEY,
        cpf            VARCHAR(11) UNIQUE NOT NULL,
        nome_completo  VARCHAR(200) NOT NULL,
        cargo          VARCHAR(150) NOT NULL DEFAULT '',
        setor          VARCHAR(100) NOT NULL DEFAULT '',
        unidade        VARCHAR(100) NOT NULL DEFAULT '',
        assinado_em    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        ip             VARCHAR(45) DEFAULT NULL,
        created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_passivo_assinaturas_data ON passivo_trabalhista_assinaturas (assinado_em DESC)`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS passivo_trabalhista_permissoes (
        cpf           VARCHAR(11) PRIMARY KEY,
        permitido     BOOLEAN NOT NULL DEFAULT FALSE,
        permitido_em  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    console.log('[db] tabelas de treinamento Passivo Trabalhista prontas');

    // ── planejamento_ferias (termo de ciencia, colaboradores habilitados) ─
    await client.query(`
      CREATE TABLE IF NOT EXISTS planejamento_ferias_assinaturas (
        id             SERIAL PRIMARY KEY,
        cpf            VARCHAR(11) UNIQUE NOT NULL,
        nome_completo  VARCHAR(200) NOT NULL,
        cargo          VARCHAR(150) NOT NULL DEFAULT '',
        setor          VARCHAR(100) NOT NULL DEFAULT '',
        unidade        VARCHAR(100) NOT NULL DEFAULT '',
        assinado_em    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        ip             VARCHAR(45) DEFAULT NULL,
        created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_ferias_assinaturas_data ON planejamento_ferias_assinaturas (assinado_em DESC)`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS planejamento_ferias_permissoes (
        cpf           VARCHAR(11) PRIMARY KEY,
        permitido     BOOLEAN NOT NULL DEFAULT FALSE,
        permitido_em  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    console.log('[db] tabelas de treinamento Planejamento de Ferias prontas');

    // ── assembleia_fim_ano (li e concordo; aberto a todos os ativos) ───────
    await client.query(`
      CREATE TABLE IF NOT EXISTS assembleia_fim_ano_assinaturas (
        id             SERIAL PRIMARY KEY,
        cpf            VARCHAR(11) UNIQUE NOT NULL,
        nome_completo  VARCHAR(200) NOT NULL,
        cargo          VARCHAR(150) NOT NULL DEFAULT '',
        setor          VARCHAR(100) NOT NULL DEFAULT '',
        unidade        VARCHAR(100) NOT NULL DEFAULT '',
        assinado_em    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        ip             VARCHAR(45) DEFAULT NULL,
        created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_assembleia_fim_ano_data ON assembleia_fim_ano_assinaturas (assinado_em DESC)`);

    console.log('[db] tabela da assembleia de fim de ano pronta');

    // ── pesquisa_nps_ti (identificada; 1 resposta por CPF) ─────────────────
    // Colunas fixas so para filtros/cortes; o restante fica em `respostas`,
    // no formato de public/pesquisa-nps-ti-perguntas.js.
    await client.query(`
      CREATE TABLE IF NOT EXISTS pesquisa_nps_ti_respostas (
        id              SERIAL PRIMARY KEY,
        cpf             VARCHAR(11) UNIQUE NOT NULL,
        nome_completo   VARCHAR(200) NOT NULL DEFAULT '',
        cargo           VARCHAR(150) NOT NULL DEFAULT '',
        setor           VARCHAR(100) NOT NULL DEFAULT '',
        unidade         VARCHAR(100) NOT NULL DEFAULT '',
        nps             SMALLINT NOT NULL CHECK (nps BETWEEN 0 AND 10),
        tem_computador  BOOLEAN NOT NULL DEFAULT FALSE,
        tem_celular     BOOLEAN NOT NULL DEFAULT FALSE,
        respostas       JSONB NOT NULL,
        versao          SMALLINT NOT NULL DEFAULT 1,
        created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_nps_ti_created_at ON pesquisa_nps_ti_respostas (created_at DESC)`);

    console.log('[db] tabela pesquisa_nps_ti_respostas pronta');

    // ── pesquisa_cultura_participantes & pesquisa_cultura_respostas ─────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS pesquisa_cultura_participantes (
        cpf_hash      VARCHAR(64) PRIMARY KEY,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS pesquisa_cultura_respostas (
        id                            SERIAL PRIMARY KEY,
        unidade                       VARCHAR(100) NOT NULL,
        area_departamento             VARCHAR(100) NOT NULL,
        tempo_empresa                 VARCHAR(100) NOT NULL,
        pesa_favor_contra             TEXT NOT NULL,
        futuro_3_5_anos               TEXT NOT NULL,
        valores_empresa               TEXT NOT NULL,
        nao_mudar_nunca               TEXT NOT NULL,
        dia_dificil_motivo            TEXT NOT NULL,
        algo_sem_dizer                TEXT NOT NULL,
        lideranca_acompanhamento      TEXT NOT NULL,
        lideranca_aprendizado_desafio TEXT NOT NULL,
        lideranca_entrega_feedback    TEXT NOT NULL,
        lideranca_ultimo_feedback     TEXT NOT NULL,
        lideranca_exemplo_incoerencia TEXT NOT NULL,
        lideranca_gosta_mudar         TEXT NOT NULL,
        created_at                    TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pesquisa_cultura_created_at ON pesquisa_cultura_respostas (created_at DESC)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pesquisa_cultura_unidade ON pesquisa_cultura_respostas (unidade)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pesquisa_cultura_area ON pesquisa_cultura_respostas (area_departamento)`);

    console.log('[db] tabelas da pesquisa de cultura prontas');

    // ── dashboard_usuarios ──────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS dashboard_usuarios (
        id            SERIAL PRIMARY KEY,
        nome          VARCHAR(150) NOT NULL,
        email         VARCHAR(200) UNIQUE NOT NULL,
        senha_hash    VARCHAR(255) NOT NULL,
        perfil        VARCHAR(50)  NOT NULL DEFAULT 'mkt_cultura',
        ativo         BOOLEAN      NOT NULL DEFAULT TRUE,
        created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
        ultimo_login  TIMESTAMPTZ  DEFAULT NULL
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_dash_usuarios_email ON dashboard_usuarios (LOWER(email))`);

    console.log('[db] tabela dashboard_usuarios pronta');

    // ── ideias_melhorias ────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS ideias_melhorias (
        id                   SERIAL PRIMARY KEY,
        cpf                  VARCHAR(11)  NOT NULL,
        nome_colaborador     VARCHAR(200) NOT NULL DEFAULT '',
        unidade              VARCHAR(100) NOT NULL DEFAULT '',
        cargo                VARCHAR(150) NOT NULL DEFAULT '',
        setor                VARCHAR(100) NOT NULL DEFAULT '',
        area                 VARCHAR(100) NOT NULL,
        area_outro           VARCHAR(200) DEFAULT NULL,
        processo             VARCHAR(255) NOT NULL,
        problema             TEXT         NOT NULL,
        como_realizado_hoje  VARCHAR(100) NOT NULL,
        como_realizado_outro VARCHAR(200) DEFAULT NULL,
        ideia_resumo         TEXT         NOT NULL,
        principal_beneficio  VARCHAR(150) NOT NULL,
        beneficio_outro      VARCHAR(200) DEFAULT NULL,
        frequencia           VARCHAR(50)  NOT NULL,
        impacto              VARCHAR(50)  NOT NULL,
        abrangencia          VARCHAR(100) NOT NULL,
        tem_sistema_dado     VARCHAR(20)  NOT NULL,
        sistema_dado_qual    VARCHAR(255) DEFAULT NULL,
        solucao_imaginada    TEXT         DEFAULT NULL,
        contato_opcional     VARCHAR(255) DEFAULT NULL,
        status               VARCHAR(30)  NOT NULL DEFAULT 'nova',
        parecer_gestao       TEXT         DEFAULT NULL,
        ip                   VARCHAR(45)  DEFAULT NULL,
        created_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
        updated_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_ideias_created_at ON ideias_melhorias (created_at DESC)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_ideias_cpf ON ideias_melhorias (cpf)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_ideias_status ON ideias_melhorias (status)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_ideias_area ON ideias_melhorias (area)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_ideias_impacto ON ideias_melhorias (impacto)`);

    console.log('[db] tabela ideias_melhorias pronta');

    // ── atualizacao_cadastral (um registro por CPF; reenviar atualiza) ──────
    await client.query(`
      CREATE TABLE IF NOT EXISTS atualizacao_cadastral (
        id                 SERIAL PRIMARY KEY,
        cpf                VARCHAR(11)  NOT NULL UNIQUE,
        nome_colaborador   VARCHAR(200) NOT NULL DEFAULT '',
        cargo              VARCHAR(150) NOT NULL DEFAULT '',
        setor              VARCHAR(100) NOT NULL DEFAULT '',
        unidade            VARCHAR(100) NOT NULL DEFAULT '',
        email_profissional VARCHAR(200) NOT NULL,
        celular            VARCHAR(11)  NOT NULL,
        superior_direto    VARCHAR(200) NOT NULL,
        ip                 VARCHAR(45)  DEFAULT NULL,
        created_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
        updated_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_atualizacao_cadastral_updated_at ON atualizacao_cadastral (updated_at DESC)`);

    console.log('[db] tabela atualizacao_cadastral pronta');

    // ── base de colaboradores sincronizada do Solides (ver solides.js) ───────
    await client.query(`
      CREATE TABLE IF NOT EXISTS colaboradores_solides (
        cpf           VARCHAR(11) PRIMARY KEY,
        solides_id    TEXT,
        nome_completo TEXT,
        cargo         TEXT,
        setor         TEXT,
        unidade       TEXT,
        status        TEXT,
        data_demissao DATE,
        atualizado_em TIMESTAMPTZ
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS solides_sync_status (
        id               INT PRIMARY KEY DEFAULT 1,
        ultima_tentativa TIMESTAMPTZ,
        ultimo_sucesso   TIMESTAMPTZ,
        total_lido       INT,
        ativos           INT,
        desativados      INT,
        erro             TEXT
      )
    `);
    await client.query(`INSERT INTO solides_sync_status (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
    console.log('[db] tabelas colaboradores_solides e solides_sync_status prontas');
  } finally {
    client.release();
  }
}

async function insertRequest(data) {
  const sql = `
    INSERT INTO firewall_requests
      (unidade, nome_completo, cpf, cargo, setor, funcao, email, urls, justificativa, status, token)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending', $10)
    RETURNING id, created_at
  `;
  const params = [
    data.unidade,
    data.nome_completo,
    data.cpf,
    data.cargo,
    data.setor,
    data.funcao,
    data.email,
    data.urls,
    data.justificativa,
    data.token,
  ];
  const { rows } = await pool.query(sql, params);
  return rows[0];
}

async function findRequestByToken(token) {
  const { rows } = await pool.query(
    'SELECT * FROM firewall_requests WHERE token = $1 LIMIT 1',
    [token]
  );
  return rows[0] || null;
}

async function approveRequest(id) {
  await pool.query(
    `UPDATE firewall_requests
     SET status = 'approved', resolved_at = NOW()
     WHERE id = $1`,
    [id]
  );
}

async function rejectRequest(id, motivo) {
  await pool.query(
    `UPDATE firewall_requests
     SET status = 'rejected', motivo_reprovacao = $2, resolved_at = NOW()
     WHERE id = $1`,
    [id, motivo || null]
  );
}

async function insertContract(data) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // We insert the contract request, using the first file's details for retrocompatibility
    const firstFile = data.arquivos[0];
    const sql = `
      INSERT INTO contract_requests
        (revenda, razao_social, cnpj, pessoa_contato, telefone,
         vigencia_inicio, vigencia_fim, dono_servico, setor,
         arquivo_nome, arquivo_dados, arquivo_token)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      RETURNING id, created_at
    `;
    const params = [
      data.revenda, data.razao_social, data.cnpj, data.pessoa_contato, data.telefone,
      data.vigencia_inicio, data.vigencia_fim || null, data.dono_servico, data.setor,
      firstFile.nome, firstFile.dados, data.arquivos_tokens[0]
    ];
    const { rows } = await client.query(sql, params);
    const saved = rows[0];

    // Now we insert all files into contract_files
    const sqlFile = `
      INSERT INTO contract_files (contract_id, arquivo_nome, arquivo_dados, arquivo_token)
      VALUES ($1, $2, $3, $4)
    `;
    for (let i = 0; i < data.arquivos.length; i++) {
      const file = data.arquivos[i];
      const token = data.arquivos_tokens[i];
      await client.query(sqlFile, [saved.id, file.nome, file.dados, token]);
    }

    await client.query('COMMIT');
    return saved;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function findContractByIdAndToken(id, token) {
  const { rows } = await pool.query(
    'SELECT * FROM contract_files WHERE contract_id = $1 AND arquivo_token = $2 LIMIT 1',
    [id, token]
  );
  return rows[0] || null;
}

/* ──────────────────────────────────────────────────────────────────────────
 * Dashboard — consultas de leitura/agregacao (nao alteram o schema)
 * ────────────────────────────────────────────────────────────────────────── */

async function findRequestById(id) {
  const { rows } = await pool.query(
    'SELECT * FROM firewall_requests WHERE id = $1 LIMIT 1',
    [id]
  );
  return rows[0] || null;
}

/* Monta WHERE dinamico para as solicitacoes de firewall */
function buildFirewallWhere(filters = {}) {
  const conds = [];
  const params = [];
  const add = (val) => { params.push(val); return `$${params.length}`; };

  if (filters.status && ['pending', 'approved', 'rejected'].includes(filters.status)) {
    conds.push(`status = ${add(filters.status)}`);
  }
  if (filters.unidade) conds.push(`unidade = ${add(filters.unidade)}`);
  if (filters.setor) conds.push(`setor = ${add(filters.setor)}`);
  if (filters.from) conds.push(`created_at >= ${add(filters.from)}`);
  if (filters.to) conds.push(`created_at < (${add(filters.to)}::date + interval '1 day')`);
  if (filters.search) {
    const term = `%${filters.search.toLowerCase()}%`;
    const p = add(term);
    conds.push(`(LOWER(nome_completo) LIKE ${p} OR LOWER(email) LIKE ${p} OR cpf LIKE ${p} OR LOWER(cargo) LIKE ${p} OR LOWER(funcao) LIKE ${p})`);
  }

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  return { where, params };
}

async function listFirewallRequests(filters = {}) {
  const { where, params } = buildFirewallWhere(filters);
  const limit = Math.min(Math.max(Number(filters.limit) || 25, 1), 100000);
  const offset = Math.max(Number(filters.offset) || 0, 0);

  const dataParams = params.slice();
  dataParams.push(limit); const limIdx = dataParams.length;
  dataParams.push(offset); const offIdx = dataParams.length;

  const dataSql = `
    SELECT id, unidade, nome_completo, cpf, cargo, setor, funcao, email,
           urls, justificativa, status, motivo_reprovacao, resolved_at, created_at
    FROM firewall_requests
    ${where}
    ORDER BY
      CASE WHEN status = 'pending' THEN 0 ELSE 1 END,
      created_at DESC
    LIMIT $${limIdx} OFFSET $${offIdx}
  `;
  const countSql = `SELECT COUNT(*)::int AS total FROM firewall_requests ${where}`;

  const [dataRes, countRes] = await Promise.all([
    pool.query(dataSql, dataParams),
    pool.query(countSql, params),
  ]);
  return { rows: dataRes.rows, total: countRes.rows[0].total };
}

async function getFirewallStats() {
  const [byStatus, byUnidade, bySetor, monthly, urlRows, kpis] = await Promise.all([
    pool.query(`SELECT status, COUNT(*)::int AS total FROM firewall_requests GROUP BY status`),
    pool.query(`SELECT unidade, COUNT(*)::int AS total FROM firewall_requests GROUP BY unidade ORDER BY total DESC`),
    pool.query(`SELECT setor, COUNT(*)::int AS total FROM firewall_requests WHERE setor <> '' GROUP BY setor ORDER BY total DESC`),
    pool.query(`
      SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month, COUNT(*)::int AS total
      FROM firewall_requests
      WHERE created_at >= date_trunc('month', NOW()) - interval '11 months'
      GROUP BY 1 ORDER BY 1
    `),
    pool.query(`SELECT unnest(urls) AS url FROM firewall_requests`),
    pool.query(`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'pending')::int  AS pending,
        COUNT(*) FILTER (WHERE status = 'approved')::int AS approved,
        COUNT(*) FILTER (WHERE status = 'rejected')::int AS rejected,
        COUNT(*) FILTER (WHERE created_at >= date_trunc('month', NOW()))::int AS this_month
      FROM firewall_requests
    `),
  ]);

  // Top dominios (extrai hostname das URLs em JS)
  const domainCount = new Map();
  for (const r of urlRows.rows) {
    let host = '';
    try { host = new URL(r.url).hostname.replace(/^www\./, ''); }
    catch { host = String(r.url || '').replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0]; }
    if (!host) continue;
    domainCount.set(host, (domainCount.get(host) || 0) + 1);
  }
  const topDomains = [...domainCount.entries()]
    .sort((a, b) => b[1] - a[1]).slice(0, 10)
    .map(([domain, total]) => ({ domain, total }));

  return {
    kpis: kpis.rows[0],
    byStatus: byStatus.rows,
    byUnidade: byUnidade.rows,
    bySetor: bySetor.rows,
    monthly: monthly.rows,
    topDomains,
  };
}

/* Monta WHERE dinamico para contratos */
function buildContractWhere(filters = {}) {
  const conds = [];
  const params = [];
  const add = (val) => { params.push(val); return `$${params.length}`; };

  if (filters.setor) conds.push(`setor = ${add(filters.setor)}`);
  if (filters.revenda) conds.push(`revenda ILIKE ${add('%' + filters.revenda + '%')}`);
  if (filters.search) {
    const term = `%${filters.search.toLowerCase()}%`;
    const p = add(term);
    conds.push(`(LOWER(razao_social) LIKE ${p} OR cnpj LIKE ${p} OR LOWER(pessoa_contato) LIKE ${p} OR LOWER(dono_servico) LIKE ${p})`);
  }
  if (filters.status) {
    conds.push(`status = ${add(filters.status)}`);
  }
  if (filters.vigencia === 'vencidos') {
    conds.push(`vigencia_fim IS NOT NULL AND vigencia_fim < CURRENT_DATE AND (status IS NULL OR status <> 'cancelado')`);
  } else if (filters.vigencia === 'vence_30') {
    conds.push(`vigencia_fim IS NOT NULL AND vigencia_fim >= CURRENT_DATE AND vigencia_fim <= CURRENT_DATE + 30 AND (status IS NULL OR status <> 'cancelado')`);
  } else if (filters.vigencia === 'vence_90') {
    conds.push(`vigencia_fim IS NOT NULL AND vigencia_fim >= CURRENT_DATE AND vigencia_fim <= CURRENT_DATE + 90 AND (status IS NULL OR status <> 'cancelado')`);
  } else if (filters.vigencia === 'vigente') {
    conds.push(`(vigencia_fim IS NULL OR vigencia_fim >= CURRENT_DATE) AND (status IS NULL OR status <> 'cancelado')`);
  } else if (filters.vigencia === 'sem_fim') {
    conds.push(`vigencia_fim IS NULL AND (status IS NULL OR status <> 'cancelado')`);
  } else if (filters.vigencia === 'cancelados') {
    conds.push(`status = 'cancelado'`);
  }

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  return { where, params };
}

async function listContracts(filters = {}) {
  const { where, params } = buildContractWhere(filters);
  const limit = Math.min(Math.max(Number(filters.limit) || 25, 1), 100000);
  const offset = Math.max(Number(filters.offset) || 0, 0);

  const dataParams = params.slice();
  dataParams.push(limit); const limIdx = dataParams.length;
  dataParams.push(offset); const offIdx = dataParams.length;

  const dataSql = `
    SELECT r.id, r.revenda, r.razao_social, r.cnpj, r.pessoa_contato, r.telefone,
           to_char(r.vigencia_inicio, 'YYYY-MM-DD') AS vigencia_inicio,
           to_char(r.vigencia_fim, 'YYYY-MM-DD')    AS vigencia_fim,
           (r.vigencia_fim - CURRENT_DATE)          AS dias_restantes,
           r.dono_servico, r.setor, COALESCE(r.status, 'ativo') AS status, r.created_at,
           (SELECT COUNT(*)::int FROM contract_files f WHERE f.contract_id = r.id) AS arquivos_count
    FROM contract_requests r
    ${where}
    ORDER BY r.created_at DESC
    LIMIT $${limIdx} OFFSET $${offIdx}
  `;
  const countSql = `SELECT COUNT(*)::int AS total FROM contract_requests r ${where}`;

  const [dataRes, countRes] = await Promise.all([
    pool.query(dataSql, dataParams),
    pool.query(countSql, params),
  ]);
  return { rows: dataRes.rows, total: countRes.rows[0].total };
}

async function getContractById(id) {
  const { rows } = await pool.query(
    `SELECT id, revenda, razao_social, cnpj, pessoa_contato, telefone,
            to_char(vigencia_inicio, 'YYYY-MM-DD') AS vigencia_inicio,
            to_char(vigencia_fim, 'YYYY-MM-DD')    AS vigencia_fim,
            (vigencia_fim - CURRENT_DATE)          AS dias_restantes,
            dono_servico, setor, COALESCE(status, 'ativo') AS status, created_at
     FROM contract_requests WHERE id = $1 LIMIT 1`,
    [id]
  );
  return rows[0] || null;
}

async function updateContractStatus(id, status) {
  const { rows } = await pool.query(
    `UPDATE contract_requests
     SET status = $2
     WHERE id = $1
     RETURNING id, status, razao_social`,
    [id, status]
  );
  return rows[0] || null;
}

async function listContractFiles(contractId) {
  const { rows } = await pool.query(
    `SELECT id, arquivo_nome, created_at FROM contract_files WHERE contract_id = $1 ORDER BY id`,
    [contractId]
  );
  return rows;
}

async function getContractFileById(fileId) {
  const { rows } = await pool.query(
    `SELECT id, contract_id, arquivo_nome, arquivo_dados FROM contract_files WHERE id = $1 LIMIT 1`,
    [fileId]
  );
  return rows[0] || null;
}

async function getContractStats() {
  const [kpis, byRevenda, bySetor, monthly, upcoming] = await Promise.all([
    pool.query(`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'cancelado')::int AS cancelados,
        COUNT(*) FILTER (WHERE (status IS NULL OR status <> 'cancelado') AND vigencia_fim IS NOT NULL AND vigencia_fim < CURRENT_DATE)::int AS vencidos,
        COUNT(*) FILTER (WHERE (status IS NULL OR status <> 'cancelado') AND vigencia_fim IS NOT NULL AND vigencia_fim >= CURRENT_DATE AND vigencia_fim <= CURRENT_DATE + 30)::int AS vence_30,
        COUNT(*) FILTER (WHERE (status IS NULL OR status <> 'cancelado') AND vigencia_fim IS NOT NULL AND vigencia_fim > CURRENT_DATE + 30 AND vigencia_fim <= CURRENT_DATE + 60)::int AS vence_60,
        COUNT(*) FILTER (WHERE (status IS NULL OR status <> 'cancelado') AND vigencia_fim IS NOT NULL AND vigencia_fim > CURRENT_DATE + 60 AND vigencia_fim <= CURRENT_DATE + 90)::int AS vence_90,
        COUNT(*) FILTER (WHERE (status IS NULL OR status <> 'cancelado') AND (vigencia_fim IS NULL OR vigencia_fim > CURRENT_DATE + 90))::int AS vigente_long,
        COUNT(*) FILTER (WHERE (status IS NULL OR status <> 'cancelado') AND vigencia_fim IS NULL)::int AS sem_fim
      FROM contract_requests
    `),
    pool.query(`
      SELECT TRIM(rev) AS revenda, COUNT(*)::int AS total
      FROM contract_requests, unnest(string_to_array(revenda, ',')) AS rev
      WHERE TRIM(rev) <> ''
      GROUP BY 1 ORDER BY total DESC
    `),
    pool.query(`SELECT setor, COUNT(*)::int AS total FROM contract_requests WHERE setor <> '' GROUP BY setor ORDER BY total DESC`),
    pool.query(`
      SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month, COUNT(*)::int AS total
      FROM contract_requests
      WHERE created_at >= date_trunc('month', NOW()) - interval '11 months'
      GROUP BY 1 ORDER BY 1
    `),
    pool.query(`
      SELECT id, revenda, razao_social,
             to_char(vigencia_fim, 'YYYY-MM-DD') AS vigencia_fim,
             (vigencia_fim - CURRENT_DATE)       AS dias_restantes
      FROM contract_requests
      WHERE vigencia_fim IS NOT NULL AND vigencia_fim <= CURRENT_DATE + 90
        AND (status IS NULL OR status <> 'cancelado')
      ORDER BY vigencia_fim ASC
      LIMIT 15
    `),
  ]);

  return {
    kpis: kpis.rows[0],
    byRevenda: byRevenda.rows,
    bySetor: bySetor.rows,
    monthly: monthly.rows,
    upcoming: upcoming.rows,
  };
}

async function insertImersaoTessRequest(data) {
  const sql = `
    INSERT INTO imersao_tess_requests (nome, email, telefone, setor, revenda)
    VALUES ($1, $2, $3, $4, $5)
    RETURNING id, created_at
  `;
  const params = [
    data.nome,
    data.email,
    data.telefone,
    data.setor,
    data.revenda,
  ];
  const { rows } = await pool.query(sql, params);
  return rows[0];
}

async function listImersaoTessRequests(filters = {}) {
  const conds = [];
  const params = [];
  const add = (val) => { params.push(val); return `$${params.length}`; };

  if (filters.setor) conds.push(`setor = ${add(filters.setor)}`);
  if (filters.revenda) conds.push(`revenda ILIKE ${add('%' + filters.revenda + '%')}`);
  if (filters.search) {
    const term = `%${filters.search.toLowerCase()}%`;
    const p = add(term);
    conds.push(`(LOWER(nome) LIKE ${p} OR LOWER(email) LIKE ${p} OR telefone LIKE ${p})`);
  }

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const limit = Math.min(Math.max(Number(filters.limit) || 25, 1), 100000);
  const offset = Math.max(Number(filters.offset) || 0, 0);

  const dataParams = params.slice();
  dataParams.push(limit); const limIdx = dataParams.length;
  dataParams.push(offset); const offIdx = dataParams.length;

  const dataSql = `
    SELECT id, nome, email, telefone, setor, revenda, created_at
    FROM imersao_tess_requests
    ${where}
    ORDER BY created_at DESC
    LIMIT $${limIdx} OFFSET $${offIdx}
  `;
  const countSql = `SELECT COUNT(*)::int AS total FROM imersao_tess_requests ${where}`;

  const [dataRes, countRes] = await Promise.all([
    pool.query(dataSql, dataParams),
    pool.query(countSql, params),
  ]);
  return { rows: dataRes.rows, total: countRes.rows[0].total };
}

async function getImersaoTessStats() {
  const [kpis, byRevenda, bySetor, monthly] = await Promise.all([
    pool.query(`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE created_at >= date_trunc('month', NOW()))::int AS this_month
      FROM imersao_tess_requests
    `),
    pool.query(`SELECT revenda, COUNT(*)::int AS total FROM imersao_tess_requests WHERE revenda <> '' GROUP BY revenda ORDER BY total DESC`),
    pool.query(`SELECT setor, COUNT(*)::int AS total FROM imersao_tess_requests WHERE setor <> '' GROUP BY setor ORDER BY total DESC`),
    pool.query(`
      SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month, COUNT(*)::int AS total
      FROM imersao_tess_requests
      WHERE created_at >= date_trunc('month', NOW()) - interval '11 months'
      GROUP BY 1 ORDER BY 1
    `),
  ]);

  return {
    kpis: kpis.rows[0],
    byRevenda: byRevenda.rows,
    bySetor: bySetor.rows,
    monthly: monthly.rows,
  };
}

/* ──────────────────────────────────────────────────────────────────────────
 * Treinamento Sólides — Gestão de Ponto (Tabela de colaboradores: "colaboradores-revalle")
 * ────────────────────────────────────────────────────────────────────────── */

let cachedColabTable = null;
let cachedColabSchema = null;

function resetColaboradoresCache() {
  cachedColabTable = null;
  cachedColabSchema = null;
}

// Fonte nova: colaboradores_solides, se COLABORADORES_FONTE != 'legado' e ja houve sincronizacao com linhas.
async function solidesDisponivel() {
  if (String(process.env.COLABORADORES_FONTE || 'solides').toLowerCase() === 'legado') return false;
  try {
    const { rows } = await pool.query(`
      SELECT (SELECT ultimo_sucesso FROM solides_sync_status WHERE id = 1) IS NOT NULL AS sincronizou,
             EXISTS (SELECT 1 FROM colaboradores_solides) AS tem_linhas
    `);
    return Boolean(rows[0] && rows[0].sincronizou && rows[0].tem_linhas);
  } catch (err) {
    console.warn('[db] nao foi possivel consultar a base do Solides:', err.message);
    return false;
  }
}

async function getColaboradoresFonte() {
  const t = await getColaboradoresTableName();
  return t === '"colaboradores_solides"' ? 'solides' : 'legado';
}

async function getColaboradoresTableName() {
  if (cachedColabTable) return cachedColabTable;
  if (await solidesDisponivel()) {
    cachedColabTable = '"colaboradores_solides"';
    return cachedColabTable;
  }
  if (String(process.env.COLABORADORES_FONTE || 'solides').toLowerCase() !== 'legado') {
    console.warn('[db] base do Solides ainda sem sincronizacao: usando a tabela legada de colaboradores');
  }
  try {
    const { rows } = await pool.query(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
    `);
    // a tabela sincronizada do Solides nunca e a "legada"
    const matches = rows.map((r) => r.table_name).filter((n) => n !== 'colaboradores_solides' && n !== 'solides_sync_status');
    console.log('[db] tabelas publicas encontradas no banco:', matches);

    const exactMatch = matches.find((m) =>
      ['colaboradores-revalle', 'colaboradores_revalle', 'colaboradoresrevalle', 'colaboradores'].includes(m.toLowerCase())
    );

    if (exactMatch) {
      cachedColabTable = `"${exactMatch}"`;
      return cachedColabTable;
    }

    const partialMatch = matches.find((m) =>
      m.toLowerCase().includes('colaborador') || (m.toLowerCase().includes('revalle') && !m.includes('firewall') && !m.includes('tess'))
    );

    if (partialMatch) {
      cachedColabTable = `"${partialMatch}"`;
      return cachedColabTable;
    }
  } catch (err) {
    console.warn('[db] erro ao consultar information_schema para tabela de colaboradores:', err.message);
  }
  cachedColabTable = '"colaboradores-revalle"';
  return cachedColabTable;
}

async function getColaboradorTableSchema() {
  if (cachedColabSchema) return cachedColabSchema;

  const table = await getColaboradoresTableName();
  const rawTableName = table.replace(/"/g, '');

  try {
    const { rows } = await pool.query(`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = $1
    `, [rawTableName]);

    const colNames = rows.map((r) => r.column_name);
    console.log(`[db] colunas encontradas na tabela ${rawTableName}:`, colNames);

    const findCol = (candidates) => {
      for (const cand of candidates) {
        const found = colNames.find((c) => c.toLowerCase() === cand.toLowerCase());
        if (found) return found;
      }
      return null;
    };

    const cpfCol = findCol(['cpf', 'nr_cpf', 'cpf_cnpj', 'documento', 'doc', 'nu_cpf']);
    const nomeCol = findCol(['nome_completo', 'nome', 'colaborador', 'nome_funcionario', 'funcionario', 'name', 'nom_funcionario']);
    const cargoCol = findCol(['cargo', 'funcao', 'cargo_funcao', 'role', 'posicao', 'cargo_descricao', 'des_funcao']);
    const setorCol = findCol(['setor', 'departamento', 'area', 'department', 'secao', 'lotacao', 'des_setor']);
    const unidadeCol = findCol(['unidade', 'revenda', 'filial', 'empresa', 'unit', 'loja', 'des_unidade']);
    const statusCol = findCol(['status', 'situacao', 'ativo', 'status_colaborador', 'status_funcionario', 'fl_ativo', 'des_situacao', 'sit_afastamento', 'situacao_colaborador', 'condicao', 'active', 'state']);

    cachedColabSchema = {
      table,
      rawTableName,
      cpfCol,
      nomeCol,
      cargoCol,
      setorCol,
      unidadeCol,
      statusCol,
    };
    return cachedColabSchema;
  } catch (err) {
    console.error('[db] erro ao inspecionar colunas:', err.message);
    cachedColabSchema = {
      table,
      rawTableName,
      cpfCol: 'cpf',
      nomeCol: 'nome_completo',
      cargoCol: 'cargo',
      setorCol: 'setor',
      unidadeCol: 'unidade',
      statusCol: 'status',
    };
    return cachedColabSchema;
  }
}

function getRowValue(row, explicitCol, candidates) {
  if (!row || typeof row !== 'object') return '';

  // 1. Se tem coluna explícita do schema e ela tem valor não vazio
  if (explicitCol && row[explicitCol] !== undefined && row[explicitCol] !== null) {
    const val = String(row[explicitCol]).trim();
    if (val) return val;
  }

  const entries = Object.entries(row);

  // 2. Procura match exato (case-insensitive, sem espaços/underline)
  for (const cand of candidates) {
    const c = cand.toLowerCase().replace(/[\s_-]+/g, '');
    for (const [k, v] of entries) {
      if (v === null || v === undefined) continue;
      const cleanKey = k.toLowerCase().replace(/[\s_-]+/g, '');
      if (cleanKey === c) {
        const val = String(v).trim();
        if (val) return val;
      }
    }
  }

  // 3. Procura match parcial / substring
  for (const cand of candidates) {
    const c = cand.toLowerCase().replace(/[\s_-]+/g, '');
    for (const [k, v] of entries) {
      if (v === null || v === undefined) continue;
      const cleanKey = k.toLowerCase().replace(/[\s_-]+/g, '');
      if (cleanKey.includes(c)) {
        const val = String(v).trim();
        if (val) return val;
      }
    }
  }

  return '';
}

function mapColaboradorRow(row, schema) {
  if (!row) return null;

  const cpfVal = getRowValue(row, schema && schema.cpfCol, [
    'cpf', 'nr_cpf', 'cpf_cnpj', 'documento', 'doc', 'nu_cpf', 'num_cpf',
  ]);

  const nomeVal = getRowValue(row, schema && schema.nomeCol, [
    'nome_completo', 'nome', 'colaborador', 'nome_funcionario', 'funcionario', 'name', 'nom_funcionario', 'nome_colaborador', 'pessoa',
  ]);

  const cargoVal = getRowValue(row, schema && schema.cargoCol, [
    'cargo', 'funcao', 'cargo_funcao', 'role', 'posicao', 'cargo_descricao', 'des_funcao', 'des_cargo', 'nome_cargo', 'nom_cargo', 'ocupacao', 'titulo_cargo', 'funcao_colaborador',
  ]);

  const setorVal = getRowValue(row, schema && schema.setorCol, [
    'setor', 'departamento', 'area', 'department', 'secao', 'lotacao', 'des_setor', 'des_departamento', 'des_area', 'nom_setor', 'centro_custo', 'ccusto', 'desc_centro_custo',
  ]);

  const unidadeVal = getRowValue(row, schema && schema.unidadeCol, [
    'unidade', 'revenda', 'filial', 'empresa', 'unit', 'loja', 'des_unidade', 'nom_unidade', 'nom_filial', 'unidade_negocio', 'unidade_operacional', 'cidade', 'polo', 'estabelecimento', 'local', 'local_trabalho', 'des_empresa', 'razao_social', 'fantasia',
  ]);

  const statusVal = getRowValue(row, schema && schema.statusCol, [
    'status', 'situacao', 'ativo', 'status_colaborador', 'status_funcionario', 'fl_ativo', 'des_situacao', 'sit_afastamento', 'situacao_colaborador', 'condicao', 'active', 'state',
  ]);

  const statusStr = String(statusVal ?? '').trim().toLowerCase();

  // Verifica se o colaborador está marcado como inativo/desligado/afastado
  const inativo = (
    statusStr === 'inativo' ||
    statusStr === 'inativa' ||
    statusStr.startsWith('inativ') ||
    statusStr === 'desligado' ||
    statusStr === 'desligada' ||
    statusStr === 'demitido' ||
    statusStr === 'demitida' ||
    statusStr === 'afastado' ||
    statusStr === 'afastada' ||
    statusStr === 'bloqueado' ||
    statusStr === 'bloqueada' ||
    statusStr === 'false' ||
    statusStr === '0' ||
    statusStr === 'não' ||
    statusStr === 'nao' ||
    statusStr === 'n'
  );

  return {
    cpf: String(cpfVal || '').replace(/\D+/g, ''),
    nome_completo: String(nomeVal || '').trim(),
    cargo: String(cargoVal || '').trim(),
    setor: String(setorVal || '').trim(),
    unidade: String(unidadeVal || '').trim(),
    status: String(statusVal || '').trim(),
    inativo,
    ativo: !inativo,
  };
}

async function findColaboradorBaseByCpf(cpf) {
  const digits = String(cpf || '').replace(/\D+/g, '');
  if (!digits || digits.length !== 11) return null;

  const schema = await getColaboradorTableSchema();
  const table = schema.table;
  const cpfCol = schema.cpfCol ? `"${schema.cpfCol}"` : 'cpf';

  let colabRow = null;
  try {
    const { rows } = await pool.query(
      `SELECT * FROM ${table}
       WHERE regexp_replace(${cpfCol}::text, '\\D', '', 'g') = $1
          OR ${cpfCol}::text = $1
       LIMIT 1`,
      [digits]
    );
    colabRow = rows[0] || null;
  } catch (err) {
    try {
      const { rows } = await pool.query(
        `SELECT * FROM ${table} WHERE ${cpfCol}::text LIKE $1 LIMIT 1`,
        [`%${digits}%`]
      );
      colabRow = rows[0] || null;
    } catch {
      colabRow = null;
    }
  }

  if (!colabRow) return null;
  return mapColaboradorRow(colabRow, schema);
}

async function findSolidesColaboradorByCpf(cpf) {
  const digits = String(cpf || '').replace(/\D+/g, '');
  if (!digits || digits.length !== 11) return null;

  const schema = await getColaboradorTableSchema();
  const table = schema.table;
  const cpfCol = schema.cpfCol ? `"${schema.cpfCol}"` : 'cpf';

  let colabRow = null;

  try {
    const { rows } = await pool.query(
      `SELECT * FROM ${table}
       WHERE regexp_replace(${cpfCol}::text, '\\D', '', 'g') = $1
          OR ${cpfCol}::text = $1
       LIMIT 1`,
      [digits]
    );
    colabRow = rows[0] || null;
  } catch (err) {
    console.error(`[db] erro ao consultar colaborador em ${table}:`, err.message);
    try {
      const { rows } = await pool.query(
        `SELECT * FROM ${table} WHERE ${cpfCol}::text LIKE $1 LIMIT 1`,
        [`%${digits}%`]
      );
      colabRow = rows[0] || null;
    } catch (e2) {
      console.error('[db] erro fallback:', e2.message);
    }
  }

  if (!colabRow) return null;

  const mapped = mapColaboradorRow(colabRow, schema);

  // Consulta se tem permissão e se já assinou
  const [sigRes, permRes] = await Promise.all([
    pool.query(`SELECT id, assinado_em, ip FROM solides_treinamento_assinaturas WHERE cpf = $1 LIMIT 1`, [digits]),
    pool.query(`SELECT permitido FROM solides_treinamento_permissoes WHERE cpf = $1 LIMIT 1`, [digits]),
  ]);

  const sig = sigRes.rows[0] || null;
  const perm = permRes.rows[0];
  const permitido = perm ? Boolean(perm.permitido) : false;

  return {
    ...mapped,
    id: sig ? sig.id : null,
    assinado: Boolean(sig),
    assinado_em: sig ? sig.assinado_em : null,
    protocolo: sig ? '#TS-' + String(sig.id).padStart(5, '0') : null,
    permitido,
  };
}

async function toggleSolidesPermissao(cpf, permitido) {
  const digits = String(cpf || '').replace(/\D+/g, '');
  if (!digits) return null;

  const { rows } = await pool.query(
    `INSERT INTO solides_treinamento_permissoes (cpf, permitido, permitido_em)
     VALUES ($1, $2, NOW())
     ON CONFLICT (cpf) DO UPDATE SET
       permitido = EXCLUDED.permitido,
       permitido_em = NOW()
     RETURNING cpf, permitido, permitido_em`,
    [digits, Boolean(permitido)]
  );
  return rows[0] || null;
}

async function bulkSetSolidesPermissoes(cpfs, permitido) {
  if (!Array.isArray(cpfs) || !cpfs.length) return { count: 0 };
  const cleanCpfs = cpfs.map((c) => String(c || '').replace(/\D+/g, '')).filter((c) => c.length === 11);
  if (!cleanCpfs.length) return { count: 0 };

  const { rowCount } = await pool.query(
    `INSERT INTO solides_treinamento_permissoes (cpf, permitido, permitido_em)
     SELECT unnest($1::text[]), $2, NOW()
     ON CONFLICT (cpf) DO UPDATE SET
       permitido = EXCLUDED.permitido,
       permitido_em = NOW()`,
    [cleanCpfs, Boolean(permitido)]
  );
  return { count: rowCount };
}

async function assinarTermoSolides(cpf, ip = '') {
  const digits = String(cpf || '').replace(/\D+/g, '');
  if (!digits) return null;

  const colab = await findSolidesColaboradorByCpf(digits);
  if (!colab) return null;
  if (!colab.permitido) {
    throw new Error('Colaborador não está habilitado para responder ao treinamento.');
  }

  const { rows } = await pool.query(
    `INSERT INTO solides_treinamento_assinaturas
       (cpf, nome_completo, cargo, setor, unidade, assinado_em, ip)
     VALUES ($1, $2, $3, $4, $5, NOW(), $6)
     ON CONFLICT (cpf) DO UPDATE SET
       assinado_em = EXCLUDED.assinado_em,
       ip = EXCLUDED.ip
     RETURNING id, cpf, nome_completo, cargo, setor, unidade, assinado_em`,
    [digits, colab.nome_completo, colab.cargo, colab.setor, colab.unidade, ip]
  );

  return rows[0] ? { ...rows[0], assinado: true } : null;
}

async function getColaboradoresFilterOptions() {
  try {
    const schema = await getColaboradorTableSchema();
    const table = schema.table;
    const { rows } = await pool.query(`SELECT * FROM ${table}`);

    const unidadesSet = new Set();
    const setoresSet = new Set();
    const cargosSet = new Set();

    for (const r of rows) {
      const mapped = mapColaboradorRow(r, schema);
      if (mapped.unidade) unidadesSet.add(mapped.unidade);
      if (mapped.setor) setoresSet.add(mapped.setor);
      if (mapped.cargo) cargosSet.add(mapped.cargo);
    }

    const defaultUnidades = [
      'Revalle Juazeiro', 'Revalle Petrolina', 'Revalle Paulo Afonso',
      'Revalle Serrinha', 'Revalle Alagoinhas', 'Revalle Ribeira do Pombal',
      'Revalle Senhor do Bonfim', 'Revalle Pernambuco',
    ];
    defaultUnidades.forEach((u) => unidadesSet.add(u));

    const defaultSetores = [
      'Comercial', 'Logística', 'Administrativo', 'Financeiro',
      'TI', 'DP', 'RH', 'Diretoria', 'Marketing', 'Controladoria',
      'Contabilidade', 'Armazém', 'Puxada', 'Distribuição', 'Processos', 'Compras', 'TST',
    ];
    defaultSetores.forEach((s) => setoresSet.add(s));

    const unidades = [...unidadesSet].sort((a, b) => a.localeCompare(b));
    const setores = [...setoresSet].sort((a, b) => a.localeCompare(b));
    const cargos = [...cargosSet].sort((a, b) => a.localeCompare(b));

    return { unidades, setores, cargos };
  } catch (err) {
    console.error('[db] erro ao obter opcoes de filtros de colaboradores:', err.message);
    return {
      unidades: [
        'Revalle Juazeiro', 'Revalle Petrolina', 'Revalle Paulo Afonso',
        'Revalle Serrinha', 'Revalle Alagoinhas', 'Revalle Ribeira do Pombal',
        'Revalle Senhor do Bonfim', 'Revalle Pernambuco',
      ],
      setores: [
        'Comercial', 'Logística', 'Administrativo', 'Financeiro',
        'TI', 'DP', 'RH', 'Diretoria', 'Marketing', 'Controladoria',
        'Contabilidade', 'Armazém', 'Puxada', 'Distribuição', 'Processos', 'Compras', 'TST',
      ],
      cargos: [],
    };
  }
}

async function listSolidesColaboradores(filters = {}) {
  const schema = await getColaboradorTableSchema();
  const table = schema.table;

  try {
    const [colabRes, permRes, sigRes] = await Promise.all([
      pool.query(`SELECT * FROM ${table}`),
      pool.query(`SELECT cpf, permitido FROM solides_treinamento_permissoes`),
      pool.query(`SELECT id, cpf, assinado_em, ip FROM solides_treinamento_assinaturas`),
    ]);

    const permMap = new Map();
    for (const p of permRes.rows) permMap.set(p.cpf, Boolean(p.permitido));

    const sigMap = new Map();
    for (const s of sigRes.rows) sigMap.set(s.cpf, s);

    const allColabs = colabRes.rows.map((row) => {
      const mapped = mapColaboradorRow(row, schema);
      const sig = sigMap.get(mapped.cpf) || null;
      const permitido = permMap.has(mapped.cpf) ? permMap.get(mapped.cpf) : false;
      const assinado = Boolean(sig);

      return {
        id: sig ? sig.id : null,
        cpf: mapped.cpf,
        nome_completo: mapped.nome_completo,
        cargo: mapped.cargo,
        setor: mapped.setor,
        unidade: mapped.unidade,
        status: mapped.status,
        inativo: mapped.inativo,
        permitido,
        assinado,
        assinado_em: sig ? sig.assinado_em : null,
        ip: sig ? sig.ip : null,
      };
    });

    const baseAtivos = allColabs.filter((c) => !c.inativo && c.cpf.length === 11);

    const total_base = baseAtivos.length;
    const total_permitidos = baseAtivos.filter((c) => c.permitido).length;
    const assinados = baseAtivos.filter((c) => c.assinado).length;
    const pendentes = baseAtivos.filter((c) => c.permitido && !c.assinado).length;
    const taxa_adesao = total_permitidos > 0 ? Number(((assinados / total_permitidos) * 100).toFixed(1)) : 0;

    const unidades = [...new Set(baseAtivos.map((c) => c.unidade).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const setores = [...new Set(baseAtivos.map((c) => c.setor).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const cargos = [...new Set(baseAtivos.map((c) => c.cargo).filter(Boolean))].sort((a, b) => a.localeCompare(b));

    let filtered = baseAtivos;

    if (filters.status === 'permitido') {
      filtered = filtered.filter((c) => c.permitido);
    } else if (filters.status === 'nao_permitido') {
      filtered = filtered.filter((c) => !c.permitido);
    } else if (filters.status === 'assinado') {
      filtered = filtered.filter((c) => c.assinado);
    } else if (filters.status === 'pendente') {
      filtered = filtered.filter((c) => c.permitido && !c.assinado);
    }

    if (filters.unidade) {
      const uFilter = filters.unidade.toLowerCase();
      filtered = filtered.filter((c) => (c.unidade || '').toLowerCase() === uFilter || (c.unidade || '').toLowerCase().includes(uFilter));
    }

    if (filters.setor) {
      const sFilter = filters.setor.toLowerCase();
      filtered = filtered.filter((c) => (c.setor || '').toLowerCase() === sFilter || (c.setor || '').toLowerCase().includes(sFilter));
    }

    if (filters.cargo) {
      const cFilter = filters.cargo.toLowerCase();
      filtered = filtered.filter((c) => (c.cargo || '').toLowerCase() === cFilter || (c.cargo || '').toLowerCase().includes(cFilter));
    }

    if (filters.search) {
      const term = filters.search.toLowerCase();
      filtered = filtered.filter((c) =>
        c.nome_completo.toLowerCase().includes(term) ||
        c.cpf.includes(term) ||
        c.cargo.toLowerCase().includes(term) ||
        c.setor.toLowerCase().includes(term) ||
        c.unidade.toLowerCase().includes(term)
      );
    }

    filtered.sort((a, b) => {
      const aPend = a.permitido && !a.assinado;
      const bPend = b.permitido && !b.assinado;
      if (aPend !== bPend) return aPend ? -1 : 1;
      const aAss = a.permitido && a.assinado;
      const bAss = b.permitido && b.assinado;
      if (aAss !== bAss) return aAss ? -1 : 1;
      return a.nome_completo.localeCompare(b.nome_completo);
    });

    const total = filtered.length;
    const limit = Math.min(Math.max(Number(filters.limit) || 25, 1), 100000);
    const offset = Math.max(Number(filters.offset) || 0, 0);
    const pagedRows = filtered.slice(offset, offset + limit);

    return {
      rows: pagedRows,
      total,
      stats: {
        total_base,
        total_permitidos,
        assinados,
        pendentes,
        taxa_adesao,
        unidades,
        setores,
        cargos,
      },
    };
  } catch (err) {
    console.error(`[db] erro ao listar colaboradores de Sólides em ${table}:`, err);
    return {
      rows: [],
      total: 0,
      stats: { total_base: 0, total_permitidos: 0, assinados: 0, pendentes: 0, taxa_adesao: 0, unidades: [], setores: [], cargos: [] },
    };
  }
}

async function getSolidesStats() {
  try {
    const res = await listSolidesColaboradores({ limit: 1, offset: 0 });
    return res.stats;
  } catch (err) {
    console.error('[db] erro getSolidesStats:', err);
    return { total_base: 0, total_permitidos: 0, assinados: 0, pendentes: 0, taxa_adesao: 0, unidades: [], setores: [], cargos: [] };
  }
}

/* ──────────────────────────────────────────────────────────────────────────
 * Treinamento de IA, LGPD e Intranet
 * ────────────────────────────────────────────────────────────────────────── */

async function findIaColaboradorByCpf(cpf) {
  const digits = String(cpf || '').replace(/\D+/g, '');
  if (!digits || digits.length !== 11) return null;

  const schema = await getColaboradorTableSchema();
  const table = schema.table;
  const cpfCol = schema.cpfCol ? `"${schema.cpfCol}"` : 'cpf';

  let colabRow = null;

  try {
    const { rows } = await pool.query(
      `SELECT * FROM ${table}
       WHERE regexp_replace(${cpfCol}::text, '\\D', '', 'g') = $1
          OR ${cpfCol}::text = $1
       LIMIT 1`,
      [digits]
    );
    colabRow = rows[0] || null;
  } catch (err) {
    console.error(`[db] erro ao consultar colaborador em ${table}:`, err.message);
    try {
      const { rows } = await pool.query(
        `SELECT * FROM ${table} WHERE ${cpfCol}::text LIKE $1 LIMIT 1`,
        [`%${digits}%`]
      );
      colabRow = rows[0] || null;
    } catch (e2) {
      console.error('[db] erro fallback:', e2.message);
    }
  }

  if (!colabRow) return null;

  const mapped = mapColaboradorRow(colabRow, schema);

  // Consulta se tem permissão e se já assinou
  const [sigRes, permRes] = await Promise.all([
    pool.query(`SELECT id, assinado_em, ip FROM treinamento_ia_assinaturas WHERE cpf = $1 LIMIT 1`, [digits]),
    pool.query(`SELECT permitido FROM treinamento_ia_permissoes WHERE cpf = $1 LIMIT 1`, [digits]),
  ]);

  const sig = sigRes.rows[0] || null;
  const perm = permRes.rows[0];
  const permitido = perm ? Boolean(perm.permitido) : false;

  return {
    ...mapped,
    id: sig ? sig.id : null,
    assinado: Boolean(sig),
    assinado_em: sig ? sig.assinado_em : null,
    protocolo: sig ? '#TIA-' + String(sig.id).padStart(5, '0') : null,
    permitido,
  };
}

async function toggleIaPermissao(cpf, permitido) {
  const digits = String(cpf || '').replace(/\D+/g, '');
  if (!digits) return null;

  const { rows } = await pool.query(
    `INSERT INTO treinamento_ia_permissoes (cpf, permitido, permitido_em)
     VALUES ($1, $2, NOW())
     ON CONFLICT (cpf) DO UPDATE SET
       permitido = EXCLUDED.permitido,
       permitido_em = NOW()
     RETURNING cpf, permitido, permitido_em`,
    [digits, Boolean(permitido)]
  );
  return rows[0] || null;
}

async function bulkSetIaPermissoes(cpfs, permitido) {
  if (!Array.isArray(cpfs) || !cpfs.length) return { count: 0 };
  const cleanCpfs = cpfs.map((c) => String(c || '').replace(/\D+/g, '')).filter((c) => c.length === 11);
  if (!cleanCpfs.length) return { count: 0 };

  const { rowCount } = await pool.query(
    `INSERT INTO treinamento_ia_permissoes (cpf, permitido, permitido_em)
     SELECT unnest($1::text[]), $2, NOW()
     ON CONFLICT (cpf) DO UPDATE SET
       permitido = EXCLUDED.permitido,
       permitido_em = NOW()`,
    [cleanCpfs, Boolean(permitido)]
  );
  return { count: rowCount };
}

async function assinarTermoIa(cpf, ip = '') {
  const digits = String(cpf || '').replace(/\D+/g, '');
  if (!digits) return null;

  const colab = await findIaColaboradorByCpf(digits);
  if (!colab) return null;
  if (!colab.permitido) {
    throw new Error('Colaborador não está habilitado para responder ao treinamento de IA e Intranet.');
  }

  const { rows } = await pool.query(
    `INSERT INTO treinamento_ia_assinaturas
       (cpf, nome_completo, cargo, setor, unidade, assinado_em, ip)
     VALUES ($1, $2, $3, $4, $5, NOW(), $6)
     ON CONFLICT (cpf) DO UPDATE SET
       assinado_em = EXCLUDED.assinado_em,
       ip = EXCLUDED.ip
     RETURNING id, cpf, nome_completo, cargo, setor, unidade, assinado_em`,
    [digits, colab.nome_completo, colab.cargo, colab.setor, colab.unidade, ip]
  );

  return rows[0] ? { ...rows[0], assinado: true } : null;
}

async function listIaColaboradores(filters = {}) {
  const schema = await getColaboradorTableSchema();
  const table = schema.table;

  try {
    const [colabRes, permRes, sigRes] = await Promise.all([
      pool.query(`SELECT * FROM ${table}`),
      pool.query(`SELECT cpf, permitido FROM treinamento_ia_permissoes`),
      pool.query(`SELECT id, cpf, assinado_em, ip FROM treinamento_ia_assinaturas`),
    ]);

    const permMap = new Map();
    for (const p of permRes.rows) permMap.set(p.cpf, Boolean(p.permitido));

    const sigMap = new Map();
    for (const s of sigRes.rows) sigMap.set(s.cpf, s);

    const allColabs = colabRes.rows.map((row) => {
      const mapped = mapColaboradorRow(row, schema);
      const sig = sigMap.get(mapped.cpf) || null;
      const permitido = permMap.has(mapped.cpf) ? permMap.get(mapped.cpf) : false;
      const assinado = Boolean(sig);

      return {
        id: sig ? sig.id : null,
        cpf: mapped.cpf,
        nome_completo: mapped.nome_completo,
        cargo: mapped.cargo,
        setor: mapped.setor,
        unidade: mapped.unidade,
        status: mapped.status,
        inativo: mapped.inativo,
        permitido,
        assinado,
        assinado_em: sig ? sig.assinado_em : null,
        ip: sig ? sig.ip : null,
      };
    });

    const baseAtivos = allColabs.filter((c) => !c.inativo && c.cpf.length === 11);

    const total_base = baseAtivos.length;
    const total_permitidos = baseAtivos.filter((c) => c.permitido).length;
    const assinados = baseAtivos.filter((c) => c.assinado).length;
    const pendentes = baseAtivos.filter((c) => c.permitido && !c.assinado).length;
    const taxa_adesao = total_permitidos > 0 ? Number(((assinados / total_permitidos) * 100).toFixed(1)) : 0;

    const unidades = [...new Set(baseAtivos.map((c) => c.unidade).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const setores = [...new Set(baseAtivos.map((c) => c.setor).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const cargos = [...new Set(baseAtivos.map((c) => c.cargo).filter(Boolean))].sort((a, b) => a.localeCompare(b));

    let filtered = baseAtivos;

    if (filters.status === 'permitido') {
      filtered = filtered.filter((c) => c.permitido);
    } else if (filters.status === 'nao_permitido') {
      filtered = filtered.filter((c) => !c.permitido);
    } else if (filters.status === 'assinado') {
      filtered = filtered.filter((c) => c.assinado);
    } else if (filters.status === 'pendente') {
      filtered = filtered.filter((c) => c.permitido && !c.assinado);
    }

    if (filters.unidade) {
      const uFilter = filters.unidade.toLowerCase();
      filtered = filtered.filter((c) => (c.unidade || '').toLowerCase() === uFilter || (c.unidade || '').toLowerCase().includes(uFilter));
    }

    if (filters.setor) {
      const sFilter = filters.setor.toLowerCase();
      filtered = filtered.filter((c) => (c.setor || '').toLowerCase() === sFilter || (c.setor || '').toLowerCase().includes(sFilter));
    }

    if (filters.cargo) {
      const cFilter = filters.cargo.toLowerCase();
      filtered = filtered.filter((c) => (c.cargo || '').toLowerCase() === cFilter || (c.cargo || '').toLowerCase().includes(cFilter));
    }

    if (filters.search) {
      const term = filters.search.toLowerCase();
      filtered = filtered.filter((c) =>
        c.nome_completo.toLowerCase().includes(term) ||
        c.cpf.includes(term) ||
        c.cargo.toLowerCase().includes(term) ||
        c.setor.toLowerCase().includes(term) ||
        c.unidade.toLowerCase().includes(term)
      );
    }

    filtered.sort((a, b) => {
      const aPend = a.permitido && !a.assinado;
      const bPend = b.permitido && !b.assinado;
      if (aPend !== bPend) return aPend ? -1 : 1;
      const aAss = a.permitido && a.assinado;
      const bAss = b.permitido && b.assinado;
      if (aAss !== bAss) return aAss ? -1 : 1;
      return a.nome_completo.localeCompare(b.nome_completo);
    });

    const total = filtered.length;
    const limit = Math.min(Math.max(Number(filters.limit) || 25, 1), 100000);
    const offset = Math.max(Number(filters.offset) || 0, 0);
    const pagedRows = filtered.slice(offset, offset + limit);

    return {
      rows: pagedRows,
      total,
      stats: {
        total_base,
        total_permitidos,
        assinados,
        pendentes,
        taxa_adesao,
        unidades,
        setores,
        cargos,
      },
    };
  } catch (err) {
    console.error(`[db] erro ao listar colaboradores de IA em ${table}:`, err);
    return {
      rows: [],
      total: 0,
      stats: { total_base: 0, total_permitidos: 0, assinados: 0, pendentes: 0, taxa_adesao: 0, unidades: [], setores: [], cargos: [] },
    };
  }
}

async function getIaStats() {
  try {
    const res = await listIaColaboradores({ limit: 1, offset: 0 });
    return res.stats;
  } catch (err) {
    console.error('[db] erro getIaStats:', err);
    return { total_base: 0, total_permitidos: 0, assinados: 0, pendentes: 0, taxa_adesao: 0, unidades: [], setores: [], cargos: [] };
  }
}

/* ──────────────────────────────────────────────────────────────────────────
 * Termos de ciencia com lista de habilitados por CPF
 * Mesmo fluxo do Treinamento IA, parametrizado por tabela e prefixo de
 * protocolo. Usado pelo Treinamento Passivo Trabalhista.
 * ────────────────────────────────────────────────────────────────────────── */

const EMPTY_TERMO_STATS = { total_base: 0, total_permitidos: 0, assinados: 0, pendentes: 0, taxa_adesao: 0, unidades: [], setores: [], cargos: [] };

// Sem permissoesTable o termo fica aberto: todo colaborador ativo da base
// conta como habilitado e nao ha lista para liberar no painel.
function createTermoComHabilitados({ assinaturasTable, permissoesTable = null, protocoloPrefix }) {
  const protocolo = (id) => `#${protocoloPrefix}-${String(id).padStart(5, '0')}`;
  const cleanCpf = (cpf) => String(cpf || '').replace(/\D+/g, '');
  const aberto = !permissoesTable;

  async function findByCpf(cpf) {
    const digits = cleanCpf(cpf);
    if (digits.length !== 11) return null;

    const colab = await findColaboradorBaseByCpf(digits);
    if (!colab) return null;

    const [sigRes, permRes] = await Promise.all([
      pool.query(`SELECT id, assinado_em FROM ${assinaturasTable} WHERE cpf = $1 LIMIT 1`, [digits]),
      aberto
        ? Promise.resolve({ rows: [{ permitido: true }] })
        : pool.query(`SELECT permitido FROM ${permissoesTable} WHERE cpf = $1 LIMIT 1`, [digits]),
    ]);
    const sig = sigRes.rows[0] || null;
    const perm = permRes.rows[0];

    return {
      ...colab,
      cpf: digits,
      id: sig ? sig.id : null,
      assinado: Boolean(sig),
      assinado_em: sig ? sig.assinado_em : null,
      protocolo: sig ? protocolo(sig.id) : null,
      permitido: perm ? Boolean(perm.permitido) : false,
    };
  }

  async function togglePermissao(cpf, permitido) {
    if (aberto) throw new Error('Termo aberto a todos os ativos: nao ha permissoes.');
    const digits = cleanCpf(cpf);
    if (!digits) return null;
    const { rows } = await pool.query(
      `INSERT INTO ${permissoesTable} (cpf, permitido, permitido_em)
       VALUES ($1, $2, NOW())
       ON CONFLICT (cpf) DO UPDATE SET permitido = EXCLUDED.permitido, permitido_em = NOW()
       RETURNING cpf, permitido, permitido_em`,
      [digits, Boolean(permitido)]
    );
    return rows[0] || null;
  }

  // Retorna tambem os CPFs que nao existem na base de colaboradores, para o
  // painel avisar quando uma lista colada tem alguem fora do cadastro.
  async function bulkSetPermissoes(cpfs, permitido) {
    if (aberto) throw new Error('Termo aberto a todos os ativos: nao ha permissoes.');
    if (!Array.isArray(cpfs) || !cpfs.length) return { count: 0, nao_encontrados: [] };
    const cleanCpfs = [...new Set(cpfs.map(cleanCpf).filter((c) => c.length === 11))];
    if (!cleanCpfs.length) return { count: 0, nao_encontrados: [] };

    const { rowCount } = await pool.query(
      `INSERT INTO ${permissoesTable} (cpf, permitido, permitido_em)
       SELECT unnest($1::text[]), $2, NOW()
       ON CONFLICT (cpf) DO UPDATE SET permitido = EXCLUDED.permitido, permitido_em = NOW()`,
      [cleanCpfs, Boolean(permitido)]
    );

    let nao_encontrados = [];
    try {
      const schema = await getColaboradorTableSchema();
      const { rows } = await pool.query(`SELECT * FROM ${schema.table}`);
      const base = new Set(rows.map((r) => mapColaboradorRow(r, schema).cpf));
      nao_encontrados = cleanCpfs.filter((c) => !base.has(c));
    } catch (err) {
      console.error('[db] erro ao conferir CPFs na base de colaboradores:', err.message);
    }

    return { count: rowCount, nao_encontrados };
  }

  async function assinar(cpf, ip = '') {
    const colab = await findByCpf(cpf);
    if (!colab) return null;
    if (!colab.permitido) throw new Error('Colaborador nao esta habilitado para assinar este termo.');

    const { rows } = await pool.query(
      `INSERT INTO ${assinaturasTable} (cpf, nome_completo, cargo, setor, unidade, assinado_em, ip)
       VALUES ($1, $2, $3, $4, $5, NOW(), $6)
       ON CONFLICT (cpf) DO NOTHING
       RETURNING id, cpf, nome_completo, cargo, setor, unidade, assinado_em`,
      [colab.cpf, colab.nome_completo, colab.cargo || '', colab.setor || '', colab.unidade || '', ip]
    );
    if (!rows[0]) return null; // assinatura concorrente ja registrada
    return { ...rows[0], assinado: true, protocolo: protocolo(rows[0].id) };
  }

  async function list(filters = {}) {
    const schema = await getColaboradorTableSchema();
    try {
      const [colabRes, permRes, sigRes] = await Promise.all([
        pool.query(`SELECT * FROM ${schema.table}`),
        aberto ? Promise.resolve({ rows: [] }) : pool.query(`SELECT cpf, permitido FROM ${permissoesTable}`),
        pool.query(`SELECT id, cpf, nome_completo, cargo, setor, unidade, assinado_em, ip FROM ${assinaturasTable}`),
      ]);

      const permMap = new Map(permRes.rows.map((p) => [p.cpf, Boolean(p.permitido)]));
      const sigMap = new Map(sigRes.rows.map((s) => [s.cpf, s]));

      const all = colabRes.rows.map((row) => {
        const m = mapColaboradorRow(row, schema);
        const sig = sigMap.get(m.cpf) || null;
        return {
          id: sig ? sig.id : null,
          cpf: m.cpf,
          nome_completo: m.nome_completo || '',
          cargo: m.cargo || '',
          setor: m.setor || '',
          unidade: m.unidade || '',
          inativo: m.inativo,
          permitido: aberto ? !m.inativo : (permMap.get(m.cpf) || false),
          assinado: Boolean(sig),
          assinado_em: sig ? sig.assinado_em : null,
          ip: sig ? sig.ip : null,
        };
      });

      // Quem assinou continua aparecendo mesmo que tenha sido desligado depois.
      const base = all.filter((c) => c.cpf.length === 11 && (!c.inativo || c.assinado));

      const total_permitidos = base.filter((c) => c.permitido).length;
      const assinados = base.filter((c) => c.assinado).length;
      const pendentes = base.filter((c) => c.permitido && !c.assinado).length;
      const uniq = (key) => [...new Set(base.map((c) => c[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b));
      const stats = {
        total_base: base.length,
        total_permitidos,
        assinados,
        pendentes,
        taxa_adesao: total_permitidos > 0 ? Number(((assinados / total_permitidos) * 100).toFixed(1)) : 0,
        unidades: uniq('unidade'),
        setores: uniq('setor'),
        cargos: uniq('cargo'),
      };

      let filtered = base;
      if (filters.status === 'permitido') filtered = filtered.filter((c) => c.permitido);
      else if (filters.status === 'nao_permitido') filtered = filtered.filter((c) => !c.permitido);
      else if (filters.status === 'assinado') filtered = filtered.filter((c) => c.assinado);
      else if (filters.status === 'pendente') filtered = filtered.filter((c) => c.permitido && !c.assinado);

      for (const key of ['unidade', 'setor', 'cargo']) {
        if (!filters[key]) continue;
        const f = String(filters[key]).toLowerCase();
        filtered = filtered.filter((c) => c[key].toLowerCase().includes(f));
      }
      if (filters.search) {
        const term = String(filters.search).toLowerCase();
        filtered = filtered.filter((c) =>
          c.nome_completo.toLowerCase().includes(term) || c.cpf.includes(term) ||
          c.cargo.toLowerCase().includes(term) || c.setor.toLowerCase().includes(term) ||
          c.unidade.toLowerCase().includes(term)
        );
      }

      // Pendentes primeiro, depois assinados, depois nao habilitados.
      const rank = (c) => (c.permitido && !c.assinado ? 0 : c.assinado ? 1 : 2);
      filtered.sort((a, b) => rank(a) - rank(b) || a.nome_completo.localeCompare(b.nome_completo));

      const limit = Math.min(Math.max(Number(filters.limit) || 25, 1), 100000);
      const offset = Math.max(Number(filters.offset) || 0, 0);
      return { rows: filtered.slice(offset, offset + limit), total: filtered.length, stats };
    } catch (err) {
      console.error(`[db] erro ao listar colaboradores de ${assinaturasTable}:`, err);
      return { rows: [], total: 0, stats: { ...EMPTY_TERMO_STATS } };
    }
  }

  async function getStats() {
    const res = await list({ limit: 1, offset: 0 });
    return res.stats;
  }

  return { protocolo, aberto, findByCpf, togglePermissao, bulkSetPermissoes, assinar, list, getStats };
}

const passivoTrabalhista = createTermoComHabilitados({
  assinaturasTable: 'passivo_trabalhista_assinaturas',
  permissoesTable: 'passivo_trabalhista_permissoes',
  protocoloPrefix: 'PTR',
});

const planejamentoFerias = createTermoComHabilitados({
  assinaturasTable: 'planejamento_ferias_assinaturas',
  permissoesTable: 'planejamento_ferias_permissoes',
  protocoloPrefix: 'PFE',
});

const assembleiaFimAno = createTermoComHabilitados({
  assinaturasTable: 'assembleia_fim_ano_assinaturas',
  protocoloPrefix: 'AFA',
});

/* ──────────────────────────────────────────────────────────────────────────
 * Pesquisa de NPS do TI (identificada, 1 resposta por CPF)
 * ────────────────────────────────────────────────────────────────────────── */

async function findNpsTiRespostaByCpf(cpf) {
  const digits = String(cpf || '').replace(/\D+/g, '');
  if (digits.length !== 11) return null;
  const { rows } = await pool.query(
    `SELECT id, created_at FROM pesquisa_nps_ti_respostas WHERE cpf = $1 LIMIT 1`,
    [digits]
  );
  return rows[0] || null;
}

// Retorna null se o CPF ja respondeu (envio concorrente).
async function insertNpsTiResposta(d) {
  const { rows } = await pool.query(
    `INSERT INTO pesquisa_nps_ti_respostas
       (cpf, nome_completo, cargo, setor, unidade, nps, tem_computador, tem_celular, respostas, versao)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (cpf) DO NOTHING
     RETURNING id, created_at`,
    [d.cpf, d.nome_completo || '', d.cargo || '', d.setor || '', d.unidade || '',
      d.nps, Boolean(d.tem_computador), Boolean(d.tem_celular), JSON.stringify(d.respostas), d.versao || 1]
  );
  return rows[0] || null;
}

async function listNpsTiRespostas(filters = {}) {
  const where = [];
  const params = [];
  for (const key of ['unidade', 'cargo', 'setor']) {
    if (filters[key]) {
      params.push(String(filters[key]));
      where.push(`${key} = $${params.length}`);
    }
  }
  if (filters.search) {
    params.push(`%${String(filters.search).trim()}%`);
    where.push(`(nome_completo ILIKE $${params.length} OR cpf LIKE $${params.length})`);
  }
  const { rows } = await pool.query(
    `SELECT id, cpf, nome_completo, cargo, setor, unidade, nps, tem_computador, tem_celular, respostas, versao, created_at
       FROM pesquisa_nps_ti_respostas
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY created_at DESC`,
    params
  );
  return rows;
}

async function getNpsTiFilterOptions() {
  const { rows } = await pool.query(
    `SELECT
       ARRAY(SELECT DISTINCT unidade FROM pesquisa_nps_ti_respostas WHERE unidade <> '' ORDER BY 1) AS unidades,
       ARRAY(SELECT DISTINCT cargo   FROM pesquisa_nps_ti_respostas WHERE cargo   <> '' ORDER BY 1) AS cargos,
       ARRAY(SELECT DISTINCT setor   FROM pesquisa_nps_ti_respostas WHERE setor   <> '' ORDER BY 1) AS setores`
  );
  return rows[0] || { unidades: [], cargos: [], setores: [] };
}

async function countNpsTiRespostas() {
  const { rows } = await pool.query(`SELECT COUNT(*)::int AS total FROM pesquisa_nps_ti_respostas`);
  return rows[0].total;
}

/* ──────────────────────────────────────────────────────────────────────────
 * Pesquisa de Cultura Revalle (Respostas 100% Anônimas)
 * ────────────────────────────────────────────────────────────────────────── */

function hashPesquisaCpf(cpf) {
  const digits = String(cpf || '').replace(/\D+/g, '');
  return crypto.createHash('sha256').update(digits + '_revalle_cultura_salt_2026').digest('hex');
}

async function checkPesquisaCulturaCpf(cpf) {
  const digits = String(cpf || '').replace(/\D+/g, '');
  if (!digits || digits.length !== 11) {
    return { ok: false, error: 'CPF inválido. Digite os 11 números do seu CPF.' };
  }

  const colab = await findColaboradorBaseByCpf(digits);
  if (!colab) {
    return {
      ok: false,
      not_found: true,
      error: 'CPF não localizado no cadastro de colaboradores da Revalle. Verifique o número digitado ou contate o DP.',
    };
  }

  if (colab.inativo) {
    return {
      ok: false,
      inativo: true,
      error: 'Seu cadastro consta como inativo no sistema. A pesquisa de cultura é destinada exclusivamente a colaboradores ativos da Revalle.',
    };
  }

  const cpfHash = hashPesquisaCpf(digits);
  const { rows } = await pool.query(
    `SELECT created_at FROM pesquisa_cultura_participantes WHERE cpf_hash = $1 LIMIT 1`,
    [cpfHash]
  );

  if (rows.length > 0) {
    return {
      ok: false,
      already_participated: true,
      error: 'Você já registrou sua resposta nesta pesquisa de cultura anteriormente. Agradecemos sua participação!',
    };
  }

  const nomeParts = (colab.nome_completo || '').trim().split(/\s+/);
  const primeiroNome = nomeParts[0] || 'Colaborador';

  return {
    ok: true,
    colaborador: {
      primeiro_nome: primeiroNome,
      unidade_sugerida: colab.unidade || '',
      setor_sugerido: colab.setor || '',
    },
  };
}

async function insertPesquisaCulturaResposta(cpf, answers) {
  const digits = String(cpf || '').replace(/\D+/g, '');
  if (!digits || digits.length !== 11) {
    throw new Error('CPF inválido.');
  }

  const check = await checkPesquisaCulturaCpf(digits);
  if (!check.ok) {
    throw new Error(check.error || 'Não foi possível validar o CPF.');
  }

  const cpfHash = hashPesquisaCpf(digits);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // 1. Marca participação do CPF de forma isolada
    await client.query(
      `INSERT INTO pesquisa_cultura_participantes (cpf_hash, created_at) VALUES ($1, NOW())`,
      [cpfHash]
    );

    // 2. Grava a resposta sem vincular ao CPF
    const insertSql = `
      INSERT INTO pesquisa_cultura_respostas (
        unidade, area_departamento, tempo_empresa,
        pesa_favor_contra, futuro_3_5_anos, valores_empresa,
        nao_mudar_nunca, dia_dificil_motivo, algo_sem_dizer,
        lideranca_acompanhamento, lideranca_aprendizado_desafio,
        lideranca_entrega_feedback, lideranca_ultimo_feedback,
        lideranca_exemplo_incoerencia, lideranca_gosta_mudar
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15
      ) RETURNING id, created_at
    `;

    const params = [
      String(answers.unidade || '').trim().slice(0, 100),
      String(answers.area_departamento || '').trim().slice(0, 100),
      String(answers.tempo_empresa || '').trim().slice(0, 100),
      String(answers.pesa_favor_contra || '').trim(),
      String(answers.futuro_3_5_anos || '').trim(),
      String(answers.valores_empresa || '').trim(),
      String(answers.nao_mudar_nunca || '').trim(),
      String(answers.dia_dificil_motivo || '').trim(),
      String(answers.algo_sem_dizer || '').trim(),
      String(answers.lideranca_acompanhamento || '').trim(),
      String(answers.lideranca_aprendizado_desafio || '').trim(),
      String(answers.lideranca_entrega_feedback || '').trim(),
      String(answers.lideranca_ultimo_feedback || '').trim(),
      String(answers.lideranca_exemplo_incoerencia || '').trim(),
      String(answers.lideranca_gosta_mudar || '').trim(),
    ];

    const { rows } = await client.query(insertSql, params);

    await client.query('COMMIT');
    return rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function listPesquisaCulturaRespostas(filters = {}) {
  const conds = [];
  const params = [];
  const add = (val) => { params.push(val); return `$${params.length}`; };

  if (filters.unidade) {
    conds.push(`unidade = ${add(filters.unidade)}`);
  }
  if (filters.area) {
    conds.push(`area_departamento = ${add(filters.area)}`);
  }
  if (filters.tempo) {
    conds.push(`tempo_empresa = ${add(filters.tempo)}`);
  }

  if (filters.search) {
    const term = `%${filters.search.toLowerCase()}%`;
    const p = add(term);
    conds.push(`(
      LOWER(pesa_favor_contra) LIKE ${p} OR
      LOWER(futuro_3_5_anos) LIKE ${p} OR
      LOWER(valores_empresa) LIKE ${p} OR
      LOWER(nao_mudar_nunca) LIKE ${p} OR
      LOWER(dia_dificil_motivo) LIKE ${p} OR
      LOWER(algo_sem_dizer) LIKE ${p} OR
      LOWER(lideranca_acompanhamento) LIKE ${p} OR
      LOWER(lideranca_aprendizado_desafio) LIKE ${p} OR
      LOWER(lideranca_entrega_feedback) LIKE ${p} OR
      LOWER(lideranca_ultimo_feedback) LIKE ${p} OR
      LOWER(lideranca_exemplo_incoerencia) LIKE ${p} OR
      LOWER(lideranca_gosta_mudar) LIKE ${p}
    )`);
  }

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const limit = Math.min(Math.max(Number(filters.limit) || 25, 1), 100000);
  const offset = Math.max(Number(filters.offset) || 0, 0);

  const dataParams = params.slice();
  dataParams.push(limit); const limIdx = dataParams.length;
  dataParams.push(offset); const offIdx = dataParams.length;

  const dataSql = `
    SELECT
      id, unidade, area_departamento, tempo_empresa,
      pesa_favor_contra, futuro_3_5_anos, valores_empresa,
      nao_mudar_nunca, dia_dificil_motivo, algo_sem_dizer,
      lideranca_acompanhamento, lideranca_aprendizado_desafio,
      lideranca_entrega_feedback, lideranca_ultimo_feedback,
      lideranca_exemplo_incoerencia, lideranca_gosta_mudar,
      created_at
    FROM pesquisa_cultura_respostas
    ${where}
    ORDER BY created_at DESC
    LIMIT $${limIdx} OFFSET $${offIdx}
  `;

  const countSql = `SELECT COUNT(*)::int AS total FROM pesquisa_cultura_respostas ${where}`;

  const [dataRes, countRes] = await Promise.all([
    pool.query(dataSql, dataParams),
    pool.query(countSql, params),
  ]);

  return { rows: dataRes.rows, total: countRes.rows[0].total };
}

async function getPesquisaCulturaById(id) {
  const cleanId = Number(id);
  if (!cleanId || cleanId < 1) return null;
  const { rows } = await pool.query(
    `SELECT * FROM pesquisa_cultura_respostas WHERE id = $1 LIMIT 1`,
    [cleanId]
  );
  return rows[0] || null;
}

async function getPesquisaCulturaStats() {
  try {
    const [totalRes, byUnidade, byArea, byTempo] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total FROM pesquisa_cultura_respostas`),
      pool.query(`
        SELECT unidade AS label, COUNT(*)::int AS value
        FROM pesquisa_cultura_respostas
        GROUP BY unidade
        ORDER BY value DESC
      `),
      pool.query(`
        SELECT area_departamento AS label, COUNT(*)::int AS value
        FROM pesquisa_cultura_respostas
        GROUP BY area_departamento
        ORDER BY value DESC
      `),
      pool.query(`
        SELECT tempo_empresa AS label, COUNT(*)::int AS value
        FROM pesquisa_cultura_respostas
        GROUP BY tempo_empresa
        ORDER BY value DESC
      `),
    ]);

    return {
      total: totalRes.rows[0] ? totalRes.rows[0].total : 0,
      byUnidade: byUnidade.rows,
      byArea: byArea.rows,
      byTempo: byTempo.rows,
    };
  } catch (err) {
    console.error('[db] erro ao calcular stats de pesquisa cultura:', err);
    return { total: 0, byUnidade: [], byArea: [], byTempo: [] };
  }
}

async function listPesquisaCulturaAdesao(filters = {}) {
  const schema = await getColaboradorTableSchema();
  const table = schema.table;

  try {
    // 1. Busca todos os hashes de participantes registrados
    const partRes = await pool.query(`SELECT cpf_hash FROM pesquisa_cultura_participantes`);
    const participantesSet = new Set(partRes.rows.map((r) => r.cpf_hash));

    // 2. Busca os colaboradores da base
    const colabRes = await pool.query(`SELECT * FROM ${table}`);
    
    const allColabs = colabRes.rows.map((row) => {
      const mapped = mapColaboradorRow(row, schema);
      const hash = hashPesquisaCpf(mapped.cpf);
      const participou = participantesSet.has(hash);

      return {
        cpf: mapped.cpf,
        nome_completo: mapped.nome_completo,
        cargo: mapped.cargo,
        setor: mapped.setor,
        unidade: mapped.unidade,
        status: mapped.status,
        inativo: mapped.inativo,
        participou,
      };
    });

    // Filtra apenas colaboradores ativos com CPF válido
    const baseAtivos = allColabs.filter((c) => !c.inativo && c.cpf.length === 11);

    // Calcula estatísticas globais
    const total_base = baseAtivos.length;
    const total_respondidos = baseAtivos.filter((c) => c.participou).length;
    const total_pendentes = Math.max(total_base - total_respondidos, 0);
    const taxa_adesao = total_base > 0 ? Number(((total_respondidos / total_base) * 100).toFixed(1)) : 0;

    // Agrupamento por unidade para indicadores
    const unidadeMap = new Map();
    for (const c of baseAtivos) {
      const u = c.unidade || 'Não informada';
      if (!unidadeMap.has(u)) {
        unidadeMap.set(u, { unidade: u, total: 0, respondidos: 0, pendentes: 0 });
      }
      const item = unidadeMap.get(u);
      item.total++;
      if (c.participou) item.respondidos++;
      else item.pendentes++;
    }
    const byUnidadeAdesao = [...unidadeMap.values()].map((u) => ({
      ...u,
      taxa: u.total > 0 ? Number(((u.respondidos / u.total) * 100).toFixed(1)) : 0,
    })).sort((a, b) => b.total - a.total);

    // Listas únicas para filtros dinâmicos na interface
    const unidades = [...new Set(baseAtivos.map((c) => c.unidade).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const setores = [...new Set(baseAtivos.map((c) => c.setor).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const cargos = [...new Set(baseAtivos.map((c) => c.cargo).filter(Boolean))].sort((a, b) => a.localeCompare(b));

    // Aplica filtros do usuário
    let filtered = baseAtivos;

    if (filters.status === 'pendente') {
      filtered = filtered.filter((c) => !c.participou);
    } else if (filters.status === 'respondido') {
      filtered = filtered.filter((c) => c.participou);
    }

    if (filters.unidade) {
      const uFilter = filters.unidade.toLowerCase();
      filtered = filtered.filter((c) => (c.unidade || '').toLowerCase() === uFilter || (c.unidade || '').toLowerCase().includes(uFilter));
    }

    if (filters.setor) {
      const sFilter = filters.setor.toLowerCase();
      filtered = filtered.filter((c) => (c.setor || '').toLowerCase() === sFilter || (c.setor || '').toLowerCase().includes(sFilter));
    }

    if (filters.cargo) {
      const cFilter = filters.cargo.toLowerCase();
      filtered = filtered.filter((c) => (c.cargo || '').toLowerCase() === cFilter || (c.cargo || '').toLowerCase().includes(cFilter));
    }

    if (filters.search) {
      const term = filters.search.toLowerCase();
      filtered = filtered.filter((c) =>
        c.nome_completo.toLowerCase().includes(term) ||
        c.cpf.includes(term) ||
        c.cargo.toLowerCase().includes(term) ||
        c.setor.toLowerCase().includes(term) ||
        c.unidade.toLowerCase().includes(term)
      );
    }

    // Ordenação: Pendentes primeiro, depois por nome
    filtered.sort((a, b) => {
      if (a.participou !== b.participou) {
        return a.participou ? 1 : -1;
      }
      return a.nome_completo.localeCompare(b.nome_completo);
    });

    const total = filtered.length;
    const limit = Math.min(Math.max(Number(filters.limit) || 25, 1), 100000);
    const offset = Math.max(Number(filters.offset) || 0, 0);
    const pagedRows = filtered.slice(offset, offset + limit);

    return {
      rows: pagedRows,
      total,
      stats: {
        total_base,
        total_respondidos,
        total_pendentes,
        taxa_adesao,
        byUnidadeAdesao,
        unidades,
        setores,
        cargos,
      },
    };
  } catch (err) {
    console.error('[db] erro ao listar adesão da pesquisa de cultura:', err);
    return {
      rows: [],
      total: 0,
      stats: {
        total_base: 0,
        total_respondidos: 0,
        total_pendentes: 0,
        taxa_adesao: 0,
        byUnidadeAdesao: [],
        unidades: [],
        setores: [],
        cargos: [],
      },
    };
  }
}

/* ──────────────────────────────────────────────────────────────────────────
 * Gestão de Usuários e Perfis do Painel (/dashboard)
 * ────────────────────────────────────────────────────────────────────────── */

function hashUserPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password || ''), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyUserPassword(password, storedHash) {
  if (!storedHash || !password) return false;
  if (!storedHash.includes(':')) {
    const h = crypto.createHash('sha256').update(String(password)).digest('hex');
    return h === storedHash || String(password) === storedHash;
  }
  const [salt, hash] = storedHash.split(':');
  try {
    const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
    const a = Buffer.from(hash, 'hex');
    const b = Buffer.from(derived, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

async function ensureDefaultAdminUser(defaultPassword) {
  try {
    const { rows } = await pool.query(`SELECT COUNT(*)::int AS count FROM dashboard_usuarios`);
    if (rows[0] && rows[0].count === 0 && defaultPassword) {
      const pwdHash = hashUserPassword(defaultPassword);
      await pool.query(
        `INSERT INTO dashboard_usuarios (nome, email, senha_hash, perfil, ativo)
         VALUES ($1, $2, $3, $4, TRUE)
         ON CONFLICT (email) DO NOTHING`,
        ['Administrador', 'admin@revalle.com.br', pwdHash, 'admin']
      );
      console.log('[db] Usuário administrador padrão (admin@revalle.com.br) inicializado.');
    }
  } catch (err) {
    console.error('[db] erro ao verificar/criar administrador padrao:', err);
  }
}

async function findDashboardUserByEmail(email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return null;
  const { rows } = await pool.query(
    `SELECT id, nome, email, senha_hash, perfil, ativo, created_at, ultimo_login
     FROM dashboard_usuarios
     WHERE LOWER(email) = $1 LIMIT 1`,
    [cleanEmail]
  );
  return rows[0] || null;
}

async function findDashboardUserById(id) {
  const numId = Number(id);
  if (!numId) return null;
  const { rows } = await pool.query(
    `SELECT id, nome, email, perfil, ativo, created_at, ultimo_login
     FROM dashboard_usuarios
     WHERE id = $1 LIMIT 1`,
    [numId]
  );
  return rows[0] || null;
}

async function listDashboardUsers() {
  const { rows } = await pool.query(
    `SELECT id, nome, email, perfil, ativo, created_at, ultimo_login
     FROM dashboard_usuarios
     ORDER BY id ASC`
  );
  return rows;
}

async function createDashboardUser({ nome, email, senha, perfil }) {
  const cleanNome = String(nome || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPerfil = String(perfil || 'mkt_cultura').trim() === 'admin' ? 'admin' : 'mkt_cultura';
  const cleanSenha = String(senha || '').trim();

  if (!cleanNome) throw new Error('Nome é obrigatório.');
  if (!cleanEmail || !cleanEmail.includes('@')) throw new Error('E-mail válido é obrigatório.');
  if (!cleanSenha || cleanSenha.length < 6) throw new Error('A senha deve ter no mínimo 6 caracteres.');

  const existing = await findDashboardUserByEmail(cleanEmail);
  if (existing) {
    throw new Error('Já existe um usuário cadastrado com este e-mail.');
  }

  const senhaHash = hashUserPassword(cleanSenha);
  const { rows } = await pool.query(
    `INSERT INTO dashboard_usuarios (nome, email, senha_hash, perfil, ativo)
     VALUES ($1, $2, $3, $4, TRUE)
     RETURNING id, nome, email, perfil, ativo, created_at`,
    [cleanNome, cleanEmail, senhaHash, cleanPerfil]
  );
  return rows[0];
}

async function updateDashboardUser(id, { nome, email, perfil, ativo, senha }) {
  const numId = Number(id);
  if (!numId) throw new Error('ID de usuário inválido.');

  const user = await findDashboardUserById(numId);
  if (!user) throw new Error('Usuário não encontrado.');

  const cleanNome = nome !== undefined ? String(nome).trim() : user.nome;
  const cleanEmail = email !== undefined ? String(email).trim().toLowerCase() : user.email;
  const cleanPerfil = perfil !== undefined ? (String(perfil).trim() === 'admin' ? 'admin' : 'mkt_cultura') : user.perfil;
  const cleanAtivo = ativo !== undefined ? Boolean(ativo) : user.ativo;

  if (!cleanNome) throw new Error('Nome não pode ficar vazio.');
  if (!cleanEmail || !cleanEmail.includes('@')) throw new Error('E-mail válido é obrigatório.');

  // Verifica se o e-mail mudou e já pertence a outro usuário
  if (cleanEmail !== user.email) {
    const existing = await findDashboardUserByEmail(cleanEmail);
    if (existing && existing.id !== numId) {
      throw new Error('Este e-mail já está sendo utilizado por outro usuário.');
    }
  }

  if (senha && String(senha).trim().length >= 6) {
    const senhaHash = hashUserPassword(String(senha).trim());
    const { rows } = await pool.query(
      `UPDATE dashboard_usuarios
       SET nome = $1, email = $2, perfil = $3, ativo = $4, senha_hash = $5
       WHERE id = $6
       RETURNING id, nome, email, perfil, ativo, created_at, ultimo_login`,
      [cleanNome, cleanEmail, cleanPerfil, cleanAtivo, senhaHash, numId]
    );
    return rows[0];
  } else {
    const { rows } = await pool.query(
      `UPDATE dashboard_usuarios
       SET nome = $1, email = $2, perfil = $3, ativo = $4
       WHERE id = $5
       RETURNING id, nome, email, perfil, ativo, created_at, ultimo_login`,
      [cleanNome, cleanEmail, cleanPerfil, cleanAtivo, numId]
    );
    return rows[0];
  }
}

async function deleteDashboardUser(id, requestingUserId) {
  const numId = Number(id);
  if (!numId) throw new Error('ID de usuário inválido.');

  if (requestingUserId && Number(requestingUserId) === numId) {
    throw new Error('Você não pode excluir seu próprio usuário.');
  }

  const { rows: adminRows } = await pool.query(
    `SELECT COUNT(*)::int AS count FROM dashboard_usuarios WHERE perfil = 'admin' AND ativo = TRUE AND id <> $1`,
    [numId]
  );
  if (adminRows[0] && adminRows[0].count === 0) {
    throw new Error('Não é possível remover o único administrador ativo do sistema.');
  }

  const { rows } = await pool.query(
    `DELETE FROM dashboard_usuarios WHERE id = $1 RETURNING id`,
    [numId]
  );
  return rows[0] || null;
}

async function updateDashboardUserLastLogin(id) {
  const numId = Number(id);
  if (!numId) return;
  await pool.query(`UPDATE dashboard_usuarios SET ultimo_login = NOW() WHERE id = $1`, [numId]).catch(() => {});
}

/* ──────────────────────────────────────────────────────────────────────────
 * Formulário — Ideias e Melhorias
 * ────────────────────────────────────────────────────────────────────────── */

async function insertIdeiaMelhoria(data) {
  const {
    cpf,
    nome_colaborador = '',
    unidade = '',
    cargo = '',
    setor = '',
    area,
    area_outro = null,
    processo,
    problema,
    como_realizado_hoje,
    como_realizado_outro = null,
    ideia_resumo,
    principal_beneficio,
    beneficio_outro = null,
    frequencia,
    impacto,
    abrangencia,
    tem_sistema_dado,
    sistema_dado_qual = null,
    solucao_imaginada = null,
    contato_opcional = null,
    ip = null,
  } = data;

  const cleanCpf = String(cpf || '').replace(/\D+/g, '');
  if (!cleanCpf || cleanCpf.length !== 11) {
    throw new Error('CPF inválido. Digite os 11 números.');
  }

  if (!area || !processo || !problema || !como_realizado_hoje || !ideia_resumo || !principal_beneficio || !frequencia || !impacto || !abrangencia || !tem_sistema_dado) {
    throw new Error('Preencha todos os campos obrigatórios do formulário.');
  }

  const { rows } = await pool.query(
    `INSERT INTO ideias_melhorias (
      cpf, nome_colaborador, unidade, cargo, setor,
      area, area_outro, processo, problema,
      como_realizado_hoje, como_realizado_outro,
      ideia_resumo, principal_beneficio, beneficio_outro,
      frequencia, impacto, abrangencia,
      tem_sistema_dado, sistema_dado_qual,
      solucao_imaginada, contato_opcional, ip
    ) VALUES (
      $1, $2, $3, $4, $5,
      $6, $7, $8, $9,
      $10, $11,
      $12, $13, $14,
      $15, $16, $17,
      $18, $19,
      $20, $21, $22
    ) RETURNING *`,
    [
      cleanCpf,
      String(nome_colaborador || '').trim(),
      String(unidade || '').trim(),
      String(cargo || '').trim(),
      String(setor || '').trim(),
      String(area || '').trim(),
      area_outro ? String(area_outro).trim() : null,
      String(processo || '').trim(),
      String(problema || '').trim(),
      String(como_realizado_hoje || '').trim(),
      como_realizado_outro ? String(como_realizado_outro).trim() : null,
      String(ideia_resumo || '').trim(),
      String(principal_beneficio || '').trim(),
      beneficio_outro ? String(beneficio_outro).trim() : null,
      String(frequencia || '').trim(),
      String(impacto || '').trim(),
      String(abrangencia || '').trim(),
      String(tem_sistema_dado || '').trim(),
      sistema_dado_qual ? String(sistema_dado_qual).trim() : null,
      solucao_imaginada ? String(solucao_imaginada).trim() : null,
      contato_opcional ? String(contato_opcional).trim() : null,
      ip ? String(ip).trim() : null,
    ]
  );

  const row = rows[0];
  return {
    ...row,
    protocolo: '#IDEIA-' + String(row.id).padStart(5, '0'),
  };
}

async function getIdeiaMelhoriaById(id) {
  const numId = Number(id);
  if (!numId) return null;
  const { rows } = await pool.query(
    `SELECT * FROM ideias_melhorias WHERE id = $1 LIMIT 1`,
    [numId]
  );
  if (!rows[0]) return null;
  return {
    ...rows[0],
    protocolo: '#IDEIA-' + String(rows[0].id).padStart(5, '0'),
  };
}

async function updateIdeiaMelhoriaStatus(id, status, parecer) {
  const numId = Number(id);
  if (!numId) throw new Error('ID inválido.');
  const validStatus = ['nova', 'em_analise', 'aprovada', 'implementada', 'arquivada'];
  const cleanStatus = String(status || '').trim().toLowerCase();
  if (!validStatus.includes(cleanStatus)) {
    throw new Error('Status inválido. Escolha: Nova, Em Análise, Aprovada, Implementada ou Arquivada.');
  }

  const { rows } = await pool.query(
    `UPDATE ideias_melhorias
     SET status = $1, parecer_gestao = $2, updated_at = NOW()
     WHERE id = $3
     RETURNING *`,
    [cleanStatus, parecer !== undefined ? String(parecer || '').trim() : null, numId]
  );

  if (!rows[0]) return null;
  return {
    ...rows[0],
    protocolo: '#IDEIA-' + String(rows[0].id).padStart(5, '0'),
  };
}

async function getIdeiasMelhoriasStats() {
  try {
    const { rows } = await pool.query(`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'nova')::int AS nova,
        COUNT(*) FILTER (WHERE status = 'em_analise')::int AS em_analise,
        COUNT(*) FILTER (WHERE status = 'aprovada')::int AS aprovada,
        COUNT(*) FILTER (WHERE status = 'implementada')::int AS implementada,
        COUNT(*) FILTER (WHERE status = 'arquivada')::int AS arquivada
      FROM ideias_melhorias
    `);

    return rows[0] || {
      total: 0,
      nova: 0,
      em_analise: 0,
      aprovada: 0,
      implementada: 0,
      arquivada: 0,
    };
  } catch (err) {
    console.error('[db] erro getIdeiasMelhoriasStats:', err);
    return { total: 0, nova: 0, em_analise: 0, aprovada: 0, implementada: 0, arquivada: 0 };
  }
}

async function listIdeiasMelhorias(filters = {}) {
  try {
    const conditions = [];
    const params = [];
    let paramIdx = 1;

    if (filters.status && filters.status !== 'todos') {
      conditions.push(`status = $${paramIdx++}`);
      params.push(filters.status);
    }

    if (filters.area && filters.area !== 'todos') {
      conditions.push(`area = $${paramIdx++}`);
      params.push(filters.area);
    }

    if (filters.impacto && filters.impacto !== 'todos') {
      conditions.push(`impacto = $${paramIdx++}`);
      params.push(filters.impacto);
    }

    if (filters.frequencia && filters.frequencia !== 'todos') {
      conditions.push(`frequencia = $${paramIdx++}`);
      params.push(filters.frequencia);
    }

    if (filters.search) {
      const term = `%${String(filters.search).trim().toLowerCase()}%`;
      conditions.push(`(
        LOWER(nome_colaborador) LIKE $${paramIdx} OR
        cpf LIKE $${paramIdx} OR
        LOWER(processo) LIKE $${paramIdx} OR
        LOWER(ideia_resumo) LIKE $${paramIdx} OR
        LOWER(problema) LIKE $${paramIdx} OR
        LOWER(COALESCE(solucao_imaginada, '')) LIKE $${paramIdx} OR
        LOWER(COALESCE(contato_opcional, '')) LIKE $${paramIdx}
      )`);
      params.push(term);
      paramIdx++;
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await pool.query(`SELECT COUNT(*)::int AS count FROM ideias_melhorias ${whereClause}`, params);
    const total = countRes.rows[0].count;

    const limit = Math.min(Math.max(Number(filters.limit) || 20, 1), 1000);
    const page = Math.max(Number(filters.page) || 1, 1);
    const offset = (page - 1) * limit;

    const querySql = `
      SELECT *
      FROM ideias_melhorias
      ${whereClause}
      ORDER BY created_at DESC
      LIMIT $${paramIdx++} OFFSET $${paramIdx++}
    `;
    const queryParams = [...params, limit, offset];
    const { rows } = await pool.query(querySql, queryParams);

    const ideias = rows.map((r) => ({
      ...r,
      protocolo: '#IDEIA-' + String(r.id).padStart(5, '0'),
    }));

    const stats = await getIdeiasMelhoriasStats();

    return {
      ideias,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
      stats,
    };
  } catch (err) {
    console.error('[db] erro listIdeiasMelhorias:', err);
    return {
      ideias: [],
      total: 0,
      page: 1,
      limit: 20,
      totalPages: 1,
      stats: { total: 0, nova: 0, em_analise: 0, aprovada: 0, implementada: 0, arquivada: 0 },
    };
  }
}

/* ──────────────────────────────────────────────────────────────────────────
 * Formulário — Atualização Cadastral (e-mail, celular e superior direto)
 * ────────────────────────────────────────────────────────────────────────── */

const EMPTY_CADASTRO_STATS = { total: 0, ultimos_7d: 0, superiores: 0, unidades: [] };

function cadastroProtocolo(id) {
  return '#CAD-' + String(id).padStart(5, '0');
}

async function findAtualizacaoCadastralByCpf(cpf) {
  const digits = String(cpf || '').replace(/\D+/g, '');
  if (digits.length !== 11) return null;
  const { rows } = await pool.query(
    `SELECT * FROM atualizacao_cadastral WHERE cpf = $1 LIMIT 1`,
    [digits]
  );
  if (!rows[0]) return null;
  return { ...rows[0], protocolo: cadastroProtocolo(rows[0].id) };
}

// Reenviar com o mesmo CPF substitui os dados anteriores (vale o mais recente).
async function upsertAtualizacaoCadastral(data) {
  const cleanCpf = String(data.cpf || '').replace(/\D+/g, '');
  if (cleanCpf.length !== 11) throw new Error('CPF inválido. Digite os 11 números.');
  if (!data.email_profissional || !data.superior_direto) {
    throw new Error('Preencha todos os campos obrigatórios do formulário.');
  }

  const { rows } = await pool.query(
    `INSERT INTO atualizacao_cadastral (
      cpf, nome_colaborador, cargo, setor, unidade,
      email_profissional, celular, superior_direto, ip
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    ON CONFLICT (cpf) DO UPDATE SET
      nome_colaborador   = EXCLUDED.nome_colaborador,
      cargo              = EXCLUDED.cargo,
      setor              = EXCLUDED.setor,
      unidade            = EXCLUDED.unidade,
      email_profissional = EXCLUDED.email_profissional,
      celular            = EXCLUDED.celular,
      superior_direto    = EXCLUDED.superior_direto,
      ip                 = EXCLUDED.ip,
      updated_at         = NOW()
    RETURNING *, (xmax = 0) AS inserido`,
    [
      cleanCpf,
      String(data.nome_colaborador || '').trim(),
      String(data.cargo || '').trim(),
      String(data.setor || '').trim(),
      String(data.unidade || '').trim(),
      String(data.email_profissional).trim().toLowerCase(),
      String(data.celular || '').replace(/\D+/g, ''), // opcional: vazio quando nao informado
      String(data.superior_direto).trim(),
      data.ip ? String(data.ip).trim() : null,
    ]
  );

  return { ...rows[0], protocolo: cadastroProtocolo(rows[0].id) };
}

async function getAtualizacaoCadastralStats() {
  try {
    const [totais, unidades] = await Promise.all([
      pool.query(`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE updated_at >= NOW() - INTERVAL '7 days')::int AS ultimos_7d,
          COUNT(DISTINCT LOWER(superior_direto))::int AS superiores
        FROM atualizacao_cadastral
      `),
      pool.query(`
        SELECT DISTINCT unidade FROM atualizacao_cadastral
        WHERE unidade <> '' ORDER BY unidade
      `),
    ]);
    return { ...totais.rows[0], unidades: unidades.rows.map((r) => r.unidade) };
  } catch (err) {
    console.error('[db] erro getAtualizacaoCadastralStats:', err);
    return { ...EMPTY_CADASTRO_STATS };
  }
}

async function listAtualizacaoCadastral(filters = {}) {
  const conditions = [];
  const params = [];

  if (filters.unidade) {
    params.push(filters.unidade);
    conditions.push(`unidade = $${params.length}`);
  }
  if (filters.search) {
    params.push(`%${String(filters.search).trim().toLowerCase()}%`);
    const p = `$${params.length}`;
    conditions.push(`(
      LOWER(nome_colaborador) LIKE ${p} OR
      cpf LIKE ${p} OR
      LOWER(email_profissional) LIKE ${p} OR
      celular LIKE ${p} OR
      LOWER(superior_direto) LIKE ${p} OR
      LOWER(cargo) LIKE ${p} OR
      LOWER(setor) LIKE ${p}
    )`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = Math.min(Math.max(Number(filters.limit) || 25, 1), 50000);
  const offset = Math.max(Number(filters.offset) || 0, 0);

  const [countRes, rowsRes, stats] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS count FROM atualizacao_cadastral ${where}`, params),
    pool.query(
      `SELECT * FROM atualizacao_cadastral ${where}
       ORDER BY updated_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    ),
    getAtualizacaoCadastralStats(),
  ]);

  return {
    rows: rowsRes.rows.map((r) => ({ ...r, protocolo: cadastroProtocolo(r.id) })),
    total: countRes.rows[0].count,
    stats,
  };
}

module.exports = {
  pool, initDb, insertRequest, findRequestByToken, approveRequest, rejectRequest,
  insertContract, findContractByIdAndToken,
  // imersao tess
  insertImersaoTessRequest, listImersaoTessRequests, getImersaoTessStats,
  // treinamento solides
  findSolidesColaboradorByCpf, assinarTermoSolides, listSolidesColaboradores, getSolidesStats,
  toggleSolidesPermissao, bulkSetSolidesPermissoes,
  // treinamento ia e intranet
  findIaColaboradorByCpf, assinarTermoIa, listIaColaboradores, getIaStats,
  toggleIaPermissao, bulkSetIaPermissoes,
  // termos com lista de habilitados (passivo trabalhista, planejamento de ferias)
  passivoTrabalhista, planejamentoFerias, assembleiaFimAno, EMPTY_TERMO_STATS,
  // pesquisa nps do ti
  findNpsTiRespostaByCpf, insertNpsTiResposta, listNpsTiRespostas, getNpsTiFilterOptions, countNpsTiRespostas,
  // utilitários de filtros
  getColaboradoresFilterOptions,
  // pesquisa cultura revalle
  checkPesquisaCulturaCpf, insertPesquisaCulturaResposta, listPesquisaCulturaRespostas,
  getPesquisaCulturaById, getPesquisaCulturaStats, listPesquisaCulturaAdesao,
  // dashboard users & auth
  hashUserPassword, verifyUserPassword, ensureDefaultAdminUser,
  findDashboardUserByEmail, findDashboardUserById, listDashboardUsers,
  createDashboardUser, updateDashboardUser, deleteDashboardUser, updateDashboardUserLastLogin,
  // dashboard
  findRequestById, listFirewallRequests, getFirewallStats,
  listContracts, getContractById, updateContractStatus, listContractFiles, getContractFileById, getContractStats,
  // ideias e melhorias
  insertIdeiaMelhoria, getIdeiaMelhoriaById, updateIdeiaMelhoriaStatus, listIdeiasMelhorias, getIdeiasMelhoriasStats,
  findColaboradorBaseByCpf,
  resetColaboradoresCache, getColaboradoresFonte, getColaboradoresTableName,
  // atualizacao cadastral
  findAtualizacaoCadastralByCpf, upsertAtualizacaoCadastral, listAtualizacaoCadastral,
  getAtualizacaoCadastralStats, EMPTY_CADASTRO_STATS,
};


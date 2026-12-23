const crypto = require('crypto');
const path = require('path');
const express = require('express');
const multer = require('multer');
const archiver = require('archiver');
const {
  initDb, insertRequest, findRequestByToken, approveRequest, rejectRequest,
  insertContract, findContractByIdAndToken,
  insertImersaoTessRequest, listImersaoTessRequests, getImersaoTessStats,
  // treinamento solides
  findSolidesColaboradorByCpf, assinarTermoSolides, listSolidesColaboradores, getSolidesStats,
  toggleSolidesPermissao, bulkSetSolidesPermissoes,
  // treinamento ia e intranet
  findIaColaboradorByCpf, assinarTermoIa, listIaColaboradores, getIaStats,
  toggleIaPermissao, bulkSetIaPermissoes,
  // treinamento passivo trabalhista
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
  // atualizacao cadastral
  findAtualizacaoCadastralByCpf, upsertAtualizacaoCadastral, listAtualizacaoCadastral,
  getAtualizacaoCadastralStats, EMPTY_CADASTRO_STATS,
} = require('./db');
const {
  sendRequestEmail, sendApprovedEmail, sendRejectedEmail, sendContractEmail,
  sendImersaoTessParticipantEmail, sendImersaoTessAdminEmail,
} = require('./mailer');
const {
  createSecurityChallenge,
  verifySecurityChallenge,
  antiBotRateLimiter,
} = require('./security');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const APP_URL = (process.env.APP_URL || `http://localhost:${PORT}`).replace(/\/$/, '');

const UNIDADES_VALIDAS = [
  'Revalle Juazeiro',
  'Revalle Petrolina',
  'Revalle Paulo Afonso',
  'Revalle Serrinha',
  'Revalle Alagoinhas',
  'Revalle Ribeira do Pombal',
  'Revalle Bonfim',
];

const SETORES_VALIDOS = [
  'DIRETORIA',
  'FINANCEIRO',
  'CONTROLADORIA',
  'CONTABILIDADE',
  'DP',
  'RH',
  'TST',
  'CULTURA',
  'COMPRAS',
  'VENDAS',
  'MARKETING',
  'LOGISTICA',
  'DISTRIBUICAO',
  'ARMAZEM',
  'PUXADA',
  'PROCESSOS',
  'TI',
];

const MAX_URLS = 20;

const REVENDAS_CONTRATOS_VALIDAS = [
  ...UNIDADES_VALIDAS,
  'Grupo',
];

const SETORES_CONTRATOS_VALIDOS = [
  'DIRETORIA', 'FINANCEIRO', 'CONTROLADORIA', 'CONTABILIDADE', 'DP', 'RH', 'TST',
  'CULTURA', 'COMPRAS', 'VENDAS', 'MARKETING', 'LOGISTICA', 'DISTRIBUICAO',
  'ARMAZEM', 'PUXADA', 'FROTA', 'PROCESSOS', 'TI',
];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === 'application/pdf') cb(null, true);
    else cb(Object.assign(new Error('Apenas arquivos PDF sao aceitos.'), { code: 'INVALID_TYPE' }));
  },
});

app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '64kb' }));
app.use(express.urlencoded({ extended: false, limit: '16kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/contratos', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'contratos.html'));
});

app.get('/imersao-tess-form', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'imersao-tess.html'));
});

app.get('/treinamento-solides', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'treinamento-solides.html'));
});

app.get(['/treinamento-ia', '/treinamento-ia-intranet', '/termo-ia'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'treinamento-ia.html'));
});

app.get('/pesquisa-cultura', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'pesquisa-cultura.html'));
});

app.get(['/ideias-melhorias', '/ideias', '/melhorias'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'ideias-melhorias.html'));
});

app.get(['/atualizacao-cadastral', '/dados-colaborador'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'atualizacao-cadastral.html'));
});

/* ── Status de bloqueio da Pesquisa de Cultura ── */
const PESQUISA_CULTURA_ENCERRADA = process.env.PESQUISA_CULTURA_ENCERRADA !== 'false';

// Pesquisa de NPS do TI fica aberta ate alguem definir PESQUISA_NPS_TI_ENCERRADA=true.
const PESQUISA_NPS_TI_ENCERRADA = process.env.PESQUISA_NPS_TI_ENCERRADA === 'true';
const NPS_TI = require('./public/pesquisa-nps-ti-perguntas.js');

app.get(['/pesquisa-nps-ti', '/nps-ti', '/pesquisa-ti'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'pesquisa-nps-ti.html'));
});

function onlyDigits(s) {
  return String(s || '').replace(/\D+/g, '');
}

function isValidCpf(cpf) {
  const digits = onlyDigits(cpf);
  if (digits.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(digits)) return false;
  const calcCheck = (base, factor) => {
    let sum = 0;
    for (let i = 0; i < base.length; i++) sum += Number(base[i]) * (factor - i);
    const mod = (sum * 10) % 11;
    return mod === 10 ? 0 : mod;
  };
  if (calcCheck(digits.slice(0, 9), 10) !== Number(digits[9])) return false;
  if (calcCheck(digits.slice(0, 10), 11) !== Number(digits[10])) return false;
  return true;
}

function isValidUrl(s) {
  if (typeof s !== 'string') return false;
  let value = s.trim();
  if (!value) return false;
  if (!/^https?:\/\//i.test(value)) value = 'http://' + value;
  try {
    const u = new URL(value);
    return Boolean(u.hostname) && u.hostname.includes('.');
  } catch { return false; }
}

function normalizeUrl(s) {
  const value = s.trim();
  if (/^https?:\/\//i.test(value)) return value;
  return 'http://' + value;
}

function trimStr(v, max) {
  if (typeof v !== 'string') return '';
  const t = v.trim();
  return t.length > max ? t.slice(0, max) : t;
}

const ALLOWED_CORPORATE_DOMAINS = [
  'revalle.com.br',
  'revallepe.com.br',
  'revallenordeste.com.br',
  'revallepe',
  'revallenordeste',
  'revalle',
  'revalle.com',
  'revallepe.com',
  'revallenordeste.com',
];

function isCorporateEmail(email) {
  if (!email || typeof email !== 'string') return false;
  const clean = email.trim().toLowerCase();
  const atIndex = clean.lastIndexOf('@');
  if (atIndex <= 0 || atIndex === clean.length - 1) return false;
  const domain = clean.slice(atIndex + 1);
  return ALLOWED_CORPORATE_DOMAINS.some((d) => domain === d || domain.endsWith('.' + d));
}

function isValidEmail(s) {
  const str = String(s || '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str) || isCorporateEmail(str);
}

// Celular brasileiro: DDD (2 digitos, sem zero) + 9 + 8 digitos.
function isValidCelular(value) {
  return /^[1-9]{2}9\d{8}$/.test(onlyDigits(value));
}

// Nome e sobrenome: ao menos duas palavras, so letras (com acentos), espaco, hifen, ponto e apostrofo.
function normalizeNomeSobrenome(value) {
  const nome = trimStr(value, 200).replace(/\s+/g, ' ');
  if (!/^[\p{L}][\p{L}'.\- ]*$/u.test(nome)) return '';
  const palavras = nome.split(' ').filter((p) => p.replace(/[^\p{L}]/gu, '').length >= 2);
  return palavras.length >= 2 ? nome : '';
}

function isValidCnpj(cnpj) {
  const d = String(cnpj || '').replace(/\D/g, '');
  if (d.length !== 14) return false;
  if (/^(\d)\1{13}$/.test(d)) return false;
  const calc = (str, weights) => {
    let sum = 0;
    for (let i = 0; i < weights.length; i++) sum += Number(str[i]) * weights[i];
    const r = sum % 11;
    return r < 2 ? 0 : 11 - r;
  };
  if (calc(d, [5,4,3,2,9,8,7,6,5,4,3,2]) !== Number(d[12])) return false;
  if (calc(d, [6,5,4,3,2,9,8,7,6,5,4,3,2]) !== Number(d[13])) return false;
  return true;
}

function validateContractPayload(body, files) {
  const errors = [];

  const revendaRaw = typeof body.revenda === 'string' ? body.revenda : '';
  const revendaList = revendaRaw.split(',').map((r) => r.trim()).filter(Boolean);
  
  if (revendaList.length === 0) {
    errors.push('Revenda e obrigatoria.');
  } else {
    const invalidRevendas = revendaList.filter(r => !REVENDAS_CONTRATOS_VALIDAS.includes(r));
    if (invalidRevendas.length > 0) {
      errors.push('Uma ou mais revendas selecionadas sao invalidas.');
    }
  }
  
  const revenda = trimStr(revendaList.join(', '), 500);

  const razao_social = trimStr(body.razao_social, 200);
  if (!razao_social) errors.push('Razao social e obrigatoria.');

  const cnpjDigits = onlyDigits(body.cnpj);
  if (!cnpjDigits) errors.push('CNPJ e obrigatorio.');
  else if (!isValidCnpj(cnpjDigits)) errors.push('CNPJ invalido.');

  const pessoa_contato = trimStr(body.pessoa_contato, 200);
  if (!pessoa_contato) errors.push('Pessoa de contato e obrigatoria.');

  const telefoneDigits = onlyDigits(body.telefone);
  if (!telefoneDigits) errors.push('Telefone e obrigatorio.');
  else if (telefoneDigits.length !== 11) errors.push('Telefone invalido (informe DDD + 9 digitos).');

  const vigencia_inicio = trimStr(body.vigencia_inicio, 10);
  if (!vigencia_inicio) errors.push('Data inicial da vigencia e obrigatoria.');
  else if (!/^\d{4}-\d{2}-\d{2}$/.test(vigencia_inicio)) errors.push('Data inicial invalida.');

  const vigencia_fim = trimStr(body.vigencia_fim || '', 10);
  if (!vigencia_fim) errors.push('Data final da vigencia e obrigatoria.');
  else if (!/^\d{4}-\d{2}-\d{2}$/.test(vigencia_fim)) errors.push('Data final invalida.');
  else if (vigencia_fim < vigencia_inicio) errors.push('Data final deve ser igual ou posterior a data inicial.');

  const dono_servico = trimStr(body.dono_servico, 200);
  if (!dono_servico) errors.push('Dono do servico e obrigatorio.');
  else if (!dono_servico.includes(' ')) errors.push('Informe nome e sobrenome do dono do servico.');

  const setor = trimStr(body.setor, 50);
  if (!setor) errors.push('Setor e obrigatorio.');
  else if (!SETORES_CONTRATOS_VALIDOS.includes(setor)) errors.push('Setor invalido.');

  if (!files || !Array.isArray(files) || files.length === 0) {
    errors.push('Envie pelo menos um contrato em PDF.');
  }

  return {
    errors,
    data: {
      revenda, razao_social, cnpj: cnpjDigits, pessoa_contato,
      telefone: telefoneDigits, vigencia_inicio, vigencia_fim,
      dono_servico, setor,
      arquivos: (files || []).map((file) => ({
        nome: file.originalname,
        dados: file.buffer,
      })),
    },
  };
}

function validatePayload(body) {
  const errors = [];

  const unidade = trimStr(body.unidade, 50);
  if (!unidade) errors.push('Unidade e obrigatoria.');
  else if (!UNIDADES_VALIDAS.includes(unidade)) errors.push('Unidade invalida.');

  const nome_completo = trimStr(body.nome_completo, 200);
  if (!nome_completo) errors.push('Nome completo e obrigatorio.');
  else if (nome_completo.length < 3) errors.push('Nome completo muito curto.');
  else if (!nome_completo.includes(' ')) errors.push('Informe o nome completo (nome e sobrenome).');

  const cpfDigits = onlyDigits(body.cpf);
  if (!cpfDigits) errors.push('CPF e obrigatorio.');
  else if (!isValidCpf(cpfDigits)) errors.push('CPF invalido.');

  const cargo = trimStr(body.cargo, 150);
  if (!cargo) errors.push('Cargo e obrigatorio.');

  const setor = trimStr(body.setor, 50);
  if (!setor) errors.push('Setor e obrigatorio.');
  else if (!SETORES_VALIDOS.includes(setor)) errors.push('Setor invalido.');

  const funcao = trimStr(body.funcao, 150);
  if (!funcao) errors.push('Funcao e obrigatoria.');

  const email = trimStr(body.email, 200);
  if (!email) errors.push('E-mail e obrigatorio.');
  else if (!isValidEmail(email)) errors.push('E-mail invalido.');

  let urls = Array.isArray(body.urls) ? body.urls : [];
  urls = urls.map((u) => (typeof u === 'string' ? u.trim() : '')).filter(Boolean);
  if (urls.length === 0) errors.push('Informe ao menos uma URL.');
  else if (urls.length > MAX_URLS) errors.push(`Limite de ${MAX_URLS} URLs por solicitacao.`);
  else {
    const invalid = urls.filter((u) => !isValidUrl(u));
    if (invalid.length) errors.push('Existem URLs em formato invalido.');
  }
  const normalizedUrls = urls.map(normalizeUrl);

  const justificativa = trimStr(body.justificativa || '', 2000);

  return {
    errors,
    data: { unidade, nome_completo, cpf: cpfDigits, cargo, setor, funcao, email, urls: normalizedUrls, justificativa },
  };
}

function validateImersaoTessPayload(body) {
  const errors = [];

  const nome = trimStr(body.nome, 200);
  if (!nome) errors.push('Nome completo e obrigatorio.');
  else if (nome.length < 3) errors.push('Nome muito curto.');
  else if (!nome.includes(' ')) errors.push('Informe o nome completo (nome e sobrenome).');

  const email = trimStr(body.email, 200);
  if (!email) errors.push('E-mail e obrigatorio.');
  else if (!isValidEmail(email)) errors.push('E-mail invalido.');
  else if (!isCorporateEmail(email)) errors.push('Use obrigatoriamente um e-mail corporativo (@revalle.com.br, @revallepe ou @revallenordeste).');

  const telefoneDigits = onlyDigits(body.telefone);
  if (!telefoneDigits) errors.push('Telefone e obrigatorio.');
  else if (telefoneDigits.length < 10 || telefoneDigits.length > 11) errors.push('Telefone invalido (informe DDD + 8 ou 9 digitos).');

  const setor = trimStr(body.setor, 100);
  if (!setor) errors.push('Setor e obrigatorio.');

  const revenda = trimStr(body.revenda, 100);
  if (!revenda) errors.push('Revenda e obrigatoria.');
  else if (!UNIDADES_VALIDAS.includes(revenda)) errors.push('Revenda invalida. Selecione uma das 7 unidades Revalle.');

  return {
    errors,
    data: { nome, email, telefone: telefoneDigits, setor, revenda },
  };
}

/* ── Paginas inline helpers ── */

function pageShell(title, body) {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1.0"/>
  <title>${title} - Revalle</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>
    *{box-sizing:border-box}
    [hidden]{display:none!important}
    body{margin:0;font-family:'Inter',sans-serif;background:#f4f6fb;color:#1a1f36;-webkit-font-smoothing:antialiased}
    .topbar{background:linear-gradient(135deg,#0033A0,#002677);padding:18px 24px;display:flex;align-items:center;gap:12px}
    .brand-mark{width:40px;height:40px;background:#fff;border-radius:8px;display:grid;place-items:center;font-weight:700;font-size:20px;font-style:italic;color:#0033A0}
    .brand-name{font-weight:700;font-size:18px;color:#fff}
    .brand-tag{font-size:11px;color:rgba(255,255,255,.8);text-transform:uppercase;letter-spacing:.4px}
    .container{max-width:640px;margin:32px auto;padding:0 20px 60px}
    .card{background:#fff;border-radius:12px;padding:28px;box-shadow:0 8px 24px rgba(16,24,40,.08);border:1px solid #dfe3ec}
    h2{margin:0 0 8px;font-size:20px}
    p{color:#5b6478;margin:6px 0 0}
    .icon{width:60px;height:60px;border-radius:50%;display:grid;place-items:center;margin:0 auto 16px}
    .icon-ok{background:#e6f4ec;color:#1f8a4c}
    .icon-err{background:#fdecef;color:#c0344b}
    .icon-warn{background:#fff8e6;color:#b07c00}
    .card.center{text-align:center}
    textarea{width:100%;padding:11px 13px;border:1.5px solid #dfe3ec;border-radius:8px;font:inherit;resize:vertical;min-height:100px;outline:none;transition:border-color .16s}
    textarea:focus{border-color:#0033A0;box-shadow:0 0 0 3px rgba(0,51,160,.12)}
    label{font-size:13.5px;font-weight:600;display:block;margin-bottom:6px}
    .summary{background:#f8f9fc;border:1px solid #eaecf3;border-radius:8px;padding:14px;margin:16px 0;font-size:14px}
    .summary b{color:#1a1f36}
    .summary ul{margin:8px 0 0;padding-left:20px;color:#5b6478}
    .btn{display:inline-flex;align-items:center;justify-content:center;padding:12px 24px;border-radius:8px;border:none;font:inherit;font-weight:600;font-size:15px;cursor:pointer;transition:all .16s;text-decoration:none}
    .btn-danger{background:#c0344b;color:#fff;width:100%;margin-top:16px}
    .btn-danger:hover{background:#a8293f}
    .footer{text-align:center;padding:20px 0 0;font-size:12px;color:#8c93a8}
  </style>
</head>
<body>
  <div class="topbar">
    <div class="brand-mark">R</div>
    <div><div class="brand-name">revalle</div><div class="brand-tag">Revenda e Distribuicao Ambev</div></div>
  </div>
  <div class="container">${body}</div>
</body>
</html>`;
}

function escHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function protocol(id) {
  return '#' + String(id).padStart(5, '0');
}

/* ── Rotas ── */

app.get('/api/health', (_req, res) => res.json({ ok: true }));
app.get('/api/unidades', (_req, res) => res.json({ unidades: UNIDADES_VALIDAS }));

app.post('/api/submit', async (req, res) => {
  const { errors, data } = validatePayload(req.body || {});
  if (errors.length) return res.status(400).json({ ok: false, errors });

  try {
    const token = crypto.randomBytes(32).toString('hex');
    const saved = await insertRequest({ ...data, token });

    sendRequestEmail({ id: saved.id, created_at: saved.created_at, data, token, appUrl: APP_URL })
      .catch((err) => console.error('[mailer] falha ao enviar e-mail para TI:', err));

    return res.status(201).json({ ok: true, id: saved.id, created_at: saved.created_at });
  } catch (err) {
    console.error('[submit] erro ao salvar solicitacao:', err);
    return res.status(500).json({ ok: false, errors: ['Erro interno ao salvar a solicitacao. Tente novamente em instantes.'] });
  }
});

app.post('/api/imersao-tess/submit', async (req, res) => {
  const { errors, data } = validateImersaoTessPayload(req.body || {});
  if (errors.length) return res.status(400).json({ ok: false, errors });

  try {
    const saved = await insertImersaoTessRequest(data);

    sendImersaoTessParticipantEmail({ id: saved.id, created_at: saved.created_at, data })
      .catch((err) => console.error('[mailer] falha email participante imersao tess:', err));

    sendImersaoTessAdminEmail({ id: saved.id, created_at: saved.created_at, data })
      .catch((err) => console.error('[mailer] falha email admin imersao tess:', err));

    return res.status(201).json({ ok: true, id: saved.id, created_at: saved.created_at });
  } catch (err) {
    console.error('[submit imersao tess] erro ao salvar:', err);
    return res.status(500).json({ ok: false, errors: ['Erro interno ao salvar a inscricao. Tente novamente em instantes.'] });
  }
});

/* ── Desafio Anti-Bot / Anti-Scraping ── */
app.get('/api/security/challenge', (req, res) => {
  try {
    const challenge = createSecurityChallenge(req);
    res.json({ ok: true, ...challenge });
  } catch (err) {
    console.error('[security/challenge] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao gerar desafio de segurança.' });
  }
});

/* ── Treinamento Gestão de Ponto (Sólides) APIs ── */

app.post('/api/treinamento-solides/check-cpf', antiBotRateLimiter({ maxPerMinute: 20, cooldownMinutes: 3 }), async (req, res) => {
  const verification = verifySecurityChallenge(req);
  if (!verification.ok) {
    return res.status(403).json(verification);
  }

  const cpfDigits = onlyDigits(req.body ? req.body.cpf : '');
  if (!cpfDigits) {
    return res.status(400).json({ ok: false, error: 'Informe o número do CPF.' });
  }
  if (!isValidCpf(cpfDigits)) {
    return res.status(400).json({ ok: false, error: 'Número de CPF inválido.' });
  }

  try {
    const colab = await findSolidesColaboradorByCpf(cpfDigits);
    if (!colab) {
      return res.status(404).json({
        ok: false,
        not_found: true,
        error: 'CPF não localizado no cadastro da Revalle. Verifique o número digitado ou contate o Departamento Pessoal.',
      });
    }

    if (colab.inativo) {
      return res.status(403).json({
        ok: false,
        inativo: true,
        nome_completo: colab.nome_completo,
        error: `Olá, ${colab.nome_completo}! Seu cadastro consta como inativo no sistema da Revalle. O acesso é restrito a colaboradores ativos.`,
      });
    }

    if (!colab.permitido) {
      return res.status(403).json({
        ok: false,
        not_permitted: true,
        nome_completo: colab.nome_completo,
        error: `Olá, ${colab.nome_completo}! Seu cadastro foi localizado, porém você ainda não foi liberado no painel para responder ao Treinamento de Gestão de Ponto (Sólides). Solicite a liberação ao seu gestor ou ao Departamento Pessoal.`,
      });
    }

    return res.json({
      ok: true,
      colaborador: {
        id: colab.id,
        nome_completo: colab.nome_completo,
        cargo: colab.cargo,
        setor: colab.setor,
        unidade: colab.unidade,
        assinado: colab.assinado,
        assinado_em: colab.assinado_em,
        protocolo: '#TS-' + String(colab.id).padStart(5, '0'),
      },
    });
  } catch (err) {
    console.error('[treinamento-solides/check-cpf] erro:', err);
    return res.status(500).json({ ok: false, error: 'Erro interno ao consultar CPF. Tente novamente.' });
  }
});

app.post('/api/treinamento-solides/assinar', async (req, res) => {
  const cpfDigits = onlyDigits(req.body ? req.body.cpf : '');
  if (!cpfDigits || !isValidCpf(cpfDigits)) {
    return res.status(400).json({ ok: false, error: 'CPF inválido.' });
  }

  const aceitou = Boolean(req.body && req.body.aceitou_termos);
  if (!aceitou) {
    return res.status(400).json({ ok: false, error: 'É necessário declarar ciência e concordância com os termos para assinar.' });
  }

  try {
    const colab = await findSolidesColaboradorByCpf(cpfDigits);
    if (!colab) {
      return res.status(404).json({ ok: false, error: 'Colaborador não encontrado.' });
    }
    if (!colab.permitido) {
      return res.status(403).json({ ok: false, error: 'Colaborador não está habilitado para responder a este treinamento.' });
    }
    if (colab.assinado) {
      return res.status(409).json({
        ok: false,
        already_signed: true,
        error: 'Este termo já foi assinado anteriormente.',
        assinado_em: colab.assinado_em,
        protocolo: '#TS-' + String(colab.id).padStart(5, '0'),
      });
    }

    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').slice(0, 45);
    const updated = await assinarTermoSolides(cpfDigits, ip);

    return res.json({
      ok: true,
      protocolo: '#TS-' + String(updated.id).padStart(5, '0'),
      nome_completo: updated.nome_completo,
      assinado_em: updated.assinado_em,
    });
  } catch (err) {
    console.error('[treinamento-solides/assinar] erro:', err);
    return res.status(500).json({ ok: false, error: 'Erro ao registrar assinatura. Tente novamente.' });
  }
});

/* ── Treinamento de IA, LGPD e Intranet APIs ── */

app.post('/api/treinamento-ia/check-cpf', antiBotRateLimiter({ maxPerMinute: 20, cooldownMinutes: 3 }), async (req, res) => {
  const verification = verifySecurityChallenge(req);
  if (!verification.ok) {
    return res.status(403).json(verification);
  }

  const cpfDigits = onlyDigits(req.body ? req.body.cpf : '');
  if (!cpfDigits) {
    return res.status(400).json({ ok: false, error: 'Informe o número do CPF.' });
  }
  if (!isValidCpf(cpfDigits)) {
    return res.status(400).json({ ok: false, error: 'Número de CPF inválido.' });
  }

  try {
    const colab = await findIaColaboradorByCpf(cpfDigits);
    if (!colab) {
      return res.status(404).json({
        ok: false,
        not_found: true,
        error: 'CPF não localizado no cadastro da Revalle. Verifique o número digitado ou contate o setor de TI / RH.',
      });
    }

    if (colab.inativo) {
      return res.status(403).json({
        ok: false,
        inativo: true,
        nome_completo: colab.nome_completo,
        error: `Olá, ${colab.nome_completo}! Seu cadastro consta como inativo no sistema da Revalle. O acesso é restrito a colaboradores ativos.`,
      });
    }

    if (!colab.permitido) {
      return res.status(403).json({
        ok: false,
        not_permitted: true,
        nome_completo: colab.nome_completo,
        error: `Olá, ${colab.nome_completo}! Seu cadastro foi localizado, porém você ainda não foi liberado no painel para responder ao Treinamento de IA, LGPD e Intranet. Solicite a liberação ao seu gestor ou ao setor de TI/RH.`,
      });
    }

    return res.json({
      ok: true,
      colaborador: {
        id: colab.id,
        nome_completo: colab.nome_completo,
        cargo: colab.cargo,
        setor: colab.setor,
        unidade: colab.unidade,
        assinado: colab.assinado,
        assinado_em: colab.assinado_em,
        protocolo: '#TIA-' + String(colab.id).padStart(5, '0'),
      },
    });
  } catch (err) {
    console.error('[treinamento-ia/check-cpf] erro:', err);
    return res.status(500).json({ ok: false, error: 'Erro interno ao consultar CPF. Tente novamente.' });
  }
});

app.post('/api/treinamento-ia/assinar', async (req, res) => {
  const cpfDigits = onlyDigits(req.body ? req.body.cpf : '');
  if (!cpfDigits || !isValidCpf(cpfDigits)) {
    return res.status(400).json({ ok: false, error: 'CPF inválido.' });
  }

  const aceitou = Boolean(req.body && req.body.aceitou_termos);
  if (!aceitou) {
    return res.status(400).json({ ok: false, error: 'É necessário declarar ciência e concordância com os termos para assinar.' });
  }

  try {
    const colab = await findIaColaboradorByCpf(cpfDigits);
    if (!colab) {
      return res.status(404).json({ ok: false, error: 'Colaborador não encontrado.' });
    }
    if (!colab.permitido) {
      return res.status(403).json({ ok: false, error: 'Colaborador não está habilitado para responder a este treinamento.' });
    }
    if (colab.assinado) {
      return res.status(409).json({
        ok: false,
        already_signed: true,
        error: 'Este termo já foi assinado anteriormente.',
        assinado_em: colab.assinado_em,
        protocolo: '#TIA-' + String(colab.id).padStart(5, '0'),
      });
    }

    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').slice(0, 45);
    const updated = await assinarTermoIa(cpfDigits, ip);

    return res.json({
      ok: true,
      protocolo: '#TIA-' + String(updated.id).padStart(5, '0'),
      nome_completo: updated.nome_completo,
      assinado_em: updated.assinado_em,
    });
  } catch (err) {
    console.error('[treinamento-ia/assinar] erro:', err);
    return res.status(500).json({ ok: false, error: 'Erro ao registrar assinatura. Tente novamente.' });
  }
});

/* ── Pesquisa de NPS do TI (identificada pelo CPF, 1 resposta por pessoa) ── */

const NPS_TI_ENCERRADA_MSG = 'A Pesquisa de NPS do TI está encerrada. Obrigado pelo interesse!';

function npsTiColaborador(colab) {
  return {
    nome_completo: colab.nome_completo,
    cargo: colab.cargo,
    setor: colab.setor,
    unidade: colab.unidade,
  };
}

app.post('/api/pesquisa-nps-ti/check-cpf', antiBotRateLimiter({ maxPerMinute: 30, cooldownMinutes: 3 }), async (req, res) => {
  if (PESQUISA_NPS_TI_ENCERRADA) {
    return res.status(403).json({ ok: false, encerrada: true, error: NPS_TI_ENCERRADA_MSG });
  }
  const verification = verifySecurityChallenge(req);
  if (!verification.ok) {
    return res.status(403).json(verification);
  }

  const cpfDigits = onlyDigits(req.body ? req.body.cpf : '');
  if (!cpfDigits || !isValidCpf(cpfDigits)) {
    return res.status(400).json({ ok: false, error: 'Número de CPF inválido.' });
  }

  try {
    const colab = await findColaboradorBaseByCpf(cpfDigits);
    if (!colab) {
      return res.status(404).json({
        ok: false,
        not_found: true,
        error: 'CPF não localizado no cadastro da Revalle. Verifique o número digitado ou contate o setor de TI / RH.',
      });
    }
    if (colab.inativo) {
      return res.status(403).json({
        ok: false,
        inativo: true,
        error: 'Seu cadastro consta como inativo no sistema da Revalle. A pesquisa é destinada a colaboradores ativos.',
      });
    }

    const anterior = await findNpsTiRespostaByCpf(cpfDigits);
    if (anterior) {
      return res.status(409).json({
        ok: false,
        already_answered: true,
        respondido_em: anterior.created_at,
        error: 'Você já respondeu a Pesquisa de NPS do TI. Obrigado pela participação!',
      });
    }

    return res.json({ ok: true, colaborador: npsTiColaborador(colab) });
  } catch (err) {
    console.error('[pesquisa-nps-ti/check-cpf] erro:', err);
    return res.status(500).json({ ok: false, error: 'Erro interno ao consultar CPF. Tente novamente.' });
  }
});

app.post('/api/pesquisa-nps-ti/submit', antiBotRateLimiter({ maxPerMinute: 30, cooldownMinutes: 3 }), async (req, res) => {
  if (PESQUISA_NPS_TI_ENCERRADA) {
    return res.status(403).json({ ok: false, encerrada: true, errors: [NPS_TI_ENCERRADA_MSG] });
  }
  const verification = verifySecurityChallenge(req);
  if (!verification.ok) {
    return res.status(403).json(verification);
  }

  const b = req.body || {};
  const cpfDigits = onlyDigits(b.cpf);
  if (!cpfDigits || !isValidCpf(cpfDigits)) {
    return res.status(400).json({ ok: false, errors: ['CPF inválido.'] });
  }

  const { erros, limpas } = NPS_TI.validar(b.respostas);
  if (Object.keys(erros).length) {
    return res.status(400).json({
      ok: false,
      campos: erros,
      errors: Object.entries(erros).map(([id, msg]) => `${NPS_TI.porId[id].texto} ${msg}`),
    });
  }

  try {
    const colab = await findColaboradorBaseByCpf(cpfDigits);
    if (!colab || colab.inativo) {
      return res.status(403).json({ ok: false, errors: ['CPF não habilitado para responder a pesquisa.'] });
    }

    const saved = await insertNpsTiResposta({
      cpf: cpfDigits,
      ...npsTiColaborador(colab),
      nps: limpas.nps,
      tem_computador: NPS_TI.temComputador(limpas),
      tem_celular: NPS_TI.temCelular(limpas),
      respostas: limpas,
      versao: NPS_TI.versao,
    });
    if (!saved) {
      return res.status(409).json({ ok: false, already_answered: true, errors: ['Você já respondeu a Pesquisa de NPS do TI.'] });
    }
    return res.status(201).json({ ok: true, id: saved.id, created_at: saved.created_at });
  } catch (err) {
    console.error('[pesquisa-nps-ti/submit] erro:', err);
    return res.status(500).json({ ok: false, errors: ['Erro interno ao salvar a resposta. Tente novamente em instantes.'] });
  }
});

/* ── Pesquisa de Cultura Revalle APIs (100% Anônima) ── */

app.post('/api/pesquisa-cultura/check-cpf', antiBotRateLimiter({ maxPerMinute: 20, cooldownMinutes: 3 }), async (req, res) => {
  if (PESQUISA_CULTURA_ENCERRADA) {
    return res.status(423).json({
      ok: false,
      locked: true,
      error: 'O período de respostas da Pesquisa de Cultura foi encerrado. Agradecemos a participação!',
    });
  }

  const verification = verifySecurityChallenge(req);
  if (!verification.ok) {
    return res.status(403).json(verification);
  }

  const cpfDigits = onlyDigits(req.body ? req.body.cpf : '');
  if (!cpfDigits) return res.status(400).json({ ok: false, error: 'Informe o número do seu CPF.' });
  if (!isValidCpf(cpfDigits)) return res.status(400).json({ ok: false, error: 'Número de CPF inválido.' });

  try {
    const result = await checkPesquisaCulturaCpf(cpfDigits);
    if (!result.ok) {
      const statusCode = result.already_participated ? 409 : (result.not_found ? 404 : (result.inativo ? 403 : 400));
      return res.status(statusCode).json(result);
    }
    return res.json(result);
  } catch (err) {
    console.error('[pesquisa-cultura/check-cpf] erro:', err);
    return res.status(500).json({ ok: false, error: 'Erro interno ao validar CPF. Tente novamente.' });
  }
});

app.post('/api/pesquisa-cultura/submit', async (req, res) => {
  if (PESQUISA_CULTURA_ENCERRADA) {
    return res.status(423).json({
      ok: false,
      locked: true,
      errors: ['O período de respostas da Pesquisa de Cultura foi encerrado. Não é mais possível registrar novas respostas.'],
    });
  }

  const cpfDigits = onlyDigits(req.body ? req.body.cpf : '');
  if (!cpfDigits || !isValidCpf(cpfDigits)) {
    return res.status(400).json({ ok: false, errors: ['CPF inválido. Preencha seu CPF corretamente.'] });
  }

  const b = req.body || {};
  const required = [
    'unidade', 'area_departamento', 'tempo_empresa',
    'pesa_favor_contra', 'futuro_3_5_anos', 'valores_empresa',
    'nao_mudar_nunca', 'dia_dificil_motivo', 'algo_sem_dizer',
    'lideranca_aprendizado_desafio',
    'lideranca_entrega_feedback', 'lideranca_ultimo_feedback',
    'lideranca_exemplo_incoerencia', 'lideranca_gosta_mudar',
  ];

  const missing = required.filter((field) => !b[field] || !String(b[field]).trim());
  if (missing.length > 0) {
    return res.status(400).json({ ok: false, errors: ['Todas as perguntas da pesquisa são de preenchimento obrigatório.'] });
  }

  try {
    const saved = await insertPesquisaCulturaResposta(cpfDigits, b);
    return res.status(201).json({ ok: true, id: saved.id, created_at: saved.created_at });
  } catch (err) {
    console.error('[pesquisa-cultura/submit] erro:', err);
    return res.status(400).json({ ok: false, errors: [err.message || 'Erro ao registrar sua resposta.'] });
  }
});

/* ── Formulário de Ideias e Melhorias APIs ── */

app.post('/api/ideias-melhorias/check-cpf', antiBotRateLimiter({ maxPerMinute: 30, cooldownMinutes: 3 }), async (req, res) => {
  const verification = verifySecurityChallenge(req);
  if (!verification.ok) {
    return res.status(403).json(verification);
  }

  const cpfDigits = onlyDigits(req.body ? req.body.cpf : '');
  if (!cpfDigits) return res.status(400).json({ ok: false, error: 'Informe o número do seu CPF.' });
  if (!isValidCpf(cpfDigits)) return res.status(400).json({ ok: false, error: 'Número de CPF inválido.' });

  try {
    const colab = await findColaboradorBaseByCpf(cpfDigits);
    if (!colab) {
      return res.json({
        ok: true,
        not_found: true,
        colaborador: null,
      });
    }

    return res.json({
      ok: true,
      colaborador: {
        nome_completo: colab.nome_completo,
        cargo: colab.cargo,
        setor: colab.setor,
        unidade: colab.unidade,
      },
    });
  } catch (err) {
    console.error('[ideias-melhorias/check-cpf] erro:', err);
    return res.status(500).json({ ok: false, error: 'Erro interno ao consultar CPF. Tente novamente.' });
  }
});

app.post('/api/ideias-melhorias/submit', async (req, res) => {
  const b = req.body || {};
  const cpfDigits = onlyDigits(b.cpf);
  if (!cpfDigits || !isValidCpf(cpfDigits)) {
    return res.status(400).json({ ok: false, errors: ['CPF inválido. Preencha seu CPF corretamente.'] });
  }

  const errors = [];
  const area = trimStr(b.area, 100);
  if (!area) errors.push('Pergunta 1 (Área) é obrigatória.');
  if (area === 'Outra' && !trimStr(b.area_outro, 200)) {
    errors.push('Especifique a sua área no campo de texto.');
  }

  const processo = trimStr(b.processo, 255);
  if (!processo) errors.push('Pergunta 2 (Processo que gostaria de melhorar) é obrigatória.');

  const problema = trimStr(b.problema, 5000);
  if (!problema) errors.push('Pergunta 3 (Problema ou dificuldade atual) é obrigatória.');

  const como_realizado_hoje = trimStr(b.como_realizado_hoje, 100);
  if (!como_realizado_hoje) errors.push('Pergunta 4 (Como esse processo é realizado atualmente) é obrigatória.');
  if (como_realizado_hoje === 'Outro' && !trimStr(b.como_realizado_outro, 200)) {
    errors.push('Especifique como o processo é realizado atualmente.');
  }

  const ideia_resumo = trimStr(b.ideia_resumo, 2000);
  if (!ideia_resumo) errors.push('Pergunta 5 (Sua ideia resumidamente) é obrigatória.');

  const principal_beneficio = trimStr(b.principal_beneficio, 150);
  if (!principal_beneficio) errors.push('Pergunta 6 (Principal benefício) é obrigatória.');
  if (principal_beneficio === 'Outro' && !trimStr(b.beneficio_outro, 200)) {
    errors.push('Especifique o benefício esperado.');
  }

  const frequencia = trimStr(b.frequencia, 50);
  if (!frequencia) errors.push('Pergunta 7 (Frequência do problema) é obrigatória.');

  const impacto = trimStr(b.impacto, 50);
  if (!impacto) errors.push('Pergunta 8 (Impacto do problema) é obrigatória.');

  const abrangencia = trimStr(b.abrangencia, 100);
  if (!abrangencia) errors.push('Pergunta 9 (Abrangência da melhoria) é obrigatória.');

  const tem_sistema_dado = trimStr(b.tem_sistema_dado, 20);
  if (!tem_sistema_dado) errors.push('Pergunta 10 (Se existe sistema/planilha/dado) é obrigatória.');
  if (tem_sistema_dado === 'Sim' && !trimStr(b.sistema_dado_qual, 255)) {
    errors.push('Especifique qual sistema, planilha ou dado pode ser utilizado.');
  }

  if (errors.length > 0) {
    return res.status(400).json({ ok: false, errors });
  }

  try {
    let nome_colaborador = trimStr(b.nome_colaborador, 200);
    let unidade = trimStr(b.unidade, 100);
    let cargo = trimStr(b.cargo, 150);
    let setor = trimStr(b.setor, 100);

    if (!nome_colaborador || !unidade) {
      const colab = await findColaboradorBaseByCpf(cpfDigits).catch(() => null);
      if (colab) {
        nome_colaborador = nome_colaborador || colab.nome_completo || '';
        unidade = unidade || colab.unidade || '';
        cargo = cargo || colab.cargo || '';
        setor = setor || colab.setor || '';
      }
    }

    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').slice(0, 45);

    const saved = await insertIdeiaMelhoria({
      cpf: cpfDigits,
      nome_colaborador,
      unidade,
      cargo,
      setor,
      area,
      area_outro: area === 'Outra' ? trimStr(b.area_outro, 200) : null,
      processo,
      problema,
      como_realizado_hoje,
      como_realizado_outro: como_realizado_hoje === 'Outro' ? trimStr(b.como_realizado_outro, 200) : null,
      ideia_resumo,
      principal_beneficio,
      beneficio_outro: principal_beneficio === 'Outro' ? trimStr(b.beneficio_outro, 200) : null,
      frequencia,
      impacto,
      abrangencia,
      tem_sistema_dado,
      sistema_dado_qual: tem_sistema_dado === 'Sim' ? trimStr(b.sistema_dado_qual, 255) : null,
      solucao_imaginada: trimStr(b.solucao_imaginada, 5000) || null,
      contato_opcional: trimStr(b.contato_opcional, 255) || null,
      ip,
    });

    return res.status(201).json({
      ok: true,
      id: saved.id,
      protocolo: saved.protocolo,
      created_at: saved.created_at,
    });
  } catch (err) {
    console.error('[ideias-melhorias/submit] erro:', err);
    return res.status(400).json({ ok: false, errors: [err.message || 'Erro ao registrar sua ideia.'] });
  }
});

/* ── Atualização Cadastral APIs (e-mail profissional, celular corporativo e superior direto) ── */

function getAtualizacaoCadastralColaborador(colab) {
  if (!colab) {
    return {
      status: 404,
      body: {
        ok: false,
        not_found: true,
        error: 'CPF não localizado no cadastro da Revalle. Verifique o número digitado ou contate o setor de RH / DP.',
      },
    };
  }
  if (colab.inativo) {
    return {
      status: 403,
      body: {
        ok: false,
        inativo: true,
        error: 'Seu cadastro consta como inativo no sistema da Revalle. A atualização é restrita a colaboradores ativos.',
      },
    };
  }
  return null;
}

app.post('/api/atualizacao-cadastral/check-cpf', antiBotRateLimiter({ maxPerMinute: 30, cooldownMinutes: 3 }), async (req, res) => {
  const verification = verifySecurityChallenge(req);
  if (!verification.ok) {
    return res.status(403).json(verification);
  }

  const cpfDigits = onlyDigits(req.body ? req.body.cpf : '');
  if (!cpfDigits) return res.status(400).json({ ok: false, error: 'Informe o número do seu CPF.' });
  if (!isValidCpf(cpfDigits)) return res.status(400).json({ ok: false, error: 'Número de CPF inválido.' });

  try {
    const colab = await findColaboradorBaseByCpf(cpfDigits);
    const blocked = getAtualizacaoCadastralColaborador(colab);
    if (blocked) return res.status(blocked.status).json(blocked.body);

    // Nao devolve os dados ja enviados (e-mail/celular) para nao expor contato
    // de terceiros a quem souber apenas o CPF; so avisa que ja existe registro.
    const anterior = await findAtualizacaoCadastralByCpf(cpfDigits);

    return res.json({
      ok: true,
      colaborador: {
        nome_completo: colab.nome_completo,
        cargo: colab.cargo,
        setor: colab.setor,
        unidade: colab.unidade,
      },
      ja_atualizado: Boolean(anterior),
      atualizado_em: anterior ? anterior.updated_at : null,
    });
  } catch (err) {
    console.error('[atualizacao-cadastral/check-cpf] erro:', err);
    return res.status(500).json({ ok: false, error: 'Erro interno ao consultar CPF. Tente novamente.' });
  }
});

app.post('/api/atualizacao-cadastral/submit', antiBotRateLimiter({ maxPerMinute: 30, cooldownMinutes: 3 }), async (req, res) => {
  const verification = verifySecurityChallenge(req);
  if (!verification.ok) {
    return res.status(403).json(verification);
  }

  const b = req.body || {};
  const cpfDigits = onlyDigits(b.cpf);
  if (!cpfDigits || !isValidCpf(cpfDigits)) {
    return res.status(400).json({ ok: false, errors: ['CPF inválido. Preencha seu CPF corretamente.'] });
  }

  const errors = [];
  const email_profissional = trimStr(b.email_profissional, 200).toLowerCase();
  if (!email_profissional) errors.push('Informe seu e-mail profissional.');
  else if (!/^[^\s@]+@[^\s@]+$/.test(email_profissional) || !isCorporateEmail(email_profissional)) {
    errors.push('Use seu e-mail profissional da Revalle (@revalle.com.br, @revallepe ou @revallenordeste).');
  }

  const celular = onlyDigits(b.celular);
  // Celular corporativo e opcional: nem todo colaborador tem um.
  if (celular && !isValidCelular(celular)) errors.push('Celular corporativo inválido. Informe DDD + número com 9 dígitos, ex.: (74) 99999-9999.');

  const superior_direto = normalizeNomeSobrenome(b.superior_direto);
  if (!trimStr(b.superior_direto, 200)) errors.push('Informe o nome e sobrenome do seu superior direto.');
  else if (!superior_direto) errors.push('Informe o nome e o sobrenome do seu superior direto (ex.: Maria Silva).');

  if (errors.length > 0) {
    return res.status(400).json({ ok: false, errors });
  }

  try {
    // Nome, cargo, setor e unidade vem sempre da base de colaboradores, nunca do navegador.
    const colab = await findColaboradorBaseByCpf(cpfDigits);
    const blocked = getAtualizacaoCadastralColaborador(colab);
    if (blocked) return res.status(blocked.status).json({ ok: false, errors: [blocked.body.error] });

    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').slice(0, 45);
    const saved = await upsertAtualizacaoCadastral({
      cpf: cpfDigits,
      nome_colaborador: colab.nome_completo,
      cargo: colab.cargo,
      setor: colab.setor,
      unidade: colab.unidade,
      email_profissional,
      celular,
      superior_direto,
      ip,
    });

    return res.status(saved.inserido ? 201 : 200).json({
      ok: true,
      protocolo: saved.protocolo,
      atualizado: !saved.inserido,
      updated_at: saved.updated_at,
    });
  } catch (err) {
    console.error('[atualizacao-cadastral/submit] erro:', err);
    return res.status(500).json({ ok: false, errors: ['Erro ao registrar seus dados. Tente novamente.'] });
  }
});

app.get('/api/approve/:token', async (req, res) => {
  const request = await findRequestByToken(req.params.token).catch(() => null);

  if (!request) {
    return res.status(404).send(pageShell('Link invalido', `
      <div class="card center">
        <div class="icon icon-err"><svg viewBox="0 0 24 24" width="28" height="28"><path fill="currentColor" d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg></div>
        <h2>Link invalido</h2>
        <p>Este link de aprovacao nao foi encontrado.</p>
      </div>`));
  }

  if (request.status !== 'pending') {
    const label = request.status === 'approved' ? 'aprovada' : 'reprovada';
    return res.send(pageShell('Ja processado', `
      <div class="card center">
        <div class="icon icon-warn"><svg viewBox="0 0 24 24" width="28" height="28"><path fill="currentColor" d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg></div>
        <h2>Solicitacao ja processada</h2>
        <p>A solicitacao ${escHtml(protocol(request.id))} ja foi <strong>${label}</strong> anteriormente.</p>
      </div>`));
  }

  try {
    await approveRequest(request.id);
    sendApprovedEmail({ id: request.id, data: request })
      .catch((err) => console.error('[mailer] falha ao enviar e-mail de aprovacao:', err));

    return res.send(pageShell('Solicitacao aprovada', `
      <div class="card center">
        <div class="icon icon-ok"><svg viewBox="0 0 24 24" width="28" height="28"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg></div>
        <h2>Solicitacao ${escHtml(protocol(request.id))} aprovada!</h2>
        <p>E-mail de confirmacao enviado para <strong>${escHtml(request.email)}</strong>.</p>
        <p class="footer" style="padding-top:12px">${escHtml(request.nome_completo)} &middot; ${escHtml(request.unidade)}</p>
      </div>`));
  } catch (err) {
    console.error('[approve] erro:', err);
    return res.status(500).send(pageShell('Erro', `<div class="card center"><h2>Erro interno</h2><p>Tente novamente em instantes.</p></div>`));
  }
});

app.get('/api/reject/:token', async (req, res) => {
  const request = await findRequestByToken(req.params.token).catch(() => null);

  if (!request) {
    return res.status(404).send(pageShell('Link invalido', `
      <div class="card center">
        <div class="icon icon-err"><svg viewBox="0 0 24 24" width="28" height="28"><path fill="currentColor" d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg></div>
        <h2>Link invalido</h2>
        <p>Este link de reprovacao nao foi encontrado.</p>
      </div>`));
  }

  if (request.status !== 'pending') {
    const label = request.status === 'approved' ? 'aprovada' : 'reprovada';
    return res.send(pageShell('Ja processado', `
      <div class="card center">
        <div class="icon icon-warn"><svg viewBox="0 0 24 24" width="28" height="28"><path fill="currentColor" d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg></div>
        <h2>Solicitacao ja processada</h2>
        <p>A solicitacao ${escHtml(protocol(request.id))} ja foi <strong>${label}</strong> anteriormente.</p>
      </div>`));
  }

  const urlList = request.urls.map((u) => `<li>${escHtml(u)}</li>`).join('');

  return res.send(pageShell(`Reprovar ${protocol(request.id)}`, `
    <div class="card">
      <h2>Reprovar solicitacao ${escHtml(protocol(request.id))}</h2>
      <div class="summary">
        <b>${escHtml(request.nome_completo)}</b> &middot; ${escHtml(request.unidade)}<br/>
        <b>Setor:</b> ${escHtml(request.setor)} &middot; <b>Cargo:</b> ${escHtml(request.cargo)}<br/>
        <b>Sites solicitados:</b>
        <ul>${urlList}</ul>
      </div>
      <form method="POST" action="/api/reject/${escHtml(req.params.token)}">
        <label for="motivo">Motivo da reprovacao <span style="color:#c0344b">*</span></label>
        <textarea id="motivo" name="motivo" placeholder="Descreva o motivo da reprovacao..." required maxlength="1000"></textarea>
        <button type="submit" class="btn btn-danger">Confirmar Reprovacao</button>
      </form>
    </div>`));
});

app.post('/api/reject/:token', async (req, res) => {
  const request = await findRequestByToken(req.params.token).catch(() => null);

  if (!request) return res.status(404).send(pageShell('Link invalido', `<div class="card center"><h2>Link invalido</h2></div>`));

  if (request.status !== 'pending') {
    const label = request.status === 'approved' ? 'aprovada' : 'reprovada';
    return res.send(pageShell('Ja processado', `
      <div class="card center">
        <div class="icon icon-warn"><svg viewBox="0 0 24 24" width="28" height="28"><path fill="currentColor" d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg></div>
        <h2>Solicitacao ja processada</h2>
        <p>A solicitacao ${escHtml(protocol(request.id))} ja foi <strong>${label}</strong> anteriormente.</p>
      </div>`));
  }

  const motivo = String(req.body.motivo || '').trim().slice(0, 1000);
  if (!motivo) {
    return res.status(400).send(pageShell('Motivo obrigatorio', `
      <div class="card center">
        <div class="icon icon-err"><svg viewBox="0 0 24 24" width="28" height="28"><path fill="currentColor" d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg></div>
        <h2>Motivo obrigatorio</h2>
        <p>Informe o motivo da reprovacao antes de confirmar.</p>
        <p><a href="/api/reject/${escHtml(req.params.token)}" style="color:#0033A0">Voltar</a></p>
      </div>`));
  }

  try {
    await rejectRequest(request.id, motivo);
    sendRejectedEmail({ id: request.id, data: request, motivo })
      .catch((err) => console.error('[mailer] falha ao enviar e-mail de reprovacao:', err));

    return res.send(pageShell('Solicitacao reprovada', `
      <div class="card center">
        <div class="icon icon-err"><svg viewBox="0 0 24 24" width="28" height="28"><path fill="currentColor" d="M6 18L18 6M6 6l12 12" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg></div>
        <h2>Solicitacao ${escHtml(protocol(request.id))} reprovada.</h2>
        <p>E-mail de notificacao enviado para <strong>${escHtml(request.email)}</strong>.</p>
        <p class="footer" style="padding-top:12px">${escHtml(request.nome_completo)} &middot; ${escHtml(request.unidade)}</p>
      </div>`));
  } catch (err) {
    console.error('[reject] erro:', err);
    return res.status(500).send(pageShell('Erro', `<div class="card center"><h2>Erro interno</h2><p>Tente novamente em instantes.</p></div>`));
  }
});

/* ── Contratos ── */

app.post('/api/contratos/submit', (req, res, next) => {
  upload.array('arquivo', 10)(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE'
        ? 'Um ou mais arquivos sao muito grandes. Limite de 10MB por arquivo.'
        : err.code === 'LIMIT_UNEXPECTED_FILE'
          ? 'Voce pode enviar no maximo 10 arquivos.'
          : err.code === 'INVALID_TYPE'
            ? 'Apenas arquivos PDF sao aceitos.'
            : 'Erro no upload do arquivo.';
      return res.status(400).json({ ok: false, errors: [msg] });
    }
    next();
  });
}, async (req, res) => {
  const { errors, data } = validateContractPayload(req.body || {}, req.files || []);
  if (errors.length) return res.status(400).json({ ok: false, errors });

  try {
    const arquivos_tokens = data.arquivos.map(() => crypto.randomBytes(32).toString('hex'));
    const saved = await insertContract({ ...data, arquivos_tokens });

    sendContractEmail({ id: saved.id, created_at: saved.created_at, data, arquivos_tokens, appUrl: APP_URL })
      .catch((err) => console.error('[mailer] falha ao enviar e-mail de contrato:', err));

    return res.status(201).json({ ok: true, id: saved.id });
  } catch (err) {
    console.error('[contratos/submit] erro:', err);
    return res.status(500).json({ ok: false, errors: ['Erro interno ao salvar o contrato. Tente novamente.'] });
  }
});

app.get('/api/contratos/:id/pdf', async (req, res) => {
  const id = Number(req.params.id);
  const token = String(req.query.token || '');

  if (!id || !token) return res.status(400).send('Parametros invalidos.');

  const contract = await findContractByIdAndToken(id, token).catch(() => null);
  if (!contract) return res.status(403).send(pageShell('Acesso negado', `
    <div class="card center">
      <div class="icon icon-err"><svg viewBox="0 0 24 24" width="28" height="28"><path fill="currentColor" d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg></div>
      <h2>Acesso negado</h2><p>Link invalido ou expirado.</p>
    </div>`));

  const filename = encodeURIComponent(contract.arquivo_nome || `contrato-${id}.pdf`);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
  res.send(contract.arquivo_dados);
});

/* ════════════════════════════════════════════════════════════════════════════
 * Dashboard de controle (/dashboard) — protegido por senha do .env
 * ════════════════════════════════════════════════════════════════════════════ */

const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || '';
const SESSION_SECRET = process.env.DASHBOARD_SESSION_SECRET
  || crypto.createHash('sha256').update('revalle-dash::' + DASHBOARD_PASSWORD).digest('hex');
const SESSION_COOKIE = 'revalle_dash';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 horas

if (!DASHBOARD_PASSWORD) {
  console.warn('[dashboard] DASHBOARD_PASSWORD nao definida — o painel /dashboard ficara inacessivel ate configurar.');
}

/* ── Sessao stateless assinada (HMAC) com perfil do usuario ── */
function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(str) {
  return Buffer.from(String(str).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}
function signSession(user, expMs) {
  const payloadData = {
    id: user ? user.id : 1,
    nome: user ? user.nome : 'Administrador',
    email: user ? user.email : 'admin@revalle.com.br',
    perfil: user ? user.perfil : 'admin',
    exp: expMs,
  };
  const payload = b64url(JSON.stringify(payloadData));
  const sig = b64url(crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest());
  return `${payload}.${sig}`;
}
function verifySession(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = b64url(crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest());
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(b64urlDecode(payload).toString('utf8'));
    if (typeof data.exp === 'number' && data.exp > Date.now()) {
      return data;
    }
    return null;
  } catch { return null; }
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const pair of header.split(';')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const k = pair.slice(0, idx).trim();
    if (k) out[k] = decodeURIComponent(pair.slice(idx + 1).trim());
  }
  return out;
}
function isSecureReq(req) {
  return req.secure || req.headers['x-forwarded-proto'] === 'https';
}
function setSessionCookie(req, res, user) {
  const token = signSession(user, Date.now() + SESSION_TTL_MS);
  const attrs = [`${SESSION_COOKIE}=${token}`, 'HttpOnly', 'SameSite=Strict', 'Path=/', `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`];
  if (isSecureReq(req)) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}
function clearSessionCookie(req, res) {
  const attrs = [`${SESSION_COOKIE}=`, 'HttpOnly', 'SameSite=Strict', 'Path=/', 'Max-Age=0'];
  if (isSecureReq(req)) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}
function getCurrentUser(req) {
  return verifySession(parseCookies(req)[SESSION_COOKIE]);
}
function isAuthed(req) {
  return Boolean(getCurrentUser(req));
}
function requireAuth(req, res, next) {
  const user = getCurrentUser(req);
  if (user) {
    req.user = user;
    return next();
  }
  return res.status(401).json({ ok: false, error: 'Sessão expirada ou não autenticada.' });
}
function requireRole(allowedRoles) {
  return (req, res, next) => {
    const user = req.user || getCurrentUser(req);
    if (!user) {
      return res.status(401).json({ ok: false, error: 'Sessão expirada ou não autenticada.' });
    }
    req.user = user;
    if (!allowedRoles.includes(user.perfil)) {
      return res.status(403).json({ ok: false, error: 'Acesso não autorizado para o seu perfil de usuário.' });
    }
    return next();
  };
}

/* ── Senha + rate limit de login ── */
function passwordMatches(input) {
  if (!DASHBOARD_PASSWORD) return false;
  const a = crypto.createHash('sha256').update(String(input || '')).digest();
  const b = crypto.createHash('sha256').update(DASHBOARD_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}
const loginAttempts = new Map(); // ip -> { count, first }
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX = 15;
function loginRateLimited(ip) {
  const rec = loginAttempts.get(ip);
  if (!rec || Date.now() - rec.first > LOGIN_WINDOW_MS) return false;
  return rec.count >= LOGIN_MAX;
}
function registerFailedLogin(ip) {
  const rec = loginAttempts.get(ip);
  if (!rec || Date.now() - rec.first > LOGIN_WINDOW_MS) loginAttempts.set(ip, { count: 1, first: Date.now() });
  else rec.count += 1;
}

/* ── Helpers de data / CSV ── */
function formatDateTimeBr(value) {
  if (!value) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
    timeZone: 'America/Sao_Paulo',
  }).format(new Date(value));
}
function formatIsoDateBr(value) {
  if (!value) return '';
  const [y, m, d] = String(value).split('-');
  return `${d}/${m}/${y}`;
}
function formatCpf(value) {
  const d = String(value || '').replace(/\D+/g, '');
  if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
  return value || '';
}
function sendCsv(res, baseName, cols, rows) {
  const escCell = (v) => '"' + (v === null || v === undefined ? '' : String(v)).replace(/"/g, '""') + '"';
  const lines = [cols.map((c) => escCell(c.label)).join(';')];
  for (const row of rows) lines.push(cols.map((c) => escCell(c.get(row))).join(';'));
  const csv = '﻿' + lines.join('\r\n'); // BOM para acentos no Excel
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${baseName}-${stamp}.csv"`);
  res.send(csv);
}

/* ── Paginas ── */
app.get('/dashboard', (req, res) => {
  if (!isAuthed(req)) return res.redirect('/dashboard/login');
  res.sendFile(path.join(__dirname, 'views', 'dashboard.html'));
});
app.get('/dashboard/login', (req, res) => {
  if (isAuthed(req)) return res.redirect('/dashboard');
  res.sendFile(path.join(__dirname, 'views', 'login.html'));
});

/* ── Autenticacao ── */
app.post('/api/dashboard/login', async (req, res) => {
  const ip = req.ip || 'unknown';
  if (loginRateLimited(ip)) {
    return res.status(429).json({ ok: false, error: 'Muitas tentativas incorretas. Aguarde alguns minutos e tente novamente.' });
  }

  const b = req.body || {};
  const identifier = String(b.email || b.usuario || '').trim();
  const senha = String(b.senha || '').trim();

  if (!senha) {
    return res.status(400).json({ ok: false, error: 'Informe a senha de acesso.' });
  }

  try {
    // 1. Tenta autenticar por usuário cadastrado no banco (se e-mail/usuário fornecido)
    if (identifier) {
      const user = await findDashboardUserByEmail(identifier);
      if (user) {
        if (!user.ativo) {
          return res.status(403).json({ ok: false, error: 'Este usuário está inativo. Contate o administrador.' });
        }
        if (verifyUserPassword(senha, user.senha_hash)) {
          loginAttempts.delete(ip);
          await updateDashboardUserLastLogin(user.id);
          const authUser = { id: user.id, nome: user.nome, email: user.email, perfil: user.perfil };
          setSessionCookie(req, res, authUser);
          return res.json({ ok: true, user: authUser });
        }
      }
    }

    // 2. Fallback: autentica com a senha mestre de administrador (do .env)
    if (passwordMatches(senha)) {
      loginAttempts.delete(ip);
      // Tenta achar admin na base ou usa objeto padrão
      const dbAdmin = identifier ? await findDashboardUserByEmail(identifier) : null;
      const authUser = dbAdmin && dbAdmin.perfil === 'admin'
        ? { id: dbAdmin.id, nome: dbAdmin.nome, email: dbAdmin.email, perfil: 'admin' }
        : { id: 1, nome: 'Administrador', email: 'admin@revalle.com.br', perfil: 'admin' };
      setSessionCookie(req, res, authUser);
      return res.json({ ok: true, user: authUser });
    }

    // Falha de login
    registerFailedLogin(ip);
    return res.status(401).json({ ok: false, error: 'Credenciais incorretas ou usuário não encontrado.' });
  } catch (err) {
    console.error('[dashboard/login] erro:', err);
    return res.status(500).json({ ok: false, error: 'Erro ao autenticar. Tente novamente.' });
  }
});

app.post('/api/dashboard/logout', (req, res) => {
  clearSessionCookie(req, res);
  return res.json({ ok: true });
});

app.get('/api/dashboard/me', (req, res) => {
  const user = getCurrentUser(req);
  return res.json({ ok: true, authed: Boolean(user), user: user || null });
});

/* ── Gestão de Usuários e Perfis (Apenas Administrador) ── */

app.get('/api/dashboard/usuarios', requireRole(['admin']), async (_req, res) => {
  try {
    const users = await listDashboardUsers();
    res.json({ ok: true, users });
  } catch (err) {
    console.error('[dashboard/usuarios] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao listar usuários.' });
  }
});

app.post('/api/dashboard/usuarios', requireRole(['admin']), async (req, res) => {
  try {
    const created = await createDashboardUser(req.body || {});
    res.status(201).json({ ok: true, user: created });
  } catch (err) {
    console.error('[dashboard/usuarios/create] erro:', err);
    res.status(400).json({ ok: false, error: err.message || 'Erro ao criar usuário.' });
  }
});

app.put('/api/dashboard/usuarios/:id', requireRole(['admin']), async (req, res) => {
  try {
    const updated = await updateDashboardUser(req.params.id, req.body || {});
    res.json({ ok: true, user: updated });
  } catch (err) {
    console.error('[dashboard/usuarios/update] erro:', err);
    res.status(400).json({ ok: false, error: err.message || 'Erro ao atualizar usuário.' });
  }
});

app.delete('/api/dashboard/usuarios/:id', requireRole(['admin']), async (req, res) => {
  try {
    const deleted = await deleteDashboardUser(req.params.id, req.user ? req.user.id : null);
    res.json({ ok: true, id: deleted.id });
  } catch (err) {
    console.error('[dashboard/usuarios/delete] erro:', err);
    res.status(400).json({ ok: false, error: err.message || 'Erro ao excluir usuário.' });
  }
});

/* ── Indicadores (graficos + KPIs) ── */
app.get('/api/dashboard/summary', requireAuth, async (req, res) => {
  try {
    const isMkt = req.user && req.user.perfil === 'mkt_cultura';

    if (isMkt) {
      const [cultura, ideias] = await Promise.all([
        getPesquisaCulturaStats().catch(() => ({ total: 0 })),
        getIdeiasMelhoriasStats().catch(() => ({ total: 0, nova: 0, em_analise: 0, aprovada: 0, implementada: 0, arquivada: 0 })),
      ]);
      return res.json({
        ok: true,
        firewall: { total: 0, pendentes: 0, aprovadas: 0, reprovadas: 0, taxa_aprovacao: 0, top_dominios: [], por_unidade: [], por_setor: [], historico_12m: [] },
        contratos: { total: 0, vigentes: 0, vencidos: 0, a_vencer_30d: 0, a_vencer_60d: 0, a_vencer_90d: 0, por_revenda: [], por_setor: [], proximos_vencimentos: [] },
        tess: { total: 0 },
        solides: { total_base: 0, total_permitidos: 0, assinados: 0, pendentes: 0, taxa_adesao: 0 },
        cultura,
        ideias,
        generated_at: new Date().toISOString(),
      });
    }

    const [firewall, contratos, tess, solides, treinamento_ia, passivo_trabalhista, planejamento_ferias, assembleia_fim_ano, cultura, filterOptions, ideias, atualizacao_cadastral] = await Promise.all([
      getFirewallStats(),
      getContractStats(),
      getImersaoTessStats().catch(() => ({ total: 0, byRevenda: [], bySetor: [] })),
      getSolidesStats().catch(() => ({ total_base: 0, assinados: 0, pendentes: 0, unidades: [], setores: [], cargos: [] })),
      getIaStats().catch(() => ({ total_base: 0, assinados: 0, pendentes: 0, unidades: [], setores: [], cargos: [] })),
      passivoTrabalhista.getStats().catch(() => ({ ...EMPTY_TERMO_STATS })),
      planejamentoFerias.getStats().catch(() => ({ ...EMPTY_TERMO_STATS })),
      assembleiaFimAno.getStats().catch(() => ({ ...EMPTY_TERMO_STATS })),
      getPesquisaCulturaStats().catch(() => ({ total: 0 })),
      getColaboradoresFilterOptions().catch(() => ({ unidades: [], setores: [], cargos: [] })),
      getIdeiasMelhoriasStats().catch(() => ({ total: 0, nova: 0, em_analise: 0, aprovada: 0, implementada: 0, arquivada: 0 })),
      getAtualizacaoCadastralStats().catch(() => ({ ...EMPTY_CADASTRO_STATS })),
    ]);
    const pesquisa_nps_ti = { total: await countNpsTiRespostas().catch(() => 0) };
    res.json({
      ok: true,
      firewall,
      contratos,
      tess,
      solides,
      treinamento_ia,
      passivo_trabalhista,
      planejamento_ferias,
      assembleia_fim_ano,
      cultura,
      ideias,
      atualizacao_cadastral,
      pesquisa_nps_ti,
      filterOptions,
      unidades_validas: UNIDADES_VALIDAS,
      setores_validos: SETORES_VALIDOS,
      revendas_validas: REVENDAS_CONTRATOS_VALIDAS,
      setores_contratos_validos: SETORES_CONTRATOS_VALIDOS,
      generated_at: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[dashboard/summary] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao carregar indicadores.' });
  }
});

/* ── Solicitacoes de firewall ── */
app.get('/api/dashboard/firewall', requireRole(['admin']), async (req, res) => {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const pageSize = Math.min(Math.max(Number(req.query.pageSize) || 25, 1), 200);
    const { rows, total } = await listFirewallRequests({
      status: req.query.status, unidade: req.query.unidade, setor: req.query.setor,
      search: req.query.search, from: req.query.from, to: req.query.to,
      limit: pageSize, offset: (page - 1) * pageSize,
    });
    res.json({ ok: true, rows, total, page, pageSize });
  } catch (err) {
    console.error('[dashboard/firewall] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao listar solicitacoes.' });
  }
});
app.get('/api/dashboard/firewall/:id', requireRole(['admin']), async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ ok: false, error: 'ID invalido.' });
  const row = await findRequestById(id).catch(() => null);
  if (!row) return res.status(404).json({ ok: false, error: 'Solicitacao nao encontrada.' });
  res.json({ ok: true, row });
});
app.post('/api/dashboard/firewall/:id/approve', requireRole(['admin']), async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ ok: false, error: 'ID invalido.' });
  try {
    const request = await findRequestById(id);
    if (!request) return res.status(404).json({ ok: false, error: 'Solicitacao nao encontrada.' });
    if (request.status !== 'pending') return res.status(409).json({ ok: false, error: 'Solicitacao ja foi processada.' });
    await approveRequest(id);
    sendApprovedEmail({ id, data: request }).catch((err) => console.error('[dashboard approve] falha email:', err));
    res.json({ ok: true, status: 'approved' });
  } catch (err) {
    console.error('[dashboard approve] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao aprovar a solicitacao.' });
  }
});
app.post('/api/dashboard/firewall/:id/reject', requireRole(['admin']), async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ ok: false, error: 'ID invalido.' });
  const motivo = String((req.body || {}).motivo || '').trim().slice(0, 1000);
  if (!motivo) return res.status(400).json({ ok: false, error: 'Informe o motivo da reprovacao.' });
  try {
    const request = await findRequestById(id);
    if (!request) return res.status(404).json({ ok: false, error: 'Solicitacao nao encontrada.' });
    if (request.status !== 'pending') return res.status(409).json({ ok: false, error: 'Solicitacao ja foi processada.' });
    await rejectRequest(id, motivo);
    sendRejectedEmail({ id, data: request, motivo }).catch((err) => console.error('[dashboard reject] falha email:', err));
    res.json({ ok: true, status: 'rejected' });
  } catch (err) {
    console.error('[dashboard reject] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao reprovar a solicitacao.' });
  }
});

/* ── Contratos ── */
app.get('/api/dashboard/contratos', requireRole(['admin']), async (req, res) => {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const pageSize = Math.min(Math.max(Number(req.query.pageSize) || 25, 1), 200);
    const { rows, total } = await listContracts({
      setor: req.query.setor, revenda: req.query.revenda, vigencia: req.query.vigencia,
      search: req.query.search, limit: pageSize, offset: (page - 1) * pageSize,
    });
    res.json({ ok: true, rows, total, page, pageSize });
  } catch (err) {
    console.error('[dashboard/contratos] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao listar contratos.' });
  }
});
app.get('/api/dashboard/contratos/:id', requireRole(['admin']), async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ ok: false, error: 'ID invalido.' });
  try {
    const row = await getContractById(id);
    if (!row) return res.status(404).json({ ok: false, error: 'Contrato nao encontrado.' });
    const arquivos = await listContractFiles(id);
    res.json({ ok: true, row, arquivos });
  } catch (err) {
    console.error('[dashboard/contrato] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao carregar o contrato.' });
  }
});
app.get('/api/dashboard/contratos/file/:fileId', requireRole(['admin']), async (req, res) => {
  const fileId = Number(req.params.fileId);
  if (!fileId) return res.status(400).send('Parametro invalido.');
  const file = await getContractFileById(fileId).catch(() => null);
  if (!file) return res.status(404).send('Arquivo nao encontrado.');
  const filename = encodeURIComponent(file.arquivo_nome || `contrato-${fileId}.pdf`);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${filename}"`);
  res.send(file.arquivo_dados);
});

app.patch('/api/dashboard/contratos/:id/status', requireRole(['admin']), async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ ok: false, error: 'ID invalido.' });
  const status = String((req.body && req.body.status) || '').toLowerCase().trim();
  if (!['ativo', 'cancelado'].includes(status)) {
    return res.status(400).json({ ok: false, error: 'Status invalido. Valores permitidos: ativo, cancelado.' });
  }
  try {
    const updated = await updateContractStatus(id, status);
    if (!updated) return res.status(404).json({ ok: false, error: 'Contrato nao encontrado.' });
    return res.json({ ok: true, id: updated.id, status: updated.status });
  } catch (err) {
    console.error('[dashboard/contratos/status] erro:', err);
    return res.status(500).json({ ok: false, error: 'Erro ao atualizar status do contrato.' });
  }
});

/* ── Exportacao CSV ── */
app.get('/api/dashboard/export/firewall.csv', requireRole(['admin']), async (req, res) => {
  try {
    const { rows } = await listFirewallRequests({
      status: req.query.status, unidade: req.query.unidade, setor: req.query.setor,
      search: req.query.search, from: req.query.from, to: req.query.to, limit: 50000, offset: 0,
    });
    const statusLabel = { pending: 'Pendente', approved: 'Aprovada', rejected: 'Reprovada' };
    sendCsv(res, 'solicitacoes-firewall', [
      { label: 'Protocolo', get: (r) => '#' + String(r.id).padStart(5, '0') },
      { label: 'Data', get: (r) => formatDateTimeBr(r.created_at) },
      { label: 'Status', get: (r) => statusLabel[r.status] || r.status },
      { label: 'Nome', get: (r) => r.nome_completo },
      { label: 'CPF', get: (r) => r.cpf },
      { label: 'E-mail', get: (r) => r.email },
      { label: 'Unidade', get: (r) => r.unidade },
      { label: 'Setor', get: (r) => r.setor },
      { label: 'Cargo', get: (r) => r.cargo },
      { label: 'Funcao', get: (r) => r.funcao },
      { label: 'URLs', get: (r) => (r.urls || []).join(' | ') },
      { label: 'Justificativa', get: (r) => r.justificativa },
      { label: 'Motivo reprovacao', get: (r) => r.motivo_reprovacao || '' },
      { label: 'Resolvido em', get: (r) => formatDateTimeBr(r.resolved_at) },
    ], rows);
  } catch (err) {
    console.error('[export/firewall] erro:', err);
    res.status(500).send('Erro ao exportar.');
  }
});
app.get('/api/dashboard/export/contratos.csv', requireRole(['admin']), async (req, res) => {
  try {
    const { rows } = await listContracts({
      setor: req.query.setor, revenda: req.query.revenda, vigencia: req.query.vigencia,
      search: req.query.search, limit: 50000, offset: 0,
    });
    sendCsv(res, 'contratos', [
      { label: 'Protocolo', get: (r) => '#' + String(r.id).padStart(5, '0') },
      { label: 'Status', get: (r) => (r.status === 'cancelado' ? 'Cancelado' : 'Ativo') },
      { label: 'Cadastrado em', get: (r) => formatDateTimeBr(r.created_at) },
      { label: 'Revenda', get: (r) => r.revenda },
      { label: 'Razao Social', get: (r) => r.razao_social },
      { label: 'CNPJ', get: (r) => r.cnpj },
      { label: 'Contato', get: (r) => r.pessoa_contato },
      { label: 'Telefone', get: (r) => r.telefone },
      { label: 'Setor', get: (r) => r.setor },
      { label: 'Dono do Servico', get: (r) => r.dono_servico },
      { label: 'Vigencia Inicio', get: (r) => formatIsoDateBr(r.vigencia_inicio) },
      { label: 'Vigencia Fim', get: (r) => formatIsoDateBr(r.vigencia_fim) },
      { label: 'Dias Restantes', get: (r) => (r.dias_restantes === null || r.dias_restantes === undefined ? '' : r.dias_restantes) },
      { label: 'Arquivos', get: (r) => r.arquivos_count },
    ], rows);
  } catch (err) {
    console.error('[export/contratos] erro:', err);
    res.status(500).send('Erro ao exportar.');
  }
});
app.get('/api/dashboard/export/contratos.zip', requireRole(['admin']), async (req, res) => {
  try {
    const { rows } = await listContracts({
      setor: req.query.setor, revenda: req.query.revenda, vigencia: req.query.vigencia,
      search: req.query.search, limit: 50000, offset: 0,
    });
    const entries = [];
    for (const contract of rows) {
      if (!contract.arquivos_count) continue;
      entries.push({ contract, files: await listContractFiles(contract.id) });
    }
    if (!entries.length) return res.status(404).send('Nenhum arquivo de contrato encontrado para os filtros atuais.');

    const safeName = (value, fallback) => {
      const cleaned = String(value || '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').replace(/ \./g, '.').trim().slice(0, 80);
      return cleaned || fallback;
    };
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="contratos-${stamp}.zip"`);

    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('error', (err) => {
      console.error('[export/contratos.zip] erro no zip:', err);
      res.destroy(err);
    });
    res.on('close', () => { if (!res.writableFinished) archive.abort(); });
    archive.pipe(res);

    // Um arquivo por vez para nao carregar todos os PDFs na memoria.
    for (const { contract, files } of entries) {
      const folder = `${String(contract.id).padStart(5, '0')} - ${safeName(contract.razao_social, 'contrato')}`;
      const used = new Set();
      for (const meta of files) {
        const file = await getContractFileById(meta.id);
        if (!file) continue;
        let name = safeName(file.arquivo_nome, `contrato-${file.id}.pdf`);
        if (used.has(name.toLowerCase())) {
          const dot = name.lastIndexOf('.');
          const base = dot > 0 ? name.slice(0, dot) : name;
          const ext = dot > 0 ? name.slice(dot) : '';
          name = `${base} (${file.id})${ext}`;
        }
        used.add(name.toLowerCase());
        archive.append(file.arquivo_dados, { name: `${folder}/${name}` });
      }
    }
    await archive.finalize();
  } catch (err) {
    console.error('[export/contratos.zip] erro:', err);
    if (!res.headersSent) res.status(500).send('Erro ao exportar.');
    else res.destroy(err);
  }
});

/* ── Dashboard Imersão Tess ── */
app.get('/api/dashboard/imersao-tess', requireRole(['admin']), async (req, res) => {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const pageSize = Math.min(Math.max(Number(req.query.pageSize) || 25, 1), 200);
    const { rows, total } = await listImersaoTessRequests({
      setor: req.query.setor, revenda: req.query.revenda,
      search: req.query.search, limit: pageSize, offset: (page - 1) * pageSize,
    });
    res.json({ ok: true, rows, total, page, pageSize });
  } catch (err) {
    console.error('[dashboard/imersao-tess] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao listar inscricoes da Imersao Tess.' });
  }
});

app.get('/api/dashboard/export/imersao-tess.csv', requireRole(['admin']), async (req, res) => {
  try {
    const { rows } = await listImersaoTessRequests({
      setor: req.query.setor, revenda: req.query.revenda,
      search: req.query.search, limit: 50000, offset: 0,
    });
    sendCsv(res, 'inscritos-imersao-tess', [
      { label: 'Inscricao', get: (r) => '#IM-' + String(r.id).padStart(5, '0') },
      { label: 'Data', get: (r) => formatDateTimeBr(r.created_at) },
      { label: 'Nome', get: (r) => r.nome },
      { label: 'E-mail', get: (r) => r.email },
      { label: 'Telefone', get: (r) => r.telefone },
      { label: 'Setor', get: (r) => r.setor },
      { label: 'Revenda', get: (r) => r.revenda },
    ], rows);
  } catch (err) {
    console.error('[export/imersao-tess] erro:', err);
    res.status(500).send('Erro ao exportar inscritos.');
  }
});

/* ── Dashboard Treinamento Sólides ── */
app.get('/api/dashboard/solides', requireRole(['admin']), async (req, res) => {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const pageSize = Math.min(Math.max(Number(req.query.pageSize) || 25, 1), 200);
    const [listResult, stats] = await Promise.all([
      listSolidesColaboradores({
        status: req.query.status,
        setor: req.query.setor,
        unidade: req.query.unidade,
        cargo: req.query.cargo,
        search: req.query.search,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      }),
      getSolidesStats(),
    ]);

    res.json({
      ok: true,
      rows: listResult.rows,
      total: listResult.total,
      page,
      pageSize,
      stats,
    });
  } catch (err) {
    console.error('[dashboard/solides] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao listar colaboradores do treinamento Sólides.' });
  }
});

app.post('/api/dashboard/solides/toggle-permission', requireRole(['admin']), async (req, res) => {
  const cpf = onlyDigits(req.body ? req.body.cpf : '');
  const permitido = Boolean(req.body && req.body.permitido);
  if (!cpf || cpf.length !== 11) {
    return res.status(400).json({ ok: false, error: 'CPF inválido.' });
  }
  try {
    const result = await toggleSolidesPermissao(cpf, permitido);
    res.json({ ok: true, result });
  } catch (err) {
    console.error('[dashboard/solides/toggle-permission] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao alterar permissão.' });
  }
});

app.post('/api/dashboard/solides/bulk-permission', requireRole(['admin']), async (req, res) => {
  const cpfs = Array.isArray(req.body ? req.body.cpfs : null) ? req.body.cpfs : [];
  const permitido = Boolean(req.body && req.body.permitido);
  if (!cpfs.length) {
    return res.status(400).json({ ok: false, error: 'Nenhum CPF informado.' });
  }
  try {
    const result = await bulkSetSolidesPermissoes(cpfs, permitido);
    res.json({ ok: true, count: result.count });
  } catch (err) {
    console.error('[dashboard/solides/bulk-permission] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao aplicar permissões em lote.' });
  }
});

app.get('/api/dashboard/export/solides.csv', requireRole(['admin']), async (req, res) => {
  try {
    const { rows } = await listSolidesColaboradores({
      status: req.query.status,
      setor: req.query.setor,
      unidade: req.query.unidade,
      cargo: req.query.cargo,
      search: req.query.search,
      limit: 50000,
      offset: 0,
    });

    sendCsv(res, 'treinamento-solides-gestao-ponto', [
      { label: 'Protocolo', get: (r) => r.assinado ? '#TS-' + String(r.id).padStart(5, '0') : '' },
      { label: 'CPF', get: (r) => formatCpf(r.cpf) },
      { label: 'Nome do Colaborador', get: (r) => r.nome_completo },
      { label: 'Permissao', get: (r) => r.permitido ? 'Habilitado' : 'Nao Habilitado' },
      { label: 'Status Assinatura', get: (r) => r.assinado ? 'Assinado' : 'Pendente' },
      { label: 'Data Assinatura', get: (r) => r.assinado_em ? formatDateTimeBr(r.assinado_em) : '' },
      { label: 'Cargo', get: (r) => r.cargo || '' },
      { label: 'Setor', get: (r) => r.setor || '' },
      { label: 'Unidade', get: (r) => r.unidade || '' },
      { label: 'IP Assinatura', get: (r) => r.ip || '' },
    ], rows);
  } catch (err) {
    console.error('[export/solides] erro:', err);
    res.status(500).send('Erro ao exportar.');
  }
});

/* ── Dashboard Treinamento IA, LGPD e Intranet ── */
app.get('/api/dashboard/treinamento-ia', requireRole(['admin']), async (req, res) => {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const pageSize = Math.min(Math.max(Number(req.query.pageSize) || 25, 1), 200);
    const [listResult, stats] = await Promise.all([
      listIaColaboradores({
        status: req.query.status,
        setor: req.query.setor,
        unidade: req.query.unidade,
        cargo: req.query.cargo,
        search: req.query.search,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      }),
      getIaStats(),
    ]);

    res.json({
      ok: true,
      rows: listResult.rows,
      total: listResult.total,
      page,
      pageSize,
      stats,
    });
  } catch (err) {
    console.error('[dashboard/treinamento-ia] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao listar colaboradores do treinamento de IA.' });
  }
});

app.post('/api/dashboard/treinamento-ia/toggle-permission', requireRole(['admin']), async (req, res) => {
  const cpf = onlyDigits(req.body ? req.body.cpf : '');
  const permitido = Boolean(req.body && req.body.permitido);
  if (!cpf || cpf.length !== 11) {
    return res.status(400).json({ ok: false, error: 'CPF inválido.' });
  }
  try {
    const result = await toggleIaPermissao(cpf, permitido);
    res.json({ ok: true, result });
  } catch (err) {
    console.error('[dashboard/treinamento-ia/toggle-permission] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao alterar permissão.' });
  }
});

app.post('/api/dashboard/treinamento-ia/bulk-permission', requireRole(['admin']), async (req, res) => {
  const cpfs = Array.isArray(req.body ? req.body.cpfs : null) ? req.body.cpfs : [];
  const permitido = Boolean(req.body && req.body.permitido);
  if (!cpfs.length) {
    return res.status(400).json({ ok: false, error: 'Nenhum CPF informado.' });
  }
  try {
    const result = await bulkSetIaPermissoes(cpfs, permitido);
    res.json({ ok: true, count: result.count });
  } catch (err) {
    console.error('[dashboard/treinamento-ia/bulk-permission] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao aplicar permissões em lote.' });
  }
});

app.get('/api/dashboard/export/treinamento-ia.csv', requireRole(['admin']), async (req, res) => {
  try {
    const { rows } = await listIaColaboradores({
      status: req.query.status,
      setor: req.query.setor,
      unidade: req.query.unidade,
      cargo: req.query.cargo,
      search: req.query.search,
      limit: 50000,
      offset: 0,
    });

    sendCsv(res, 'treinamento-ia-lgpd-intranet', [
      { label: 'Protocolo', get: (r) => r.assinado ? '#TIA-' + String(r.id).padStart(5, '0') : '' },
      { label: 'CPF', get: (r) => formatCpf(r.cpf) },
      { label: 'Nome do Colaborador', get: (r) => r.nome_completo },
      { label: 'Permissao', get: (r) => r.permitido ? 'Habilitado' : 'Nao Habilitado' },
      { label: 'Status Assinatura', get: (r) => r.assinado ? 'Assinado' : 'Pendente' },
      { label: 'Data Assinatura', get: (r) => r.assinado_em ? formatDateTimeBr(r.assinado_em) : '' },
      { label: 'Cargo', get: (r) => r.cargo || '' },
      { label: 'Setor', get: (r) => r.setor || '' },
      { label: 'Unidade', get: (r) => r.unidade || '' },
      { label: 'IP Assinatura', get: (r) => r.ip || '' },
    ], rows);
  } catch (err) {
    console.error('[export/treinamento-ia] erro:', err);
    res.status(500).send('Erro ao exportar.');
  }
});

/* ── Termos de ciencia com lista de habilitados ──
 * Pagina publica (consulta CPF + assinatura) e APIs do painel para um termo
 * criado com createTermoComHabilitados (db.js). Somente CPFs habilitados no
 * painel conseguem assinar.
 */
function registerTermoComHabilitados({
  slug, aliases = [], termo, nome, naoHabilitadoMsg,
  aceiteMsg = 'É necessário declarar ciência dos pontos apresentados para assinar.',
  csvNome = `treinamento-${slug}`,
}) {
  app.get([`/${slug}`, ...aliases], (_req, res) => {
    res.sendFile(path.join(__dirname, 'public', `${slug}.html`));
  });

  // Limite mais alto que os demais: a turma costuma assinar ao mesmo tempo, da
  // mesma rede da unidade (mesmo IP).
  app.post(`/api/${slug}/check-cpf`, antiBotRateLimiter({ maxPerMinute: 60, cooldownMinutes: 2 }), async (req, res) => {
    const verification = verifySecurityChallenge(req);
    if (!verification.ok) {
      return res.status(403).json(verification);
    }

    const cpfDigits = onlyDigits(req.body ? req.body.cpf : '');
    if (!cpfDigits) {
      return res.status(400).json({ ok: false, error: 'Informe o número do CPF.' });
    }
    if (!isValidCpf(cpfDigits)) {
      return res.status(400).json({ ok: false, error: 'Número de CPF inválido.' });
    }

    try {
      const colab = await termo.findByCpf(cpfDigits);
      if (!colab) {
        return res.status(404).json({
          ok: false,
          not_found: true,
          error: 'CPF não localizado no cadastro da Revalle. Verifique o número digitado ou contate o setor de TI / RH.',
        });
      }

      // Quem ja assinou sempre consegue rever o comprovante.
      if (!colab.assinado && colab.inativo) {
        return res.status(403).json({
          ok: false,
          inativo: true,
          error: 'Seu cadastro consta como inativo no sistema da Revalle. O acesso é restrito a colaboradores ativos.',
        });
      }
      if (!colab.assinado && !colab.permitido) {
        return res.status(403).json({ ok: false, not_permitted: true, error: naoHabilitadoMsg });
      }

      return res.json({
        ok: true,
        colaborador: {
          id: colab.id,
          cpf: colab.cpf,
          nome_completo: colab.nome_completo,
          cargo: colab.cargo,
          setor: colab.setor,
          unidade: colab.unidade,
          assinado: colab.assinado,
          assinado_em: colab.assinado_em,
          protocolo: colab.protocolo,
        },
      });
    } catch (err) {
      console.error(`[${slug}/check-cpf] erro:`, err);
      return res.status(500).json({ ok: false, error: 'Erro interno ao consultar CPF. Tente novamente.' });
    }
  });

  app.post(`/api/${slug}/assinar`, async (req, res) => {
    const cpfDigits = onlyDigits(req.body ? req.body.cpf : '');
    if (!cpfDigits || !isValidCpf(cpfDigits)) {
      return res.status(400).json({ ok: false, error: 'CPF inválido.' });
    }
    if (!(req.body && req.body.aceitou_termos)) {
      return res.status(400).json({ ok: false, error: aceiteMsg });
    }

    try {
      const colab = await termo.findByCpf(cpfDigits);
      if (!colab) {
        return res.status(404).json({ ok: false, error: 'Colaborador não encontrado.' });
      }
      if (colab.assinado) {
        return res.status(409).json({
          ok: false,
          already_signed: true,
          error: 'Este termo já foi assinado anteriormente.',
          assinado_em: colab.assinado_em,
          protocolo: colab.protocolo,
        });
      }
      if (colab.inativo || !colab.permitido) {
        return res.status(403).json({ ok: false, error: 'Colaborador não está habilitado para assinar este termo.' });
      }

      const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').slice(0, 45);
      const signed = await termo.assinar(cpfDigits, ip);
      if (!signed) {
        return res.status(409).json({ ok: false, already_signed: true, error: 'Este termo já foi assinado anteriormente.' });
      }

      return res.json({
        ok: true,
        protocolo: signed.protocolo,
        nome_completo: signed.nome_completo,
        assinado_em: signed.assinado_em,
      });
    } catch (err) {
      console.error(`[${slug}/assinar] erro:`, err);
      return res.status(500).json({ ok: false, error: 'Erro ao registrar assinatura. Tente novamente.' });
    }
  });

  const filtersFrom = (query) => ({
    status: query.status,
    setor: query.setor,
    unidade: query.unidade,
    cargo: query.cargo,
    search: query.search,
  });

  app.get(`/api/dashboard/${slug}`, requireRole(['admin']), async (req, res) => {
    try {
      const page = Math.max(Number(req.query.page) || 1, 1);
      const pageSize = Math.min(Math.max(Number(req.query.pageSize) || 25, 1), 200);
      const result = await termo.list({ ...filtersFrom(req.query), limit: pageSize, offset: (page - 1) * pageSize });
      res.json({ ok: true, rows: result.rows, total: result.total, page, pageSize, stats: result.stats });
    } catch (err) {
      console.error(`[dashboard/${slug}] erro:`, err);
      res.status(500).json({ ok: false, error: `Erro ao listar colaboradores do termo ${nome}.` });
    }
  });

  // Termo aberto a todos os ativos: sem rotas de permissao.
  if (!termo.aberto) {
  app.post(`/api/dashboard/${slug}/toggle-permission`, requireRole(['admin']), async (req, res) => {
    const cpf = onlyDigits(req.body ? req.body.cpf : '');
    const permitido = Boolean(req.body && req.body.permitido);
    if (!cpf || cpf.length !== 11) {
      return res.status(400).json({ ok: false, error: 'CPF inválido.' });
    }
    try {
      const result = await termo.togglePermissao(cpf, permitido);
      res.json({ ok: true, result });
    } catch (err) {
      console.error(`[dashboard/${slug}/toggle-permission] erro:`, err);
      res.status(500).json({ ok: false, error: 'Erro ao alterar permissão.' });
    }
  });

  // Aceita tanto a selecao da tabela quanto uma lista de CPFs colada no painel.
  app.post(`/api/dashboard/${slug}/bulk-permission`, requireRole(['admin']), async (req, res) => {
    const cpfs = Array.isArray(req.body ? req.body.cpfs : null) ? req.body.cpfs.map(onlyDigits) : [];
    const permitido = Boolean(req.body && req.body.permitido);
    const validos = cpfs.filter((c) => c.length === 11 && isValidCpf(c));
    const invalidos = cpfs.filter((c) => c && !(c.length === 11 && isValidCpf(c)));
    if (!validos.length) {
      return res.status(400).json({ ok: false, error: 'Nenhum CPF válido informado.', invalidos });
    }
    try {
      const result = await termo.bulkSetPermissoes(validos, permitido);
      res.json({ ok: true, count: result.count, nao_encontrados: result.nao_encontrados, invalidos });
    } catch (err) {
      console.error(`[dashboard/${slug}/bulk-permission] erro:`, err);
      res.status(500).json({ ok: false, error: 'Erro ao aplicar permissões em lote.' });
    }
  });
  }

  app.get(`/api/dashboard/export/${slug}.csv`, requireRole(['admin']), async (req, res) => {
    try {
      const { rows } = await termo.list({ ...filtersFrom(req.query), limit: 50000, offset: 0 });
      sendCsv(res, csvNome, [
        { label: 'Protocolo', get: (r) => r.assinado ? termo.protocolo(r.id) : '' },
        { label: 'CPF', get: (r) => formatCpf(r.cpf) },
        { label: 'Nome do Colaborador', get: (r) => r.nome_completo },
        ...(termo.aberto ? [] : [{ label: 'Permissao', get: (r) => r.permitido ? 'Habilitado' : 'Nao Habilitado' }]),
        { label: 'Status Assinatura', get: (r) => r.assinado ? 'Assinado' : 'Pendente' },
        { label: 'Data Assinatura', get: (r) => r.assinado_em ? formatDateTimeBr(r.assinado_em) : '' },
        { label: 'Cargo', get: (r) => r.cargo || '' },
        { label: 'Setor', get: (r) => r.setor || '' },
        { label: 'Unidade', get: (r) => r.unidade || '' },
        { label: 'IP Assinatura', get: (r) => r.ip || '' },
      ], rows);
    } catch (err) {
      console.error(`[export/${slug}] erro:`, err);
      res.status(500).send('Erro ao exportar.');
    }
  });
}

registerTermoComHabilitados({
  slug: 'passivo-trabalhista',
  aliases: ['/treinamento-passivo-trabalhista'],
  termo: passivoTrabalhista,
  nome: 'Passivo Trabalhista',
  naoHabilitadoMsg: 'Este termo é destinado às lideranças convocadas para o Treinamento de Passivo Trabalhista e este CPF não está na lista. Se você participou do treinamento, procure o setor de RH / DP.',
});

registerTermoComHabilitados({
  slug: 'planejamento-ferias',
  aliases: ['/treinamento-planejamento-ferias', '/ferias'],
  termo: planejamentoFerias,
  nome: 'Planejamento de Férias',
  naoHabilitadoMsg: 'Este termo é destinado aos colaboradores convocados para o Treinamento de Planejamento de Férias e este CPF ainda não foi liberado. Se você participou do treinamento, procure o setor de RH / DP.',
});

// Proposta da assembleia: trabalho em 26 ou 27/12/2026 com compensacao em
// 04/01/2027. Aberto a todos os colaboradores ativos (sem lista de habilitados).
registerTermoComHabilitados({
  slug: 'assembleia-fim-de-ano',
  aliases: ['/assembleia', '/acordo-fim-de-ano'],
  termo: assembleiaFimAno,
  nome: 'Assembleia de Fim de Ano',
  naoHabilitadoMsg: 'Este CPF não está habilitado para assinar esta proposta. Procure o setor de RH / DP.',
  aceiteMsg: 'É necessário declarar que leu e concorda com a proposta para assinar.',
  csvNome: 'assembleia-fim-de-ano-assinaturas',
});

/* ── Atualização Cadastral Dashboard APIs ── */

function formatCelular(value) {
  const d = onlyDigits(value);
  if (d.length === 11) return d.replace(/(\d{2})(\d{5})(\d{4})/, '($1) $2-$3');
  return value || '';
}

app.get('/api/dashboard/atualizacao-cadastral', requireRole(['admin']), async (req, res) => {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const pageSize = Math.min(Math.max(Number(req.query.pageSize) || 25, 1), 200);
    const result = await listAtualizacaoCadastral({
      unidade: req.query.unidade,
      search: req.query.search,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });
    res.json({ ok: true, rows: result.rows, total: result.total, page, pageSize, stats: result.stats });
  } catch (err) {
    console.error('[dashboard/atualizacao-cadastral] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao listar atualizações cadastrais.' });
  }
});

app.get('/api/dashboard/export/atualizacao-cadastral.csv', requireRole(['admin']), async (req, res) => {
  try {
    const { rows } = await listAtualizacaoCadastral({
      unidade: req.query.unidade,
      search: req.query.search,
      limit: 50000,
      offset: 0,
    });
    sendCsv(res, 'atualizacao-cadastral-revalle', [
      { label: 'Protocolo', get: (r) => r.protocolo },
      { label: 'CPF', get: (r) => formatCpf(r.cpf) },
      { label: 'Nome do Colaborador', get: (r) => r.nome_colaborador },
      { label: 'E-mail Profissional', get: (r) => r.email_profissional },
      { label: 'Celular Corporativo', get: (r) => formatCelular(r.celular) },
      { label: 'Superior Direto', get: (r) => r.superior_direto },
      { label: 'Cargo', get: (r) => r.cargo || '' },
      { label: 'Setor', get: (r) => r.setor || '' },
      { label: 'Unidade', get: (r) => r.unidade || '' },
      { label: 'Primeiro Envio', get: (r) => formatDateTimeBr(r.created_at) },
      { label: 'Ultima Atualizacao', get: (r) => formatDateTimeBr(r.updated_at) },
    ], rows);
  } catch (err) {
    console.error('[export/atualizacao-cadastral] erro:', err);
    res.status(500).send('Erro ao exportar.');
  }
});

/* ── Pesquisa de NPS do TI Dashboard APIs ── */

// Indicadores a partir das respostas (ja filtradas): NPS geral e por
// unidade/cargo, media das notas por area e distribuicao de cada pergunta
// fechada. Percentuais de cada pergunta sao sobre quem a respondeu.
function resumoNpsTi(rows) {
  const geral = NPS_TI.calcularNps(rows.map((r) => r.nps));

  const porGrupo = (key) => {
    const grupos = new Map();
    for (const r of rows) {
      const g = r[key] || 'Não informado';
      if (!grupos.has(g)) grupos.set(g, []);
      grupos.get(g).push(r.nps);
    }
    return [...grupos.entries()]
      .map(([nome, notas]) => ({ nome, ...NPS_TI.calcularNps(notas) }))
      .sort((a, b) => b.total - a.total || a.nome.localeCompare(b.nome));
  };

  const matriz = NPS_TI.porId.notas_areas;
  const areas = matriz.itens.map((it) => {
    const notas = [];
    let nao_uso = 0;
    for (const r of rows) {
      const v = r.respostas && r.respostas.notas_areas ? r.respostas.notas_areas[it.id] : undefined;
      if (v === 'nao_uso') nao_uso++;
      else if (v != null) notas.push(Number(v));
    }
    const media = notas.length ? Math.round((notas.reduce((s, n) => s + n, 0) / notas.length) * 10) / 10 : null;
    return { id: it.id, label: it.l, media, respostas: notas.length, nao_uso };
  });

  const distribuicao = {};
  for (const p of NPS_TI.perguntas) {
    if (p.tipo !== 'unica' && p.tipo !== 'multi') continue;
    const contagem = Object.fromEntries(p.opcoes.map((o) => [o.v, 0]));
    let base = 0;
    for (const r of rows) {
      const v = r.respostas ? r.respostas[p.id] : undefined;
      if (v == null || (Array.isArray(v) && !v.length)) continue;
      base++;
      for (const x of Array.isArray(v) ? v : [v]) if (x in contagem) contagem[x]++;
    }
    distribuicao[p.id] = {
      base,
      opcoes: p.opcoes.map((o) => ({
        v: o.v, l: o.l, count: contagem[o.v],
        pct: base ? Math.round((contagem[o.v] / base) * 1000) / 10 : 0,
      })),
    };
  }

  return {
    total: rows.length,
    nps: geral,
    com_computador: rows.filter((r) => r.tem_computador).length,
    com_celular: rows.filter((r) => r.tem_celular).length,
    por_unidade: porGrupo('unidade'),
    por_cargo: porGrupo('cargo'),
    areas,
    distribuicao,
  };
}

function npsTiFilters(query) {
  return { unidade: query.unidade, cargo: query.cargo, setor: query.setor, search: query.search };
}

app.get('/api/dashboard/pesquisa-nps-ti', requireRole(['admin']), async (req, res) => {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const pageSize = Math.min(Math.max(Number(req.query.pageSize) || 25, 1), 200);
    const [rows, filtros] = await Promise.all([
      listNpsTiRespostas(npsTiFilters(req.query)),
      getNpsTiFilterOptions(),
    ]);
    res.json({
      ok: true,
      encerrada: PESQUISA_NPS_TI_ENCERRADA,
      stats: resumoNpsTi(rows),
      filtros,
      rows: rows.slice((page - 1) * pageSize, page * pageSize),
      total: rows.length,
      page,
      pageSize,
    });
  } catch (err) {
    console.error('[dashboard/pesquisa-nps-ti] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao carregar a Pesquisa de NPS do TI.' });
  }
});

app.get('/api/dashboard/export/pesquisa-nps-ti.csv', requireRole(['admin']), async (req, res) => {
  try {
    const rows = await listNpsTiRespostas(npsTiFilters(req.query));
    const cols = [
      { label: 'Data', get: (r) => formatDateTimeBr(r.created_at) },
      { label: 'CPF', get: (r) => formatCpf(r.cpf) },
      { label: 'Nome', get: (r) => r.nome_completo },
      { label: 'Unidade', get: (r) => r.unidade },
      { label: 'Cargo', get: (r) => r.cargo },
      { label: 'Setor', get: (r) => r.setor },
      { label: 'NPS (0-10)', get: (r) => r.nps },
      { label: 'Classificacao NPS', get: (r) => (r.nps >= 9 ? 'Promotor' : r.nps <= 6 ? 'Detrator' : 'Neutro') },
    ];
    for (const p of NPS_TI.perguntas) {
      if (p.id === 'nps') continue;
      if (p.tipo === 'matriz') {
        // Uma coluna por area, para dar para filtrar/somar na planilha.
        for (const it of p.itens) {
          cols.push({
            label: `${p.ref} ${it.l}`,
            get: (r) => {
              const v = r.respostas.notas_areas ? r.respostas.notas_areas[it.id] : undefined;
              return v == null ? '' : v === 'nao_uso' ? 'Nao uso' : v;
            },
          });
        }
      } else {
        cols.push({ label: `${p.ref} ${p.texto}`, get: (r) => NPS_TI.rotulo(p, r.respostas[p.id]) });
      }
    }
    sendCsv(res, 'pesquisa-nps-ti', cols, rows);
  } catch (err) {
    console.error('[export/pesquisa-nps-ti] erro:', err);
    res.status(500).send('Erro ao exportar.');
  }
});

/* ── Pesquisa de Cultura Dashboard APIs ── */

app.get('/api/dashboard/pesquisa-cultura', requireRole(['admin', 'mkt_cultura']), async (req, res) => {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const pageSize = Math.min(Math.max(Number(req.query.pageSize) || 25, 1), 100);

    const [listResult, stats] = await Promise.all([
      listPesquisaCulturaRespostas({
        unidade: req.query.unidade,
        area: req.query.area,
        tempo: req.query.tempo,
        search: req.query.search,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      }),
      getPesquisaCulturaStats(),
    ]);

    res.json({
      ok: true,
      rows: listResult.rows,
      total: listResult.total,
      page,
      pageSize,
      stats,
    });
  } catch (err) {
    console.error('[dashboard/pesquisa-cultura] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao listar respostas da pesquisa de cultura.' });
  }
});

app.get('/api/dashboard/pesquisa-cultura/:id', requireRole(['admin', 'mkt_cultura']), async (req, res) => {
  try {
    const resposta = await getPesquisaCulturaById(req.params.id);
    if (!resposta) return res.status(404).json({ ok: false, error: 'Resposta não encontrada.' });
    res.json({ ok: true, resposta });
  } catch (err) {
    console.error('[dashboard/pesquisa-cultura/:id] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao obter detalhes da resposta.' });
  }
});

app.get('/api/dashboard/export/pesquisa-cultura.csv', requireRole(['admin', 'mkt_cultura']), async (req, res) => {
  try {
    const { rows } = await listPesquisaCulturaRespostas({
      unidade: req.query.unidade,
      area: req.query.area,
      tempo: req.query.tempo,
      search: req.query.search,
      limit: 50000,
      offset: 0,
    });

    sendCsv(res, 'pesquisa-cultura-revalle-anonima', [
      { label: 'ID Resposta', get: (r) => '#' + String(r.id).padStart(5, '0') },
      { label: 'Data Envio', get: (r) => formatDateTimeBr(r.created_at) },
      { label: 'Unidade', get: (r) => r.unidade },
      { label: 'Área / Departamento', get: (r) => r.area_departamento },
      { label: 'Tempo de Empresa', get: (r) => r.tempo_empresa },
      { label: '1. O que faz querer continuar e pensar em sair', get: (r) => r.pesa_favor_contra },
      { label: '2. Futuro em 3 a 5 anos e o que teria de diferente', get: (r) => r.futuro_3_5_anos },
      { label: '3. Até 5 valores ou palavras do dia a dia', get: (r) => r.valores_empresa },
      { label: '4. O que não quer que mude nunca', get: (r) => r.nao_mudar_nunca },
      { label: '5. Dia difícil / motivo para continuar', get: (r) => r.dia_dificil_motivo },
      { label: '6. Espaço livre (algo que gostaria de dizer)', get: (r) => r.algo_sem_dizer },
      { label: '7. Liderança - Aprendizado ou desafio', get: (r) => r.lideranca_aprendizado_desafio },
      { label: '8. Liderança - Entrega e expectativa', get: (r) => r.lideranca_entrega_feedback },
      { label: '9. Liderança - Última conversa/feedback', get: (r) => r.lideranca_ultimo_feedback },
      { label: '10. Liderança - Exemplo e coerência', get: (r) => r.lideranca_exemplo_incoerencia },
      { label: '11. Liderança - O que mais gosta e o que mudaria', get: (r) => r.lideranca_gosta_mudar },
    ], rows);
  } catch (err) {
    console.error('[export/pesquisa-cultura] erro:', err);
    res.status(500).send('Erro ao exportar CSV.');
  }
});

app.get('/api/dashboard/pesquisa-cultura-adesao', requireRole(['admin', 'mkt_cultura']), async (req, res) => {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const pageSize = Math.min(Math.max(Number(req.query.pageSize) || 25, 1), 200);

    const result = await listPesquisaCulturaAdesao({
      status: req.query.status,
      unidade: req.query.unidade,
      setor: req.query.setor,
      cargo: req.query.cargo,
      search: req.query.search,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });

    res.json({
      ok: true,
      rows: result.rows,
      total: result.total,
      page,
      pageSize,
      stats: result.stats,
    });
  } catch (err) {
    console.error('[dashboard/pesquisa-cultura-adesao] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao listar adesão da pesquisa de cultura.' });
  }
});

app.get('/api/dashboard/export/pesquisa-cultura-adesao.csv', requireRole(['admin', 'mkt_cultura']), async (req, res) => {
  try {
    const { rows } = await listPesquisaCulturaAdesao({
      status: req.query.status,
      unidade: req.query.unidade,
      setor: req.query.setor,
      cargo: req.query.cargo,
      search: req.query.search,
      limit: 50000,
      offset: 0,
    });

    sendCsv(res, 'pesquisa-cultura-adesao-colaboradores', [
      { label: 'Status Adesao', get: (r) => r.participou ? 'Respondido' : 'Pendente (Nao respondeu)' },
      { label: 'Nome do Colaborador', get: (r) => r.nome_completo },
      { label: 'CPF', get: (r) => formatCpf(r.cpf) },
      { label: 'Unidade', get: (r) => r.unidade || '' },
      { label: 'Setor', get: (r) => r.setor || '' },
      { label: 'Cargo', get: (r) => r.cargo || '' },
    ], rows);
  } catch (err) {
    console.error('[export/pesquisa-cultura-adesao] erro:', err);
    res.status(500).send('Erro ao exportar CSV de adesão.');
  }
});

/* ── Ideias e Melhorias Dashboard APIs ── */

app.get('/api/dashboard/ideias-melhorias', requireRole(['admin', 'mkt_cultura']), async (req, res) => {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const pageSize = Math.min(Math.max(Number(req.query.pageSize) || 20, 1), 100);

    const result = await listIdeiasMelhorias({
      status: req.query.status,
      area: req.query.area,
      impacto: req.query.impacto,
      frequencia: req.query.frequencia,
      search: req.query.search,
      page,
      limit: pageSize,
    });

    res.json({
      ok: true,
      rows: result.ideias,
      total: result.total,
      page: result.page,
      pageSize: result.limit,
      totalPages: result.totalPages,
      stats: result.stats,
    });
  } catch (err) {
    console.error('[dashboard/ideias-melhorias] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao listar ideias e melhorias.' });
  }
});

app.get('/api/dashboard/ideias-melhorias/:id', requireRole(['admin', 'mkt_cultura']), async (req, res) => {
  try {
    const row = await getIdeiaMelhoriaById(req.params.id);
    if (!row) return res.status(404).json({ ok: false, error: 'Ideia não encontrada.' });
    res.json({ ok: true, row });
  } catch (err) {
    console.error('[dashboard/ideias-melhorias/:id] erro:', err);
    res.status(500).json({ ok: false, error: 'Erro ao carregar detalhes da ideia.' });
  }
});

app.patch('/api/dashboard/ideias-melhorias/:id/status', requireRole(['admin', 'mkt_cultura']), async (req, res) => {
  try {
    const { status, parecer } = req.body || {};
    const updated = await updateIdeiaMelhoriaStatus(req.params.id, status, parecer);
    if (!updated) return res.status(404).json({ ok: false, error: 'Ideia não encontrada.' });
    res.json({ ok: true, row: updated });
  } catch (err) {
    console.error('[dashboard/ideias-melhorias/status] erro:', err);
    res.status(400).json({ ok: false, error: err.message || 'Erro ao atualizar status da ideia.' });
  }
});

app.get('/api/dashboard/export/ideias-melhorias.csv', requireRole(['admin', 'mkt_cultura']), async (req, res) => {
  try {
    const result = await listIdeiasMelhorias({
      status: req.query.status,
      area: req.query.area,
      impacto: req.query.impacto,
      frequencia: req.query.frequencia,
      search: req.query.search,
      page: 1,
      limit: 10000,
    });

    sendCsv(res, 'ideias-e-melhorias-revalle', [
      { label: 'Protocolo', get: (r) => r.protocolo },
      { label: 'Data Envio', get: (r) => formatDateTimeBr(r.created_at) },
      { label: 'Status', get: (r) => (r.status || '').toUpperCase() },
      { label: 'CPF', get: (r) => formatCpf(r.cpf) },
      { label: 'Colaborador', get: (r) => r.nome_colaborador || '' },
      { label: 'Unidade', get: (r) => r.unidade || '' },
      { label: 'Cargo', get: (r) => r.cargo || '' },
      { label: 'Setor', get: (r) => r.setor || '' },
      { label: 'Área', get: (r) => r.area === 'Outra' ? `Outra (${r.area_outro || ''})` : r.area },
      { label: 'Processo', get: (r) => r.processo },
      { label: 'Problema / Dificuldade', get: (r) => r.problema },
      { label: 'Como é realizado hoje', get: (r) => r.como_realizado_hoje === 'Outro' ? `Outro (${r.como_realizado_outro || ''})` : r.como_realizado_hoje },
      { label: 'Ideia Resumida', get: (r) => r.ideia_resumo },
      { label: 'Principal Benefício', get: (r) => r.principal_beneficio === 'Outro' ? `Outro (${r.beneficio_outro || ''})` : r.principal_beneficio },
      { label: 'Frequência', get: (r) => r.frequencia },
      { label: 'Impacto', get: (r) => r.impacto },
      { label: 'Abrangência', get: (r) => r.abrangencia },
      { label: 'Existe sistema/planilha/dado', get: (r) => r.tem_sistema_dado === 'Sim' ? `Sim (${r.sistema_dado_qual || ''})` : r.tem_sistema_dado },
      { label: 'Solução Imaginada (Detalhes)', get: (r) => r.solucao_imaginada || '' },
      { label: 'Nome e Contato Opcional', get: (r) => r.contato_opcional || '' },
      { label: 'Parecer da Gestão', get: (r) => r.parecer_gestao || '' },
      { label: 'Última Atualização', get: (r) => formatDateTimeBr(r.updated_at) },
    ], result.ideias);
  } catch (err) {
    console.error('[export/ideias-melhorias] erro:', err);
    res.status(500).send('Erro ao exportar CSV.');
  }
});

const solidesSync = require('./solides-rotas').registerSolidesSync(app, { requireRole, db: require('./db') });

app.use((_req, res) => res.status(404).json({ ok: false, errors: ['Rota nao encontrada.'] }));

(async () => {
  try {
    await initDb();
    await ensureDefaultAdminUser(DASHBOARD_PASSWORD);
    solidesSync.start();
    app.listen(PORT, '0.0.0.0', () => console.log(`[server] rodando em 0.0.0.0:${PORT}`));
  } catch (err) {
    console.error('[server] falha ao iniciar:', err);
    process.exit(1);
  }
})();

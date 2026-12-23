# CLAUDE.md — Formulários Revalle

Portal de formulários públicos internos da **Revalle** (distribuidora) + painel administrativo `/dashboard`.
Começou como formulário de desbloqueio de sites no firewall e hoje reúne vários módulos (ver abaixo).
Repositório: `github.com/enzononato/revalle-firewall-form` — branch principal `main`.
Produção: EasyPanel (Docker) em `https://agente-revalle-firewall-form.tj0vdr.easypanel.host`.

> O `README.md` está desatualizado (descreve só o formulário de firewall). Este arquivo é a referência atual.

## Stack

- **Backend:** Node.js ≥ 20 + Express 4 (CommonJS, sem framework extra, sem TypeScript, sem build).
- **Frontend:** HTML/CSS/JS puro em `public/` (sem bundler). Chart.js via CDN no dashboard; fontes Google.
- **Banco:** PostgreSQL via `pg` (SQL escrito à mão, sem ORM). As tabelas próprias são criadas/migradas no boot por `initDb()` em `db.js` (`CREATE TABLE IF NOT EXISTS` + `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`). Não há pasta de migrations.
- **E-mail:** `nodemailer` via SMTP do cPanel da Revalle.
- **Uploads:** `multer` em memória; PDFs de contratos ficam **dentro do Postgres** (`contract_files`, bytea).
- **ZIP:** `archiver` (export de contratos em streaming).
- **Deploy:** `Dockerfile` (node:20-alpine) → EasyPanel faz build a partir do push no GitHub.

## Instalar / rodar / testar

```bash
npm install
cp .env.example .env      # preencher valores (ver seção de variáveis)
npm run dev               # node --env-file=.env --watch server.js  → http://localhost:3000
npm start                 # produção (lê env do ambiente, não do .env)
```

- O servidor **sai com erro** se `DATABASE_URL` não estiver definida ou se o Postgres não responder no boot.
- **Testes:** `npm test` (`node --test test/`, sem rede; os de banco criam e apagam o database `forms_solides_teste` em `postgresql://postgres:postgres@localhost:5433/`, ou em `TEST_PG_ADMIN_URL`). Não há lint. Verificação mínima: `node --check server.js db.js mailer.js security.js solides.js` e testar as rotas manualmente (curl ou navegador). `GET /api/health` → `{ ok: true }`.
- Dashboard: `/dashboard/login`. No primeiro boot com banco vazio é criado o usuário `admin@revalle.com.br` com a senha = `DASHBOARD_PASSWORD`.

### Rodando na nuvem (Claude Code web / celular)

O banco de produção **não é acessível** de fora da VPS. Para rodar, suba um Postgres descartável no sandbox:

```bash
# opção 1 (apt)
sudo apt-get update && sudo apt-get install -y postgresql && sudo service postgresql start
sudo -u postgres psql -c "ALTER USER postgres PASSWORD 'postgres';" -c "CREATE DATABASE revalle;"
# opção 2 (docker, se disponível)
docker run -d --name pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=revalle -p 5432:5432 postgres:16

# .env mínimo para dev local
DATABASE_URL=postgres://postgres:postgres@localhost:5432/revalle
PGSSL=false
DASHBOARD_PASSWORD=dev123
APP_URL=http://localhost:3000
# deixe SMTP_PASS vazio → e-mails são só logados no console, não enviados
```

Os formulários que validam CPF (Sólides, Treinamento IA, Pesquisa de Cultura, Ideias, Atualização Cadastral) leem a base de colaboradores. **Sem `SOLIDES_TOKEN`** (nuvem/dev) nada é sincronizado e a fonte cai para a tabela legada; para testar, crie uma versão fake dela (ou insira linhas direto em `colaboradores_solides` e grave `ultimo_sucesso` em `solides_sync_status`):

```sql
CREATE TABLE "colaboradores-revalle" (cpf text, nome text, cargo text, setor text, unidade text, status text);
INSERT INTO "colaboradores-revalle" VALUES ('12345678909','Fulano de Tal','Analista','TI','Revalle Juazeiro','ativo');
```

## Estrutura

```
server.js        # TUDO de HTTP: rotas públicas, APIs, auth/RBAC do dashboard, validações, CSV/ZIP (~2.1k linhas)
db.js            # pool pg, initDb() (schema + migrações), todas as queries, detecção dinâmica da tabela de colaboradores
mailer.js        # templates HTML e envio de e-mails (TI, aprovação/reprovação, contratos)
security.js      # anti-bot: tokens HMAC, desafio PoW, honeypot, rate limit por IP, biometria comportamental
views/           # dashboard.html, login.html (servidos por rota, protegidos)
public/          # páginas públicas + JS/CSS de cada módulo (index = firewall)
  dashboard.js / dashboard.css   # SPA do painel (todas as abas)
Dockerfile, .dockerignore
```

### Módulos (página pública → tabela)

| Módulo | Rota pública | Tabelas |
|---|---|---|
| Desbloqueio de sites (firewall) | `/` | `firewall_requests` (aprovar/reprovar por link de e-mail `/api/approve|reject/:token` ou pelo painel) |
| Contratos | `/contratos` | `contract_requests`, `contract_files` (PDFs) |
| Imersão TESS | `/imersao-tess-form` | `imersao_tess_requests` |
| Treinamento Sólides (ponto) | `/treinamento-solides` | `solides_treinamento_assinaturas`, `solides_treinamento_permissoes` |
| Treinamento IA / LGPD / Intranet | `/treinamento-ia` (`/termo-ia`, `/treinamento-ia-intranet`) | `treinamento_ia_assinaturas`, `treinamento_ia_permissoes` |
| Treinamento Passivo Trabalhista (só lideranças habilitadas) | `/passivo-trabalhista` | `passivo_trabalhista_assinaturas`, `passivo_trabalhista_permissoes` (protocolo `#PTR`) |
| Treinamento Planejamento de Férias (só colaboradores habilitados) | `/planejamento-ferias` (`/ferias`) | `planejamento_ferias_assinaturas`, `planejamento_ferias_permissoes` (protocolo `#PFE`) |
| Assembleia Fim de Ano — "li e concordo" com trabalho em 26 ou 27/12/2026 e compensação em 04/01/2027 (aberto a todos os ativos) | `/assembleia-fim-de-ano` (`/assembleia`, `/acordo-fim-de-ano`) | `assembleia_fim_ano_assinaturas` (protocolo `#AFA`, sem tabela de permissões) |

**Termos de ciência com lista de habilitados** (Passivo, Férias): novo termo = tabelas em `initDb()` + `createTermoComHabilitados` (`db.js`) + `registerTermoComHabilitados` (`server.js`, registra página e APIs) + `public/<slug>.html` usando `public/termo-assinatura.js` (configurado por `data-termo-api`/`data-termo-nome` no `<body>`) + entrada em `TERMO_TABS` (`public/dashboard.js`) e seção `view-<aba>` com ids de prefixo próprio em `views/dashboard.html` + chave no `/api/dashboard/summary`. CPFs são liberados no painel (toggle, seleção ou lista colada) — **nunca commitar CPFs, o repo é público**. Termo **aberto a todos os ativos** (Assembleia): `createTermoComHabilitados` sem `permissoesTable`, que não registra rotas de permissão, e `aberto: true` em `TERMO_TABS`, que esconde a coluna de permissão, a seleção e a lista de CPFs. Textos da página saem de `data-termo-sucesso`/`-ja-assinado`/`-consent-erro`/`-btn` no `<body>`.
| Pesquisa de NPS do TI (identificada, 1 resposta por CPF ativo) | `/pesquisa-nps-ti` (`/nps-ti`, `/pesquisa-ti`) | `pesquisa_nps_ti_respostas` (nome/cargo/setor/unidade vêm da base; respostas em JSONB). Perguntas, etapas e regras condicionais ficam **só** em `public/pesquisa-nps-ti-perguntas.js`, usado pela página, pelo servidor (validação) e pelo painel (rótulos/CSV). A pergunta `nps` não deve mudar entre edições |
| Pesquisa de Cultura (anônima) | `/pesquisa-cultura` | `pesquisa_cultura_participantes` (adesão), `pesquisa_cultura_respostas` (sem vínculo com CPF) |
| Ideias e Melhorias | `/ideias-melhorias` (`/ideias`, `/melhorias`) | `ideias_melhorias` |
| Atualização Cadastral (e-mail profissional, celular corporativo opcional, superior direto) | `/atualizacao-cadastral` (`/dados-colaborador`) | `atualizacao_cadastral` (1 registro por CPF; reenviar atualiza. CPF precisa estar ativo em `"colaboradores-revalle"`) |
| Usuários do painel | — | `dashboard_usuarios` (perfis `admin` e `mkt_cultura`) |

## Base de colaboradores (fonte: Sólides)

- **Fonte atual:** tabela local `colaboradores_solides` (`cpf` PK, `solides_id`, `nome_completo`, `cargo`, `setor`, `unidade`, `status` `ativo|inativo`, `data_demissao`, `atualizado_em`), mantida por `solides.js` a partir da API do Sólides. Só esses campos são guardados (LGPD). Os nomes de coluna batem com o que `getColaboradorTableSchema`/`mapColaboradorRow` já reconhecem, então nenhum módulo mudou. Estado da última sincronização em `solides_sync_status` (1 linha: tentativa, sucesso, total, ativos, desativados, erro curto sem token/CPF).
- **Escolha da fonte** (`getColaboradoresTableName`, `db.js`): com `COLABORADORES_FONTE` diferente de `legado` (padrão `solides`), `ultimo_sucesso` não nulo e a tabela com linhas → `colaboradores_solides`. Senão mantém a detecção antiga da tabela `"colaboradores-revalle"` (com aviso no log). A tabela antiga não é tocada. `resetColaboradoresCache()` zera o cache e roda após cada sincronização bem-sucedida.
- **Transição / rollback:** para voltar à base antiga sem deploy de código, defina `COLABORADORES_FONTE=legado` e reinicie.
- **Sincronização** (`solides.js`): `GET {SOLIDES_BASE_URL}/colaboradores?status=todos&page=N&page_size=100` com `Authorization: Token token=<SOLIDES_TOKEN>`; só página vazia encerra a leitura; lê tudo antes de gravar (transação com upsert por CPF; falha no meio = nada muda); quem estava ativo e sumiu vira `inativo`; **trava**: desativar >5 pessoas e >20% das ativas não desativa ninguém e registra "desativacao em massa suspeita". Uma sincronização por vez. Agenda: no boot se passou de 24 h, e a cada 30 min dentro de 03:00–04:59 (America/Sao_Paulo) se o último sucesso não for de hoje. Sem `SOLIDES_TOKEN` não agenda nada (aviso único no log). Uma sincronização completa leva cerca de 1 min (~24 páginas).
- **Painel (só admin):** bloco "Base de colaboradores (Solides)" no topo da aba Usuários (`views/dashboard.html`, `public/solides-sync.js`) com último sucesso, total, ativos, último erro, fonte em uso e botão "Sincronizar agora". API: `GET/POST /api/dashboard/solides-sync` (`solides-rotas.js`); o POST roda em segundo plano e responde 202.
- **Variáveis:** `SOLIDES_TOKEN` (token da API; nunca commitar), `SOLIDES_BASE_URL` (padrão `https://app.solides.com/pt-BR/api/v1`), `COLABORADORES_FONTE` (`solides` padrão | `legado`).

## Convenções

- Idioma: código, comentários, mensagens e commits em **português sem acentos** na maior parte (alguns arquivos têm acentos; siga o arquivo).
- Commits: Conventional Commits em português — `feat(contratos): ...`, `fix(dashboard): ...`, `security: ...`, `perf: ...`.
- Novo módulo = página em `public/<modulo>.html` + `public/<modulo>.js`, rota `app.get` em `server.js`, `CREATE TABLE IF NOT EXISTS` em `initDb()`, funções de query em `db.js` exportadas, aba no `views/dashboard.html` + `public/dashboard.js`, export CSV em `/api/dashboard/export/<modulo>.csv`.
- **Validação sempre no back** (o front também valida, mas o servidor nunca confia nele). CPF com dígitos verificadores.
- Respostas JSON: `{ ok: true, ... }` / `{ ok: false, errors: [...] }` (dashboard usa `error`).
- Rotas do painel protegidas com `requireAuth` / `requireRole(['admin'])` / `requireRole(['admin','mkt_cultura'])`.
- Formulários públicos sensíveis usam `antiBotRateLimiter` + token de `/api/security/challenge` (ver `security.js`).
- **Pesquisa de Cultura é anônima por design:** não registrar data/hora nem qualquer dado que permita correlacionar resposta com participante.
- Schema muda só por `ADD COLUMN IF NOT EXISTS` em `initDb()` — nunca dropar/alterar colunas existentes (produção tem dados reais).
- E-mails corporativos aceitos: `@revalle.com.br`, `@revallepe…`, `@revallenordeste…` (ver commit d48fbf3).

## Variáveis de ambiente

Nomes em `.env.example`. `.env` é ignorado pelo git — nunca commitar.

| Variável | Obrigatória | Uso | Funciona na nuvem? |
|---|---|---|---|
| `DATABASE_URL` | **sim** | Postgres. Em produção aponta para `agente_revalle_postgres` (hostname **interno** do EasyPanel) | ❌ produção não; use Postgres local no sandbox |
| `PGSSL` | não (`false`) | SSL no Postgres | ✅ |
| `PG_MAX_POOL` | não (`25`) | Tamanho do pool | ✅ |
| `PORT` | não (`3000`) | Porta HTTP | ✅ |
| `NODE_ENV` | não | `production` no Docker | ✅ |
| `APP_URL` | sim p/ e-mail | URL pública; monta links Aprovar/Reprovar | ✅ (use `http://localhost:3000`) |
| `DASHBOARD_PASSWORD` | sim p/ painel | Senha do admin padrão / login legado | ✅ (qualquer valor em dev) |
| `DASHBOARD_SESSION_SECRET` | não | Assina cookie de sessão (default: derivado da senha) | ✅ |
| `ANTI_BOT_SECRET` | não | Assina tokens anti-bot (default: aleatório a cada boot) | ✅ |
| `PESQUISA_CULTURA_ENCERRADA` | não | **Default = encerrada** (`!== 'false'`). Use `false` para reabrir a pesquisa | ✅ |
| `PESQUISA_NPS_TI_ENCERRADA` | não | **Default = aberta**. Use `true` para encerrar a Pesquisa de NPS do TI | ✅ |
| `SOLIDES_TOKEN`, `SOLIDES_BASE_URL`, `COLABORADORES_FONTE` | `SOLIDES_TOKEN` p/ sincronizar | Ver seção "Base de colaboradores" | ⚠️ só com token real; sem ele a fonte cai para a legada |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | não | SMTP cPanel `mail.revalle.com.br:465`. Sem `SMTP_PASS` só loga | ⚠️ não usar credenciais reais na nuvem; deixe `SMTP_PASS` vazio |
| `SMTP_TO`, `SMTP_TO_CONTRATOS` | não | Destinatários (firewall / contratos) | ✅ |

## Serviços externos e o que NÃO funciona na nuvem

- ❌ **Postgres de produção** (container `agente_revalle_postgres` na VPS/EasyPanel, rede interna). Sem acesso remoto → sem dados reais.
- ⚠️ **Tabela legada `"colaboradores-revalle"`** — alimentada por outro sistema no mesmo banco; hoje é só fallback (`COLABORADORES_FONTE=legado` ou antes da 1ª sincronização). Na nuvem, use a tabela fake acima.
- ❌ **API do Sólides** — exige `SOLIDES_TOKEN` real; os testes usam fetch falso.
- ⚠️ **SMTP cPanel** (`mail.revalle.com.br`) — exige senha real e a porta 465 pode estar bloqueada no sandbox. Deixe desativado.
- ❌ **EasyPanel / deploy** — o painel e os logs de produção só são acessíveis pelo navegador com login; o deploy acontece no push para `main` (confirme no EasyPanel se o auto-deploy está ligado antes de dar push direto).
- ✅ CDNs (Google Fonts, jsDelivr/Chart.js) — só afetam o navegador.

## Estado atual (2026-10-16)

- `main` limpo e sincronizado com `origin/main`; nenhum trabalho em andamento não commitado.
- Último trabalho (set–out/2026) foi no **módulo de Contratos** e e-mail:
  - 2026-10-07 `1cd9824` — download de todos os contratos em ZIP (botão na aba Contratos, respeita filtros, streaming com `archiver`).
  - 2026-09-25 — aceitar e-mails `@revallepe` e `@revallenordeste`.
  - 2026-09-22 — status cancelado/reativar contrato; setor FROTA em contratos.
  - 2026-09-11 — Ideias e Melhorias (fix de token de segurança e layout).
- Pesquisa de Cultura está **encerrada** por padrão (`PESQUISA_CULTURA_ENCERRADA`).
- Não há TODO/FIXME no código.

## Próximos passos (sugeridos — confirmar com o Enzo)

1. Validar em produção o ZIP de contratos com volume grande (memória/timeout do proxy do EasyPanel).
2. Atualizar o `README.md` para refletir todos os módulos (hoje só fala do firewall).
3. Criar pelo menos testes de fumaça (ex.: `node:test` + Postgres local) para validação de CPF e rotas de submit.
4. `server.js` e `db.js` estão com ~2k linhas cada — considerar dividir por módulo (`routes/<modulo>.js`) se for mexer muito.

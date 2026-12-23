// Rotas do painel (so admin) da sincronizacao com o Solides.
const { createSolides } = require('./solides');

function registerSolidesSync(app, { requireRole, db }) {
  const solides = createSolides({ pool: db.pool, onSynced: db.resetColaboradoresCache });

  app.get('/api/dashboard/solides-sync', requireRole(['admin']), async (_req, res) => {
    try {
      const status = await solides.getStatus();
      const fonte = await db.getColaboradoresFonte();
      return res.json({
        ok: true, fonte, tokenConfigurado: Boolean(process.env.SOLIDES_TOKEN),
        status: {
          ultimaTentativa: status.ultima_tentativa || null,
          ultimoSucesso: status.ultimo_sucesso || null,
          totalLido: status.total_lido,
          ativos: status.ativos,
          desativados: status.desativados,
          erro: status.erro || null,
          linhasLocais: status.linhas_locais,
          rodando: status.rodando,
        },
      });
    } catch (err) {
      console.error('[solides-sync] erro ao ler status:', err.message);
      return res.status(500).json({ ok: false, error: 'Erro ao ler o status da sincronizacao.' });
    }
  });

  app.post('/api/dashboard/solides-sync', requireRole(['admin']), async (_req, res) => {
    if (!process.env.SOLIDES_TOKEN) {
      return res.status(400).json({ ok: false, error: 'SOLIDES_TOKEN nao configurado no servidor.' });
    }
    if (solides.estaRodando()) return res.status(202).json({ ok: true, jaRodando: true });
    // roda em segundo plano (pode levar minutos); o painel acompanha pelo GET
    solides.sync().catch((err) => console.error('[solides-sync] erro:', err.message));
    return res.status(202).json({ ok: true, iniciada: true });
  });

  return solides;
}

module.exports = { registerSolidesSync };

// Rotas do painel (so admin) e agendamento da sincronizacao com o Solides.
const { createSolides } = require('./solides');

function registerSolidesSync(app, { requireRole, db }) {
  const solides = createSolides({ pool: db.pool, onSynced: db.resetColaboradoresCache });

  app.get('/api/dashboard/solides-sync', requireRole(['admin']), async (_req, res) => {
    try {
      const status = await solides.getStatus().catch(() => ({}));
    if (status.rodando) return res.status(202).json({ ok: true, jaRodando: true });
    // roda em segundo plano (pode levar minutos); o painel acompanha pelo GET
    solides.sync().catch((err) => console.error('[solides-sync] erro:', err.message));
    return res.status(202).json({ ok: true, iniciada: true });
  });

  return solides;
}

module.exports = { registerSolidesSync };

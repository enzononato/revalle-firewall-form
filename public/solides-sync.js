/* Bloco "Base de colaboradores (Solides)" do painel (so admin). */
(function () {
  const box = document.getElementById('solidesSyncBox');
  if (!box) return;
  const info = document.getElementById('solidesSyncInfo');
  const fonteEl = document.getElementById('solidesSyncFonte');
  const btn = document.getElementById('solidesSyncBtn');
  let timer = null;

  const fmt = (v) => (v ? new Date(v).toLocaleString('pt-BR') : 'nunca');
  const txt = (el, t) => { el.textContent = t; };

  async function carregar() {
    try {
      const res = await fetch('/api/dashboard/solides-sync');
      if (res.status === 403) { box.hidden = true; return; }
      if (res.status === 401) return;
      const d = await res.json();
      if (!d.ok) { txt(info, d.error || 'Erro ao carregar.'); return; }
      const s = d.status;
      txt(fonteEl, 'Fonte em uso: ' + (d.fonte === 'solides' ? 'Solides (cópia local)' : 'tabela legada'));
      fonteEl.style.color = d.fonte === 'solides' ? '#15803d' : '#b45309';
      const partes = [
        'Último sucesso: ' + fmt(s.ultimoSucesso),
        'Total lido: ' + (s.totalLido == null ? '-' : s.totalLido),
        'Ativos: ' + (s.ativos == null ? '-' : s.ativos),
      ];
      if (s.erro) partes.push('Último erro: ' + s.erro);
      if (!d.tokenConfigurado) partes.push('SOLIDES_TOKEN não configurado');
      txt(info, partes.join(' · '));
      btn.disabled = s.rodando || !d.tokenConfigurado;
      btn.textContent = s.rodando ? 'Sincronizando…' : 'Sincronizar agora';
      if (s.rodando) agendar();
    } catch (_) { txt(info, 'Erro ao carregar o status.'); }
  }

  function agendar() { clearTimeout(timer); timer = setTimeout(carregar, 3000); }

  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const res = await fetch('/api/dashboard/solides-sync', { method: 'POST' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok && !d.jaRodando) txt(info, d.error || 'Falha ao iniciar a sincronização.');
    } catch (_) { /* segue para recarregar */ }
    setTimeout(carregar, 800);
  });

  carregar();
})();

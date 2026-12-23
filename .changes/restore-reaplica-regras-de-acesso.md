---
impacto: nada_mudou
secao: alterado
titulo: Restaurar um backup mantém o sistema desligado até as regras de acesso do banco conferirem
---

Durante o `restore.sh`, o app, o worker, o scheduler e a API do banco ficam parados. Depois de trazer os dados, ele reaplica o `baseline.sql`, confere as regras de acesso do banco, religa o que estava no ar e só então mostra "✓ banco restaurado". O comando leva alguns minutos a mais. Com o Supabase na nuvem, ele pede, antes de começar, para desligar a Data API no painel do projeto até o fim.

Se a conferência não fechar, as sessões do WhatsApp e os anexos voltam do mesmo jeito, o sistema fica desligado e a tela mostra o comando que resolve: `bash hostgator-setup-kit/update.sh --to <versão> --force`. Ele confere de novo e liga tudo sozinho. Use sempre a versão do kit em que o backup foi feito, ou uma mais nova.

A atualização (`update.sh`) faz a mesma conferência e só mostra "✓ banco atualizado" quando ela fecha.

Enquanto a conferência não fecha, os instaladores e a ida para uma versão que não a conhece param antes de mudar qualquer coisa e mostram como concluir. A restauração e a atualização usam o mesmo cadeado: se uma está em andamento, a outra sai sem fazer nada.

# Chat flutuante no funil — evidência

## `previa-*.png`: o que são, e o que NÃO são

Capturas do quadro REAL (`PipelinePageClient`, com `KanbanBoard`, `ChatThread` e `Composer`
de verdade), num `next dev` local, a 1440×860, com uma página de prévia descartável que
respondia às rotas `/api/v1/*` com dados de exemplo (o quadro, a conversa, as mensagens e duas
respostas rápidas). A página de prévia NÃO está no PR.

O motivo: a máquina de quem contribuiu não tem Docker, e a receita de e2e local
(`pnpm e2e:env`) precisa dele. Por isso estas capturas provam a TELA (posição da janela,
cabeçalho, fio, compositor, "/" das respostas rápidas, minimizar, fechar), mas não o banco,
a RLS nem o envio. Essa prova é da spec `tests/e2e/chat-flutuante-no-funil.spec.ts`, que roda
no CI (`SPECS_PARTE_5`) contra o banco fresco do baseline e grava as próprias capturas nesta
mesma pasta (`01-…`, `02-…`), no artefato `evidencia-parte-5`.

| Arquivo | O que mostra |
|---|---|
| `previa-1-quadro-antes.png` | O funil antes: a prévia da conversa no card |
| `previa-2-janela-aberta.png` | Clique na prévia: a janela no canto inferior direito, por cima do quadro |
| `previa-3-respostas-rapidas.png` | "/val" no compositor: as respostas rápidas do Inbox |
| `previa-4-minimizada.png` | Minimizada: só a faixa com nome e número; o rascunho fica |
| `previa-5-quadro-depois.png` | Fechada: o quadro exatamente como estava |

---
impacto: nada_mudou
secao: adicionado
titulo: Relatório de defasagem entre o README em português e a tradução em inglês
---

`pnpm defasagem:readmes` lista o que está no `README.md` e não está no `README.en.md` — e o inverso — em duas dimensões que sobrevivem à tradução: quantas seções existem de cada nível e quantos blocos de código cada seção carrega, nomeando o comando do bloco que ficou sem par. Não muda nada da aplicação: é ferramenta de manutenção, e a decisão de não selar os READMEs (`scripts/selar-traducao.selo.ts`) continua valendo.

O relatório **nunca bloqueia**: o código de saída é 0 mesmo com defasagem presente, porque tradução atrasada não pode travar entrega de código. `--falhar` existe para o dia em que o dono decidir transformá-lo em gate, e essa decisão é de quem paga o custo da tradução. Medição de hoje: nenhuma seção faltando em nenhuma direção (1/1 H1, 17/17 H2, 15/15 H3) e um bloco de código sem par na tradução — o `SYSTEM_UPDATE_WINDOW` da janela de manutenção, na seção “Atualizar”/“Updating”.

---
impacto: capacidade_nova
secao: adicionado
titulo: A regra de criar tarefa pode anexar à tarefa pendente do mesmo negócio
---

A ação «Criar tarefa» das automações ganhou a opção «Anexar à tarefa pendente do mesmo negócio», desligada por padrão. Ligada, quando o negócio já tem uma tarefa pendente, a regra não cria outra linha: acrescenta o título e a origem da regra ao texto da pendente mais próxima de vencer, preservando o responsável e o prazo que já estavam combinados com o cliente. A busca só considera tarefa avulsa — item de checklist de plano, ocorrência de série e tarefa de demanda ficam de fora — e roda na mesma transação da gravação, com trava pelo negócio, para duas regras disparadas juntas não criarem duas tarefas. Desligada, o comportamento de sempre continua: cada regra cria a sua própria linha.

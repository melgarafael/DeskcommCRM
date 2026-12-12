---
impacto: nada_mudou
secao: corrigido
titulo: A aba Tarefas da ligação no Cold Call volta a abrir, com e sem tarefa
---

O painel de Tarefas da ligação lia a resposta de `/api/v1/tasks` como se o envelope fosse a lista: a rota devolve `{ data: { tasks } }` e o painel usava `data` direto, então a lista virava o objeto, o `.map` estourava e a aba quebrava mesmo quando o contato não tinha tarefa nenhuma. Agora o painel lê a lista pelo mesmo hook da tela de Tarefas, do painel da conversa e do dossiê do negócio — a forma da resposta é lida num lugar só. De quebra, o painel passa a mostrar uma mensagem quando a rota falha, em vez de derrubar a ligação, e entra na chave de cache que as mutações de tarefa já invalidam: criar ou concluir uma tarefa em outra tela do app reflete no painel, e voltar para a janela relê a lista.

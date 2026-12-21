---
impacto: nada_mudou
secao: corrigido
titulo: As telas que leem números, avisos, casos, versão e tarefas não recarregam a página inteira ao abrir
---

O menu lateral busca a lista de números, os avisos da Central, os casos, a versão instalada e as tarefas logo que a página abre. Quando essa resposta chegava antes de a tela terminar de carregar, telas como o Painel, a Central de avisos, Casos, Tarefas, Conexões, a Atualização, o seletor de número da Hotelaria e os sons dos avisos montavam um conteúdo diferente do que o servidor tinha mandado, e o navegador refazia a tela inteira (o erro React #418 no console). Agora essas consultas só entregam o resultado depois de a tela carregar, e a lista aparece logo em seguida, sem piscar ao navegar pelo menu. Não há ação para quem opera a VPS.

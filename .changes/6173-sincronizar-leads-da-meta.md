---
impacto: capacidade_nova
secao: adicionado
titulo: Sincronizar agora os leads do formulário da Meta
---

A captura do formulário da Meta entrava por PUSH: a Meta avisava cada lead no
instante em que ele era preenchido, e o lead entrava. O que aconteceu **antes**
de a fonte existir — um formulário publicado há semanas, um token colado
depois, uma entrega perdida — nunca tinha aviso, e portanto nunca entrava.

Agora, na fonte de captação de Meta (Conexões › Fontes), quem administra vê o
botão **Sincronizar agora**. Ele varre a página na Graph API (formulários →
leads → respostas) e faz os leads que faltaram entrarem pelo mesmo caminho do
aviso, na mesma etapa do funil. O lead que o aviso já entrou nunca se
duplica: a varredura lê os que a fonte já escreveu e os pula, e a trava final
(índice único por `leadgen_id`) fecha a corrida até entre dois cliques.

A operação gasta cota da conta de anúncios (uma leitura por lead novo), e a
tela diz quando o teto cortou a varredura ("podem faltar mais"). Quem não usa
formulário da Meta não vê o botão.

---
impacto: exige_acao
secao: corrigido
titulo: O custo máximo por atendimento, definido no agente, passa a valer
---

O campo "Custo máximo por atendimento", em Freios de segurança na tela do agente, agora é conferido no atendimento de verdade: a cada etapa, o sistema soma o que aquele atendimento já gastou com IA e para quando chega ao valor escolhido. Um atendimento é cada vez que a IA é acionada para responder; a mensagem seguinte do cliente começa outro.

O padrão, 50 centavos de dólar, não interrompe ninguém. Com ele, a IA segue atendendo, e a Central abre um aviso por agente quando um atendimento passa desse valor. Para a IA parar, escolha outro número e publique o agente.

Com um valor escolhido, o cliente não fica sem resposta. Se a IA parar antes de responder, ele recebe o aviso de que alguém da equipe vai continuar, e a conversa vai para uma pessoa, com o motivo na Central de avisos, como já acontece quando o orçamento do mês acaba. Se ela parar depois de responder, a conversa continua com a IA e a Central registra o aviso. Quando a última mensagem só avisava que a IA ia conferir algo ou prometia um próximo passo que não aconteceu, a conversa vai para uma pessoa.

O custo depende do modelo. Por estimativa, uma etapa com cerca de 22 mil tokens de contexto, sem cache, custa menos de 1 centavo nos modelos econômicos, de 5 a 12 centavos na maioria dos modelos avançados, 23 no GPT-6 Astra e 70 no GPT-5.5 Pro e no GPT-5.4 Pro. Um atendimento usa uma ou mais etapas. Com a assinatura do ChatGPT, conta o custo equivalente, como no orçamento do mês. Modelo sem preço conhecido não entra na conta. A anotação interna que fecha cada atendimento não é interrompida, então o total pode passar um pouco do limite. O teste do agente respeita o mesmo valor.

O campo "Volume de texto por atendimento" continua sem efeito no atendimento.

## Requer atenção

Se você já trocou o "Custo máximo por atendimento" de algum agente por um número diferente de 50, esse número não era aplicado e passa a valer nesta versão. Abra cada agente publicado, confira o campo em Freios de segurança e, se o valor for baixo para o modelo que ele usa, aumente e publique. Um limite baixo demais leva as conversas para a equipe, uma a uma, e cada conversa só volta à IA pelo botão "Devolver ao automático". Quem nunca mexeu nesse campo não precisa fazer nada.

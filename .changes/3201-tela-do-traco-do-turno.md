---
impacto: capacidade_nova
secao: adicionado
titulo: Execuções de IA › Traço do turno mostra o que o agente decidiu em cada atendimento
---

Cada turno do agente já gravava um traço — quais ferramentas foram chamadas (e qual falhou), quais habilidades entraram, quais fontes de conhecimento estavam ligadas ao agente, quantos tokens e quanto custou —, mas nada na tela lia esse registro: só a API respondia. A nova aba **Traço do turno**, em Execuções de IA (visível para gerentes e administradores, como o resto da tela), lista os turnos da janela e abre o rastro de cada um, com as ferramentas na ordem em que foram chamadas.

A identificação do turno é o id do job — o mesmo que aparece na fila e nas chamadas de modelo. Telefone, e-mail, nome de contato e texto de conversa não aparecem: a tela lê campo a campo o recibo que a API já entrega, e a API nunca devolve a mensagem de erro crua nem o texto da conversa. A lista respeita a organização de quem está logado e a mesma janela de retenção da telemetria de IA; turno já expurgado não aparece, e quando não há nenhum a tela diz isso em vez de ficar em branco.

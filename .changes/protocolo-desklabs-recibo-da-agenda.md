---
impacto: capacidade_nova
secao: adicionado
titulo: Sistemas integrados sabem se o compromisso foi mesmo marcado
---

Quando um sistema integrado, como uma central de telefonia, marca um horário e a conexão cai antes da resposta, ele agora consegue perguntar ao CRM o que aconteceu. A resposta diz se foi marcado, se foi recusado ou se não dá para saber, em vez de deixar o outro lado supor que falhou e marcar de novo. Uma falha passageira do banco não conta como recusa: a repetição do mesmo pedido tenta de novo. A auditoria passa a mostrar qual sistema pediu, em qual atendimento e qual compromisso resultou.

Ao criar uma chave de API, há um papel novo, o de operador. Junto de AGIR no CRM, ele marca, remarca, confirma e cancela compromissos, agenda e cancela retornos, sem receber o poder de gerente. Com a caixa de comparecimento, também registra se o cliente compareceu, e a tela passa a oferecer o papel de operador para isso, não só o de gerente.

Quem voltar para a 1.180.0 ou a 1.179.0 não perde marcação nem marca em dobro: por 24 horas, a repetição de um pedido recusado é avaliada de novo naquela versão.

Para as integrações que já existem, muda uma coisa: na agenda, uma falha passageira do banco agora volta como erro interno (500), e não como pedido inválido (422); se for ao conferir uma consulta do Amigo, volta como agenda indisponível (503). Quem recebe esses erros pode tentar de novo com a mesma chave. Para quem desenvolve: `docs/integracao/protocolo-desklabs.md`.

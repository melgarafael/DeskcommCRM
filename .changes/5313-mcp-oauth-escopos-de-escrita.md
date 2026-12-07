---
impacto: capacidade_nova
secao: adicionado
titulo: Conexão MCP por OAuth pode gravar a ficha e comandar o atendimento, numa caixa à parte desmarcada
---

Quem conecta Claude.ai, ChatGPT ou outro cliente MCP só por OAuth agora pode dar à conexão os
escopos `contacts:write` e `conversations:write`. Na tela de consentimento, abaixo de
**Ler e alterar**, há uma caixa à parte, **desmarcada de fábrica**: "Também gravar a ficha direto e
comandar o atendimento". Só quem marca a caixa libera a gravação da ficha do cliente na hora, sem passar por
proposta, e o comando de pausar, retomar, encerrar e reabrir o atendimento das conversas. É o mesmo
padrão da tela API Tokens, onde `contacts:write` também é uma escolha separada.

Sem a caixa, nada muda: "Ler e alterar" continua com `mcp:read` e `mcp:write` (a ficha vira
proposta e o comando de conversa é recusado), e "Somente ler" continua só com `mcp:read`.

Conexões OAuth já autorizadas mantêm os escopos que receberam: para ganhar os novos, remova a
conexão na tela API Tokens e conecte de novo, marcando a caixa. Nenhum outro escopo de escrita foi
aberto nesta mudança.

Contribuição de @webtecnica (#5313, #5449).

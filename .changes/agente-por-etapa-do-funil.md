---
impacto: capacidade_nova
secao: adicionado
titulo: Cada etapa do funil pode ter o seu agente de IA
---
Em Configurações › Etapas do funil, cada etapa ganha o seletor "Agente que atende nesta etapa". Quando um negócio entra numa etapa com agente, a conversa do contato passa para esse agente, e ele responde a partir da próxima mensagem do cliente. É para quem tem uma fase de venda para cada agente, como acolher, qualificar e acompanhar, e não quer que um agente só carregue o funil inteiro. A troca usa a passagem entre agentes que já existia, então vale onde ela já valia (número com roteador ativo e agente fixo da conversa) e fica registrada na trilha do roteador com o motivo `regra_de_automacao`. Conversa que está com uma pessoa, ou com a IA silenciada, não troca de agente, e a troca espera o turno do agente terminar para não ser desfeita pelo fim dele. Etapa sem agente (o padrão) funciona como antes: o roteador decide. A migration só acrescenta uma coluna; não há nada a fazer na atualização. Crédito: @xofrd.

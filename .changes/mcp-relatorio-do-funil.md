---
impacto: capacidade_nova
secao: adicionado
titulo: Um agente de IA conectado pelo MCP passa a responder a conversão do funil num período
---

O servidor MCP ganha a ferramenta `crm_get_funnel_report`. Até aqui, um agente de IA ligado pelo MCP só contava o funil como ele está agora; perguntas como "qual foi a conversão este mês?" ficavam sem resposta.

O que ela entrega, para um período de até 90 dias (ou os últimos 30, quando não se informa período): quantos negócios entraram em cada etapa e quantos passaram para a seguinte, quantos dias os negócios ganhos levaram para fechar, e os ganhos, perdas e abertos por origem. É a mesma conta da rota `GET /api/v1/metrics/funil`, que continua respondendo como antes.

Um limite que vale saber: a conta é exata para um período que vai até hoje. Para um período que já acabou (o mês passado, por exemplo) ela é aproximada, porque a etapa e a situação de cada negócio são lidas como estão hoje, e não como estavam no fim do período. Nesse caso a resposta traz um aviso próprio dizendo o que sai distorcido e para que lado.

Quatro cuidados vêm junto:

- A resposta começa dizendo como a conta foi feita: o período usado, o que entrou, o que ficou de fora e se a leitura foi cortada por volume. O roteiro `retrato-do-funil`, servido por `crm_get_guide`, orienta o agente a repetir essa explicação junto de qualquer número.
- Saem números, mais os nomes de funil, de etapa e de origem. Nenhum campo de contato ou de pessoa da equipe é lido.
- A origem do negócio é texto digitado por quem cadastrou, ou vindo de um formulário: sai cortada em 60 caracteres e pode conter o que escreveram ali.
- É uma ferramenta de gestão: pede token com papel de gerente ou administrador e tem um limite próprio de 10 chamadas por minuto por empresa. O assistente que atende seus clientes não a usa; na tela de capacidades do assistente ela aparece com a caixa de marcar desabilitada e o motivo escrito ao lado.

Quem não usa o MCP não precisa fazer nada.

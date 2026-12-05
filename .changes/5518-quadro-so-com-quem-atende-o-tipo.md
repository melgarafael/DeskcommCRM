---
impacto: nada_mudou
secao: corrigido
titulo: O Quadro da agenda mostra só quem atende o tipo de agendamento escolhido
---

Com um tipo de agendamento escolhido em "Horários livres de", a visão Quadro da agenda passa a desenhar uma linha só para os profissionais habilitados nesse tipo (Configurar tipo › Opções adicionais › Profissionais habilitados). Antes, ela desenhava uma linha para cada membro da organização, e numa empresa com vendas e pós-venda juntas o quadro da oficina mostrava vendedores, gerente e administradores. Sem tipo escolhido, ou com um tipo sem ninguém habilitado, o quadro segue com todos. A regra de só oferecer o Quadro com dois ou mais profissionais passa a contar a lista filtrada. A grade de Dia, Semana e Mês não muda. A resposta de GET /api/v1/agenda/tipos ganha o campo `professionals` em cada tipo. Nenhuma ação é necessária na atualização.

Contribuição de @webtecnica (#5518), pedido na #5291.

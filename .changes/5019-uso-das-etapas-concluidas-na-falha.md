---
impacto: nada_mudou
secao: corrigido
titulo: O custo das etapas já concluídas de uma resposta da IA que falhou agora aparece no registro de chamadas
---

Quando uma resposta do agente usava ferramentas e falhava no meio (tempo esgotado, erro do provedor, cota), as etapas que já tinham terminado, e que o provedor já tinha cobrado, ficavam registradas com zero tokens e sem custo. Agora a linha de erro em Execuções leva os tokens e o custo dessas etapas. Se nenhuma etapa terminou, o custo continua em branco ("não sei"), nunca zero. Quando o modelo principal falha e a resposta sai pelo modelo de reserva, o principal ganha a própria linha de erro com o que gastou, e a reserva continua com a dela. Por causa dessa linha, se o modelo principal falhou por falta de saldo, o aviso de saldo desse provedor pode acender mesmo com a reserva atendendo. Nenhuma ação é necessária na atualização.

Contribuição de @webtecnica (#5526), a partir da issue #5019.

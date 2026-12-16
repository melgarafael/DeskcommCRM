---
impacto: capacidade_nova
secao: adicionado
titulo: Nota de chance de compra também nas conversas que a equipe conduz (desligada de fábrica)
---

Uma rotina nova do agendador, a cada 10 minutos, lê as conversas que a equipe conduz direto no
celular, sem o agente, quando o cliente respondeu com texto e a conversa ficou 30 minutos parada.
Ela registra compromissos, objeções e qualificação pelo mesmo caminho do agente e calcula a nota de
chance de compra com a mesma régua, então essas conversas aparecem no Radar.

A leitura gasta IA e envia a conversa ao provedor, por isso a rotina vem desligada. Cada empresa
liga em Configurações › Automações, na chave **Dar nota às conversas da equipe**, que só gerente ou
administrador pode mudar. Só o valor ligado de verdade conta: ausência, outro valor ou erro de
leitura deixam a empresa de fora. Ligada, a empresa lê até 100 conversas por dia, contadas no dia
local dela; a conversa sem resposta nova do cliente sai da fila até chegar mensagem nova.

Quem recusou atendimento por IA, ou pediu para não ser perfilado, não é lido nem pontuado. Empresa
suspensa fica de fora. O custo aparece em IA › Provedores como **Dar nota às conversas da equipe**,
cada rodada que gravou nota deixa uma linha na trilha de auditoria, e a rotina aparece em Recursos
opcionais, com o acesso à mesma tela.

Contribuição de @webtecnica (issue #5348, aberta por @niluzz).

---
impacto: capacidade_nova
secao: adicionado
titulo: Nota da equipe nasce desligada, com chave por empresa e teto diário de leituras
---

A rotina que lê as conversas conduzidas pela equipe e grava nota de chance de compra passa a nascer
desligada. A leitura gasta IA e envia a conversa da equipe ao provedor, então cada empresa escolhe
ligar em Configurações › Automações, na chave **Dar nota às conversas da equipe**.

A chave é a capacidade `nota_da_equipe`: só o valor `true` da empresa liga; ausência, `false` ou erro
de leitura deixam a rotina fora da rodada. Ligada, a empresa lê até 100 conversas por dia, contadas
pelas chamadas de IA da própria rotina no dia local da empresa; a leitura seguinte não acontece até
a virada do dia. A conversa que ainda não tem resposta de texto do cliente depois do último
checkpoint sai da fila até chegar mensagem nova, para não ocupar as vagas de quem tem conversa de
verdade.

A rotina também aparece em Recursos opcionais, com o padrão desligado e o acesso à mesma tela.

Contribuição de @webtecnica (issue #5348, aberta por @niluzz).

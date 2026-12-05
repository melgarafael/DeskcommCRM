---
impacto: capacidade_nova
secao: adicionado
titulo: A agenda dos colegas pode ser liberada só para os setores escolhidos
---

Em **Configurações › Tipos de agendamento › Agenda dos colegas**, o interruptor "Atendentes podem mexer na agenda dos colegas" virou uma escolha de três posições: **Todos os atendentes** (o padrão, e o comportamento de sempre), **Ninguém** (cada atendente mexe só na própria agenda) e **Só os setores escolhidos**, que usa os setores de **Equipe › Atendimento**. Quem está num setor marcado vê, marca, remarca e cancela o compromisso de qualquer colega e vê as tarefas da equipe. Quem está fora, ou não tem setor, fica como em "Ninguém". Gerentes e administradores continuam mexendo em tudo. A regra vale no banco, então chamadas diretas à API seguem a mesma resposta. Quem já instalou não vê mudança: a posição gravada continua valendo, e a atualização aplica a mudança no banco sozinha (o `update.sh` faz isso).

Contribuição de @webtecnica (#5491), a pedido de @rglucchini-ai (#5304).

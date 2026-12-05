---
impacto: nada_mudou
secao: corrigido
titulo: A regra da agenda dos colegas não pode mais derrubar a leitura da agenda e das tarefas
---

A verificação "atendentes podem mexer na agenda dos colegas" roda dentro da regra que decide quais compromissos e tarefas cada pessoa vê. Desde a opção por setor (#5491), ela passou a responder com erro — em vez de simplesmente "não" — quando consultada sobre outra organização. Hoje a ordem da consulta impede que isso aconteça, mas a proteção dependia dessa ordem. Agora a resposta para quem não é da organização é "não", sem erro, e a leitura da agenda e das tarefas não tem como falhar por causa dela. Nada muda para quem usa: as mesmas pessoas veem as mesmas coisas, e a atualização aplica a mudança no banco sozinha (o `update.sh` faz isso).

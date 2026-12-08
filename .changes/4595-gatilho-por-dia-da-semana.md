---
impacto: capacidade_nova
secao: adicionado
titulo: O gatilho de tempo pode ser restrito a um dia da semana e uma hora
---

Os gatilhos de tempo — "quando ficar N dias sem mensagem" e "quando o negócio ficar N dias na mesma etapa" — agora aceitam uma **janela de relógio**: "só na sexta às 18h", no fuso da organização. É o que faltava para uma automação disparar em um dia e hora escolhidos (e não na primeira verificação depois do prazo, fosse 3h de domingo ou meio-dia de terça).

A janela fica em `trigger_config.agenda` (`dias` com domingo = 0, a mesma régua da repetição de tarefas, e `hora` de 0 a 23). Só a hora, sem dias, é "todo dia nessa hora". Sem a janela, nada muda: a regra continua disparando na primeira verificação depois do prazo, em qualquer dia e hora, como antes.

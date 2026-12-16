---
impacto: nada_mudou
secao: corrigido
titulo: Com mais de um worker, o número novo continua preso até você liberar na Central
---

Em instalações que rodam **mais de um `worker`**, dois ticks do circuito de saúde
podiam avaliar o mesmo número ao mesmo tempo. O segundo via a trava que o primeiro
tinha acabado de ligar, mas não via o aviso que o primeiro tinha criado na Central. Com
isso, um **número novo** saía da trava de go-live para sempre, com o aviso "aguardando
liberação" ainda aberto. Num número já liberado, a trava de **saúde degradada** era
desfeita e só voltava no tick seguinte (5 minutos, no padrão).

Agora o segundo tick enxerga o aviso e deixa o número como está. Com um `worker` só, que
é o padrão do `docker-compose.prod.yml`, nada muda.

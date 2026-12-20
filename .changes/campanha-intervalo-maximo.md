---
impacto: capacidade_nova
secao: adicionado
titulo: A campanha pode variar a espera entre as mensagens
---

Em **Campanhas**, ao lado do **Intervalo mínimo entre mensagens**, há o campo **Intervalo máximo (segundos, opcional)**, na campanha nova, no ritmo da campanha em andamento e nos padrões de Configurações. Com os dois preenchidos, cada envio espera um tempo entre o mínimo e o máximo, em vez de sempre o mesmo. Isso evita que a lista saia em ritmo de metrônomo, um padrão que o anti-spam do canal costuma pegar. Em branco, o intervalo é fixo, como antes.

A espera de cada envio é fixa depois de sorteada: ela só muda quando o envio seguinte sai. A rodada de envio anda em passos de 1 minuto, então a variação serve para esperas de alguns minutos, não de segundos. O máximo só existe com o mínimo e nunca fica abaixo dele.

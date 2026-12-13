---
impacto: nada_mudou
secao: alterado
titulo: A camada «Datas dos negócios» da Agenda é guardada por pessoa — e a prova de que um colega não herda a escolha
---

O item 1 da #4436 já está na `main` desde o #4444: a camada grava, no `raw_user_meta_data` de cada pessoa, se está ligada, qual funil e quais campos de data. Este PR não muda nenhuma linha de produção — ele acrescenta a prova de que a escolha é MESMO de cada pessoa: A grava, a recarga de A lê o que A deixou, B da mesma organização continua no estado de quem nunca escolheu, e um funil de outra organização (ou que a pessoa perdeu acesso) cai no estado vazio de hoje, sem erro na tela.

Contribuição de @webtecnica, a partir da #4436 — o item 1 foi entregue pelo #4444.

---
impacto: nada_mudou
secao: corrigido
titulo: A espera da regra some da Atividade quando o mesmo evento chega ao desfecho
---

Na aba Atividade, uma regra que ficou em espera para um evento (a janela de envio do número fora do horário, ou o arquivamento esperando o atendimento da IA terminar) deixava o cartão "Aguardando — nova tentativa em ..." na lista PARA SEMPRE: quando a regra voltava e executava de verdade, o resultado entrava como uma segunda linha, e o mesmo evento aparecia duas vezes — uma delas prometendo uma tentativa que nunca mais vinha. Agora o desfecho assume a linha da espera: um cartão por regra e evento, com o resultado final no lugar da espera, desde quando a regra começou a esperar. A espera que ainda está viva (retry no futuro, sem desfecho) continua na lista e continua batendo o ponto a cada rechecagem. Nada muda para quem nunca teve regra adiada, nem para a ordem da lista.

Contribuição de @webtecnica (#6184).

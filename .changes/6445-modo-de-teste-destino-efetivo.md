---
impacto: nada_mudou
secao: corrigido
titulo: Modo de teste do canal confere o número que vai receber a resposta automática
---

Com o canal em modo de teste, a resposta automática só sai para um número da lista de teste. Quando a ficha tem telefone extra, a resposta volta pelo número que escreveu por último, e a conferência passa a olhar esse número, e não só o telefone principal da ficha. Vale para todo envio automático (IA, automações, lembretes e campanhas) e para o reenvio automático de mensagens que ficaram na fila. Se o telefone extra escreve por um endereço que não mostra o número (`@lid`), a resposta automática fica bloqueada no modo de teste, mesmo com o número na lista. Envio feito por uma pessoa da equipe continua como antes. Contribuição de @Denispds (#6445).

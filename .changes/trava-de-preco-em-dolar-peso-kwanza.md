---
impacto: nada_mudou
secao: corrigido
titulo: A trava de preço do agente passa a ler dólar, peso mexicano e kwanza, e "R$ 2k" deixa de ser lido como R$ 2
---

O agente de IA não pode prometer preço abaixo do mínimo da tabela de promessa, mas a trava só lia real, euro e sol. Numa organização em dólar, peso mexicano ou kwanza, o agente podia escrever `$1.00` ou `1,00 Kz` e nada vetava. Agora a trava lê `$`, `US$`, `USD` e "dólares" na organização em dólar; `$`, `MX$` e `MXN` na organização em peso mexicano ("pesos" por extenso fica de fora, porque em espanhol também é peso de academia); e `Kz`, `AOA` e "kwanzas" na organização em kwanza. Em toda outra organização o `$` continua sem ser lido, porque aparece em muito texto que não é preço.

Também em real, `k`, `mil` e milhão passam a multiplicar: "R$ 2k" é R$ 2.000 e "R$ 5 mil" é R$ 5.000. Antes eles eram lidos como R$ 2 e R$ 5, e um preço legítimo alto podia ser vetado. Não há ação para quem opera a VPS.

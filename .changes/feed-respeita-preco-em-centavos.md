---
impacto: nada_mudou
secao: corrigido
titulo: O catálogo respeita o preço em centavos recebido pelo feed
---

Os campos `preco_cents` e `preco em centavos` do feed são lidos como centavos inteiros, evitando que o preço seja multiplicado por 100 na sincronização. Valores inválidos são sinalizados sem alterar o produto.

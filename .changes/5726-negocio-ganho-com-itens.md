---
impacto: capacidade_nova
secao: adicionado
titulo: webhook do negócio ganho leva os itens da comanda ligada (hoje, no Reenviar)
---

O evento de saída `lead.won` passa a trazer `data.items` quando o negócio tem venda (comanda) ligada: descrição, quantidade, preço unitário, desconto e total de cada item, numa lista fechada de campos que deixa de fora atendente, comissão e ids internos. Sem venda ligada, a chave não sai e o corpo fica como era.

Hoje `items` só chega no **Reenviar** (ou num negócio ganho de novo), e traz um item só, "Negócio · Funil", com o valor do negócio: a comanda nasce no próprio ganho, depois de a automação disparar, e isso pede o módulo financeiro instalado e a opção "Abrir comanda ao ganhar um negócio neste funil" ligada. O pedido ainda não sai sozinho na primeira entrega; para isso faltam duas coisas que ainda não existem: a venda com itens (#4860) e ela existir antes de a automação disparar. O guia de webhooks de saída ganhou a seção dos itens e o esboço de um receptor de impressão, marcado como receita que ainda não funciona sozinha.

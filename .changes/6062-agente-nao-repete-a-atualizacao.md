---
impacto: nada_mudou
secao: corrigido
titulo: O agente da VPS não repete a mesma atualização a cada 5 minutos quando o resultado não chega ao CRM
---

Quando o CRM estava fora do ar no momento em que o agente da VPS mandava o resultado de uma atualização, o pedido ficava "em andamento" para sempre, e a cada 5 minutos o agente recebia o mesmo pedido e rodava a atualização inteira de novo. Agora o agente guarda, antes de começar, qual pedido já tentou; quando o mesmo pedido volta, ele só reenvia o resultado guardado, sem atualizar de novo. Um clique novo em "Atualizar" ou "Tentar de novo" cria outro pedido e segue o caminho normal.

Contribuição de @webtecnica (#6062), a partir da issue #1897.

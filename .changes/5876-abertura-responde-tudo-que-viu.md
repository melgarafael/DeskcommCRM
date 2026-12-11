---
impacto: nada_mudou
secao: corrigido
titulo: Duas mensagens seguidas do cliente recebem resposta às duas
---
Quando o cliente mandava duas mensagens em sequência ("Bom dia" e, logo depois, a pergunta), o turno da primeira já lia a segunda, mas a instrução mandava responder só à primeira: o agente cumprimentava, e o turno da segunda era pulado porque um turno que a tinha visto já havia respondido. A pergunta ficava sem resposta. Agora o turno manda responder a todas as mensagens que viu depois da sua, pelo mesmo recorte que decide quem é pulado; com uma mensagem só, nada muda. Crédito: @angelusbr.

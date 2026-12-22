---
impacto: nada_mudou
secao: corrigido
titulo: Mensagem com uma corrida longa de espaços não trava mais a detecção de pedido de saída
---

A detecção de pedido de saída (opt-out) tinha backtracking quadrático quando o pedido vinha seguido de uma corrida longa de espaços: "para de mandar" + 100 mil espaços + uma letra levava ~6 s por mensagem, e a mensagem vem de fora. O determinante opcional antes do objeto ("o", "a", "esse"…) passou a levar o próprio espaço, e a mesma mensagem leva ~1 ms. Nenhuma frase deixa de bloquear, e o texto continua sendo lido inteiro. Frases com o artigo grudado no objeto ("para de mandar opedido", "nao quero receber anota") não bloqueavam e agora bloqueiam: a forma antiga aceitava o artigo sem espaço antes do objeto, e a nova exige o espaço.

O falso positivo do item 1 da #6807 ("Esse cliente não para de mandar mensagem" bloqueia quem escreve) continua como está: as frases de negação e de relato antes de "parar de" seguem bloqueando, agora com testes.

Refs #6807.

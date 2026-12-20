---
impacto: capacidade_nova
secao: adicionado
titulo: Pedido LGPD pode ser recusado, com motivo registrado
---

Na tela de um pedido LGPD (**LGPD › Solicitações**), quem administra a empresa agora vê o botão **Recusar** ao lado de **Aprovar**. Ele serve para o pedido que não é desta empresa ou que não procede: até aqui, a única saída era aprovar — o que apaga ou envia dados — ou deixar o pedido cobrando prazo para sempre. A recusa pede um motivo (mínimo de 10 caracteres), que fica registrado na auditoria como `lgpd.request_refused`.

Só dá para recusar um pedido que nenhuma passada executou: recebido e nunca processado. Pedido já executado, em andamento, em revisão ou com uma tentativa que falhou no meio não pode ser recusado — inclusive o aviso de exclusão da loja Nuvemshop retido pela trava de reinstalação recente, que segue sem essa saída por enquanto (#6741). Recusado é estado final: nenhum dado é apagado nem enviado, o aviso de prazo para de alarmar e um evento que já estivesse na fila não processa mais o pedido.

**Ainda não:** quem pediu (o titular) não é avisado da recusa nem do motivo, que fica só na auditoria da empresa. A LGPD pede que o titular saiba as razões; esse aviso vem numa versão seguinte (#6739).

A atualização aplica sozinha a mudança no banco; não há nada a fazer.

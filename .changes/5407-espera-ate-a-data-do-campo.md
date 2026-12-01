---
impacto: capacidade_nova
secao: adicionado
titulo: Follow-up › espera «Até a data de um campo do negócio» para retomar no dia que o cliente pediu
---

O passo de espera do follow-up ganhou um terceiro modo: «Até a data de um campo do negócio». Você indica o campo de data do funil (por exemplo `retomar_em`) e, se quiser, quantos dias antes ou depois dessa data a conversa deve voltar. A espera termina à meia-noite do dia certo no fuso da organização, ou na abertura do horário comercial, se ele estiver ligado. Antes, isso pedia três peças combinadas e encerrava a cadência. Contribuição de @webtecnica (#5407, issue #5346 de @niluzz).

A data é lida de novo quando a espera vence: se o cliente remarcou para mais tarde, o fluxo espera a nova data. Data já passada segue na hora. Campo vazio ou que não é uma data sai pela nova saída «Sem data» do passo; se ela não estiver ligada, o fluxo segue em frente em vez de ficar parado. Para publicar, o campo precisa existir como campo de data num funil da conta.

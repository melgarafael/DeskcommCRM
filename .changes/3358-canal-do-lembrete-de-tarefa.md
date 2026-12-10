---
impacto: exige_acao
secao: corrigido
titulo: O lembrete de tarefa sai pelo canal que alcança o número, e o motivo do pulo tem nome
---

O lembrete de tarefa do WhatsApp escolhia o canal da organização sozinho. Numa organização que conectou o Instagram/Facebook **antes** do WhatsApp, o aviso era gravado numa conversa do Instagram — o destino é um telefone, a rede social não disca número, e o envio era recusado pela janela de 24 h fechada. A preferência por canal de telefone já existe desde a #3364; o que faltava era a porta **dizer o que escolheu** e a rodada **agir sobre isso**.

Agora a escolha do canal é explícita: a porta devolve o provider escolhido e se ele é do tipo pedido, e o cron distingue três desfechos que antes eram o mesmo `whatsapp_falhou`.

- **Dois números de WhatsApp:** vem primeiro o que aceita **texto livre a qualquer hora**; entre iguais continua valendo a conexão mais antiga, o mesmo critério de todos os chamadores. Um aviso de sistema abre a conversa, e nela a janela de 24 h nunca esteve aberta — no número de API oficial o texto sai e a plataforma recusa a entrega com 131047.
- **Só canal social conectado:** o lembrete não é mais tentado num canal que não alcança o número. O pulo é registrado como `canal_social` no contador da rodada, e não sobra conversa vazia no inbox.
- **Fora da janela de 24 h:** com canal de API oficial e o contato sem mensagem nas últimas 24 h, o pulo é `fora_da_janela` — a mesma régua da tela do Inbox e do lembrete de agenda.

Os outros chamadores da porta (cadastro de contato e conversa compartilhada) não pedem a preferência de texto livre e continuam escolhendo exatamente como antes.

Crédito: @webtecnica.

## Requer atenção

Quem tinha **só Instagram/Facebook** conectado e ligava o lembrete no WhatsApp deixa de ter a tentativa que falhava: o resultado da rodada passa a contar `canal_social`. O caminho que entrega é conectar um número de WhatsApp (QR ou API oficial) em Configurações › Conexões. Quem já tem WhatsApp não precisa fazer nada.

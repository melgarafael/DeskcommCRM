---
impacto: nada_mudou
secao: corrigido
titulo: O aviso de passagem do CRM passa a exigir mensagem do cliente nas últimas 24 horas
---

Quando só a automação respondia, o cliente ficava calado por dias e uma passagem chegava por um agente externo (MCP), por um relógio ou por uma execução retomada, o aviso "deixei isso com uma pessoa da equipe" saía do nada — no QR Code, no Telegram e no chat do site, onde não havia corte nenhum. No WhatsApp oficial o corte já existia, mas aparecia como falha de envio sem motivo.

No caminho do CRM — o que emite o aviso quando a passagem chega por agente externo (MCP), por automação de relógio, por execução retomada ou pelo botão do caso —, o aviso agora só é disparado se, além de o cliente estar esperando resposta, a última mensagem dele tiver menos de 24 horas. A regra reusa a mesma janela de 24 horas que o produto já aplica ao canal oficial, sem número novo, e vale para os canais que não tinham corte nenhum. A checagem acontece antes do primeiro envio ou da entrada na fila: se o aviso ficar na fila e o canal voltar depois de a janela fechar, o reenvio automático ainda pode entregá-lo, e esse caminho de reenvio não está coberto por esta entrega. Quando o aviso é barrado, a Central mostra em linguagem clara que o cliente não escreve há mais de um dia, em vez de "motivo desconhecido".

A passagem em si continua acontecendo normalmente: a IA é silenciada, o caso nasce na Central e a linha da passagem é registrada, com ou sem aviso ao cliente. O aviso normal também não muda: cliente perguntou nas últimas 24 horas, a IA não teve confiança, a passagem acontece e a frase sai na hora.

O emissor do motor nativo, que pode ser acionado por um follow-up agendado, não entra nesta entrega; a cobertura dele fica para uma decisão à parte do mantenedor.

Contribuição de @yunshu0909, a partir da issue #5793.
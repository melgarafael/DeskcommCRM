---
impacto: capacidade_nova
secao: adicionado
titulo: Convite de equipe também sai pelo WhatsApp, no número já conectado
---

A lista de convites da tela Equipe ganhou a ação "Enviar pelo WhatsApp" no menu de cada convite em aberto. Quem administra escolhe por qual número conectado a mensagem sai e digita o telefone do convidado; a mensagem leva o link de aceite daquele convite, o nome da empresa e o papel de quem entra. É a saída para a instalação em que o e-mail do convite não chega — antes dela, o único caminho era copiar o link e colar à mão numa conversa.

O envio passa pela mesma fila de condições dos avisos de caso: conexão arquivada, conexão pausada, conexão que só manda modelo aprovado, serviço de WhatsApp fora do ar, teto diário do número, destino que é um número da própria conta e instalação sem endereço público. Cada recusa tem nome e frase própria na resposta, então a tela diz por que o convite não saiu em vez de mostrar um erro genérico — e o número do convidado entra mascarado na auditoria (`member.invite_whatsapp_sent`), nunca em claro.

Convite expirado não é enviado: o link assinado de um convite vencido já não abre, e mandá-lo transferiria a frustração para o celular do convidado. A frase da recusa manda reenviar o convite, que renova o link.

O telefone é digitado no momento do envio e não fica guardado no convite, porque `team_invites` não tem coluna para ele; guardá-lo é o passo seguinte, para o reenvio não pedir o número de novo.

Contribuição de @webtecnica (#5714).

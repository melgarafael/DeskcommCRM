---
impacto: capacidade_nova
secao: adicionado
titulo: Mensagem do link do Meet editável por tipo de agendamento
---

A mensagem que acompanha o link do Google Meet deixou de ser frase fixa. Cada tipo de agendamento agora tem dois textos próprios: um para a entrega do link e outro para quando o horário muda. Antes, quem atende "diagnóstico rápido" recebia "Sua reunião está marcada para" — a mensagem automática contradizia o vocabulário que o agente acabou de usar na conversa — e todo cliente via o nome técnico do fuso, como `(America/Sao_Paulo)`.

Os textos ficam na tela do tipo de agendamento, em Editar, e também podem ser gravados pela API de tipos (`PATCH /api/v1/agenda/tipos`). Aceitam as variáveis `{{data}}`, `{{hora}}`, `{{dia_da_semana}}`, `{{quando}}`, `{{link}}` e `{{fuso}}`. Campo vazio mantém a mensagem de sempre, palavra por palavra: quem nunca configurou nada não vê diferença, e o compromisso sem link continua sem falar de link.

Com o link da reunião pronto, ele sempre vai na mensagem, mesmo quando o texto do tipo não usa `{{link}}`: entra numa linha própria no fim, como já acontece no lembrete. Quem escreveu o texto sem a variável não deixa o cliente sem como entrar na sala.

A remarcação tem texto separado porque repetir a frase de primeiro envio, com outra data, faz o cliente achar que o sistema errou.

Organizações que já rodam o sistema recebem as duas colunas na atualização; nenhum dado existente muda.

Contribuição de @webtecnica (#5062).

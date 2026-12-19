---
impacto: nada_mudou
secao: alterado
titulo: Foto, áudio ou documento no meio da coleta de uma extensão repetem a pergunta e não apagam as respostas
---

Quando o cliente manda uma mídia enquanto a extensão está coletando dados (por
exemplo, a foto do laudo na hora em que a pergunta era o nome do paciente), a
pergunta pendente é repetida e as respostas já dadas continuam guardadas. A mídia
nunca vira o valor de um campo e nunca começa uma coleta. Se o cliente insistir
sem responder, a conversa passa para a equipe com o que já foi coletado. A decisão
usa o tipo da mensagem, e não o texto que o sistema monta para a mídia.

O critério veio da análise de @guptasp82-jpg no #3063 e no #3076. O fluxo da
extensão é trabalho de @webtecnica, Surya (@sprakashsurya-debug), @guptasp82-jpg
e @melgarafael nos pedidos #3474, #3477 e #5578.

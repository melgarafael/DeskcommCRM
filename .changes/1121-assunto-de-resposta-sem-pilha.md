---
impacto: nada_mudou
secao: corrigido
titulo: Resposta de cadência não empilha mais "Re:" no assunto
---

No passo de e-mail marcado como "mesma conversa", o assunto da resposta era montado
acrescentando `Re:` ao assunto do passo anterior. Como quem escreve a cadência costuma
copiar o assunto da mensagem anterior — que já vem com `Re:` —, a resposta saía
`Re: Re: Proposta`, e cada passo seguinte acrescentava mais um prefixo. O assunto agora
é normalizado: sai sempre com **um** `Re:`, inclusive quando o passo anterior traz `ENC:`,
`RES:` ou `AW:` (marcas de resposta de clientes em português, alemão e outros).

Base para o e-mail como canal de atendimento (#1121): é a mesma regra que o título da
conversa vai usar quando o fio passar a ser reconhecido por `Message-ID`/`References`.

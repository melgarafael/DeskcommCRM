---
impacto: nada_mudou
secao: corrigido
titulo: O aviso de passagem para a equipe respeita o teto de respostas da conversa
---

O teto anti-banimento (#4590) limita as respostas automáticas de uma conversa por janela, e só vale onde é armado. O `send_message` do turno armava; o aviso genérico de passagem — a frase do produto que sai quando o modelo pede a passagem sem ter falado nada — não armava, e o gate desarmado é no-op. Resultado medido: com o teto em N, o cliente recebia o aviso como N+1, inclusive depois de o próprio teto já ter vetado o primeiro envio do turno (4 mensagens com teto 3).

Agora o aviso de passagem consulta o mesmo teto, pela mesma função que o turno usa, resolvido na borda única por onde passam todos os avisos de escalação — não em cada chamador. Com o teto cheio o aviso não sai: a passagem para a equipe acontece igual, a conversa é pausada pelo caminho de sempre e a Central registra, na linha da passagem, que o cliente NÃO foi avisado e por quê ("A conversa já recebeu o máximo de respostas automáticas da janela"). Com folga, o aviso sai como antes, e a fala do modelo retida na passagem (#5530) segue inalterada. A escalação dentro de um follow-up não entra nessa conta: o teto mede resposta a quem escreveu, e retomada não é resposta.

Crédito: @webtecnica.

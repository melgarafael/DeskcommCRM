---
impacto: nada_mudou
secao: corrigido
titulo: Dois testes automáticos deixam de reprovar por causa da hora do dia
---

Nada muda no sistema instalado. Dois testes da verificação automática dependiam da hora em que rodavam: o das cadências de e-mail reprovava quando começava entre 23h55 e meia-noite (UTC), e o do selo de plantão da Agenda reprovava às 23h59 de Brasília. Agora cada um usa um horário próprio, fixo, e passa em qualquer minuto do dia.

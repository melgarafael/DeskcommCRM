---
impacto: nada_mudou
secao: corrigido
titulo: Dois testes automáticos deixam de reprovar por causa da hora do dia
---

Este conserto não muda o sistema instalado. Dois testes da verificação automática dependiam da hora em que rodavam: o das cadências de e-mail reprovava quando começava entre 23h55 e meia-noite (UTC), e o do selo de plantão da Agenda reprovava às 23h59 de Brasília. No selo, a reprovação apontava um defeito de verdade: quem atende o dia inteiro saía do plantão às 23h59. Esse defeito tem conserto próprio, no #6585. Agora cada teste usa um horário próprio, fixo, e passa em qualquer minuto do dia.

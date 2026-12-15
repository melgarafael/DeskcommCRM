---
impacto: nada_mudou
secao: alterado
titulo: As checagens de pessoa na conversa, lista de teste e janela de envio passam a morar num módulo próprio
---

Antes de chamar a IA, o agente confere três coisas: se uma pessoa está cuidando da conversa, se o contato está na lista de teste do número e se a janela de envio está aberta. Essas três checagens saíram do arquivo principal do atendimento para a pasta `portoes/`. Elas continuam iguais, na mesma ordem e com os mesmos textos: a mudança é só de organização do código, com testes que conferem cada uma no banco. Não há ação para quem opera a VPS.

Contribuição de @angelusbr (#636).

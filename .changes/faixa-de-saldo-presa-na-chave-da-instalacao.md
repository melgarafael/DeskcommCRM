---
impacto: nada_mudou
secao: corrigido
titulo: A faixa «Saldo insuficiente em uma etapa da IA» sai quando a chave da instalação volta a responder
---

Quem usa a chave do provedor da instalação (a do `.env`, sem credencial cadastrada em Provedores de IA) continuava vendo a faixa amarela de saldo depois de recarregar a conta. A faixa agrupava as falhas por ponto da IA, então um ponto raro, como a leitura de foto ou o juiz do volante, só a apagava rodando de novo com sucesso, e podia ficar dias com o atendimento e o roteador já respondendo pela mesma chave. Como o saldo é um só por chave, um sucesso em qualquer ponto que usa a chave da instalação, depois da falha, agora apaga o aviso. Credencial cadastrada segue por credencial, e o sucesso de outro provedor não apaga o aviso. Nenhuma ação é necessária na atualização.

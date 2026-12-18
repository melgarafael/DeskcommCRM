---
impacto: nada_mudou
secao: alterado
titulo: Eventos internos passam a levar só identificadores, e o conteúdo dos processados tem prazo
---

O aviso de pedido da Loja Integrada continua virando pedido do mesmo jeito; por dentro, o evento que o sistema usa para processá-lo passou a apontar para o registro do aviso, que já tem prazo de guarda, em vez de carregar o pedido inteiro. Os eventos internos já processados ficam guardados como antes, mas o texto que viajava neles sai depois de 14 dias, pela rotina diária de retenção. Nada muda na tela nem na configuração.

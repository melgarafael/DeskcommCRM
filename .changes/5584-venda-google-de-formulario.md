---
impacto: nada_mudou
secao: corrigido
titulo: A venda de um negócio que chegou por formulário com clique do Google Ads volta a ser enviada ao Google
---

Quando um formulário ou integração mandava o lead pelo webhook de entrada com o gclid do Google Ads, o clique ficava só no contato, e o negócio criado não registrava de qual anúncio veio. Ao marcar a venda como ganha, ela não era enviada ao Google e aparecia no Histórico de conversões com o motivo "origem Google do negócio ausente". Agora o negócio criado pelo webhook guarda a mesma origem de anúncio que o contato. A venda e as conversões por etapa do Google saem com o clique desse negócio, e ele passa a contar no painel do Google Ads. Negócios já criados com o campo utm_source vazio também deixam de ser recusados por isso. Nada muda para quem não usa conversões do Google Ads.

Contribuição de @DevZcastle.

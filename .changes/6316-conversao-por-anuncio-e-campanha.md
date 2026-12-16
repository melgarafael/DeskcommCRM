---
impacto: capacidade_nova
secao: adicionado
titulo: Desempenho mostra vendas e conversão por anúncio e campanha
---

O cartão "Contatos novos" do Desempenho agora liga a entrada de contatos ao funil de vendas. Por anúncio e por campanha, no mesmo período da tela, ele mostra contatos, propostas, vendas, valor vendido e taxa de conversão, usando o anúncio de primeiro toque gravado na ficha (`ad_id`/`ad_title`) e os campos de campanha existentes.

A linha "Sem anúncio" e a linha "Sem campanha" continuam explícitas para a soma fechar com o total, e anúncio com contatos e sem venda aparece com zero em vez de sumir. Negócio marcado como não comercial fica fora da conta, como no funil. A leitura segue paginada e read-only: se o período passar do teto de leitura, a rota recusa com o motivo em vez de devolver número cortado.

Campanha só aparece quando o contato trouxe o campo (UTM do site/landing ou resolução da hierarquia do anúncio); contato de clique-para-WhatsApp sem esse dado cai em "Sem campanha", como já acontece na ficha. O cartão atribui pelo primeiro toque do contato, e a tela do Google Ads conta pela origem de cada negócio: os dois números podem diferir, e a legenda do cartão diz isso.

Contribuição de @webtecnica, a partir da issue #6316.

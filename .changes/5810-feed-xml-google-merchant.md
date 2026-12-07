---
impacto: capacidade_nova
secao: adicionado
titulo: O catálogo por feed aceita XML no padrão Google Merchant (RSS e Atom)
---

Em **Produtos › Fonte do feed** há agora a opção **XML**, ao lado de JSON e CSV. Ela lê o feed no padrão Google Merchant, que muitas plataformas de loja já exportam: RSS 2.0 (`<item>`) e Atom (`<entry>`), com os campos `g:id`, `g:title`, `g:description`, `g:price`, `g:image_link`, `g:additional_image_link` e `g:quantity`, e com o preço escrito com a sigla da moeda (`149.90 BRL`). A sigla só é aceita quando é a moeda da sua organização; em outra moeda o item aparece com erro de preço, em vez de ser gravado com o valor errado.

No XML, `g:sale_price` vira o preço do produto enquanto a promoção vale: com `g:sale_price_effective_date`, só dentro dessa janela; fora dela, ou com uma data que não dá para ler, vale o `g:price`. Feeds JSON e CSV que já existem não mudam: uma coluna `sale_price` neles continua sem efeito. A sincronização automática lê a fonte XML do mesmo jeito que o botão Aplicar. O módulo do catálogo por feed segue desligado de fábrica, e nenhuma configuração é necessária.

Contribuição de @DevZcastle (#5810).

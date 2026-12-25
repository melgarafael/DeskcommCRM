---
impacto: capacidade_nova
secao: adicionado
titulo: O catálogo do agente pode vir do Bling, com preço e estoque sincronizados
---

A integração com o Bling traz os produtos e o saldo de estoque do ERP para o catálogo do agente sem cadastro duplicado. O produto que já existe no catálogo pelo mesmo SKU passa a ser atualizado em vez de ganhar um segundo cadastro, e o que veio do Bling é reconhecido pelo identificador do ERP nas sincronizações seguintes. As credenciais da conta ficam guardadas cifradas, como as dos outros conectores, e uma falha no token não altera o catálogo. Produtos do feed e do Bling podem conviver na mesma organização: cada rodada enxerga só a própria origem e não desativa os da outra. Nesta fatia a sincronização roda pelo cron de catálogo e ainda não tem tela própria de configuração.

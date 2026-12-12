---
impacto: nada_mudou
secao: corrigido
titulo: Cadastro de número recusado em Telefonia não deixa erro solto no navegador
---

Em Conexões › Telefonia, quando a rota recusava o cadastro de um número (por exemplo, sem tronco configurado), o aviso aparecia na tela, mas a recusa também escapava como erro não tratado no console do navegador. Agora a tela trata a recusa: o aviso continua o mesmo, o diálogo continua aberto com o que foi digitado, e o console fica limpo.

Crédito: @jay23606.

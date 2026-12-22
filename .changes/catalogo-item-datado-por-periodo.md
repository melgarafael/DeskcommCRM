---
impacto: capacidade_nova
secao: adicionado
titulo: Catálogo com itens datados e leitura por período (hoje, fim de semana, semana, mês)
---

Com a chave **Capacidade do produto** ligada nas configurações da empresa, o catálogo passa a aceitar `inicio_em` e `fim_em` no item (show, sessão, temporada) e o assistente ganha a leitura `crm_list_dated_items`, que responde "o que tem hoje?", "e no fim de semana?", "o que tem esta semana?" e "qual a programação do mês?" com a conta de calendário feita no servidor, no fuso da empresa. Por ora a data entra pela API (`POST`/`PATCH /api/v1/products`); a tela do catálogo fica para uma próxima fatia. Com a chave desligada, a ferramenta não aparece para o agente nem na tela de capacidades, e a API recusa as datas com 422. Item que já passou deixa de aparecer sozinho; quem não usa data continua com a loja como antes.

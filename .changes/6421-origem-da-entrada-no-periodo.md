---
impacto: exige_acao
secao: corrigido
titulo: Leads por origem e Conversas e vendas mostram a origem que a entrada tinha na data dela
---

Um contato que entrou sem anúncio e, meses depois, clicou num anúncio passava a
contar como vindo desse anúncio também no relatório do mês em que entrou. O
número de um mês já fechado mudava sem que ninguém editasse nada.

Agora a origem de uma entrada é a que existia na data dela: um toque de anúncio
gravado depois da entrada não conta mais como Meta Ads ou Google Ads no relatório
do período anterior. Quando esse clique traz `utm_source` (modelo de rastreamento
do Google, formulário), a entrada antiga ainda aparece em Outras: isso segue
aberto na #6421. Contatos gravados antes do registro da hora do anúncio seguem
lidos como antes.

## Requer atenção

Os números de meses já fechados em Leads por origem e Conversas e vendas passam a ser
os corretos. Se você copiou ou exportou esses números antes desta versão (planilha,
relatório enviado a cliente ou gestor de tráfego), eles não batem mais com a tela:
refaça a conta a partir da tela atual. Nada precisa ser feito no sistema.

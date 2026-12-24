---
impacto: capacidade_nova
secao: adicionado
titulo: O relatório do funil para a IA passa a dar a taxa de conversão do funil inteiro
---

Quem opera a instalação não precisa fazer nada.

Quem conecta um aplicativo de IA ao CRM (pelo servidor MCP) e pergunta "qual foi a taxa de conversão do meu funil no mês passado?" passa a receber um número só, sempre com a mesma conta: dos negócios criados no período, quantos estão ganhos hoje. A ferramenta `crm_get_funnel_report` devolve esse número no campo `taxa_do_funil`, com os negócios criados, os ganhos e a taxa. Quando o pedido não escolhe um funil, vem também a linha de cada funil.

Antes, o relatório dava só a taxa de cada passagem entre etapas, e a IA montava a do funil inteiro por conta própria: numa prova, a mesma pergunta sobre os mesmos dados recebeu 50% numa resposta e 25% em outra.

Como ler o número:

- O negócio criado no período e ainda aberto entra na conta e pode virar ganho depois. Um período recente tende a mostrar taxa menor, e a taxa de um mês passado pode subir se você perguntar de novo mais tarde.
- Negócio criado antes do período fica fora, mesmo que tenha sido ganho dentro dele. Negócio marcado como não comercial também fica fora.
- Negócio levado para outro funil conta uma vez, no funil para onde foi, com a data em que foi levado. Se a troca foi registrada com um motivo de perda (preço, por exemplo), o relatório de Perdas conta essa perda, e a taxa do funil não.
- Uma nova tentativa em outro funil, a partir de um negócio já perdido ou ganho, não é troca: o negócio encerrado continua contando no funil e no mês em que foi criado (a perda, como no relatório de Perdas), e a nova tentativa conta como negócio novo.
- Se o negócio levado para outro funil for reaberto no funil de onde saiu, ele volta a contar lá, e continua contando no funil para onde foi.
- Período sem nenhum negócio criado sai sem taxa, e não como zero.
- "Ganho" é o negócio fechado como ganho, com o nome que o seu funil dá a isso ("Pago", por exemplo).
- Quando o período pedido tem mais de 5.000 negócios criados, a taxa não sai pela metade: a IA recebe o aviso para pedir um período menor.

A tela Análise e a rota `GET /api/v1/metrics/funil` não mudaram.

---
impacto: nada_mudou
secao: corrigido
titulo: O relatório de funil não conta mais como perdido o negócio levado para outro funil
---

Levar um negócio para outro funil encerra o card no funil de origem e abre uma cópia no destino. O relatório de funil, na API e na ferramenta de IA, mostrava esse encerramento como um negócio perdido na contagem por origem. Agora o card de origem fica fora dessa contagem e da de negócios criados: quem conta é a cópia no funil de destino, quando ela cai no período.

O número de perdidos por origem pode diminuir depois da atualização, inclusive em períodos que já passaram, porque o relatório é calculado na hora com os dados de hoje. A perda comum continua contada, e a nova tentativa em outro funil de um negócio já encerrado também. Se a troca foi registrada com um motivo de perda, como preço, o relatório de Perdas ainda a conta, e este não. As passagens entre etapas não mudam. Nenhuma ação é necessária.

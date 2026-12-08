---
impacto: capacidade_nova
secao: adicionado
titulo: Descrição e fechamento previsto aparecem no card do Quadro e em duas colunas da Lista
---

A face do card do Quadro passa a mostrar a **Descrição** do negócio logo abaixo do valor, cortada em duas linhas (uma na densidade compacta) com o texto inteiro no `title`, e o **Fechamento previsto** na linha de baixo, entre o responsável e o tempo na etapa. Na aba **Lista**, entram duas colunas entre Etapa e Valor — Descrição e Fechamento previsto —, com a data no formato dia/mês/ano do idioma de quem lê.

Negócio sem descrição ou sem data continua exatamente como hoje: nada é desenhado naquele lugar, e o card não ganha faixa vazia. A data é a coluna `date` do banco (`crm_leads.expected_close_date`), exibida no dia civil gravado — sem deslize de fuso —, e data ilegível não vira "Invalid Date": a célula e o rodapé ficam como estavam.

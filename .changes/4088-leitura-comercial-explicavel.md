---
impacto: capacidade_nova
secao: adicionado
titulo: Leitura comercial explicável por negócio
---
A API `GET /api/v1/leads/leitura-comercial` (gestor) devolve, para cada negócio aberto da organização (ou só para um, com `lead_id`), um indicador de risco ou oportunidade com os motivos e o campo de origem de cada um. A nota e o risco são os mesmos cálculos já existentes; a leitura é somente leitura e não envia mensagem ao cliente. A tela exibe a leitura no cabeçalho do dossiê do negócio (onde a nota aparece) e na linha do Radar (onde o risco aparece), e o próximo retorno é escolhido pela data, não pelo texto.

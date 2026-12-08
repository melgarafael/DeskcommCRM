---
impacto: nada_mudou
secao: corrigido
titulo: Contorno de controle deixa de usar a borda decorativa
---

A borda que delimita campo, seletor e botão deixa de ser `--color-border-strong` (1,59:1 no tema claro e 1,69:1 no escuro, abaixo do piso de 3:1 para componente) e passa a `--color-border-control`, o token de 3:1 que o #5850 criou. Telas: Google Ads (conta de leitura, seletor de conta e de período, busca da tabela), chips de tipo e de convidados da agenda, anel do dia de hoje e as pílulas de "quem conduz". Só o token mudou — espessura, estilo e layout seguem iguais. `--color-border-strong` continua existindo para o que não é controle (marcador tracejado, conector de canvas, selo de avatar), e a cerca de contraste agora reprova qualquer borda de controle que volte a usá-lo. Nenhuma ação necessária na VPS.

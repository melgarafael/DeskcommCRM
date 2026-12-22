---
impacto: nada_mudou
secao: corrigido
titulo: Configuração da Operação do dia aparece em inglês
---

Em Operação › Relatórios do dia › **Configuração da Operação do dia**, com o seletor do topo em «EN», o título, a explicação, os quatro campos de etiqueta, o campo das etapas que contam como proposta, a opção de salvar o relatório todo dia e a mensagem de erro ao salvar passam a sair em inglês.

O `.tsx` já chamava `t()` nessas frases; faltavam as nove chaves no catálogo `lib/i18n/traducoes/en.json`:

- `Erro ao salvar a configuração.` → `Error saving the configuration.`
- `Configuração da Operação do dia` → `Daily operation configuration`
- `As etiquetas da conversa que separam as seções, e quando o relatório diário é salvo.` → `The conversation tags that separate the sections, and when the daily report is saved.`
- `Etiqueta de projeto grande` → `Big project tag`
- `Etiqueta de reclamação` → `Complaint tag`
- `Etiqueta de urgente` → `Urgent tag`
- `Etiqueta de pedido de produto` → `Product request tag`
- `Etapas do funil que contam como proposta (pedaços do nome, separados por vírgula)` → `Pipeline stages that count as a proposal (parts of the name, separated by commas)`
- `Salvar o relatório automaticamente todo dia` → `Save the report automatically every day`

Refs #6814.

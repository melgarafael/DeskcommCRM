---
impacto: nada_mudou
secao: corrigido
titulo: Campo numérico personalizado agora exibe valores gravados como texto numérico
---
No editor de campos personalizados (ficha do contato, painel da caixa de entrada e dossiê do negócio), campos do tipo `number` apareciam em branco quando o valor salvo em `custom_fields` vinha como texto numérico (por exemplo `"20"`, comum em gravações de agentes de IA ou webhooks). Agora o campo exibe valores numéricos finitos salvos como texto, da mesma forma que `currency`, mantendo a gravação como número ao editar.

Crédito: @faru1983.

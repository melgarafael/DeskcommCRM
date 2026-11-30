---
impacto: capacidade_nova
secao: corrigido
titulo: Campo de lista aceita número e sim/não do agente quando o valor casa com uma opção
---

Quando o agente de IA preenchia um campo de lista com um número (por exemplo `4` em "adultos") ou com verdadeiro/falso (em "tem crianças"), o sistema recusava o valor, mesmo com "4" ou "Sim" na lista, e o dado não chegava ao card. Agora o número é comparado pela sua forma em texto, e verdadeiro/falso vira "Sim"/"Não" quando o campo tem essas opções. O que não está na lista continua recusado, e a recusa passa a dizer quando o valor veio como número ou como verdadeiro/falso, em vez de mostrar um "4" que parece estar na lista. Nada a fazer na atualização.

Se a sua integração grava campos de lista pela API ou pelas ferramentas do MCP, ela pode mandar `4` ou `true` e o valor é gravado como o texto da opção (`"4"`, `"Sim"`). Isso vale também para campo que aceita valor novo: um número que casa com uma opção agora é gravado como o texto dela, onde antes ficava como número. Na recusa `422 custom_field_value_not_in_list`, cada item de `details.recusas` pode trazer o campo novo `tipoRecebido`, com `numero` ou `booleano`.

Contribuição de @webtecnica, a partir da issue #5328.

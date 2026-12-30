---
impacto: nada_mudou
secao: corrigido
titulo: Negócio reaberto não é mais perdido de novo com o motivo da perda antiga
---

Um negócio perdido que voltou a ficar aberto guarda o motivo da primeira perda. Se ele fosse levado de novo para a etapa de perda sem um motivo novo, o sistema aceitava e gravava a causa antiga, e o relatório de perdas contava um motivo que ninguém informou. No quadro e na página do negócio a janela do motivo já abria. Agora a mesma regra vale nos outros caminhos: mover em lote, webhook de entrada, automação, acompanhamento, API e a ferramenta `crm_move_lead_stage` do MCP.

Nesses caminhos, mover um negócio reaberto para a etapa de perda sem motivo é recusado com `lost_reason_required` (422 na API) e o negócio fica onde está, como já acontecia com um negócio que nunca foi perdido. Você não precisa fazer nada para atualizar. Se uma automação ou um fluxo antigo seu move para a etapa de perda sem motivo, escolha o motivo na ação ou no bloco «Mover lead no funil»; na API e no MCP, mande o campo `lost_reason`. O webhook de entrada e a opção de mover o card quando o cliente responde não têm onde informar o motivo: por eles, o negócio reaberto não vai para a etapa de perda. Negócio que já está perdido continua podendo ser reordenado sem motivo novo, e perdas já registradas não mudam.

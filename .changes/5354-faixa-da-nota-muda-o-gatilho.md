---
impacto: capacidade_nova
secao: adicionado
titulo: A tela de automações ganha o gatilho "quando a faixa da nota de chance de compra mudar"
---

Em Automações, a regra agora pode disparar quando a faixa da nota de chance de compra de um negócio muda — por exemplo, quando o cliente vira "quente" e a equipe quer mandar uma mensagem de WhatsApp. O evento é emitido pelo próprio cálculo da nota, uma vez por mudança de faixa (recálculo que devolve a mesma faixa não dispara), e a ação de envio resolve a origem do atendimento como nos outros gatilhos de negócio. A análise de histórico importado só anota: ela grava a nota sem disparar regra deste gatilho. A condição pela nota em regras de automação ainda não está disponível: a nota como condição vale para os fluxos de follow-up (#5355, PR #5410).

Contribuição de @webtecnica.

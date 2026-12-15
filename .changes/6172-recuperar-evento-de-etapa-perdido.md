---
impacto: capacidade_nova
secao: adicionado
titulo: A varredura recupera a conversão de Meta/Google quando o evento de movimento do card se perdeu
---

Mover um card de etapa emite um evento interno (o `lead.stage_changed`) que é a ponte para a conversão da Meta e do Google no cliente. Essa emissão corria **depois** do movimento, solta da transação — se o processo caiu (ou a rede do banco falhou) exatamente ali, o card tinha mudado de etapa mas o evento nunca existiu, e a conversão não chegou ao cliente, sem erro nem log nenhum.

Agora uma varredura de fundo, 5 em 5 minutos, reencontra esse estado exato — card parado num estágio com conversão ligada da Meta ou do Google, cuja mudança de etapa não deixou evento no banco — e devolve a linha para a fila que já existe. Quem manda a conversão é o caminho já registrado: a varredura só reescreve o evento perdido, não envia nada direto. O envio nunca se duplica, porque o livro-razão de conversão já trava o que saiu.

Não afeta quem não usa conversão de etapa da Meta/Google: a varredura só age num estágio com essa regra ligada.

---
impacto: nada_mudou
secao: corrigido
titulo: O gatilho «Etapa do funil» inscreve na fila mesmo quando a origem do atendimento não serve
---
Um negócio que entra na etapa de um fluxo de follow-up podia ficar fora da fila sem erro nenhum: o gatilho inscrevia o contato com a fronteira de atendimento **resolvida a partir do evento** (`fn_service_event_origin`), e quando essa resolução não servia — o retrato do atendimento anotado no evento já não era o vigente, a observação falhou, ou o evento é anterior ao número pareado —, o produtor desistia em silêncio. A fila ficava zerada com os negócios parados na etapa, e o único caminho que funcionava era inscrever à mão pelo painel do contato.

Agora a inscrição automática usa a **mesma regra da inscrição manual**: aproveita a fronteira do evento quando ela serve e, quando não serve, **abre o atendimento** e inscreve assim mesmo — um follow-up é uma sequência nova, não a continuação do atendimento que gerou o evento. Vale para os dois gatilhos automáticos que inscrevem por evento de negócio («Etapa do funil» e «Negócio criado»). Organização sem nenhum número conectado continua não inscrevendo, mas o motivo passa a ser contado no registro do evento (`sem_canal`), em vez de se confundir com "contato já está em outro fluxo". Nenhuma ação é necessária na atualização.

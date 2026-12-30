/**
 * A política de retenção — regra PURA, sem banco e sem env, para a poda da fila
 * e o expurgo da auditoria (issue #261).
 *
 * ─── Por que um módulo, e não `z.coerce.number()` em `lib/env.ts` ───────────
 *
 * `lib/env.ts` LANÇA quando o schema recusa, e no Next isso acontece na primeira
 * requisição — com healthcheck TCP puro, o contêiner fica `healthy` com 100% das
 * respostas em 500. É a mesma armadilha documentada em `AI_BUDGET_ENFORCEMENT`:
 * um `z.coerce.number().int().positive()` aqui transformaria
 * `JOB_QUEUE_RETENTION_DAYS=noventa` — digitado às 2h por quem está tentando
 * liberar espaço — no derrubador do produto inteiro. As duas chaves entram como
 * `z.string()` e são interpretadas AQUI, onde lixo resolve para o lado seguro.
 *
 * ─── O piso não é sugestão ──────────────────────────────────────────────────
 *
 * Este módulo devolve o número que o CHAMADOR pede ao banco; para a FILA e a
 * AUDITORIA o piso de verdade mora dentro de `fn_podar_fila_de_jobs` e
 * `fn_expurgar_auditoria_vencida` (`greatest(..., piso)`), porque só lá ele vale
 * para QUALQUER chamador — inclusive um `psql` na mão. Repeti-lo aqui serve para
 * outra coisa: para o operador ver no log que o valor dele foi elevado, em vez
 * de descobrir pela ausência de efeito. Os dois lados usam as mesmas constantes
 * deste arquivo, e `tests/invariants/retencao-poda-e-expurgo.test.ts` compara os
 * dois.
 *
 * ⚠️ A CAPTAÇÃO É A EXCEÇÃO, e por isso o aviso NÃO diz mais "o piso também é
 * aplicado dentro da função do banco": para `webhook_lead_captures` isso seria
 * FALSO. A poda dela é um DELETE do admin client (`lib/webhooks/retencao-da-
 * captacao.ts`), não uma `security definer` — não há função onde enfiar o piso,
 * e o alcance dele termina no TypeScript. Uma frase que promete uma proteção
 * inexistente é pior que a ausência da frase: ela faz quem lê parar de checar.
 */

/** 90 dias. Longe o bastante do horizonte em que "1º outbound" ainda diz algo. */
export const RETENCAO_FILA_DIAS_PADRAO = 90;
/** Piso da fila: abaixo disso a cascata em `send_ledger` alcança lead vivo. */
export const RETENCAO_FILA_DIAS_PISO = 7;
/** 1825 dias = os 5 anos da regra L-10 (`docs/business-rules`, L-10). */
export const RETENCAO_AUDITORIA_DIAS_PADRAO = 1825;
/** Piso da auditoria: o knob nunca vira apagador de rastro recente. */
export const RETENCAO_AUDITORIA_DIAS_PISO = 90;
/**
 * 365 dias para o HISTÓRICO de leads captados (`webhook_lead_captures`).
 *
 * Muito mais longo que a fila e mais curto que a auditoria, e as duas pontas
 * têm razão: a linha não é despejo de depuração (é o que a aba "Leads
 * recebidos" mostra, e a pergunta útil — "de qual campanha veio quem fechou?" —
 * é de meses atrás), mas também não é rastro legal de 5 anos. Um ano fiscal
 * inteiro, a ~1 kB por formulário: 300 leads/dia dão ~110 MB.
 */
/**
 * Quantos dias de PASSADO o espelho da agenda conectada guarda.
 *
 * `calendar_external_events` é cache do que o Google já tem: reconstruível pelo
 * sync, apagado em cascata quando a conexão sai. Sem prazo, "espelho" vira só um
 * nome mais simpático para um arquivo permanente de compromissos de terceiros —
 * guardado por um produto que declarou não ser o controlador daquele dado.
 *
 * O corte é por `ends_at`, nunca por `created_at`: compromisso futuro não
 * envelhece, e apagá-lo faria a agenda marcar em cima de hora ocupada.
 */
export const RETENCAO_ESPELHO_AGENDA_DIAS_PADRAO = 90;

/**
 * Piso BAIXO de propósito, ao contrário do da auditoria.
 *
 * 90 dias de piso existem lá para o knob não virar apagador de rastro depois de
 * um incidente. Aqui é cache: quem quiser mais passado pede ao sync, que repõe.
 * Piso alto não protegeria ninguém — só guardaria mais tempo dado de terceiro.
 */
export const RETENCAO_ESPELHO_AGENDA_DIAS_PISO = 7;

export const RETENCAO_CAPTACAO_DIAS_PADRAO = 365;
/**
 * Piso da captação: o knob nunca vira apagador de ORIGEM.
 *
 * A tabela guarda de onde o contato veio — a página, o IP, a campanha, o
 * consentimento implícito de ter preenchido. Trinta dias é o mínimo em que essa
 * pergunta ainda tem chance de ser feita.
 *
 * ⚠️ DIFERENÇA DECLARADA em relação aos dois pisos acima: aqueles moram DENTRO
 * de uma função do banco (`greatest(..., piso)`), o que os faz valer até para
 * um `psql` na mão. Este mora no TypeScript que apaga
 * (`lib/webhooks/retencao-da-captacao.ts`), porque a poda da captação é um
 * DELETE do admin client, não uma `security definer` — não há função onde
 * enfiá-lo. O alcance é menor e está escrito aqui em vez de presumido.
 */
export const RETENCAO_CAPTACAO_DIAS_PISO = 30;

/**
 * 365 dias para a CONVERSA DO CASO (`agent_case_chat_messages`, migration 0281).
 *
 * Um ano fiscal de deliberação. Depois disso, "por que decidimos assim" é
 * respondido pelos EVENTOS do caso — que são o registro da decisão —, não pela
 * conversa que a precedeu. Guardar a deliberação para sempre seria manter
 * indefinidamente texto sobre uma pessoa identificável cuja utilidade acabou.
 */
export const RETENCAO_CONVERSA_DO_CASO_DIAS_PADRAO = 365;
/**
 * Piso da conversa do caso: 90 dias, o MESMO da auditoria e pela mesma razão.
 *
 * O knob nunca vira apagador de deliberação recente — a pergunta "quem decidiu
 * o quê, e com base em quê" ainda se faz três meses depois. O piso mora DENTRO
 * de `fn_expurgar_conversa_do_caso_vencida` (`greatest(...)` no corpo), o que o
 * faz valer para qualquer chamador, inclusive um `psql` na mão; a cópia aqui
 * serve para o operador ver no log que o valor dele foi elevado, em vez de
 * descobrir pela ausência de efeito.
 */
export const RETENCAO_CONVERSA_DO_CASO_DIAS_PISO = 90;

/**
 * 1825 dias (5 anos) para a PASSAGEM para uma pessoa
 * (`passagens_de_atendimento`, migration 0291).
 *
 * O mesmo horizonte da auditoria, e pela mesma razão: a passagem é rastro de
 * ATENDIMENTO — quem assumiu a conversa de quem, quando, por quê e quanto tempo
 * a pessoa esperou. É a linha que responde a uma reclamação de dois anos atrás,
 * e é de onde sai a medida de repetição que diz se o briefing serviu para
 * alguma coisa.
 */
export const RETENCAO_PASSAGEM_DIAS_PADRAO = 1825;
/**
 * Piso da passagem: 90 dias, o mesmo da auditoria.
 *
 * O knob nunca vira apagador de rastro recente. O piso mora DENTRO de
 * `fn_expurgar_passagens_vencidas` (`greatest(...)` no corpo), o que o faz valer
 * para qualquer chamador, inclusive um `psql` na mão; a cópia aqui serve para o
 * operador ver no log que o valor dele foi elevado, em vez de descobrir pela
 * ausência de efeito.
 *
 * ⚠️ O piso NÃO é a única proteção desta tabela, e a outra é mais forte: a
 * função só apaga linha com `reconhecido_em is not null`. Passagem aberta é
 * demanda viva — alguém do outro lado está esperando e ninguém assumiu — e
 * apagá-la por idade seria o expurgo virando esquecedor de pendência.
 */
export const RETENCAO_PASSAGEM_DIAS_PISO = 90;

/**
 * 180 dias para o REGISTRO DE ENTREGA do aviso de caso
 * (`entregas_de_aviso_de_caso`, migration 0292).
 *
 * Bem mais curto que a passagem e que a auditoria, e o motivo é a pergunta: a
 * única que esta tabela responde — "o aviso daquele caso saiu?" — é de semanas,
 * não de anos. Depois de seis meses o caso já foi resolvido ou abandonado, e o
 * que sobrou dele está nos EVENTOS do caso, que são o registro da decisão.
 *
 * A linha não guarda texto nenhum (só `corpo_hash`), então o que se poda aqui é
 * volume de operação, não relato de pessoa.
 */
export const RETENCAO_AVISO_DE_CASO_DIAS_PADRAO = 180;
/**
 * Piso do aviso: 30 dias — o mais baixo dos pisos com dono no SQL, e de
 * propósito.
 *
 * Os 90 dias da auditoria existem para o knob não virar apagador de RASTRO
 * LEGAL. Aqui o rastro é operacional, e o que o piso protege é outra coisa: o
 * incidente que ainda está sendo apurado. "Por que a equipe não foi avisada na
 * semana passada?" é uma pergunta de dias, não de trimestres — e um mês é o
 * mínimo em que ela ainda tem chance de ser feita.
 *
 * O piso mora DENTRO de `fn_expurgar_avisos_de_caso_vencidos`
 * (`greatest(...)` no corpo), o que o faz valer para qualquer chamador,
 * inclusive um `psql` na mão; a cópia aqui serve para o operador ver no log que
 * o valor dele foi elevado, em vez de descobrir pela ausência de efeito.
 */
export const RETENCAO_AVISO_DE_CASO_DIAS_PISO = 30;

/**
 * 365 dias para os CANDIDATOS da prospecção nativa (`prospecting_candidates`,
 * migration 0369; expurgo na 0408, issue #1313).
 *
 * Guarda nome, telefone, endereço e identificador de lugar — a pessoa que mais
 * cedo ou mais tarde vai ser abordada, e que em muitos casos nunca falou com a
 * empresa. Um ano é a decisão do dono do projeto (24/09/2026, PR #1577),
 * alinhado ao horizonte da conversa do caso e da captação: depois disso o
 * funil responde por EVENTOS, não por raspagem parada.
 *
 * Quem APLICA é `fn_expurgar_prospeccao_vencida` (migration 0408), chamada em
 * lotes pelo cron `data-retention` — e o piso mora DENTRO do corpo da função,
 * `greatest(...)`, como as sete irmãs: só assim ele vale para qualquer
 * chamador, inclusive um `psql` na mão.
 *
 * Duas guardas que a função impõe e esta declaração não pode expressar:
 * - `status not in ('queued','sending')` — trabalho vivo nunca entra no
 *   expurgo, em nenhuma idade;
 * - `suppression_salt is null` — os tokens de supressão (`suppression_salt`,
 *   `suppression_place`, `suppression_phone`) de quem exerceu opt-out/exclusão
 *   NUNCA são expurgados: é o tombstone que faz o trigger
 *   `prospecting_refuse_erased` barrar a reimportação futura da mesma pessoa.
 *   Expurgá-lo reabriria a porta que a anonimização (0370) fechou.
 */
export const RETENCAO_PROSPECCAO_DIAS_PADRAO = 365;
export const RETENCAO_PROSPECCAO_DIAS_PISO = 90;

/**
 * SEM PRAZO, de propósito: as MARCAS DA RECUSA DO ATENDIMENTO POR IA
 * (`lgpd_marcas_da_recusa_da_ia`, migration 9847).
 *
 * Quem recusou o atendimento por IA e depois teve os dados anonimizados deixa
 * só uma marca irreversível de cada número (HMAC com a chave da instalação),
 * sem o número, sem nome e sem ligação com a ficha. Ela existe para cumprir o
 * pedido do próprio titular, que continua de pé depois da anonimização: a
 * ficha que nascer com o número nasce recusada. Por isso vive enquanto a
 * organização existir, e o cron `data-retention` NUNCA a expurga — é o mesmo
 * raciocínio do tombstone de supressão da prospecção acima.
 *
 * Não há constante nem knob: um prazo configurável seria um jeito de apagar a
 * recusa por idade. Quem a desfaz é o titular (a confirmação pelo próprio
 * número, quando existir), nunca o relógio.
 */

/**
 * 90 dias para as OBSERVAÇÕES DO JEV (`jev_observacoes`, migration 0421).
 *
 * A linha não guarda texto de cliente — só os rótulos do Jev e do mecanismo de
 * hoje e se concordaram. Ela existe para uma pergunta só: "posso deixar o Jev
 * decidir esta tarefa?", respondida pela concordância recente. Três meses é
 * folga sobre a janela que o cartão mostra.
 *
 * Quem aplica é `fn_expurgar_observacoes_do_jev` (0421), em lotes pelo cron
 * `data-retention`, com o piso no CORPO da função, como as irmãs.
 */
export const RETENCAO_OBSERVACOES_DO_JEV_DIAS_PADRAO = 90;
/**
 * Piso de 30 dias: a janela da concordância no cartão
 * (`app/api/v1/ai/jev/route.ts`). Abaixo dela o cartão continuaria dizendo
 * "nos últimos 30 dias" contando menos do que isso.
 */
export const RETENCAO_OBSERVACOES_DO_JEV_DIAS_PISO = 30;

/**
 * 30 dias para o RASCUNHO SUGERIDO POR INTEGRAÇÃO já vencido
 * (`conversation_drafts`, migration 0419 / issue #1611; expurgo pedido na #1686).
 *
 * O relógio é `expires_at`, NUNCA `created_at` — a mesma decisão do espelho da
 * agenda, e pela mesma razão: a linha só responde enquanto a janela dela está
 * aberta. Depois do vencimento o link `?rascunho=` não abre, `consumirRascunho`
 * recusa (`lib/inbox/rascunho-sugerido.ts`) e o texto é proposta que NINGUÉM
 * enviou. Trinta dias é o prazo de apurar "o link chegou, por que não abriu?";
 * depois disso o que houve de operação está na trilha
 * (`conversation.draft_created` / `conversation.draft_used`), que responde sem
 * guardar o texto da pessoa de novo.
 *
 * Quem aplica é o cron `data-retention` (a décima poda), em lotes, com este piso
 * aplicado NO TYPESCRIPT: a poda é um DELETE do admin client
 * (`app/api/v1/cron/data-retention/route.ts`), não uma `security definer` — não
 * há função onde enfiar o piso, e é a MESMA exceção declarada para a captação
 * acima. Por isso a cerca `tests/unit/retencao-todo-piso-tem-dono.test.ts` a
 * lista em `SEM_FUNCAO_NO_SQL`, com esta razão escrita aqui.
 */
export const RETENCAO_RASCUNHO_DIAS_PADRAO = 30;
/**
 * Piso de 7 dias CONTADOS DO VENCIMENTO — nunca do `created_at`.
 *
 * Sete dias é a janela em que "o link do rascunho não abriu" ainda é pergunta
 * viva (o texto vale 24 h por padrão, `JANELA_PADRAO_HORAS`). Abaixo disso o
 * knob viraria apagador de rastro de INCIDENTE; acima, nada se protegeria: a
 * linha não tem leitor depois do vencimento, e apagá-la cedo ou tarde não muda
 * o que a trilha de auditoria responde.
 */
export const RETENCAO_RASCUNHO_DIAS_PISO = 7;

/**
 * 90 dias para os CANDIDATOS AO GOLDEN SET (`golden_candidates`, migration 0428).
 *
 * A linha não guarda texto de cliente — só o rótulo do near-miss de skill ou da
 * divergência classificador×modelo e os ponteiros do lead e do job. Ela existe
 * para uma pergunta só ("este probe merece curadoria?"), respondida nos
 * primeiros meses; depois disso o rótulo não muda a curadoria de ninguém, e a
 * issue que criou a tabela (#1695) é justamente sobre dado de titular parado
 * fora de qualquer prazo.
 *
 * Quem aplica é `fn_expurgar_candidatos_do_golden` (0428), em lotes pelo cron
 * `data-retention`, com o piso no CORPO da função, como as irmãs.
 */
export const RETENCAO_CANDIDATOS_GOLDEN_DIAS_PADRAO = 90;
/**
 * Piso de 30 dias: a janela em que um near-miss ainda é curável. Abaixo dela a
 * poda viraria apagador de rastro recente para quem acabou de ligar o knob.
 */
export const RETENCAO_CANDIDATOS_GOLDEN_DIAS_PISO = 30;

/**
 * 365 dias para a MÍDIA de mensagem (`messages.media_storage_path` / bucket
 * `whatsapp-media`, migration 0432).
 *
 * É o padrão do formulário da organização (`organizations.media_retention_days`,
 * migration 0432/#1731). A MÍDIA que a empresa promete guardar não é tratada
 * como a auditoria (1825 dias): é o ATTACHMENT do canal, reconstruível pelo
 * provedor enquanto ele a tiver — o que a política segura é o custo e a
 * finalidade, não o histórico legal.
 *
 * Quem APLICA é `fn_enfileirar_midia_vencida` (0432 + 0557), chamada em lotes
 * pelo cron `media-retention` — e o piso mora DENTRO do corpo da função
 * (`greatest(...)`), valendo para qualquer chamador, inclusive um `psql` na mão.
 *
 * ⚠️ MÍDIA TEM INTERRUPTOR (migration 0557, issue #1534): a função só enfileira
 * mídia vencida de organização com `media_retention_enforced = true`, que é o
 * PADRÃO — a limpeza roda desde a 0432 e quem já existia continua com ela
 * (doc 92, opção A). Esta dupla de constantes descreve o PADRÃO e o PISO; quem
 * decide se VALE para uma organização é o interruptor, não estes números.
 */
export const RETENCAO_MIDIA_DIAS_PADRAO = 365;
/**
 * Piso de 30 dias para a MÍDIA: o mesmo piso que o formulário do tenant.
 *
 * Valor menor gravado direto no banco encontra o `greatest(..., 30)` no corpo
 * da função e vira 30 — a régua do formulário é também a do banco, como as
 * irmãs. Não pode ficar abaixo disso: o aceite do #1534 diz explicitamente que
 * o piso vale mesmo com valor menor no banco.
 */
export const RETENCAO_MIDIA_DIAS_PISO = 30;

/**
 * 400 dias para a TELEMETRIA DA IA (`llm_calls`, `metrics`, `skill_activations`,
 * `ai_router_decisions` — migration 0587), um prazo para as quatro.
 *
 * A tela que mais olha para trás olha 90 dias (`MAX_RANGE_DAYS` em
 * `app/api/v1/ai/usage` e `app/api/v1/ai/evolution`); o orçamento olha o mês
 * corrente. Pouco mais de um ano deixa comparar o mesmo mês do ano anterior.
 *
 * Quem aplica é `fn_expurgar_telemetria_de_ia_vencida`, com o piso no CORPO. Ela
 * NUNCA apaga `llm_calls` com `legacy_invocation_id`: o backfill da 0130, que o
 * `update.sh` reaplica, recopiaria a linha de `ai_invocations` a cada atualização.
 */
export const RETENCAO_TELEMETRIA_DE_IA_DIAS_PADRAO = 400;
/** Piso de 100 dias: acima da janela de 90 que as telas de uso e evolução mostram. */
export const RETENCAO_TELEMETRIA_DE_IA_DIAS_PISO = 100;

/**
 * 2 dias para o RITMO DE ENVIO (`pacing_ledger`, migration 0587) — o padrão É o
 * piso, porque nenhum leitor olha mais longe.
 *
 * `loadPacingState` e `lerEstadoDoPacing` perguntam o último envio do número e
 * quantos saíram desde a meia-noite local (no máximo 24 h atrás). A função
 * `fn_expurgar_ritmo_de_envio_vencido` NUNCA apaga a última linha de cada número,
 * em nenhuma idade — é dela que o espaçamento do próximo envio mede. Subir o
 * knob só serve a quem quer investigar à mão os envios de dias passados.
 */
export const RETENCAO_RITMO_DE_ENVIO_DIAS_PADRAO = 2;
/** Piso de 2 dias: o dobro do dia local, a janela mais longa que o ritmo lê. */
export const RETENCAO_RITMO_DE_ENVIO_DIAS_PISO = 2;

/**
 * 30 dias para as CÓPIAS ENVIADAS (`outbound_copies`, migration 0587), e nunca
 * as últimas `windowSize` do número.
 *
 * O gate anti-template-idêntico (`loadRecentCopies`) lê as últimas `windowSize`
 * do número (20, ou o knob de `channel_knobs.spinning_knobs`), sem olhar a
 * idade. `fn_expurgar_copias_enviadas_vencidas` guarda o MAIOR entre isso e o
 * prazo. A tabela guarda texto enviado sem `contact_id` — fora da cascata de
 * LGPD —, então guardar menos é também apagar menos texto de pessoa sem dono.
 */
export const RETENCAO_COPIAS_ENVIADAS_DIAS_PADRAO = 30;
/** Piso de 7 dias: o que o operador investiga depois de um alerta de número. */
export const RETENCAO_COPIAS_ENVIADAS_DIAS_PISO = 7;

/**
 * 180 dias para o CHECKPOINT SUPERADO (`lead_checkpoints`, migration 0587).
 *
 * Só sai o que já não é o último da sua fronteira (conversa, revisão do
 * atendimento, demanda e revisão dela — o recorte de `latestCheckpoint`) e não
 * é lido por job `pending`/`running` (nem pelo próprio `job_id`, nem pelo
 * `origin_job_id` do Operador). O checkpoint vigente de cada atendimento fica
 * para sempre; o que se poda é o resumo de turnos que um resumo mais novo já
 * substituiu. Quem aplica é `fn_expurgar_checkpoints_superados`, piso no CORPO.
 */
export const RETENCAO_CHECKPOINTS_DIAS_PADRAO = 180;
/** Piso de 30 dias: o turno de um mês atrás ainda é investigável por inteiro. */
export const RETENCAO_CHECKPOINTS_DIAS_PISO = 30;

/**
 * 90 dias para a IDENTIDADE DO CLIQUE META (`meta_ads_click_refs`:
 * `client_ip_address`, `client_user_agent` e as chaves `fbc`/`fbp` de
 * `query_raw`, #5391 fatia 4b).
 *
 * Sem variável de ambiente: o prazo é fixo em 90 dias (o padrão É o piso).
 * Quem aplica é `fn_expurgar_identidade_do_clique_vencida`, em lotes pelo cron
 * `data-retention`, com o piso no CORPO da função. A função REDIGE apenas os
 * dados de identidade e mantém a linha, o token, as UTMs e o `fbclid`.
 */
export const RETENCAO_IDENTIDADE_DO_CLIQUE_DIAS_PADRAO = 90;
/** Piso de 90 dias: a identidade do clique vence aos 90 dias e não tem knob abaixo disso. */
export const RETENCAO_IDENTIDADE_DO_CLIQUE_DIAS_PISO = 90;

/**
 * 14 dias para o CONTEÚDO de evento já processado em `event_log` (migration
 * 9761). A linha nunca é apagada — o `event_log` é o livro-razão de
 * idempotência dos gatilhos de tempo —, só as chaves de conteúdo saem do
 * `payload`. Sem variável de ambiente: o padrão É o piso, e quem aplica é
 * `fn_esvaziar_conteudo_de_eventos_processados`, em lotes pelo cron
 * `data-retention`, com o piso no CORPO da função.
 */
export const RETENCAO_CONTEUDO_DE_EVENTOS_DIAS_PADRAO = 14;
/** Piso de 14 dias: a janela em que o reenvio de uma automação ainda acha o evento inteiro. */
export const RETENCAO_CONTEUDO_DE_EVENTOS_DIAS_PISO = 14;

/**
 * A marca que `fn_esvaziar_conteudo_de_eventos_processados` grava em
 * `event_log.metadata` ao esvaziar. Quem refaz uma ação a partir do evento
 * (Reenviar e Disparar da automação) a lê para recusar, em vez de mandar o
 * evento sem o conteúdo com o mesmo id de entrega.
 */
export const MARCA_DE_CONTEUDO_ESVAZIADO = "conteudo_esvaziado_em";

export function conteudoDoEventoEsvaziado(evento: { metadata?: unknown }): boolean {
  const metadata = evento.metadata;
  return typeof metadata === "object" && metadata !== null && MARCA_DE_CONTEUDO_ESVAZIADO in metadata;
}

/**
 * 90 dias para o RECIBO DE ENTREGA DA HOTELARIA (`hotelaria_recebimentos`,
 * módulo opcional, decisão L8 do plano 2026-12-03-hotelaria). Knob
 * `HOTELARIA_RECEBIMENTOS_RETENCAO_DIAS`.
 *
 * O recibo não guarda o conteúdo da reserva — só origem, estado, motivo da
 * recusa e os ids. Ele responde "a reserva chegou? por que foi recusada?", que é
 * pergunta de semanas. Apagar o recibo `processado` não reabre mensagem em
 * dobro: a reentrega idêntica de uma reserva com mais de 90 dias encontra o
 * MESMO status gravado e a transição não emite evento (`decidirTransicao`).
 *
 * Quem aplica é o cron `data-retention`, em lotes, com este piso aplicado NO
 * TYPESCRIPT: a poda é um DELETE do admin client
 * (`app/api/v1/cron/data-retention/route.ts`), não uma `security definer` — a
 * tabela só existe onde o módulo foi instalado, e a poda só é chamada lá. É a
 * MESMA exceção declarada para a captação e o rascunho acima; por isso a cerca
 * `tests/unit/retencao-todo-piso-tem-dono.test.ts` a lista em
 * `SEM_FUNCAO_NO_SQL`, com esta razão escrita aqui.
 */
export const RETENCAO_RECEBIMENTOS_DA_HOTELARIA_DIAS_PADRAO = 90;
/** Piso de 7 dias: o recibo de uma integração que acabou de falhar ainda é a pista de quem configura. */
export const RETENCAO_RECEBIMENTOS_DA_HOTELARIA_DIAS_PISO = 7;

/**
 * 365 dias para as TAREFAS DO TRABALHADORES (módulo opcional, migration 9842) e
 * tudo que pende delas: execuções, leituras, relatório, achados, provas e
 * correções. Knob `TRABALHADORES_RETENCAO_DIAS`.
 *
 * Quem APLICA é `fn_expurgar_trabalhadores_vencidos`, em lotes pelo cron
 * `data-retention`, também com o módulo suspenso; sem ele a função devolve 0.
 * Ela repete o piso.
 */
export const RETENCAO_TRABALHADORES_DIAS_PADRAO = 365;
/** Piso de 90 dias: o relatório do trimestre ainda está em uso pela gestão. */
export const RETENCAO_TRABALHADORES_DIAS_PISO = 90;

/**
 * Teto de 36500 dias (100 anos) para todo knob que passa por
 * `interpretarRetencao`. Os dois do arquivo de webhooks
 * (`WEBHOOK_LOG_*_RETENTION_DAYS`) NÃO passam por essa função, mas importam
 * ESTA constante: `diasDeRetencao` em `lib/env.ts` reduz ao teto com aviso no
 * boot, e `limiteEm` em `lib/channels/retencao-do-arquivo.ts` corta de novo,
 * sem log (#2612). Um teto só, num lugar só.
 *
 * O piso impede apagar cedo demais; o teto impede é que o número chegue ao
 * banco. `AUDIT_LOG_RETENTION_DAYS=9999999` vira
 * `now() - make_interval(days => 9999999)` — uns 27 mil anos antes do mínimo
 * de `timestamptz` (4713 a.C.) → `timestamp out of range`; e acima de 2³¹−1 o
 * parâmetro `int` nem é aceito. Como o cron `data-retention` roda toda
 * rodada, UMA linha no `.env` parava a poda daquela tabela e de todas as que
 * vêm depois dela em `podarHistorico` (e, pelo acoplamento da #2508, a
 * varredura de LGPD D+15), com `sweep_run
 * {falhou:true}` como única pista.
 *
 * Um século fica muito além de qualquer janela que alguma tela lê
 * (`MAX_RANGE_DAYS` é 90 dias) e do maior padrão do arquivo (400 dias).
 *
 * VIVE DENTRO de `interpretarRetencao`, de propósito: é uma guarda só, no
 * lugar por onde TODOS os chamadores passam — o cron `data-retention`,
 * `lib/webhooks/retencao-da-captacao.ts` e os knobs do #2140 — sem cada
 * caller precisar se lembrar do teto.
 */
export const RETENCAO_TETO_DIAS = 36500;

export interface RetencaoInterpretada {
  /** Dias a pedir ao banco. Nunca abaixo do piso, nunca acima do teto, nunca `NaN`. */
  readonly dias: number;
  /**
   * Frase pronta em pt-BR quando o valor do operador NÃO foi usado como escrito.
   * `null` quando a chave está ausente (o caso normal) ou foi aceita inteira.
   * Nunca a frase tranquilizadora: se o número dele não valeu, o log diz.
   */
  readonly aviso: string | null;
}

/**
 * Interpreta o valor cru de uma variável de ambiente de retenção.
 *
 * Ausente ou vazio → o padrão, sem aviso (é o caminho de toda instalação que
 * nunca editou `.env`, e a doutrina de packaging exige que ele funcione).
 * Não-numérico, zero ou negativo → o padrão, COM aviso.
 * Abaixo do piso → o piso, COM aviso.
 * Acima do teto (`RETENCAO_TETO_DIAS`) → o teto, COM aviso, no mesmo formato
 * do piso: um prazo enorme não pode derrubar o cron com `timestamp out of range`.
 */
export function interpretarRetencao(
  bruto: string | undefined,
  opcoes: { readonly chave: string; readonly padrao: number; readonly piso: number },
): RetencaoInterpretada {
  const texto = (bruto ?? "").trim();
  if (texto === "") return { dias: opcoes.padrao, aviso: null };

  // `Number()` e não `parseInt`: `parseInt("90dias")` devolve 90 em silêncio, e
  // aceitar sufixo faria `JOB_QUEUE_RETENTION_DAYS=90d` virar 90 sem o operador
  // saber que o `d` foi ignorado. Aqui ele é lixo, e lixo tem aviso.
  const numero = Number(texto);
  if (!Number.isFinite(numero) || !Number.isInteger(numero) || numero <= 0) {
    return {
      dias: opcoes.padrao,
      aviso:
        `${opcoes.chave}="${texto}" não é um número inteiro de dias — ` +
        `usando o padrão de ${opcoes.padrao} dias.`,
    };
  }

  if (numero < opcoes.piso) {
    return {
      dias: opcoes.piso,
      aviso:
        `${opcoes.chave}=${numero} está abaixo do piso de ${opcoes.piso} dias — ` +
        `usando ${opcoes.piso}.`,
    };
  }

  if (numero > RETENCAO_TETO_DIAS) {
    return {
      dias: RETENCAO_TETO_DIAS,
      aviso:
        `${opcoes.chave}=${numero} está acima do teto de ${RETENCAO_TETO_DIAS} dias — ` +
        `usando ${RETENCAO_TETO_DIAS}.`,
    };
  }

  return { dias: numero, aviso: null };
}

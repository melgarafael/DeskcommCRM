/**
 * Vocabulário canônico de ações de auditoria — a ÚNICA lista.
 *
 * Acrescente código novo no fim; nunca renomeie. Cada código casa 1:1 com uma
 * linha de `api_audit_log.action`.
 *
 * ─── Por que isto é um ARRAY, e o tipo é derivado dele ──────────────────────
 *
 * Até 2026-08-14 este arquivo declarava um union de tipo e
 * `components/admin/audit/action-codes.ts` declarava, à mão, a cópia em runtime
 * que virava o filtro do painel de auditoria — com o comentário "keep in sync
 * manually" e nenhum gate cobrando. Medido no SHA 66924aad: **209 códigos aqui,
 * 89 lá, 120 emitidos e não-filtráveis na tela** (o inverso era 0). Auditoria
 * cega exatamente sobre o que foi acrescentado depois, e o modo de falha é mudo
 * dos dois lados: o typecheck passa, a linha entra no banco, e a ausência de uma
 * opção no filtro lê-se como "isso não acontece" em vez de "isso não está lá".
 *
 * A cópia foi APAGADA. O array é o valor em runtime, `AuditAction` é derivado
 * dele, e o painel mapeia o array. Código novo aqui aparece no filtro sem
 * ninguém lembrar de nada — que é a única forma de sincronia que não depende de
 * memória humana.
 *
 * ─── PROIBIDO importar qualquer coisa neste arquivo ────────────────────────
 *
 * `AuditFiltersAdmin.tsx` é `"use client"` e importa este módulo. Enquanto ele
 * não tiver `import`/`require`, o que vai para o bundle do browser são só as 209
 * strings. Um `import { env } from "@/lib/env"` aqui arrastaria a validação de
 * env — e o que ela lê — para dentro do JavaScript entregue ao cliente.
 * `tests/unit/audit-lista-do-painel-e-derivada.test.tsx` reprova quem tentar.
 */
export const AUDIT_ACTIONS = [
  // Módulo opcional `amigo` (#4227).
  "amigo.configured",
  "feegow.configured",
  "feegow.appointment_created",
  "feegow.patient_created",
  "amigo.disconnected",
  "amigo.operation",
  "amigo.patient_linked",
  "amigo.synced",
  "cold_call.result",
  "cold_call.script_updated",
  "cold_call.scripts_updated",
  "settings.agenda_presentation_updated",
  "ad_tracking_link.saved",
  "auth.login_success",
  "auth.login_failed",
  /** Teto de tentativas barrou antes de chegar ao provedor (issue #64). */
  "auth.login_rate_limited",
  /**
   * Bloqueio progressivo por conta (issue #4743) — um evento por DEGRAU, porque
   * "a conta está travada" não diz o que se deve fazer: 5 min é ruído de quem
   * errou a senha, 30 min (10 falhas no dia) já é insistência. Um evento quando
   * o degrau NASCE; a tentativa barrada segue em `auth.login_rate_limited`.
   */
  "auth.login_bloqueio_5min",
  "auth.login_bloqueio_30min",
  /** A senha foi redefinida pelo e-mail e o castigo caiu (issue #4743). */
  "auth.login_bloqueio_removido",
  "auth.logout",
  "auth.mfa_enrolled",
  "auth.mfa_success",
  "auth.mfa_failed",
  /** "Confiar neste dispositivo" marcado depois de um código provado. */
  "auth.mfa_device_trusted",
  "auth.mfa_trusted_devices_forgotten",
  "auth.recovery_code_used",
  "auth.recovery_code_failed",
  "nuvemshop.connected",
  "nuvemshop.disconnected",
  "nuvemshop.oauth_failed",
  "nuvemshop.webhook_received",
  "nuvemshop.webhook_invalid_signature",
  "yampi.connected",
  "yampi.disconnected",
  "yampi.webhook_received",
  "yampi.webhook_invalid_signature",
  "lead.created",
  "lead.updated",
  "lead.deleted",
  "lead.moved",
  "lead.won",
  "lead.lost",
  /**
   * #4191 — o negócio foi classificado como NÃO comercial, ou voltou a ser
   * comercial. Ação própria, e não `lead.updated`: a decisão muda a
   * elegibilidade do negócio em Radar e métricas, e quem audita precisa poder
   * filtrar por ela sem ler metadata.
   */
  "lead.non_commercial",
  "lead.non_commercial_reverted",
  "lead.bulk_action",
  // A importação de planilha (extração do PR #418). O GESTO é auditado além dos
  // N `lead.created`: "quem despejou 300 negócios neste funil, e quando" é a
  // pergunta que se faz depois, e ela não se responde contando linhas soltas.
  "lead.imported",
  "contact.created",
  "contact.updated",
  // A varredura que copia o nome salvo na agenda do celular para a ficha.
  // Uma linha por empresa, em cada rodada que preencheu alguém dela — não uma por contato.
  "contact.address_book_name_filled",
  "contacts.imported",
  // A foto do contato colocada pela EQUIPE (migration 9663). Par ligar/desligar:
  // enviar audita o que a rota mediu (tipo declarado × tipo medido nos bytes,
  // tamanho, se havia foto manual antes), nunca o conteúdo da imagem; remover
  // audita se o que saiu era mesmo nosso ou foto do WhatsApp.
  "contacts.avatar_uploaded",
  "contacts.avatar_removed",
  "contact.anonymized",
  "contact.merge_pending",
  "contact.merged",
  "contact.aniversario_emitido",
  /**
   * A varredura de data do funil (#989) emitiu o aviso de "faltam N dias". A
   * trilha guarda a RODADA (quantos negócios, quantos pulados), e não um evento
   * por negócio: a emissão já é a linha do `event_log`, e a pergunta que se faz
   * depois é "a varredura das 9h rodou e quanta coisa saiu dela".
   */
  "lead.data_do_funil_emitida",
  // #1540 — a varredura dos gatilhos por TEMPO (silêncio e etapa parada)
  // emitindo. Assim como a de data do funil, a linha guarda a RODADA.
  "lead.gatilho_de_tempo_emitido",
  "lgpd.anonymize_executed",
  // A cascata retomando o que uma execução interrompida não terminou (#310).
  "lgpd.anonymize_catchup",
  "member.invited",
  // A pessoa foi CRIADA por quem administra, com senha definida por ele
  // (#3876) — não convidada. `member.invited` não serve: ali ninguém tinha
  // conta e o e-mail era a prova; aqui a conta nasceu pronta e a trilha
  // precisa responder "quem criou esta pessoa, com qual papel, e quando".
  "member.created",
  // A criação acima recusada pelo GoTrue (#3876). Gravado sem organização: o
  // motivo real fica na auditoria do dono da instalação.
  "member.create_refused",
  "team.interface_changed",
  /**
   * A EMPRESA trocou as portas que mostra (issue #1341, migration 0367). É o
   * degrau acima do `team.interface_changed`: ali a pergunta é "quem tirou o
   * Inbox da Maria", aqui é "quem escondeu o Inbox da instalação inteira, e
   * quando" — pergunta que só tem resposta na trilha, porque a coluna guarda só
   * o valor de agora e a escolha anterior não se reconstrói.
   */
  "org.interface_changed",
  "member.accepted",
  "member.role_changed",
  "member.revoked",
  // O inverso de `member.revoked`. Auditável pelo mesmo motivo que ela: a
  // pergunta "quem devolveu o acesso desta pessoa, e quando?" só tem resposta
  // aqui — a coluna `revoked_at` volta a NULL e não guarda histórico.
  "member.reactivated",
  // Um convite PENDENTE cancelado na tela de Equipe (migration 0238). Distinto
  // de `member.revoked` (tira acesso de quem já entrou): aqui ninguém chegou a
  // ser membro. O REENVIO de um convite audita como `member.invited` — é uma
  // nova emissão do mesmo convite.
  "member.invite_revoked",
  "token.created",
  "token.revoked",
  "profile.updated",
  "org.updated",
  "pipeline.config_updated",
  "mfa.recovery_codes_regenerated",
  "notification_prefs.changed",
  "onboarding.welcome_completed",
  "onboarding.whatsapp_configured",
  "onboarding.whatsapp_skipped",
  "onboarding.nuvemshop_skipped",
  "onboarding.ai_configured",
  "onboarding.team_invited",
  "onboarding.completed",
  "tenant.onboarded",
  "conversation.created",
  "conversation.claimed",
  "conversation.transferred",
  // A passagem de um agente de IA para outro, pedida explicitamente (#3770).
  // Distinta de `conversation.transferred` (que troca o DONO humano) e da
  // `ai_router_decisions.outcome = 'reclassified'` (que é o classificador
  // trocando o agente sozinho): aqui alguém pediu, e a trilha diz quem.
  "conversation.ai_agent_transferred",
  "conversation.released",
  "conversation.closed",
  // O arquivamento é terminal como o fechamento, e o evento é separado de
  // propósito: quem audita precisa distinguir "encerrou o atendimento" de
  // "mandou para o arquivo". Ver o corpo da issue #923.
  "conversation.archived",
  // O par que faltava do `ai.reactivated_by_agent`: pausar o atendimento
  // automático numa conversa não tinha rota e, portanto, não tinha ação de
  // auditoria. Desligar uma automação é decisão auditável tanto quanto religá-la.
  "conversation.ai_paused",
  // #4517 — os pares POR TOKEN dos três comandos de conversa. Ação própria, e
  // não a mesma da pessoa, porque o FATO é diferente: a integração pausa sem
  // assumir a conversa, retoma sem soltar o dono e fecha sem a tela. `actorUserId`
  // vem nulo e `actorApiTokenId` diz QUAL token — a pergunta "quem desligou o
  // automático deste cliente?" tem de ter resposta nominal, não "foi o sistema".
  "conversation.ai_paused_by_token",
  "conversation.ai_resumed_by_token",
  "conversation.closed_by_token",
  "conversation.reopened",
  "conversation.reopened_by_token",
  // Ligar a IA numa conversa que tem dono, sem soltar o dono (#3967), é decisão
  // auditável nos dois sentidos: quem ligou, em que conversa, e quando desligou.
  // O par existe para que "por que a IA falou nessa conversa que é minha?"
  // tenha resposta sem abrir o histórico inteiro.
  "conversation.ai_with_owner_enabled",
  "conversation.ai_with_owner_disabled",
  "conversation.tags_changed",
  // (migration 9062) Mudar a FILA de uma conversa é decisão auditável: quem
  // escolheu, de qual fila para qual, e se aquilo disparou redistribuição. Sem
  // esta ação, mover uma conversa de setor não deixaria rastro — e "por que
  // esta conversa do comercial foi parar no financeiro?" é pergunta de
  // operação, não de curiosidade.
  "conversation.sector_changed",
  // Atendimento conjunto (issue #2542): convidar alguém para a MESMA conversa
  // e tirar o participante são decisões auditáveis, com o `user_id` alvo no
  // metadata. O convidado entra sem herdar o dono — por isso a trilha precisa
  // distinguir "quem participa" de "de quem é a conversa".
  "conversation.invited",
  "conversation.participant_removed",
  "contact.tags_changed",
  // Fila de confirmação (spec 17 §4b): a IA PROPÕE, uma pessoa decide. As três
  // entram porque a proposta é intenção auditável mesmo quando nunca vira
  // escrita — e "ninguém confirmou" é informação, não ausência dela.
  "contact.field_proposed",
  "contact.field_confirmed",
  "contact.field_rejected",
  // O MESMO par de fila, no CARD do negócio (issue #3316): a IA lê um documento
  // (voucher, bilhete, apólice) e propõe os campos de `pipeline.settings.fields`;
  // ninguém grava `crm_leads.custom_fields` sem confirmação humana. As três
  // entram pelo mesmo motivo das de contato: proposta é intenção auditável mesmo
  // quando nunca vira escrita, e "ninguém confirmou" é informação, não ausência
  // dela.
  //
  // ⚠️ SÓ METADADO nesta família: `proposal_id`, `campo`, `origem`, decisão.
  // O valor lido do documento NUNCA entra aqui — o audit é append-only, não tem
  // `lead_id` nem caminho de limpeza, e copiá-lo criava a segunda fonte
  // permanente de conteúdo pessoal que fechou o #3415.
  "lead.field_proposed",
  "lead.field_confirmed",
  "lead.field_rejected",
  "lead.tags_changed",
  "message.sent",
  "message.received",
  "message.edited",
  "message.revoked",
  // A revogação chegou pelo CANAL — o autor apagou no aplicativo, e não pela
  // tela do CRM (cuja ação é `message.revoked`). É a única trilha de quem apaga
  // sem passar por tela nenhuma (#3277).
  "message.revoked_in_channel",
  "message.hidden_in_crm",
  "message.restored_in_crm",
  // O TEXTO RETIDO DE UMA APAGADA PELO CONTATO (#4500), por clique em "Ver
  // texto retido" (`api/v1/messages/[id]/texto-retido`). Três resultados, três
  // códigos: revelado, NEGADO (perfil não autorizado — o caso que mais precisa
  // de rastro, porque é tentativa de leitura de conteúdo alheio) e INDISPONÍVEL
  // (a linha não guarda mais texto, ou não é uma apagada pelo contato). O
  // metadata leva organização, conversa, mensagem, perfil e resultado — e
  // NUNCA o texto: `api_audit_log` é append-only e não alcança a cascata de
  // anonimização da LGPD.
  "message.retained_text_revealed",
  "message.retained_text_denied",
  "message.retained_text_unavailable",
  // Uma rodada do cron `recover-stuck-messages` que de fato marcou mensagem
  // como falha (rodada vazia não vira linha — varredura não é mutação).
  "message.recover_stuck_run",
  // Uma rodada do cron `recover-stuck-calls` que de fato encerrou ligação presa
  // em toque (rodada vazia não vira linha).
  "voice.recover_stuck_run",
  // Uma rodada do cron `media-leitura-adiada` que reabriu foto guardada sem
  // descrição (empresa que ganhou leitor, ou knob de volta em `always`).
  "media.deferred_reading_run",
  "contact.blocked",
  "phone_number.created",
  "phone_number.updated",
  "ai.handoff_triggered",
  // A pausa da IA por atendimento manual NÃO foi gravada (0 linhas / erro): a
  // conversa pode ter ficado sem pausa e a IA falar por cima do atendente. O
  // `metadata.motivo` nomeia corrida, conversa inexistente ou falha de escrita.
  "ai.pausa_nao_gravada",
  "ai.reactivated_by_agent",
  "conversation.usable_for_rag_toggled",
  "rag.conversations_batch_run",
  "lgpd.redact_received",
  "lgpd.data_request_received",
  "lgpd.store_redact_received",
  "lgpd.export_generated",
  "lgpd.export_delivered",
  "lgpd.export_failed",
  "lgpd.redact_executed",
  "lgpd.redact_skipped_already_anonymized",
  "lgpd.redact_no_local_footprint",
  "lgpd.redact_completed",
  "lgpd.redact_failed",
  "lgpd.tenant_redacted",
  // A organização que o `store/redact` antigo deixou `redacted` voltou ao estado
  // de antes (migration 9774, doc 564). Uma linha por organização, sem ator; o
  // metadata diz o status restaurado e que os contatos anonimizados não voltam.
  "lgpd.store_redact_org_restored",
  "lgpd.consent_changed",
  "lgpd.art12_notice_sent",
  // O titular foi avisado da RECUSA do pedido LGPD, com o motivo (#6739). Vale
  // só para organização fora do Brasil (mesma decisão de 2026-10-16 do art.
  // 12.º); `resource_id` é o pedido e o motivo entra só em `motivo_hash`.
  "lgpd.refusal_notice_sent",
  // A recusa do pedido LGPD foi gravada, mas o aviso ao titular NÃO saiu
  // (#6739): `causa` diz por quê (sem e-mail do titular, envio falhou ou
  // e-mail não configurado). A recusa não volta atrás.
  "lgpd.refusal_notice_not_sent",
  // A ficha nova nasceu com a recusa do atendimento por IA porque o número (ou
  // o `lid`) dela tem a marca de quem recusou e foi anonimizado (migration
  // 9847). Gravada pelo SQL; `resource_id` é a ficha NOVA, e o metadata não
  // leva número, `lid`, marca nem a ficha anonimizada.
  "lgpd.refusal_mark_matched",
  "lgpd.manually_approved",
  "webhook.hmac_invalid",
  // Uma rodada do cron `webhook-replay` que reprocessou ou desistiu de algum
  // arquivo de webhook — do canal por QR ou de entrada que respondeu antes de
  // processar (`metadata.entradas_aceitas`). Rodada vazia não vira linha.
  "webhook.replay_run",
  "lgpd.sla_alarm_triggered",
  "lgpd.sla_watcher_run",
  "platform_admin.inbox_listed",
  "platform_admin.conversation_viewed",
  "platform_admin.tenants_listed",
  "platform_admin.tenant_viewed",
  "tenant.created_by_platform_admin",
  "platform_admin.tenant_health_viewed",
  "platform_admin.impersonate_started",
  "platform_admin.impersonate_ended",
  "platform_admin.impersonate_misconfigured",
  "tenant.suspended",
  "tenant.reactivated",
  "platform_admin.audit_listed",
  "platform_admin.audit_entry_viewed",
  "platform_admin.lgpd_listed",
  "platform_admin.lgpd_request_viewed",
  "platform_admin.incidents_listed",
  "platform_admin.incident_viewed",
  "incident.resolved",
  "platform_admin.usage_viewed",
  "platform_admin.users_listed",
  "platform_admin.user_viewed",
  "platform_admin.platform_admins_listed",
  "mcp.tool_called",
  "ai.credential_created",
  "ai.credential_deleted",
  "ai.credential_revalidated",
  "ai.knowledge_reindex_all",
  "ai.knowledge_provider_changed",
  "ai_agent.created",
  "ai_agent.updated",
  "ai_agent.archived",
  "ai_agent.duplicated",
  "ai_agent.paused",
  "ai_agent.published",
  // A chave por ASSUNTO JURÍDICO por agente mudou de valor numa publicação
  // (#2156). À parte de `ai_agent.published`: este só emite quando o VALOR
  // mudou, então dá para perguntar "quando esta empresa desligou a chave?".
  "ai_agent.legal_handoff_changed",
  "ai_agent.version_created",
  "ai_agent.version_updated",
  "ai_agent.tested",
  "ai_agent.reconciled",
  "ai_reply.generated",
  "ai_reply.approved",
  "ai_reply.rejected",
  "ai_agent.reverted",
  "ai.dispatcher_run",
  "ai.pacing_knobs_updated",
  /** Teto de respostas automáticas por conversa (#4590), ajustado pela empresa. */
  "ai.teto_de_respostas_updated",
  "ai.inbox_item_status_changed",
  "ai.flywheel_proposal_applied",
  "ai.org_memory_published",
  "ai.org_memory_entry_created",
  "ai.org_memory_entry_updated",
  /** Provedor/modelo de um ponto do sistema que usa IA foi trocado no painel. */
  "ai.purpose_binding_updated",
  "ai.org_default_updated",
  /** O operador declarou que um modelo do provedor personalizado enxerga imagens (#5523). */
  "ai.model_vision_updated",
  /** Voz da organização (voice_id/model_id do ElevenLabs) trocada no painel — plano de voz, Fase 7. */
  "ai.voz_settings_updated",
  // Ligar/desligar uma das duas verificações que consultam modelo. Auditável
  // porque muda o que o sistema confere antes de falar com o cliente — e porque
  // custa dinheiro por mensagem.
  "ai.guardrail_layer_changed",
  "ai_agent.run_started",
  "ai_agent.run_completed",
  "ai_agent.run_failed",
  "channel.connected",
  "prospecting.changed",
  // A ABORDAGEM que SAIU (PR #963). Distinta de `prospecting.changed`, que é
  // configuração: esta é a única linha do produto que fala primeiro com quem
  // nunca falou com a empresa, e é a resposta a "por que vocês me escreveram?".
  // Emitida pelo worker quando houve EFEITO (tentativa de envio), nunca em
  // rodada de cron vazia.
  "prospecting.approach_sent",
  // A BUSCA que FECHOU (spec 24). Responde "onde foram parar os resultados":
  // total, inseridos, duplicados (já na base) e inválidos — mais a distribuição
  // das classes do enriquecimento quando houve. Uma vez por busca, na transição
  // para `succeeded`.
  "prospecting.search_completed",
  // O ENRIQUECIMENTO que RODOU (spec 24). Só quando ≥1 candidato ganhou
  // `data.site` na rodada; metadata conta por classe, sem PII e sem URL.
  "prospecting.site_enriched",
  // A PERSONALIZAÇÃO que MUDOU (spec 24): voz do vendedor e vocabulário por
  // nicho em `organizations.settings.prospeccao`. Sem segredo no metadata.
  "prospecting.settings_updated",
  // A LISTA que SAIU em arquivo (issue #4360). Responde "quem levou a base de
  // prospecção embora": quantas empresas foram exportadas e quantas das da
  // campanha ainda podiam ser abordadas. Sem telefone, sem nome, sem endereço —
  // o arquivo em si não fica nesta trilha.
  "prospecting.exported",
  // A SAÍDA ("responda PARAR") oferecida numa mensagem automática da prospecção
  // (modo da 2ª mensagem). Sem texto, sem telefone — só os ponteiros.
  // Emitida por inbound-turn e followup-turn quando o envio é aceito.
  "prospecting.exit_offered",
  // A compensação da anterior: a mensagem que levava a saída virou `failed`
  // depois de aceita (watchdog, handler, webhook de status), e a reserva voltou.
  // Gravada pelo gatilho `fn_prospeccao_saida_volta_com_a_mensagem` (0705).
  "prospecting.exit_offer_withdrawn",
  "channel.pairing_code_requested",
  "channel.social_configured",
  "channel.social_disconnected",
  "channel.social_desvinculado",
  // Reescreve a URL da assinatura de webhook do canal social pela origem atual
  // (#2863): não arquiva a linha nem cria canal — só reconcilia o endereço.
  "channel.social_webhook_ressincronizado",
  // Lê os comentários de um vídeo do canal de comentários do YouTube (#5756)
  // e os grava como conversas na Inbox. A ação é sob demanda e auditada por
  // conta, vídeo e quantas conversas novas entraram; nada de texto de comentário.
  "channel.social_comments_read",
  "channel.ai_access_updated",
  // A lista de textos do aparelho que NÃO contam como "uma pessoa assumiu" (por canal).
  "channel.device_messages_ignored_updated",
  "channel.acervo_updated",
  // #4916: o proxy de saída do número (e o padrão da empresa). A auditoria
  // registra QUEM trocou, o endereço e se a sessão foi reconfigurada — nunca a
  // senha do proxy.
  "channel.proxy_updated",
  "organization.proxy_default_updated",
  // #4670: o interruptor "conversas novas criam negócio" do cartão da conexão.
  // Por CONEXÃO — nunca da organização inteira.
  "channel.negocio_da_conversa_updated",
  // A importação do histórico do número (#999): prévia, início, cancelamento e
  // retomada depois de erro (rotas), e o fim, concluída ou em erro (cron). A
  // rodada que só anda o cursor não audita.
  "channel.historico_previa",
  "channel.historico_import_started",
  "channel.historico_import_cancelled",
  "channel.historico_import_resumed",
  "channel.historico_import_completed",
  "channel.historico_import_failed",
  "channel.historico_analysis_started",
  "channel.reconnected",
  // Restart automático da sessão que dizia `WORKING` e estava muda (#5557):
  // feito pelo vigia (`cron/channel-health`), com teto por sessão. Aparece no
  // filtro do painel porque este array É o filtro.
  "channel.session_restarted",
  // Duas ações distintas de propósito: `deleted` apagou a linha (canal virgem),
  // `archived` só a escondeu porque conversas/mensagens ainda a referenciam.
  // A auditoria precisa distinguir o que sumiu do que continua no banco.
  "channel.deleted",
  "channel.archived",
  // Contraparte de `archived`: a linha escondida voltou à vida (reconexão do
  // canal oficial, retomada do pareamento). Sem ela o histórico registra a
  // exclusão e cala sobre o canal ter voltado a receber e enviar. Emitida por
  // `lib/channels/reactivate.ts` — o único caminho de volta, e é o que faz a
  // frase acima valer para os DOIS casos em vez de para o que lembraram.
  "channel.reactivated",
  // Toggle de pausa por canal: desligado não entra na inbox (quarentena), mas
  // continua listado — diferente de `archived`, que exclui. Duas ações para a
  // trilha dizer nos dois sentidos, como `archived`/`reactivated`.
  "channel.disabled",
  "channel.enabled",
  // Opção POR CONEXÃO de não pausar a IA antes da primeira resposta do contato
  // (#6779): ação própria para a trilha distinguir do toggle de pausa, nos dois
  // sentidos (ligar/desligar).
  "channel.pausa_antes_da_primeira_resposta_ligada",
  "channel.pausa_antes_da_primeira_resposta_desligada",
  // Rótulo interno do canal (channel_sessions.display_name); nada vai ao
  // provedor. Emitida por app/api/v1/channel-sessions/[id]/name.
  "channel.renamed",
  // Cor do rótulo do canal (channel_sessions.label_color, #5469). Separada de
  // `renamed` para a trilha distinguir "mudou o nome" de "mudou a cor".
  "channel.recolored",
  // Funil de entrada do número (migration 9430): onde a conversa nova daquele
  // número vira negócio. Emitida por app/api/v1/channel-sessions/[id]/entrada.
  "channel.entry_pipeline_changed",
  // A janela de manutenção (#2388): criar, editar e cancelar são mutações da
  // tela e auditam como toda mutação. A pausa e a retomada que a janela aplica
  // saem como `channel.disabled`/`channel.enabled`, com `origem: schedule`.
  "channel.schedule_created",
  "channel.schedule_updated",
  "channel.schedule_cancelled",
  // Chamada de voz WhatsApp (WaCalls, spec 18) — pareamento do segundo
  // dispositivo vinculado, opt-in por org. Admin only.
  //
  // `voice.session_prepared` NÃO é mais emitida: era o passo "preparar" que
  // antecedia o `/pair` do upstream, e o `/pair` foi embora (ver
  // `app/api/v1/voice/sessions/pair/route.ts`). Fica na lista porque a trilha
  // de quem pareou entre 2026-09-14 e a remoção tem linhas com esse nome, e o
  // painel rotula a partir daqui.
  "voice.session_prepared",
  "voice.session_pair_started",
  // #6386 — a pessoa leu e aceitou o aviso de risco antes de parear a chamada
  // de voz (o pareamento também vincula um segundo aparelho ao mesmo número).
  // `resource_type` é `organization` e `resource_id` é a organização: o aceite
  // antecede a sessão de voz. Metadata: o texto aceito e o SHA-256 dele.
  "voice.qr_risk_accepted",
  // As mutações da chamada em si. Todas auditadas porque todas têm efeito no
  // mundo: uma ligação sai do CRM para o telefone de uma pessoa, alguém a
  // atende ou a recusa, e alguém a derruba. Um registro em `voice_calls` diz o
  // QUE aconteceu; a trilha diz QUEM mandou acontecer, e são perguntas
  // diferentes quando o time inteiro compartilha o mesmo número.
  "voice.call_started",
  "voice.call_accepted",
  "voice.call_rejected",
  "voice.call_ended",
  // Troca de SDP: é o que abre o ÁUDIO de uma ligação para um navegador. Sem
  // esta linha não há como responder "quem estava ouvindo esta conversa".
  "voice.call_media_attached",
  "authz.denied",
  "team.role_changed",
  "leads.bulk_assigned",
  "attendant.availability_changed",
  "routing.config_changed",
  "proposals.config_changed",
  "catalogo.apresentacao_changed",
  "catalogo.capacidade_changed",
  // Mudar a régua do abandono (spec 16 §5.2) muda como TODO período passa a ser
  // lido — é mutação relevante, não preferência de exibição.
  "metrics.atrito_regua_changed",
  // O invariante 4 deixando de ser só leitura: quem marcou o próximo passo de
  // uma demanda, e qual. Sem isto, a única mutação que fecha o vazamento seria
  // a única sem rastro.
  "demanda.proximo_passo_definido",
  "demanda.encerrada",
  "routing.worker_run",
  "attendant.heartbeat_swept",
  // A PRIMEIRA batida de presença de um atendente: é ela que insere a linha e
  // acorda o roteamento (`trg_routing_availability_changed`), efeito que outra
  // pessoa sente. As batidas seguintes não auditam, pela mesma régua do cron
  // que não faz nada (CLAUDE.md, Audit log).
  "attendant.presence_started",
  "webhook.source_created",
  "webhook.source_updated",
  "webhook.source_deleted",
  "webhook.lead_received",
  "webhook.inbound_invalid_signature",
  "automation.rule_created",
  "automation.rule_updated",
  "automation.rule_deleted",
  // A cópia é uma regra NOVA e nasce pausada: quem auditou a original precisa
  // ver que ela foi clonada, e `metadata.source_rule_id` diz de qual (#6019).
  "automation.rule_duplicated",
  "automation.rule_executed",
  "automation.run_resent",
  "ai.skill_imported",
  "ai.skill_installed",
  "ai.skill_uninstalled",
  // Edição pela tela (Fase 2 do PLANO-CONFIG-UI-AGENTE): nova versão + ponteiro
  // movido. O corpo é texto que o agente lê — mudar isso muda o comportamento,
  // então fica auditado.
  "ai.skill_saved",
  // Rollback para uma versão anterior (Fase 5): move o ponteiro sem criar versão.
  "ai.skill_restored",
  "ai.router_created",
  "ai.router_updated",
  "ai.router_deleted",
  "ai.router_members_updated",
  "ai.router_decision_reviewed",
  "followup_flow.created",
  "followup_flow.updated",
  "followup_flow.published",
  "followup_flow.disabled",
  "followup_flow.deleted",
  "followup_flow.duplicated",
  "followup_flow.imported",
  "followup_flow.rolled_back",
  "followup.worker_run",
  "followup.silence_sweep_run",
  // Roteiros de atendimento encerrados por prazo (0397) — só quando houve efeito.
  "followup.roteiros_expirados",
  "followup_enrollment.created",
  "followup_enrollment.cancelled",
  // As quatro intervenções humanas num follow-up em andamento (0145). São
  // mutações, e mutação sem audit é decisão sem dono: "quem segurou este fluxo
  // por dois dias?" é pergunta que se faz depois, quando a linha do tempo já
  // não basta.
  "followup_enrollment.paused",
  "followup_enrollment.resumed",
  "followup_enrollment.snoozed",
  "followup_enrollment.step_skipped",
  "followup_enrollment.negocio_escolhido",
  "template.created",
  "template.updated",
  "template.deleted",
  // A reordenação (#3244) é um ato próprio, e não `template.updated`: quem
  // audita "quem mudou este texto?" não pode receber junto "quem mudou esta
  // linha de lugar" — o conteúdo não foi tocado nenhuma vez (é o que a issue
  // pede: preservar os cadastros).
  "template.reordered",
  // Levar a configuração embora e aplicá-la em outra organização são atos
  // próprios (issue #1995): o blueprint exportado é o primeiro passo de sair do
  // produto, e o importado muda a operação inteira de uma vez. Nenhum dos dois
  // é `template.created`, e o import NÃO emite um `template.created` por linha:
  // o rastro dele é um `template.imported` só, com a contagem, e o autor de
  // cada linha importada fica em `message_templates.created_by_user_id`.
  "template.exported",
  "template.imported",
  // GRUPOS de respostas rápidas (#3245): criar/renomear/reordenar/apagar um
  // grupo não é `template.updated` — o ato muda a ESTRUTURA da equipe (as
  // etapas que todos veem), não o texto de uma resposta. O audit responde
  // "quem reorganizou nossa lista?", que é outra pergunta.
  "template_group.created",
  "template_group.updated",
  "template_group.deleted",
  "template_group.reordered",
  "auth.signup_requested",
  "auth.signup_failed",
  "auth.signup_confirmed",
  "auth.signup_provision_failed",
  "auth.signup_provision_recovery_failed",
  "auth.email_link_rejected",
  "auth.password_reset_requested",
  "auth.password_reset_request_failed",
  "auth.password_reset_completed",
  "auth.password_reset_failed",
  // A troca OBRIGATÓRIA do primeiro acesso (#3876). Distinta de
  // `auth.password_reset_completed`: ali a pessoa voltou por "esqueci a senha";
  // aqui ela cumpriu a obrigação que o vínculo impunha — e a pergunta de
  // auditoria é "quando a senha provisória deixou de valer".
  "auth.password_change_completed",
  "auth.password_change_failed",
  "tenant.created_by_signup",
  "tenant.created_by_recovery",
  "conversation.snoozed",
  "conversation.snooze_cancelled",
  "conversation.snooze_watcher_run",
  // Rodada do cron que devolve ao agente o handoff parado além do prazo da
  // organização — só quando devolveu (ou falhou) alguma.
  "conversation.handoff_auto_return_run",
  // Rodada do cron `nota-da-equipe` (#5348) que gravou nota em conversa
  // conduzida pela equipe, ou falhou. Metadata só com contagens.
  "lead.nota_da_equipe_run",
  // A chave por empresa da mesma rotina (#5348): liga/desliga a leitura que
  // gasta IA. Nasce desligada.
  "settings.nota_da_equipe_updated",
  // A devolução AO RODÍZIO (issue #2985, fatia 1): a conversa que o rodízio
  // entregou e ninguém respondeu volta para a fila, e a pessoa fica fora dela
  // por 24 h. O par é o mesmo do handoff acima: uma linha por conversa devolvida
  // (o que aconteceu, com quem) e uma por rodada com efeito (o que o cron fez).
  "conversation.returned_to_routing_queue",
  "conversation.routing_return_run",
  "conversation.note_added",
  "conversation.note_deleted",
  // Rascunho sugerido por integração (issue #1611): quem criou o texto que a
  // pessoa vai revisar, e — separado — quem clicou em enviar. O envio em si já
  // é `messages` com `sent_via='user'`; estas duas linhas contam a metade que
  // ficava invisível (o ERP sugeriu, o atendente decidiu).
  "conversation.draft_created",
  "conversation.draft_used",
  "ai.case_replied",
  // O agente participando do chamado — separado de `ai.case_replied` (a pessoa
  // respondendo) porque juntar os dois apagaria justamente quem agiu.
  "ai.case_noted_by_agent",
  "ai.case_closed_by_agent",
  // (#3810) A pessoa encerrou o caso SEM avisar o cliente — o desfecho que não
  // manda mensagem nenhuma (status `cancelled`). Separado de `ai.case_replied`
  // porque nada foi respondido: quem lê a auditoria não pode concluir que o
  // cliente recebeu alguma coisa.
  "ai.case_closed_without_reply",
  "pipeline.agent_mapping_updated",
  "pipeline.stage_created",
  "pipeline.stage_updated",
  "pipeline.stage_archived",
  "pipeline.created",
  "pipeline.updated",
  "pipeline.archived",
  // Só existe para o funil que nunca recebeu negócio: com histórico, a operação
  // vira `pipeline.archived` e a linha continua no banco.
  "pipeline.deleted",
  // #4802 (item 3) — a escolha sobre os negócios de um funil que vai sair da
  // lista. São ações próprias, e não um detalhe de `pipeline.archived`: o que se
  // audita aqui é o destino de N negócios (quantos saíram, para qual funil, para
  // qual etapa), e isso precisa ser encontrável sem abrir o metadata de um
  // arquivamento.
  "pipeline.negocios_transferidos",
  "pipeline.negocios_removidos",
  "system.update_requested",
  "system.update_finished",
  "system.update_window_missed",
  // O dono agenda a atualização para uma data e hora, troca o horário ou cancela;
  // o agendamento pendente some quando alguém atualiza na hora (`update_now`) ou
  // quando a regra de elegibilidade o torna impossível (`customized`,
  // `already_installed`). O despacho em si audita `system.update_requested`.
  "system.update_scheduled",
  "system.update_schedule_cancelled",
  "system.update_schedule_dismissed",
  // Canal de recados (`lib/recados/busca.ts`): efeito do sistema, sem
  // `organization_id`. `recebidos` só quando o arquivo aceito é mais novo que o
  // anterior (o mesmo arquivo rebuscado a cada 6 h não audita); `recusados` só na
  // TRANSIÇÃO para recusado — repetir a cada busca seria ruído.
  "recados.recebidos",
  "recados.recusados",
  // As escritas do dono do servidor pelas rotas `app/api/v1/system/recados/*`,
  // só quando houve efeito: `estreia` na primeira gravação do evento,
  // `preferencias_alteradas` quando o estado efetivo mudou (`{ de, para, origem }`),
  // `faixa` e `marcado` quando alguma linha mudou.
  "recados.estreia",
  "recados.preferencias_alteradas",
  "recados.faixa",
  "recados.marcado",
  // IA 360 · wave 2 — o retorno agendado deixou de ser exclusividade do motor e
  // virou capacidade configurável. `followup_enrollment.*` é o motor de FLUXOS;
  // estas duas são a PROMESSA avulsa (cron_jobs), que é outra coisa e precisava
  // de código próprio para não somar duas grandezas no mesmo relatório.
  "followup.scheduled",
  "followup.cancelled",
  "lead.reactivation_proposed",
  // A marca da INSTALAÇÃO (nome, logo, cor, selo) trocada em `platform_branding`
  // — mutação de plataforma, não de tenant, e por isso sem `organization_id`.
  // Auditável porque muda a fachada que TODOS os clientes daquela instalação
  // veem, e a pergunta "quem repintou isto?" só tem resposta aqui: não há
  // event_log (nenhum handler consumiria o tipo — ver register-handlers.ts).
  "platform_branding.updated",
  // A política de cadastro da INSTALAÇÃO trocada em `platform_settings`
  // (migration 0233) — mutação de plataforma, sem `organization_id`. Auditável
  // porque decide quem consegue ENTRAR no sistema inteiro, e "por que ninguém
  // mais cria conta?" só tem resposta aqui: não há event_log que cubra o tipo
  // (nenhum handler o consumiria — ver register-handlers.ts) e a troca não
  // deixa rastro em nenhuma outra tabela.
  "platform.signup_mode_updated",
  // A comissão de indicação da INSTALAÇÃO trocada na aba Indicações de
  // `/admin/cobranca` (chave `COBRANCA_COMISSAO_INDICACAO_PERCENTUAL` em
  // `platform_config`) — mutação de plataforma, sem `organization_id`. Auditável porque a
  // comissão vale para o relatório de todas as indicações da instalação e
  // "quem mudou o percentual?" não tem resposta em nenhuma outra tabela.
  "platform.indicacao_comissao_updated",
  // Configuração da INSTALAÇÃO trocada pela tela (migration 0341): credencial de
  // e-mail, remetente, contatos. Auditável pelo mesmo motivo das vizinhas — é
  // mutação de plataforma, sem `organization_id`, e "por que parou de enviar
  // e-mail?" só tem resposta aqui.
  //
  // ⚠️ O VALOR NUNCA ENTRA NO metadata, e isto não é zelo: `api_audit_log` é
  // append-only por schema (nenhum papel tem GRANT de UPDATE/DELETE, nem o
  // `service_role`), então um segredo que caia ali fica cinco anos e não sai.
  // O emissor grava só a chave, a natureza e os últimos 4 caracteres.
  "platform.config_changed",
  "platform.config_reset",
  // O COMPORTAMENTO da instalação trocado em `platform_settings` pela tela
  // `/admin/sistema` (migration 0331, issue #1034) — irmã da linha de cima, e
  // mutação de plataforma. Auditável porque pergunta "por que a IA não parou no
  // teto?" / "por que a entrega do webhook foi recusada?" só tem resposta aqui:
  // é a única tabela que guarda quem desligou o bloqueio de gasto, mudou o
  // portão de divulgação ou passou a exigir assinatura nas entregas.
  "platform.comportamento_updated",
  // Um MÓDULO OPCIONAL da instalação ligado ou desligado em `/admin/sistema`
  // (linha em `platform_config`, migration 0384 — o banco externo, doc 37).
  // Auditável porque a linha guarda o estado e não o histórico: "desde quando
  // as empresas deste servidor podiam ligar um banco de outro sistema?" só tem
  // resposta aqui.
  "platform.modulo_updated",
  // Um módulo opcional dado ou NEGADO a UMA empresa (linha em
  // `organization_modules`, migration 9416, issue #3868). A linha guarda o estado;
  // a pergunta "desde quando este cliente tem cobrança/banco externo?" — e,
  // principalmente, "quem tirou o módulo dele?" — só tem resposta aqui.
  "organization.modulo_updated",
  // A lista de endereços da rede INTERNA que a instalação pode alcançar
  // (`platform_settings.internal_destinations`, migration 0324, decisão 22-d).
  // Auditável pela mesma razão da linha acima e com alcance maior: cada entrada
  // é uma porta que o servidor passa a poder abrir para dentro da própria rede,
  // levando junto a credencial da instalação. "Desde quando isto estava
  // liberado?" não tem resposta em nenhuma outra tabela — a coluna guarda o
  // estado, não o histórico —, e não há event_log que cubra o tipo (nenhum
  // handler o consumiria; evento sem consumer é o anti-pattern nº 3).
  "platform.internal_destinations_updated",
  "platform_google_oauth.updated",
  "platform_microsoft_oauth.updated",
  "platform_smtp_settings.updated",
  // A credencial do APP da Meta da INSTALAÇÃO (migration 0257): o App Secret que
  // assina a entrega do webhook e o verify token que responde ao handshake.
  // Auditável pelo mesmo motivo da linha acima, e com alcance maior — quem tem o
  // App Secret assina uma entrega de webhook VÁLIDA com dados que ele inventar,
  // movendo contato e lead no funil de QUALQUER cliente daquela instalação.
  // Sem `organization_id`: não é credencial de tenant. `"platform_meta_app.
  // verify_token_rotated"` é uma ação separada porque a rotação derruba a
  // verificação de URL que estava valendo até alguém colar o valor novo na Meta.
  "platform_meta_app.updated",
  "platform_meta_app.verify_token_rotated",
  // A conexão da ORGANIZAÇÃO com a conta de anúncios (migration 0213).
  // Auditável porque o token gravado aqui escreve conversões na conta de
  // mídia do cliente: "quem apontou minhas vendas para este destino?" só tem
  // resposta nesta trilha. COM `organization_id`, diferente das duas linhas
  // acima — é mutação de tenant, e cada organização tem a sua conta.
  //
  // O `metadata` carrega o dataset (identificador, não segredo) e um booleano
  // dizendo se o token foi trocado. O token, nem em metadata.
  "ad_platform_connection.updated",
  "ad_conversion.retry_requested",
  // O que cada etapa do funil informa ao Google Ads (0436) e a ação de
  // conversão criada NA CONTA do cliente pela tela. A segunda escreve na conta
  // de mídia, então precisa de dono na trilha como a conexão acima.
  "google_ads_conversion_rules.updated",
  "google_ads_conversion_action.created",
  // O que cada etapa do funil informa à Meta (0524) — o par da regra acima.
  "meta_ads_conversion_rules.updated",
  // A conexão de LEITURA da organização com a conta de anúncios (0214).
  // Ação SEPARADA da de cima, e não um `metadata.purpose` na mesma: a pergunta
  // que cada trilha responde é diferente. "Quem apontou minhas vendas para este
  // destino?" é sobre dinheiro saindo; "quem deu a alguém acesso de leitura ao
  // meu orçamento de mídia?" é sobre dado comercial vazando. Fundi-las
  // obrigaria a ler o metadata para saber qual das duas aconteceu — o mesmo
  // motivo pelo qual `branding.updated` não virou `org.updated`.
  //
  // O `metadata` carrega o id da conta padrão (identificador, não segredo) e um
  // booleano dizendo se o token foi trocado. O token, nem em metadata.
  "ad_insights_connection.updated",
  // O ENDEREÇO DE CAPTURA da landing page (0381): para qual WhatsApp a rota
  // pública manda quem clicou no botão, e com que texto. Ação separada das duas
  // acima pelo mesmo critério delas — aqui não há credencial nenhuma, e a
  // pergunta que esta trilha responde é "quem apontou o tráfego pago da minha
  // organização para este número?". Trocar a linha não derruba nada: o
  // endereço continua respondendo, os anúncios continuam rodando, e os leads
  // simplesmente passam a chegar noutro WhatsApp — por isso o número vai no
  // `metadata`, que é o único lugar onde a troca fica visível depois.
  "captura_de_utm.updated",
  // Desconectar APAGA o token (a 0205 não tem `enabled`, e o porquê está no
  // cabeçalho dela). Auditada à parte de `.updated` porque some uma credencial:
  // a tela de Meta Ads para de funcionar para todo mundo da organização, e a
  // trilha precisa dizer quem fez isso e quando.
  "ad_insights_connection.deleted",
  // A marca da ORGANIZAÇÃO (nome + cor) trocada em `organizations.settings.branding`
  // — mutação de TENANT, e por isso COM `organization_id` e com `resource_id` =
  // o uuid da org. É outra ação, e não `org.updated`, porque a pergunta que a
  // trilha responde é diferente: "quem repintou a marca desta empresa?" contra
  // "quem mexeu no cadastro dela?". Fundir as duas obrigaria a ler o metadata
  // para saber qual das duas coisas aconteceu.
  "org.branding_updated",
  // A APARÊNCIA da organização (template visual e ajustes) trocada em
  // `organizations.settings.aparencia` pela tela Configurações › Aparência —
  // mesma forma da anterior (`organization_id` + `resource_id` = uuid da org).
  // Ação própria porque a pergunta da trilha é outra: "quem trocou o visual
  // desta empresa?", e não "quem trocou o nome ou a cor da marca?".
  "org.aparencia_updated",
  // As ALÍNEAS a), c) e d) do art. 15.º preenchidas pelo controlador
  // (`organizations.settings.art15`, issue #2356) — mutação de TENANT com a
  // mesma forma da anterior: `organization_id` + `resource_id` = uuid da org.
  // Outra ação, e não `org.updated`, porque a pergunta da trilha é "quem
  // declarou as alíneas que o relatório de acesso imprimiu?" — e o metadata
  // guarda a declaração como ela foi gravada, que é o que a CNPD pode pedir.
  "org.art15_updated",

  // ── Vindos da `main` durante a continuação do épico ──────────────────
  // Chegaram pelo painel (`action-codes.ts`) no mesmo intervalo em que este
  // arquivo virou a fonte única. O merge pediu COMBINAÇÃO, não escolha de
  // lado: `ours` perderia estes oito; `theirs` perderia a derivação.
  "onboarding.quadro_montado",
  "onboarding.quadro_pulado",
  // O passo de ver o funcionário responder antes de terminar o wizard.
  "onboarding.agente_testado",
  "onboarding.agente_teste_pulado",
  // A faixa dos primeiros passos dispensada nesta empresa (a tela segue no menu).
  "onboarding.guia_dispensada",
  "security.mfa_exigida",
  "security.mfa_dispensada",
  "security.mfa_desativada",
  // A porta recusou o provisionamento no signup, com `motivo` no metadata. Os
  // casos: convite que não valia (expirado, ou emitido para outro e-mail),
  // `somente_convite` (a instalação não abre organização para quem chega sem
  // convite) e `acesso_revogado` (a conta teve o acesso retirado — a consulta a
  // `acessoFoiRevogado` é feita ENTRE `vinculoAtivo` e `decidirConviteDoSignup`,
  // senão o motivo auditado sairia como convite inválido, que não é a verdade
  // sobre o que aconteceu com quem foi revogado). Não é falha de sistema: é a
  // recusa deliberada de abrir organização nova.
  "auth.signup_provision_recusado",

  // ── O teto de gasto de IA (migration 0159) ──────────────────────────────
  // Até aqui `PATCH /api/v1/ai/budget` não emitia NENHUMA linha de auditoria —
  // `grep -c "lib/audit" app/api/v1/ai/budget/route.ts` devolvia 0, e nenhum
  // dos códigos acima falava de orçamento. Um endpoint que mexe em dinheiro e
  // decide se a IA para de responder não deixava rastro de quem mexeu.
  //
  // São TRÊS e não um: "quem armou a parada" e "quem a desarmou" viram filtro
  // único e permanente no painel de auditoria. Efeito colateral que fecha uma
  // porta para sempre: a partir daqui, "este teto foi escolhido por um humano?"
  // é uma query em `api_audit_log` — nenhuma sessão futura precisa inventar um
  // `limit_set_at` para adivinhar intenção a partir do valor.
  //
  // Uma mutação = UMA linha: a transição para/de `bloquear` escolhe entre
  // `armed`/`disarmed`, e todo o resto (teto, limiar, off↔avisar) cai em
  // `limit_changed`. O metadata carrega antes/depois dos três campos, então o
  // que mudou está sempre na linha, qualquer que seja o código.
  "ai.budget_limit_changed",
  "ai.budget_enforcement_armed",
  "ai.budget_enforcement_disarmed",
  "contact.deleted",

  // A poda do histórico (issue #261). UMA linha por rodada que de fato
  // apagou algo — rodada que não apagou nada não é mutação e não ocupa
  // trilha (o mesmo critério do snooze-watcher e do recover-stuck-messages).
  //
  // Esta linha é o que impede o expurgo de virar apagamento silencioso de
  // auditoria: ela guarda quantas linhas saíram, sob que retenção, e é NOVA
  // demais para a chamada seguinte do expurgo alcançar — a trilha registra
  // a própria erosão em vez de encolher sem deixar marca.
  "retention.sweep_run",

  // ── A agenda conectada do Google (frente 3 do Calendário Vivo) ───────────
  // TRÊS e não uma, e a razão é a mesma das três do teto de gasto: cada uma
  // responde a uma pergunta diferente que alguém vai fazer ao painel meses
  // depois.
  //
  // `conexao_iniciada` é o único registro de que a pessoa CHEGOU a ir ao
  // Google — sem ela, uma conexão que morre no meio do caminho não deixa
  // rastro nenhum e o relato que chega é "cliquei e não aconteceu nada".
  //
  // `conexao_falhou` carrega o motivo em `metadata.reason`, e ele é o que
  // separa causas com desfechos opostos: `state_invalido` é retorno que não
  // dá para verificar, `scope_missing` é a pessoa tendo desmarcado permissão
  // na tela do Google, `cifra_indisponivel` é a instalação sem chave. As três
  // aparecem iguais para quem clicou; só a trilha distingue.
  //
  // ⚠️ Desistir NÃO é falha e não entra aqui: quem clica "Cancelar" na tela do
  // Google volta pelo callback, e auditar isso encheria a trilha de gente que
  // apenas mudou de ideia — o mesmo critério do cron que não fez nada.
  "agenda.google.conexao_iniciada",
  "agenda.google.conexao_falhou",
  "agenda.google.conexao_concluida",
  "agenda.google.conexao_desconectada",
  "agenda.microsoft.conexao_iniciada",
  "agenda.microsoft.conexao_falhou",
  "agenda.microsoft.conexao_concluida",
  "agenda.microsoft.conexao_desconectada",
  // Tipos de agendamento: mudar duração, categoria ou responsável muda o que a
  // IA oferece ao cliente, então é mutação de configuração e audita.
  "agenda.tipo_criado",
  "agenda.tipo_alterado",
  "agenda.tipo_desativado",
  // Ligar de volta um tipo que alguém desligou é ato de gestão e tem verbo
  // próprio: como `agenda.tipo_alterado { campos: ["is_active"] }` ele seria,
  // na trilha, indistinguível de "mudaram a duração".
  "agenda.tipo_reativado",
  // A opção da ORGANIZAÇÃO que decide se o Atendente mexe na agenda dos colegas
  // (issue #978, migration 0343). É ato de gestão como o dos tipos acima: muda o
  // que TODO Atendente pode fazer a partir dali, e sem esta linha a primeira
  // negativa de um colega não teria explicação na trilha — nem como responder
  // "quando foi que desligaram isso?".
  "agenda.colegas_podem_mexer_alterado",
  // Lista de espera (módulo opcional, doc 208): os prazos da organização, a
  // inscrição, a resposta registrada pela equipe e a oferta que venceu.
  "agenda.lista_de_espera_configurada",
  "agenda.lista_de_espera_inscrito",
  "agenda.lista_de_espera_respondida",
  "agenda.encaixe_vencido",
  // A opção que faz o Meet da reunião nascer JÁ ABERTO (issue #2063, migration
  // 0648). Risco é parte do desenho — quem tiver o link entra sem pedir —, então
  // "quando foi que ligaram isso?" é a primeira pergunta depois de um incidente.
  "agenda.meet_acesso_aberto_alterado",
  // O aviso de agendamento no WhatsApp do dono (migration 0753). Quatro códigos
  // pela mesma razão dos do aviso de caso: "saiu", "não saiu em definitivo",
  // "mudaram a configuração" e "mandaram o teste" são perguntas diferentes, e o
  // painel filtra por `action`. SEM o texto e com o destino MASCARADO — o que
  // entra no `api_audit_log` não sai pela cascata de LGPD.
  "agenda.aviso_whatsapp_enviado",
  "agenda.aviso_whatsapp_falhou",
  "agenda.aviso_whatsapp_configurado",
  "agenda.aviso_whatsapp_teste",
  // A rodada que AVISOU alguém do próprio compromisso. Mensagem que saiu para o
  // telefone de um cliente é efeito, e efeito audita — mas só a rodada que
  // enviou: a que varreu e não achou ninguém a avisar não é mutação.
  "agenda.lembrete_enviado",
  // Fechar ou abrir um dia muda quem consegue marcar, e a pergunta que aparece
  // depois é sempre "quem fechou esse dia?". O bloqueio em si pode ser apagado
  // (é regra vigente, não fato histórico); estas linhas é que guardam a autoria.
  "agenda.dia_bloqueado",
  "agenda.dia_aberto",
  "agenda.bloqueio_removido",
  // A cobrança de um caso parado. Audita a RODADA que avisou, não cada caso:
  // o que se quer responder depois é "o sistema cobrou?", e uma linha por caso
  // faria do audit log a própria fila.
  "ai.caso_parado_cobrado",
  // Um pedido não confirmado soltou o horário que estava segurando. Audita
  // porque é CANCELAMENTO — o compromisso deixa de existir para quem o pediu —,
  // e sem esta linha a única explicação para o horário ter voltado a aparecer
  // seria "sumiu". Só a rodada que expirou alguma coisa; varredura vazia não é
  // mutação.
  "agenda.pendente_expirado",
  // O catálogo financeiro. Audita porque define PARA ONDE o dinheiro vai: a
  // forma de pagamento escolhe a conta em que a entrada cai, e mudar isso em
  // silêncio faria um mês inteiro cair na conta errada sem ninguém saber quem
  // mexeu.
  "financeiro.catalogo_criado",
  "financeiro.catalogo_alterado",
  "financeiro.catalogo_inativado",
  "comanda.aberta",
  "comanda.alterada",
  "comanda.cancelada",
  "comanda.item_incluido",
  "comanda.item_removido",
  "comanda.finalizada",
  "comanda.estornada",
  "financeiro.lancamento_criado",
  "financeiro.lancamento_pago",
  "financeiro.lancamento_removido",
  // Módulo opcional de honorários (advocacia, ADR-0002) — contrato criado e parcela marcada
  // como paga. Pagar uma parcela cria um `financial_entries` por baixo (DIRC "integrar"), mas
  // o código aqui é do módulo: quem lê a auditoria do caixo núcleo não precisa saber que a
  // origem foi uma parcela de honorários, e quem lê a do módulo não quer vasculhar o caixa.
  "honorarios.contrato_criado",
  "honorarios.parcela_criada",
  "honorarios.parcela_paga",
  "fidelidade.ponto_dado",
  "fidelidade.ponto_resgatado",
  "financeiro.recorrencia_gerada",
  "comanda.faturada_em_lote",
  // A rodada de renovação — e ela só audita quando FEZ algo, como manda a regra
  // do cron desta base. Uma linha por rodada com efeito, carregando a contagem:
  // é o que permite responder "quantas agendas precisaram reconectar esta
  // semana" sem varrer log de worker.
  "agenda.google.renovacao_executada",
  // A rodada da VOLTA. Também só audita quando fez algo, e a contagem carrega
  // `nossos_ignorados` de propósito: é o número que prova o anti-eco
  // funcionando — sem ele, esses eventos teriam virado compromisso fantasma.
  "agenda.google.sync_executado",
  "agenda.microsoft.sync_executado",
  "agenda.microsoft.selecao_atualizada",
  "agenda.google_selection_updated",
  "agenda.google_catalog_updated",
  "agenda.meet_action_requested",
  "agenda.google_resolution_requested",

  // ── O compromisso em si (frentes 1 e 5 do Calendário Vivo) ──────────────
  // Marcar, remarcar e cancelar são mutações de um compromisso com hora e
  // pessoa. Cancelar em especial: é a única das três que alguém pode querer
  // negar ter feito.
  //
  "agenda.appointment_created",
  "agenda.appointment_outcome_recorded",
  "agenda.appointment_updated",
  "agenda.confirmation_sweep_run",
  "agenda.settings_updated",
  "agenda.endereco_salvo",
  "agenda.appointment_rescheduled",
  "agenda.appointment_cancelled",
  // Lista de responsáveis adicionais da consulta mudou (só audita quando mudou de fato).
  "agenda.appointment_responsibles_changed",
  // Relógio HTTP (Hobby / sem contêiner scheduler): uma batida que alguém
  // de fora chama. Só audita quando alguma tarefa mexeu em dado.
  "relogio.tick_run",

  // Zona de perigo de Configurações › Organização: o admin zera os dados de
  // atendimento da própria organização para recomeçar os testes. Um DELETE não
  // deixa rastro sozinho — esta linha é o único registro de que a organização
  // foi esvaziada, por quem, e de quanto (as contagens vão no metadata).
  "org.dados_operacionais_apagados",

  // O catálogo da loja (migration 0204). Preço de venda é dado que a equipe
  // disputa — quem mudou e quando precisa ficar registrado.
  "catalog_product.created",
  "catalog_product.updated",
  "catalog_product.deleted",
  "catalog_product.imported",
  // As fotos do produto (migration 0390): subir uma, e reordenar/remover.
  "catalog_product.photo_added",
  "catalog_product.photos_updated",
  // A apresentação usada pela IA: configuração e mídia privada permanente.
  "catalog_product.ai_presentation_updated",
  "catalog_product.ai_presentation_audio_uploaded",
  "catalog_product.ai_presentation_audio_removed",
  /** A rodada da fonte de catálogo (#3587, fatia 2) — cria, atualiza e desativa em lote. */
  "catalog_products.synced_from_feed",

  // O serviço no catálogo (#3372, migration 9419): sinal, prazo e preço do
  // serviço são combinados com o cliente, e quem mudou precisa ficar registrado
  // como no produto. A variação tem ação própria porque é outro preço — o valor
  // que o cliente ouviu.
  "catalog_service.created",
  "catalog_service.updated",
  "catalog_service.variation_created",
  "catalog_service.variation_updated",

  // As tarefas do CRM (migration 0210). Tarefa é combinado de trabalho entre
  // pessoas do time — quem a criou, quem mudou o prazo e quem a apagou é
  // exatamente o que se disputa depois de um cliente ficar sem retorno.
  "crm_task.created",
  "crm_task.updated",
  "crm_task.deleted",

  // A meta mensal da empresa (migration 0756, #3025): o número pelo qual a
  // empresa cobra o próprio time. Quem mudou o alvo, de quanto para quanto e
  // quando é a disputa clássica do fim do mês — o metadata leva `alvo` e
  // `alvo_anterior` justamente para a resposta ser "de 40 para 25", e não só
  // "existe um 25".
  "crm_meta.created",
  "crm_meta.updated",

  // A proposta comercial. Rascunho, edição, ajuste pelo assistente, envio e
  // decisão do cliente — cada um muda o que o negócio vale ou o que foi
  // oferecido, e é disputa comum entre quem atende e quem fecha.
  "proposal.drafted",
  "proposal.edited",
  "proposal.assistant_applied",
  "proposal.sent",
  "proposal.revised",
  // Edição manual de seção do documento pelo canvas.
  "proposal.documento_editado",
  // Campo do documento preenchido pela tela — grava no briefing; o metadata
  // leva só o CAMINHO, nunca o valor digitado.
  "proposal.documento_campo_preenchido",
  // Confirmação do modelo do documento pela tela (a IA sugere, uma pessoa
  // confirma; limpa template_slug_sugerido).
  "proposal.modelo_confirmado",
  "proposal.discarded",
  "proposal.aceita",
  "proposal.recusada",
  // Cron de vencimento — lote, sem resourceId de uma linha só.
  "proposal.expired_batch",
  // Últimos dois sinais do laço de retorno — cron em lote.
  "proposal.promise_not_created_batch",
  "proposal.acceptance_rate_batch",
  // Cron proposta-travada: proposta presa em `enviando` voltou a rascunho
  // sozinha — mesmo padrão de "message.recover_stuck_run".
  "proposal.recovered_from_stuck",
  // Aviso ao número da equipe quando a IA rascunha (sem tabela de entrega:
  // a baixa do evento é a trava). Metadata leva ids e o destino MASCARADO.
  "proposal.aviso_whatsapp_enviado",
  "proposal.aviso_whatsapp_falhou",

  // Modelos de proposta da empresa — o texto que vai para todo cliente;
  // quem mudou e quando é o que se disputa depois.
  "proposal_template.saved",
  "proposal_template.deactivated",
  "proposal_template.imported",

  "organization.switched",
  // Chamada originada via /api/v1/calls (módulo VoIP, migration 0347).
  // Só o CREATE é auditado aqui — status/transcript são atualizados pelo
  // worker via admin client, fora do caminho de sessão que este audit cobre.
  "call.created",
  "voip_trunk.created",
  "voip_trunk.updated",

  // Chamada de voz WhatsApp (spec 18, migration 0234). Ligá-la vincula um
  // SEGUNDO aparelho ao número que já atende, por um caminho que não é o
  // oficial — o risco é a conta ser bloqueada. Estas duas linhas são a resposta
  // a "quem autorizou isso" e a "quando isso foi desfeito"; sem elas, depois de
  // um bloqueio não há como saber nem uma coisa nem outra.
  "voice.opt_in_changed",
  "voice.session_unpaired",

  // A exclusão de contato que NÃO completou (issue #752). A ausência de
  // `contact.deleted` não distinguia "ninguém excluiu" de "tentei, um vínculo
  // RESTRICT barrou e o contato ficou de pé" — e as duas coisas contam a mesma
  // história incompleta quando a única linha que o painel tem para olhar é a do
  // sucesso. `metadata.motivo` separa `vinculo_restrict` de `falha_ao_apagar` e
  // `metadata.apagados` diz o que já tinha saído quando parou — que é
  // exatamente o que faltou no incidente: o histórico foi destruído ANTES do
  // erro, sem rastro de nada.
  "contact.delete_blocked",
  // Visão de plataforma sobre o agente de um cliente (fase A da spec 19). Entra
  // porque toda leitura de `admin/` é auditada neste repo — e porque aqui o
  // operador enxerga o agente publicado na organização de outra pessoa.
  "platform_admin.tenant_agents_viewed",
  // Desligar/religar um modelo de proposta da plataforma na tela de Modelos.
  // Guarda em `organizations.settings.proposals.modelos_ocultos`; o metadata
  // leva só o slug. Duas ações, e não um campo no metadata de
  // `proposal_template.saved`: "quem desligou este modelo?" filtra por
  // `action`, nunca por metadata.
  "proposal_template.hidden",
  "proposal_template.shown",
  "extension.catalog_admitted",
  "extension.installed",
  "extension.install_failed",
  "extension.configured",
  "extension.deactivated",
  "extension.preparation_cancelled",
  // Troca de versão, desfazer a última troca e remoção da instalação. A remoção grava, além
  // da linha da instância, um `extension.deactivated_by_removal` por organização desligada, com
  // `metadata.reason = "installation_removed"`.
  "extension.updated",
  "extension.update_failed",
  "extension.reverted",
  "extension.removed",
  // O interruptor, por instalação, do módulo `connected` (spec 33, D8): ligar ou desligar sem
  // desinstalar. `metadata.disabled` diz o sentido. Uma linha só, da instância: não há vínculo por
  // organização a desligar.
  "extension.switched",
  // O segredo do módulo `connected` foi gerado de novo (spec 33, F2, tarefa 4): o módulo atual deixa de
  // funcionar até receber o novo e os tokens vivos da instalação foram revogados. `metadata` leva só a
  // contagem de organizações; o segredo, em claro ou cifrado, NUNCA entra na linha.
  "extension.secret_rotated",
  // A organização mudou as áreas do CRM que um módulo `connected` pode alcançar (spec 33, F3, tarefa 5).
  // `metadata` leva a lista fechada de permissões `area.*` consentidas depois da mudança e a revisão do
  // vínculo; nenhum dado pessoal, segredo ou token.
  "extension.consent_changed",
  // O módulo `connected` buscou um token curto (spec 33, F2, tarefa 5). Uma linha por busca bem-sucedida,
  // na organização do par. `metadata` leva só o id da instalação e o slug do módulo; o texto do token e o
  // hash NUNCA entram na linha.
  "extension.token_issued",
  // Nome próprio, e não `extension.deactivated`: na auditoria da organização, "nós desligamos" e
  // "o responsável pela instalação removeu" precisam ser distinguíveis sem abrir os metadados.
  "extension.deactivated_by_removal",
  // Módulo opcional com tabela própria instalado NA INSTÂNCIA (ADR-0002, D3) — nunca numa
  // organização. Passa pelo mesmo livro de recibos das extensões (`extension_operations`,
  // kind `module_install`), mas é um código próprio: "extension.installed" fala de pacote
  // baixado de um catálogo, e aqui não há pacote nenhum, só a função provisionadora do módulo.
  "modulo.instalado",
  // "Cliente pela agenda" ligada ou desligada (migration 0262). Ligar reescreve
  // etiquetas de toda a organização; metadata leva as contagens.
  "crm.cliente_pela_agenda_alterado",
  // #3644 — "quem já comprou volta pelo funil de clientes" ligada/desligada, e a
  // janela de pós-venda junto. Muda em que funil nasce o negócio de quem já é
  // cliente, e se ele nasce: é decisão de configuração, não operação de tela.
  "crm.cliente_pela_venda_alterado",
  // A lista de etiquetas de contato INTERNO (#2353) mudou. Decisão de
  // configuração da organização que muda o que vira card no funil e o que a IA
  // responde: "desde quando a equipe parou de virar lead?" só tem resposta aqui.
  "crm.tags_internas_alteradas",
  // A lista de etiquetas de contato da EQUIPE (#3534) mudou. Contato marcado
  // continua sendo atendido e deixa de ser passado a humano por clima — "desde
  // quando o sócio parou de ser repassado?" só tem resposta aqui.
  "crm.tags_da_equipe_alteradas",
  // A tag que a ficha NOVA recebe ao nascer (doc 436, migration 9611) mudou,
  // ligou ou desligou. "Desde quando os contatos novos chegam marcados?" só
  // tem resposta aqui; metadata leva a tag nova e a anterior.
  "crm.tag_de_contato_novo_alterada",
  // A etiqueta da ORGANIZAÇÃO renomeada, juntada ou excluída na tela de Tags
  // (issue #852, fatia S4). É um código só porque a linha já carrega
  // `metadata.acao` (renomear/juntar/excluir) e o alcance da operação (contatos,
  // leads, conversas, regras). Três códigos para a mesma decisão deixariam o
  // filtro do painel com três opções onde houve UMA escolha do operador.
  "tag_vocabulary.changed",
  // Mover um card para OUTRO funil (issue #922) clona o negócio no destino e
  // encerra o original: é a escrita que mexe em DOIS funis de uma vez.
  "lead.moved_to_pipeline",
  /**
   * A equipe perguntou à IA sobre um caso (migration 0281). Uma linha por
   * PERGUNTA, respondida ou não — `respondeu:false` com `error_code` é o que
   * torna contável "a IA parou de responder à equipe", que sem isto só
   * apareceria como casos parados na fila.
   *
   * ⚠️ SEM O TEXTO. Nem a pergunta, nem a resposta: `api_audit_log` é
   * append-only, sem UPDATE nem DELETE para papel nenhum — o que entra ali não
   * sai pela cascata de LGPD.
   */
  "ai.case_chat_asked",
  /**
   * O aviso de caso no WhatsApp da equipe (migration 0292).
   *
   * Três códigos e não um: "saiu", "não saiu em definitivo" e "alguém mudou a
   * configuração" são perguntas diferentes, feitas por gente diferente. Um
   * código só obrigaria a abrir o metadata para saber qual dos três aconteceu —
   * e o painel de auditoria filtra por `action`, não por metadata.
   *
   * `ai.case_alert_sent` só quando a entrega virou `enviado`; `ai.case_alert_failed`
   * só na falha DEFINITIVA (retry não é fato auditável, é o sistema tentando).
   *
   * ⚠️ SEM O TEXTO e SEM O NÚMERO INTEIRO. O corpo do aviso nunca entra (ele
   * carrega o relato do cliente) e o destino entra MASCARADO: `api_audit_log` é
   * append-only, sem UPDATE nem DELETE para papel nenhum — o que entra ali não
   * sai pela cascata de LGPD.
   */
  "ai.case_alert_sent",
  "ai.case_alert_failed",
  "ai.case_alert_settings_changed",
  /**
   * O botão "enviar aviso de teste" (onda 8) — e ele é um QUARTO código, não
   * `ai.case_alert_sent` com um `teste: true` no metadata.
   *
   * A razão é de conta, não de gosto: o teste manda uma mensagem de verdade
   * pelo número da organização e gasta uma do teto diário. Se ele entrasse como
   * `sent`, quem auditasse "quantos avisos saíram este mês" contaria as
   * conferências junto — e o painel de auditoria filtra por `action`, nunca por
   * metadata. Auditado tenha ele saído ou não: o gasto e a tentativa são o
   * fato, e a razão da recusa é o que responde depois "por que não sai".
   */
  "ai.case_alert_test_sent",
  /**
   * A cobrança da PASSAGEM que ninguém assumiu (onda 11).
   *
   * Código próprio, e não `ai.caso_parado_cobrado` com um campo no metadata:
   * são duas populações diferentes e a pergunta que se faz depois é diferente.
   * O caso parado é a IA esperando uma DECISÃO; a passagem esquecida é um
   * cliente esperando uma RESPOSTA, e ninguém sabe que ele existe. Dos treze
   * caminhos que passam conversa para uma pessoa, só um nasce de caso — o vigia
   * de casos não alcançava os outros doze nem por acidente, e um metadata
   * compartilhado esconderia justamente essa diferença (o painel de auditoria
   * filtra por `action`, nunca por metadata).
   *
   * Audita a RODADA que cobrou, nunca a que varreu e não achou ninguém: rodada
   * sem efeito não é mutação (`tests/unit/cron-audita-so-quando-ha-efeito.test.ts`).
   */
  "ai.passagem_parada_cobrada",
  // A chave de IA girada NO LUGAR (PATCH /ai/credentials/:id). Distinto de
  // `ai.credential_created` e `ai.credential_revalidated`: aqui o id não muda, e
  // "quando esta chave foi trocada, e por quem" é a pergunta que só esta linha
  // responde — a coluna `updated_at` se move por qualquer motivo.
  "ai.credential_updated",
  // Rodada do canal-mudo-watcher que ABRIU ou FECHOU aviso (doc 11, decisão B).
  // Só com efeito: varredura diária que não achou nada não é mutação.
  "channel.canal_mudo_watcher_run",
  // A rodada do cron `followup-sem-agente` que MEXEU em alguma coisa: abriu
  // aviso de fluxo publicado que nenhum agente arma, fechou aviso cujo vínculo
  // apareceu, ou os dois. Rodada sem efeito não audita (CLAUDE.md §Audit log),
  // então esta linha existe quando `abertos + fechados > 0` — e `metadata` leva
  // as duas contagens mais `examinados`, que é o que diferencia "ninguém tinha
  // fluxo desarmado" de "a varredura não rodou".
  "ai.followup_sem_agente_reconciliado",
  // Ajustes determinísticos de estilo da ORGANIZAÇÃO ligados, desligados ou com
  // item trocado (PATCH /ai/style-adjustments). O `metadata.ajuste` nomeia o
  // item; a linha registra a decisão sem expor o prompt do agente.
  "ai.style_adjustment_changed",
  /** POST /api/v1/tenants/provision — organização criada por um sistema externo (doc 38 b). */
  "tenant.created_by_provisioning",
  /**
   * A repetição do provisionamento completou o que a tentativa anterior não
   * chegou a gravar — hoje, o vínculo de admin do dono. Sai SÓ quando houve
   * efeito, e é o único registro que a organização nascida de uma tentativa
   * partida tem: a `tenant.created_by_provisioning` dela nunca saiu, porque a
   * primeira tentativa morreu antes de chegar nessa linha.
   */
  "tenant.provisioning_completed",
  // O funil que VOLTOU do arquivo (#979). Espelha `pipeline.archived`: sem um
  // código próprio, tirar do arquivo cairia em `pipeline.updated` e sumiria no
  // meio dos renames — e "quem trouxe este funil de volta, e quando" é a
  // pergunta que o painel de auditoria só responde filtrando por `action`.
  "pipeline.unarchived",

  // O banco de dados externo do agente (migration 0372). Dado de terceiro pode
  // ter PII: a configuração da conexão é auditada, e a LEITURA também — mas o
  // metadata de `read` carrega só o QUE foi lido (schema/tabela), nunca os
  // valores de filtro, que viajariam como PII para o log.
  "external_db_connection.created",
  "external_db_connection.updated",
  "external_db_connection.deleted",
  "external_db_connection.tested",
  "external_db_connection.read",
  // Campanhas (migration 0375). Toda mudança de ESTADO da campanha audita: são
  // as ações que fazem mensagem sair para gente que não pediu, e "quem mandou
  // isso, e quando?" precisa de resposta. Edição de rascunho não audita — não
  // saiu nada dela.
  "campaign.created",
  "campaign.prepared",
  "campaign.test_sent",
  "campaign.scheduled",
  "campaign.started",
  "campaign.paused",
  "campaign.resumed",
  "campaign.cancelled",
  "campaign.duplicated",
  // Rodada do cron que MEXEU em alguma campanha (enviou, pulou, concluiu,
  // promoveu agendada). Rodada vazia não audita — o critério do `CLAUDE.md`.
  "cron.campaign_worker",
  // Lista de exclusão da operação (migration 0376). Audita porque é decisão que
  // tira alguém de todo envio futuro — "quem tirou este número, e quando?"
  // precisa de resposta. O telefone NÃO entra no payload: só os últimos dígitos.
  "campaign.suppression_added",
  "campaign.suppression_removed",
  // Padrões de campanha da organização (janela de atribuição de resposta e o
  // ritmo que campanha nova herda). Auditável porque muda o comportamento de
  // TODA campanha futura, e a de atribuição muda a métrica das já enviadas.
  "campaign.settings_updated",

  // ── Entrada com Google (issue #1388) ────────────────────────────────────
  // UM código para as recusas do OAuth, com `motivo` no metadata. Da partida
  // (`signInWithGoogle`): `provedor_indisponivel` (ninguém ligou o provedor
  // Google no projeto) e `url_ausente`. Da volta (`/auth/callback`, já depois
  // do gate): `troca_do_code_falhou` (o verificador de PKCE não voltou, o code
  // já foi gasto, o relógio do GoTrue passou) e `leitura_do_vinculo_falhou` (a
  // sessão fechou, mas a leitura do vínculo não respondeu — falha fechada).
  //
  // As duas recusas que acontecem ANTES do gate — `error` na URL e chegada sem
  // `code` — não escrevem auditoria, de propósito: quem chega assim ainda não
  // provou ser dono do verificador de PKCE, e `error` é texto cru de quem
  // chama. A doutrina é a do irmão desta rota — `app/api/v1/agenda/google/
  // callback/route.ts` audita DEPOIS do gate, nunca antes. A tela de login diz
  // o que aconteceu a quem chega por esses dois caminhos.
  //
  // A pergunta de triagem é sempre a mesma — "por que a entrada com Google não
  // fechou para esta pessoa?" —, e ela não precisa de quatro filtros no painel
  // para ser respondida; o que precisa estar separado é a causa, e ela está.
  "auth.google_signin_failed",

  // ── Cadastro com aprovação (migration 0383, recorte do PR #714) ─────────
  // O pedido de empresa nova numa instalação em `com_aprovacao`, e a decisão
  // do administrador da instalação. `approved` leva o `organization_id` da
  // empresa que nasceu da aprovação — é a única ligação entre o pedido e ela.
  "registration.requested",
  "registration.approved",
  "registration.rejected",

  // ── Sons dos avisos da Central (migration 0441) ─────────────────────────
  // O arquivo de som que a organização escolheu para a etapa que avisa e para
  // o pedido de pessoa — e a volta ao bipe do produto.
  "settings.notification_sound_updated",
  "settings.notification_sound_removed",
  // O interruptor do Jev (PATCH /api/v1/ai/jev). Ligar manda cada mensagem
  // recebida dos clientes, uma de cada vez e sem o histórico da conversa, para
  // um fornecedor nos EUA: "quem ligou, quando, e se o aceite foi dado ali" é a
  // pergunta de LGPD que só estas linhas respondem.
  // `desligado` também sai quando a exclusão da última chave apta dele o
  // desliga (`DELETE /api/v1/ai/credentials/:id`, metadata.motivo "chave_excluida").
  "ai.jev.ligado",
  "ai.jev.desligado",
  "ai.jev.modo_alterado",
  // Uma tarefa do Jev mudou de estado (observando/decidindo/desligada) pelo
  // PATCH com `tarefa`; metadata.tarefa diz qual, e estado_anterior o de antes.
  "ai.jev.tarefa_alterada",
  "ai.jev.modo_roteador_alterado",
  // DE ONDE o Jev responde mudou (PATCH com `origem`): TypeSafe direto ou via
  // OpenRouter. Muda o fornecedor que recebe a mensagem do cliente, então é a
  // mesma pergunta de LGPD do ligado — metadata.origem diz para qual, e
  // origem_anterior de onde saiu.
  "ai.jev.origem_alterada",
  "ai.jev.modelo_alterado",
  // O pedido de descadastro é do cliente e o padrão é irreversível — mas a
  // regra W-02 do catálogo de negócio prevê o override: admin desbloqueia à
  // mão. Sem esta linha, a ação existiria sem rastro de QUEM a desfez, que é
  // o dado que importa quando alguém pergunta "por que este cliente voltou a
  // receber?".
  "contact.unblocked",

  // ── Grupos de WhatsApp na inbox (2026-09-23) ─────────────────────────────
  // Ligar/desligar QUAL grupo de um número entra no CRM. O filtro do WhatsApp é
  // tudo-ou-nada por número (ligar o primeiro liga todos, desligar o último
  // volta a ignorar) — a pergunta que esta trilha responde é "quem trocou o que
  // este número recebe, e quando", separada em duas porque ligar e desligar são
  // decisões opostas e o painel filtra por `action`, não por metadata.
  "channel.group_enabled",
  "channel.group_disabled",
  // #5365 — "Liberar a leitura de grupos" pela aba: abre `ignore.groups` desta
  // conexão e REGISTRA a decisão no CRM (para a (re)conexão não desfazê-la).
  // Ação própria porque a pergunta que ela responde não é "quem ligou um grupo",
  // e sim "quem abriu o número para receber TODOS os grupos, e quando" — é a
  // mesma trilha que explica um volume de mensagem de grupo fora da fila.
  "channel.groups_intake_released",
  // #5849 — "Ligar grupos novos automaticamente": a chave por NÚMERO que faz o
  // grupo novo entrar já ligado na inbox. Ação própria (e o par desligado)
  // porque a pergunta é outra: não "quem ligou ESTE grupo", e sim "quem disse
  // que grupo novo entra sozinho neste número, e desde quando". Cada grupo que
  // a chave abrir entra como `channel.group_enabled` com ator SISTEMA e
  // `metadata.origem = "ligar_grupos_novos"` — a trilha de quem causou o quê.
  "channel.groups_auto_enabled",
  "channel.groups_auto_disabled",

  // "Enviar vendas pelo canal da conversa" (doc 76, PR #1819): ligar faz o
  // valor da venda e o telefone do cliente saírem para o provedor do canal.
  "conversions.report_via_channel_updated",
  "calls.block_incoming_updated",
  // "Deduzir a origem do site pelo horário do clique" (doc 259, PR #3906):
  // ligar faz a Origem passar a aceitar palpite, além de prova.
  "conversions.site_origin_by_click_time_updated",

  // CRM B2B fase 1 — companies / people / import (migration 0239)
  "companies.created",
  "companies.updated",
  "companies.deleted",
  "companies.enriched",
  "people.created",
  "people.deleted",
  "people.updated",
  "company_people.linked",
  "company_people.updated",
  "contacts.person_linked",
  // #3198, fatia 3: o contato da prospecção virou (ou foi ligado a) uma Empresa.
  "contacts.company_linked",
  "imports.companies_people",
  // A24: o administrador desfez uma importação (metadata: só contagens e o que ficou, nunca nomes).
  "imports.undone",
  // A chave de Mapas da organização (0504, Agente de IA › Provedores): gravada ou
  // trocada, e removida. O metadata diz O QUE mudou — nunca a chave.
  "ai.maps_credential_saved",
  "ai.maps_credential_removed",

  // A assinatura do emissor (#2066, PR #2079): quem ligou ou desligou o nome de
  // quem fala nas mensagens ao cliente, e com que nome a IA passou a assinar.
  "settings.message_signature_updated",
  // O aviso ao cliente de quem vai atender (#7065): quem ligou, e com que texto.
  "settings.attendant_notice_updated",

  // A identidade da Página/WABA que a Meta exige no Purchase de clique-para-WhatsApp
  // (#2098): gravada pela tela de Conversões, em `organizations.settings.conversions`.
  "conversions.meta_identity_updated",

  // O operador baixou o histórico de UMA conversa em PDF (issue #1982): o gesto
  // auditável é a saída de dados — QUANTAS linhas saíram, não o que elas dizem
  // (o corpo da mensagem não vai para log nem para metadata, LGPD).
  "conversation.exported",
  // ── Cobrança do revendedor — rotas do dono (spec 2026-09-29, PR 2) ───────
  // Plano criado/editado e arquivado; plano atribuído ou trocado numa empresa
  // (`metadata.quando`: atribuido | imediato); prazo dado e isenção
  // (`metadata.reativada` diz se a suspensão por cobrança saiu junto); a chave
  // desligada em /admin/sistema, com quantas suspensas foram liberadas.
  "cobranca.plano_salvo",
  "cobranca.plano_arquivado",
  "cobranca.plano_trocado",
  "cobranca.prazo_concedido",
  // Pagamento recebido fora de provedor e confirmado À MÃO pelo dono (#5430):
  // metadata leva valor, dia, referência, o estado anterior e até quando ativou.
  "cobranca.pagamento_registrado",
  "cobranca.isencao_definida",
  "cobranca.modulo_desligado",
  // ── Cobrança do revendedor — provedor e régua (PR 3a, spec §13) ──────────
  // Conexão e publicação da chave (metadata só com last4, NUNCA a chave);
  // checkout iniciado; estado traduzido da releitura (com statusBruto, só
  // quando mudou); cancelamento no fim; suspensão e reativação por cobrança;
  // rodada do cron com efeito; tolerância da régua salva.
  "cobranca.provedor_conectado",
  "cobranca.modo_publicado",
  "cobranca.checkout_iniciado",
  // O dono mandou o link em aberto ao administrador da empresa (sem o endereço no metadata).
  "cobranca.link_enviado_por_email",
  "cobranca.estado_mudou",
  "cobranca.assinatura_cancelada",
  "cobranca.org_suspensa",
  "cobranca.org_reativada",
  "cobranca.rodada",
  "cobranca.regua_salva",
  // Os modelos que rodam com a chave da instalação (lib/ai/modelos-do-plano/regra.ts).
  "cobranca.modelos_salvos",
  // #2609, a conferência da releitura: o preço da assinatura NO PROVEDOR
  // divergiu do preço do PLANO gravado (metadata com os DOIS números, o plano e
  // a assinatura). Detecção, não correção — o preço de quem já assinou é
  // decisão de quem administra, e o audit é o lugar de vê-la.
  "cobranca.preco_divergente",
  // O servidor MCP externo registrado pela instalação (#2147): gravado (ou
  // apagado, com `registrado: false` no metadata) em
  // `organizations.settings.mcp_externo`. É mutação de TENANT — o endereço que
  // o agente passa a consultar vem de uma pessoa com poder para instalar —, e
  // por isso vai com `organization_id` e `resource_id` = uuid da org. A CHAVE
  // do servidor nunca entra aqui: o metadata traz endpoint e forma.
  "org.mcp_externo_registrado",
  // Servidores MCP POR AGENTE (migration 9095). Cadastro, edição e remoção na
  // tela do agente (metadata: servidor, modo, host — nunca chave, segredo nem
  // token); a autorização de um contato pelo callback público (metadata:
  // servidor, escopos); a revogação (manual pela ficha, no encerramento da
  // conversa, por LGPD ou porque o servidor saiu), com o motivo.
  "agent.mcp_servidor_salvo",
  "agent.mcp_servidor_removido",
  "contact.mcp_acesso_autorizado",
  "contact.mcp_acesso_recusado",
  "contact.mcp_acesso_revogado",
  // #1639, fatia do login: o código colado em /admin/sistema virou tokens e foi
  // guardado cifrado. Sem esta linha, "quem conectou a assinatura, e quando"
  // ficaria sem rastro — e é a conta que passa a pagar as chamadas.
  "ai.login_codex_conectado",
  // A conta da empresa foi desconectada pela própria tela de Credenciais.
  "ai.login_codex_desconectado",

  // Contato pessoal (spec 21): marcar e desmarcar, no padrão de
  // `contact.blocked` / `contact.unblocked`. Eventos NOVOS de propósito — nunca
  // reutilizar os de bloqueio, que significam descadastro/STOP (direito do
  // titular), não decisão operacional de esconder da operação.
  "contact.marked_personal",
  "contact.unmarked_personal",

  // A trava de número novo (go-live) solta na atualização do número que o
  // controle de ritmo já considera formado (migration 0793, PR #2327, doc 109).
  // Uma linha por número, com o motivo; e uma por instalação marcando a rodada.
  "channel.go_live_liberado_na_atualizacao",
  "channel.go_live_transicao_da_atualizacao",

  // O interruptor POR EMPRESA do passo `ai_decide` das automações (#2367):
  // gravado em `organizations.settings.automacoes.ai_decide` pela tela
  // Configurações → Automações. Sem esta linha, desligar o freio de toda a
  // empresa (e religá-lo) ficaria sem rastro — e é ele que decide se alguma
  // regra consulta o modelo.
  "settings.automation_ai_decide_updated",

  // Quem pode revelar o texto de uma mensagem apagada pelo contato (#4500):
  // a lista `organizations.settings.texto_retido.perfis` mudou pela tela
  // Configurações → Organização → Permissões. Metadata com `de` e `para` (só
  // papéis, nunca conteúdo). Sem esta linha, conceder a alguém a leitura de
  // conteúdo retido ficaria sem rastro de QUEM autorizou.
  "settings.retained_text_profiles_updated",

  // A entrada automática no funil (#3603): o interruptor
  // `organizations.settings.entrada_automatica_no_funil.ativa` foi ligado ou
  // desligado. A trilha responde "quem fez a conversa que o CRM abre passar a
  // gerar (ou deixar de gerar) negócio?" — o destino é o mesmo da entrada.
  "settings.entrada_automatica_no_funil_updated",

  // Planos de tarefa (#1752): a lista `settings.task_plans` mudou pela rota
  // `settings/task-plans` — mesma família de `campaign.settings_updated`.
  "task_plans.settings_updated",

  // Fontes liberadas do banco externo (Spec 23): o administrador trocou o modo
  // (`all`/`list`) e a lista do que o assistente pode ler. O metadata carrega só
  // CONTAGENS (modo e número de fontes), nunca nomes de tabela ou de coluna.
  "external_db_sources.updated",
  // Instâncias de receita do banco externo (Spec 25 R1): o administrador trocou a
  // lista de receitas da conexão (PUT .../recipes). O metadata carrega só
  // CONTAGENS (quantas instâncias, quantas ativas) — nunca os parâmetros de fixos.
  "external_db_recipes.updated",
  // Pré-visualização de uma instância de receita (POST .../recipes/preview):
  // só contagens (linhas, colunas, truncado), nunca valores lidos do banco de
  // origem.
  "external_db_recipes.previewed",

  // Gestão de tenants pelo admin da plataforma (migration 0614).
  // A LÁPIDE, gravada pelo banco dentro de `fn_excluir_organizacao`, com
  // `organization_id` nulo e `resource_id` = a organização excluída.
  "organization.deleted",
  // O fecho da exclusão (Storage, logins, canais externos), gravado pela
  // aplicação depois do commit — `lib/tenants/exclusao.ts`.
  "organization.deletion_completed",
  // Leitura da lista de membros com e-mail de login (dado pessoal) de um tenant.
  "platform_admin.tenant_members_viewed",
  // O admin da plataforma corrigiu o e-mail de login de um membro (só hashes).
  "member.email_changed",

  // #2593: o TELEFONE de uma ficha SEM número foi GRAVADO na hora, sem decisão
  // humana, quando o agente ouviu o número na conversa — `proporDadoDoContato`
  // só toma este caminho com `phone_number` vazio e valor em E.164, e a trava
  // é o `phone_number is null` no UPDATE. Distinguir de `field_proposed` é o
  // que permite responder "quantos números entraram sozinhos, e de quem".
  "contact.field_auto_applied",
  // O gestor mudou a carteira do cliente (põe/tira o dono) pela porta
  // dedicada `PATCH /contacts/[id]/carteira` (#2591) — a escrita é do servidor,
  // então o audit é a única trilha de quem mudou o dono.
  "contact.carteira_changed",
  // A chave POR GRUPO "Permitir que a IA responda neste grupo" (#2729,
  // migration 0653). Duas ações, e não `channel.group_enabled` com um campo no
  // metadata: ligar o grupo (entrar na inbox, mexer no filtro do WhatsApp) e
  // ligar a IA (passar a responder) são decisões opostas de custos opostos, e
  // o painel de auditoria filtra por `action`, nunca por metadata — "quem
  // deixou a IA falar neste grupo, e quando" precisa de filtro próprio para
  // ser respondida sem vasculhar metadados.
  "channel.group_ai_enabled",
  "channel.group_ai_disabled",

  // #2593, item 1 do CR: um administrador ligou ou desligou a escrita
  // automática do telefone de ficha vazia (`organizations.settings.crm
  // .telefone_de_ficha_vazia`). Precisa de código próprio porque é a DECISÃO
  // que passa a permitir escrita sem decisão humana: quem auditar a ficha de um
  // cliente precisa encontrar o ato administrativo que abriu a porta, e não só
  // as gravações que ela deixou passar.
  "crm.telefone_de_ficha_vazia_alterado",
  "crm.nome_informado_alterado",
  // O admin ligou/desligou a SUGESTÃO de duplicado pelo nome (#4138). É a opção
  // que decide se a tela de limpeza de contatos mostra "Parecidos — confira" —
  // o ato administrativo que abriu (ou fechou) essa seção para a organização.
  "crm.duplicados_por_nome_alterado",
  // O admin ligou/desligou "Atendente pode remover a pessoa que ficou sem
  // contato" (doc 544, #6399): muda quem leva a pessoa junto ao excluir o último
  // contato dela.
  "crm.atendente_remove_pessoa_sem_contato_alterado",
  // O admin ligou/desligou o aviso das transferências para atendimento humano
  // (#3784) — o mesmo número e o mesmo teto diário do Aviso de caso.
  "crm.aviso_de_transferencia_alterado",
  // O admin ligou/desligou o PRIMEIRO nome do cliente na mensagem do aviso de
  // transferência. Nasce desligado por privacidade.
  "crm.aviso_nome_na_transferencia_alterado",
  // A empresa cadastrou um MATERIAL que a IA envia na conversa (#5326). A
  // pergunta depois é "quem pôs este arquivo na boca do agente, e quando": a
  // linha da tabela guarda só o estado de agora, e o arquivo no bucket não tem
  // autor. O metadata leva tipo, tamanho e quantos agentes receberam o material
  // — nunca o nome do arquivo, porque a trilha é lida por quem opera a
  // plataforma inteira.
  "crm.material_created",
  // O material cadastrado foi ALTERADO (#6078): nome, "quando enviar", agentes
  // ou o estado `ativo`. O metadata diz QUAIS campos e quantos agentes entraram
  // e saíram — o texto novo não entra, pela mesma razão do cadastro.
  "crm.material_updated",
  // O admin da plataforma exportou o INVENTÁRIO das instalações em CSV (#2777).
  // É leitura, mas é leitura EM ESCALA DE PLATAFORMA: grava quem, quando, QUANTO
  // saiu, se o teto cortou e QUE filtros valiam — nunca o texto da busca, que é
  // dado de quem foi buscado.
  "platform.tenants_exported",
  // Marca permanente "sempre atendimento humano" (issue 2379): `ai_opt_out`
  // ligado na ficha do contato — a devolução (manual ou automática) não a desfaz.
  "contacts.always_human_marked",
  // A marca foi removida: só limpa `ai_opt_out`; a conversa segue com a trava
  // de handoff de quem a pôs.
  "contacts.always_human_unmarked",
  // B1 (spec 24): a prévia da abordagem de prospecção foi GRAVADA no candidato
  // (`data.previa`) para o tick reusar — deixou de ser somente leitura, logo
  // tem trilha. `resource_id` = o candidato; o TEXTO não entra no metadata.
  "prospecting.preview_saved",
  "prospecting.preview_approved",
  "prospecting.approval_required",
  // B2 (spec 24): o PREPARO AUTOMÁTICO gerou prévias sozinho (tick, sem clique).
  // UMA linha por rodada e só quando ≥1 prévia foi gravada — rodada que não gerou
  // nada não é mutação. Metadata: contagens e ids de campanha; o TEXTO nunca entra.
  // Consome crédito de IA por prévia, daí a trilha: responde "por que o gasto subiu".
  "prospecting.previews_generated",
  // A tela de Contatos devolvendo a base em CSV/vCard (#2759) — portabilidade,
  // LGPD art. 18, V. Audita o GESTO com o total de linhas e os filtros que
  // valiam, nunca o termo de busca.
  "contacts.exported",
  // O relatório de vendas do Desempenho baixado em CSV (#4802, item 5).
  // Mesmo porquê do export de contatos e do de auditoria: o arquivo SAIU, e
  // quem administra precisa saber que saiu. Metadata: quantas linhas, a janela
  // e o atendente filtrado — nunca valor de venda nem conteúdo de negócio.
  "reports.sales_exported",
  // O operador carregou a imagem que a Resposta rápida passa a enviar junto
  // com o texto — `POST /message-templates/:id/midias` (#2526). A REMOÇÃO não
  // tem código próprio: ela acontece dentro do `template.updated` (campo
  // `removidas` no metadata) ou dentro do `template.deleted`, que são os atos
  // em que a imagem sai de fato.
  "template.media_added",
  // O cron de lembrete de tarefa (#2529) avisou RESPONSÁVEIS nesta rodada —
  // só quando houve efeito, como manda a lei do §Audit log. O metadata traz
  // quantas tarefas, quantas puladas e por quê; nunca o número de WhatsApp de
  // ninguém.
  "task.reminder_batch",
  // A pessoa gravou a própria preferência de lembrete de tarefa (os dois
  // interruptores, a antecedência e o opt-in de WhatsApp). O número NÃO entra:
  // é dado de contato, e o audit é trilha legível por quem administra.
  "user.task_reminder_prefs_updated",
  // A pessoa gravou a própria lateral do Inbox (#3008): quais módulos aparecem
  // e em que ordem. O metadata traz a ordem e os escondidos — é o que responde
  // "por que a tela desta pessoa é diferente" sem arrastar nome nem telefone.
  "user.inbox_modules_updated",
  // "Sincronizar agenda do celular" (#2736): o gesto de IMPORTAR em bloco a
  // agenda do aparelho pareado — mesmo porquê do `contacts.imported` de planilha
  // ("quem trouxe esta base, e quando"), agora com o número de qual conexão veio.
  "contacts.synced_from_phone",
  // O admin mudou o que os avisos do celular mostram com a tela bloqueada
  // (`settings.notificacoes`); metadata com o valor anterior e o novo.
  "notificacoes.tela_bloqueada_alterada",
  // A empresa ligou/desligou a cor por canal no aviso de mensagem nova
  // (`settings.notificacoes.cor_por_canal`, #4094); metadata com anterior/novo.
  "notificacoes.cor_por_canal_alterada",
  // Inscrição de push removida no servidor: desligar os alertas, sair, ou
  // "sair de todos os dispositivos" (metadata.escopo diz qual).
  "notification_prefs.push_subscription_removed",
  "agenda.service_block",
  "agenda.service_configure",
  "agenda.service_refresh",
  "agenda.service_resource",
  "agenda.service_unblock",
  // Reenvio de mensagem que falhou, na mesma linha (POST /api/v1/messages/{id}/retry).
  "message.retried",
  "conversions.meta_lead_birth_updated",
  // Participante ligado a / desligado de um negócio (`crm_lead_links` com
  // target_kind='contact', #3083). metadata leva só o contact_id e se havia
  // papel — nunca o texto do papel, que é livre.
  "lead.participant_added",
  "lead.participant_removed",
  // Texto livre na linha do tempo do negócio (`crm_add_lead_note`). O texto fica
  // na atividade; aqui só quem anotou, em qual negócio e o tamanho.
  "lead.note_added",
  // Anexos de negócios / leads (#2829): upload e remoção de arquivo em campo customizado
  "lead.attachment_uploaded",
  "lead.attachment_deleted",
  // A REMOÇÃO do destinatário dos avisos de caso (issue #3338) —
  // `DELETE /api/v1/ai/cases/alerta`. Código próprio, e não
  // `ai.case_alert_settings_changed` com um campo no metadata: a pergunta que
  // se faz depois é outra ("quem LIBEROU o número de avisos, e quando", que é o
  // que explica um número voltar a virar atendimento), e o painel de auditoria
  // filtra por `action`, nunca por metadata. O número entra MASCARADO, pela
  // mesma razão do `ai.case_alert_settings_changed`: `api_audit_log` é
  // append-only e a cascata de LGPD não o alcança.
  "ai.case_alert_settings_removed",
  // "Não enviar aviso de caso" por membro (#4989): quem ligou/desligou a marca
  // que faz o aviso de caso PARAR numa pessoa. Código próprio pela mesma razão
  // do `_removed`: a pergunta depois é outra ("quem calou os avisos desta
  // fila?"), e o painel filtra por `action`. Só CONTAGENS, nunca ids.
  "ai.case_alert_nao_avisar_changed",
  "lgpd.atestado_emitido",
  // A cadência do lembrete de caso parado (migration 0766): ligado, intervalo e
  // teto, escolhidos na Central por quem administra. Audita porque desligar
  // cala a cobrança da organização inteira, e "quem desligou, e quando" só tem
  // resposta na trilha — a coluna guarda só o valor de agora.
  "ai.lembrete_de_caso_configurado",
  "cadencia.created", "cadencia.updated", "cadencia.deleted", "cadencia.activated", "cadencia.paused",
  "cadencia.lead_inscrito", "cadencia.lead_retirado", "cadencia.settings_updated", "cron.cadencia_worker",
  // Setores de atendimento (migration 0801): cadastro e vínculo atendente →
  // setor, feitos por manager+ na Equipe › Setores. O vínculo não guarda
  // histórico — "quem estava no setor que foi apagado" só a trilha responde.
  "attendant.sector_created",
  "attendant.sector_updated",
  "attendant.sector_deleted",
  "attendant.sector_assigned",
  // Materiais do acervo (criar, enviar arquivo, editar, arquivar, reindexar).
  // O metadata leva só ids e contagens: o texto do material nunca entra — a
  // tabela é append-only e a cascata de LGPD não a alcança. Criar e enviar
  // arquivo usam o MESMO código: para quem lê a trilha a pergunta é "quem pôs
  // este material no acervo", não por qual das duas portas ele entrou.
  "ai.knowledge_source_created",
  "ai.knowledge_source_updated",
  "ai.knowledge_source_archived",
  // De volta ao acervo (PATCH `{ status: 'active' }`). Arquivar era ida sem
  // volta; a trilha guarda de onde para onde — `archived`/`is_active=false`
  // para `active`/`is_active=true` —, porque "quem tirou do arquivo" não se
  // responde com a linha atual.
  "ai.knowledge_source_restored",
  "ai.knowledge_source_reindexed",
  "ai_models.synced",
  "ai_models.sync_failed",
  // "Não são a mesma empresa" (Spec 31, PR A): o par de fichas sugerido pelo nome
  // saiu da lista para a organização toda. A trilha guarda só os dois ids — nunca
  // nome nem telefone —, porque a pergunta que se faz depois é "quem tirou esta
  // sugestão, e quando". A fila guarda o usuário, mas a trilha é o rastro que a
  // organização consulta, e só ela tem o mesmo formato das outras ações de contato.
  "contact.duplicate_dismissed",
  "agency.client_created",
  "agency.session_started",
  "agency.session_ended",
  // O admin mudou o limite em tokens acima do qual a tela Memória da IA avisa
  // que a memória pesa (`settings.memoria_da_ia`); metadata com o anterior e o novo.
  "ai.org_memory_weight_limit_updated",
  // O admin escolheu se a anotação do agente espera aprovação antes de valer
  // (`settings.memoria_da_ia`); metadata com o anterior e o novo.
  "ai.org_memory_note_approval_updated",
  // Telefones extras da ficha (Spec 31, B2). Código próprio, e não
  // `contact.phone_added`, que é o evento de "a ficha vazia ganhou o principal"
  // e tem consumidores próprios. O metadata leva ids, tipo e WhatsApp, nunca o
  // número: a trilha é append-only e a cascata de LGPD não a alcança.
  "contact.extra_phone_added",
  "contact.extra_phone_updated",
  "contact.extra_phone_removed",
  "contact.primary_phone_changed",
  // Aviso escrito pelo admin da empresa e empurrado para a equipe (#1418). O
  // metadata leva só a janela de publicação; título e corpo ficam em `avisos`.
  "aviso.created",
  // A prospecção perguntou ao WhatsApp (`numeroTemConta` do canal) se os telefones de
  // uma campanha têm WhatsApp, e tirou da seleção quem não tem
  // (`lib/prospecting/whatsapp.ts`). UMA linha por campanha por rodada e só com
  // efeito; metadata só com contagens — nunca o telefone. `resource_id` = a campanha.
  "prospecting.whatsapp_checked",
  // O MOLDE DE IA da instalação trocado em `/admin/sistema`
  // (`platform_settings.molde_de_ia_org_id`, migration 9096) — mutação de
  // plataforma, sem `organization_id`. metadata com o molde anterior e o novo e
  // quantas funções ele copia: "desde quando as empresas novas nascem com a IA
  // da empresa X?" só tem resposta aqui, porque a coluna guarda o estado e não
  // o histórico.
  "platform.molde_de_ia_updated",
  // O EFEITO do molde: a empresa nova nasceu com as funções e o padrão de IA
  // do molde. Quem grava é o gatilho `fn_molde_de_ia_na_org_nova` (migration
  // 9096), na organização NOVA, com o id do molde e as contagens no metadata;
  // quem lê é Painel › Empresas › [empresa] ("IA copiada do molde").
  "ai.molde_de_ia_aplicado",
  // #4023: a organização ligou/desligou a pesquisa de satisfação e, quando
  // ligada, mudou a janela ou o texto em `organizations.settings.satisfacao`.
  // metadata só com o `ligado` — o texto é configuração, não dado de cliente.
  "settings.satisfacao_alterada",
  // #4023: a resposta do cliente à pesquisa virou a NOTA do pedido.
  // `resource_id` = a conversa; metadata com o pedido e se a conversa voltou a
  // ficar encerrada — nunca a nota nem o texto, que são do cliente.
  "satisfacao.nota_recebida",
  // A CONTA Resend da organização (#3287): conectar e desconectar. Códigos
  // próprios (não um `org.branding_updated`) porque a pergunta depois é outra —
  // "quem ligou/desligou a conta de e-mail própria, e quando" muda por qual
  // domínio os e-mails saem e onde caem os registros de entrega. A chave em si
  // NUNCA entra no metadata; nem o endereço: só nomes dos campos e o fato da
  // verificação, pois a trilha append-only não é lugar para identidade pessoal.
  "org.resend_account_connected",
  "org.resend_account_disconnected",
  // A ativação do módulo de Ouvidoria (#3611, migration 9040) — ligar a porta
  // que aceita manifestação confidencial, e desligá-la. Metadata leva só o
  // booleano: o CONTEÚDO das manifestações nunca entra na trilha, que é
  // append-only e a cascata de LGPD não alcança.
  "settings.ouvidoria_updated",
  // O interruptor da EMPRESA nos três módulos de tabela (#5178, emenda D3.1 da
  // ADR-0002): Honorários, Comandas e Serviços ligados/desligados para um
  // cliente, sem desinstalar nada. Fica ao lado da Ouvidoria porque a pergunta
  // que responde é a mesma — "desde quando esta empresa podia isto?" — e porque
  // a chave mora no mesmo lugar (`organizations.settings`), que guarda estado e
  // não histórico. Não confundir com `organization.modulo_updated`, que é o
  // módulo de FLAG dado ou negado pelo administrador da instalação.
  "settings.modulo_da_empresa_updated",
  // O link de pagamento do cliente final (#3509): registrar o link na conversa
  // (`POST /conversations/[id]/pagamentos`) e o aviso do provedor que marca
  // "pago" (`/webhooks/pagamento/[provedor]`). O metadata leva ids, provedor e
  // valor — nunca o link: a trilha é append-only e a cascata de LGPD não a alcança.
  "pagamento.link_registrado",
  "pagamento.confirmado",
  // A conta de recebimento da empresa (ADR-0009): provedor, modo, quatro últimos e
  // id da conta. Nunca a chave. Trocar de conta leva as duas.
  "pagamento.conta_conectada",
  "pagamento.conta_chave_trocada",
  "pagamento.conta_trocada",
  "pagamento.conta_desconectada",
  // A cobrança criada pelo CRM na conta da empresa. Nunca link, código ou descrição.
  "pagamento.cobranca_criada",
  "pagamento.cobranca_cancelada",
  // Passou do prazo combinado: encerrada no gateway pela conferência periódica.
  "pagamento.cobranca_vencida",
  // A equipe deu a cobrança como paga à mão; `metadata.baixa` diz por quê.
  "pagamento.baixa_manual",
  "pagamento.devolvido",
  "pagamento.a_conferir",
  "pagamento.rodada",
  // Receber pagamentos: prazo, aviso ao cliente, e o agente freado que voltou a cobrar.
  "pagamento.ajustes_alterados",
  "pagamento.agente_religado",
  // Para onde vai o Pix sem meio de pagamento: tipo e quatro últimos da chave.
  "pagamento.chave_pix_alterada",
  // Uma cobrança criada sem negócio ganhou um.
  "pagamento.cobranca_ligada_ao_negocio",
  // Reação enviada pelo inbox (#4194). Sem o emoji no metadata: a trilha guarda
  // o evento, não o conteúdo — mesma regra de message.edited/revoked.
  "message.reaction_sent",
  // Blueprint de FUNIS (#1995, fatia 2): o arquivo de configuração que sai e o
  // que entra. Códigos próprios (não `pipeline.created` repetido N vezes) porque
  // a pergunta depois é "de onde veio esse quadro?" — e a resposta tem de caber
  // numa linha do audit, com contagem de funis e etapas, nunca com os nomes.
  "pipeline.exported",
  "pipeline.imported",
  // A mudança de STATUS de uma manifestação (#3611, fatia 3). O metadata leva
  // `de`, `para`, `reabertura` e — só quando existe — o motivo da reabertura.
  // NUNCA o texto do relato: `api_audit_log` é append-only e a cascata de LGPD
  // não a alcança, então o dado sigiloso da ouvidoria não entra aqui. Este
  // código é o que faz a falta de UPDATE para `authenticated` na 9040 ser
  // aceitável: a única porta da escrita deixa rastro.
  "ouvidoria.status_updated",
  "ouvidoria.aviso_por_email",
  // Doc 301 = B: alguém disparou pela Central o que a automação segurou porque
  // a IA mexeu no modo assistido. Metadata leva só ids e os tipos de ação.
  "automation.held_actions_dispatched",
  // Mensagem de texto agendada na conversa (#3118, primeira parte — envio único).
  // `dispatched` é o cron entregando ao envio, não "enviada": a mensagem pode
  // ficar em `queued` esperando o canal. `cancelled` vem da pessoa (com ator) ou
  // do cron (sem ator, com o motivo no metadata). Nunca o texto no metadata.
  "scheduled_message.created",
  "scheduled_message.updated",
  "scheduled_message.cancelled",
  "scheduled_message.dispatched",
  "scheduled_message.failed",
  // Desfazer o vínculo pessoa ↔ empresa pela tela (issue #3198). O metadata
  // leva só os dois ids da junção.
  "company_people.unlinked",
  // O roteador de intenções acompanhando a troca de número (#4340). Metadata
  // leva `de` e `para` (ids de `channel_sessions`) e o nome do roteador; o
  // trigger da 0085 já guarda old/new da linha — este código é o que responde
  // "quem moveu" no painel. Mover roteador em silêncio não existe: as duas
  // camadas são gravadas na mesma operação.
  "ai.router_channel_moved",
  // Operação do dia: o relatório diário gravado (pelo cron, que só cria, ou pelo
  // botão "Gerar agora", que regera). Metadata leva `dia`, `gerado_por` e as
  // contagens — nunca nome nem telefone de contato.
  "operacao.relatorio_gerado",
  // A configuração da Operação do dia (etiquetas, etapas de proposta, hora do
  // relatório). Metadata leva o antes e o depois do bloco `operacao_do_dia`.
  "settings.operacao_do_dia_updated",
  // OAuth do MCP do CRM (migration 9390) — a conexão de um cliente como o
  // ChatGPT. `cliente_registrado` é da instalação (sem organização: o registro
  // dinâmico é aberto); `autorizado`/`negado` são da pessoa na tela de
  // consentimento; `token_emitido`/`token_renovado`/`revogado` têm como ator o
  // `api_tokens` da conexão. Metadata leva nome do cliente, host de volta e
  // escopos — nunca código, token ou segredo.
  "mcp_oauth.cliente_registrado",
  "mcp_oauth.autorizado",
  "mcp_oauth.negado",
  "mcp_oauth.token_emitido",
  "mcp_oauth.token_renovado",
  "mcp_oauth.revogado",
  // Tabela de valores de negociação (#4612): criar a tabela e importar a
  // planilha que o agente vai usar para negociar preço. Metadata da importação
  // leva só contagens e a chave do arquivo — nunca preço de linha.
  "tabela_de_valores.criada",
  "tabela_de_valores.importada",
  // O agente (ou uma pessoa por token) gravou o diagnóstico da empresa na ficha
  // do contato (`crm_save_lead_diagnosis`, decisão D7: grava direto, com o selo
  // "Escrito pela IA"). Metadata leva só os NOMES dos campos e se a autoria é da
  // IA — nunca o texto, que mora na ficha e é alcançado pela anonimização.
  "contact.diagnosis_saved",
  // A pessoa gravou as próprias abas da Inbox (#3313): a ordem da faixa e quais
  // ficam no menu "Mais". Metadata com a ordem, as visíveis e as ocultas.
  "user.inbox_tabs_updated",
  // Venda registrada à mão num negócio (Vendas registradas): conta no painel de
  // vendas pela DATA dela, em qualquer etapa. Metadata com lead, valor e data —
  // nunca a observação, que é texto livre.
  "venda.registrada",
  "venda.apagada",
  // #5128 — a escolha de tipos de link do contato por organização.
  "settings.links_de_contato_updated",
  // Chat no site (Spec 36, F1): a conexão de chat criada, editada e com a chave pública
  // girada. Metadata leva só o canal e, na edição, os NOMES dos campos alterados.
  "channel.webchat_created",
  "channel.webchat_updated",
  "channel.webchat_key_rotated",
  // Pausa do chat: emitida só quando o valor MUDA. Metadata leva o canal e o novo valor.
  "channel.webchat_paused",
  // Destino da venda Google por conta: cadastro/pausa, sem tokens nem dados do contato.
  "google_ads_purchase_destinations.updated",
  // O convite em aberto mandado pelo WhatsApp de um número conectado (#5714).
  // Metadata com o convite, o canal, o destino MASCARADO e o desfecho — nunca o
  // telefone do convidado, pela mesma razão do aviso de caso.
  "member.invite_whatsapp_sent",
  /**
   * #5315 — a Loja Integrada entra no molde da Nuvemshop. O recebedor do
   * webhook autentica pelo segredo combinado no header e registra na trilha
   * cada desfecho que NÃO é sucesso (sem segredo, segredo ilegível, assinatura
   * errada) mais o aviso aceito. Ações próprias, e não `channel.updated`, para
   * que quem audita filtre pela plataforma sem ler metadata.
   */
  "loja_integrada.webhook_sem_segredo",
  "loja_integrada.webhook_segredo_ilegivel",
  "loja_integrada.webhook_invalid_signature",
  "loja_integrada.webhook_received",
  // #5315: a conexão salva pela tela (chave da loja + segredo cifrado). Metadata:
  // a chave da loja e se o segredo foi trocado; nunca o segredo.
  "loja_integrada.connected",
  // #4916 F3: o "Testar proxy" que PASSOU — grava a medição no canal e usou a
  // credencial guardada. Metadata: servidor, esquema e IP medido; nunca a senha.
  "channel.proxy_tested",
  // Módulo Hotelaria (migration 9636). Metadata leva ids e NOMES de campos —
  // nunca segredo, credencial, amostra do webhook nem dado do hóspede.
  "hotelaria.settings_updated",
  "hotelaria.property_created",
  "hotelaria.property_updated",
  "hotelaria.secret_rotated",
  "hotelaria.mapping_saved",
  "hotelaria.sample_capture_changed",
  "hotelaria.funnel_created",
  "hotelaria.journey_created",
  "hotelaria.reservation_received",
  // Rodadas dos robôs da hotelaria: só auditam quando houve efeito.
  "cron.hotelaria_sync",
  "cron.hotelaria_stay_date",
  // Trabalhadores de IA: pedidos, equipe, rotinas, contas e o interruptor da empresa.
  "trabalhadores.settings_updated",
  "trabalhadores.task_created",
  "trabalhadores.task_changed",
  "trabalhadores.task_commented",
  "trabalhadores.worker_created",
  "trabalhadores.worker_updated",
  "trabalhadores.worker_exported",
  "trabalhadores.routine_created",
  "trabalhadores.routine_updated",
  "trabalhadores.routine_deleted",
  "trabalhadores.account_connected",
  "trabalhadores.account_disconnected",
  "trabalhadores.finding_changed",
  "trabalhadores.proposal_decided",
  "trabalhadores.proposal_applied",
  "trabalhadores.proposal_reverted",
  "trabalhadores.trial_created",
  "trabalhadores.trial_case_released",
  "trabalhadores.contribution_registered",
  "trabalhadores.run_started",
  "trabalhadores.run_finished",
  "cron.trabalhadores_clock",
  "assistant.enabled_changed",
  "assistant.history_saved",
  "studio.space_created",
  "studio.space_updated",
  "studio.space_deleted",
  // #5894 — outro celular foi pareado na MESMA conexão e o aquecimento do número
  // anterior deixou de valer. Metadata leva os QUATRO últimos dígitos do número
  // que saiu e do que entrou (o suficiente para reconhecer a linha) e se a idade
  // do número novo chegou a voltar a zero: é a pergunta "por que este número
  // começou a prospectar no primeiro dia?" respondida sem abrir o histórico.
  "channel.numero_trocado",
  // #6286 — a pessoa leu e aceitou o aviso de risco antes de mostrar o QR ou o
  // código de pareamento. Topo: ator, organização e a sessão de canal em
  // `resource_id`; metadata: o texto aceito e a versão (SHA-256) dele.
  "channel.qr_risk_accepted",
  // #6346 — controle de entrada em grupo: aprovar/recusar pedido pendente,
  // remover participante e alterar a exigência de aprovação. Topo: sessão de
  // canal em `resource_id`; metadata: grupo, identidade (`lid`/JID) e o como.
  "channel.group_join_request_approved",
  "channel.group_join_request_rejected",
  "channel.group_participant_removed",
  "channel.group_membership_approval_changed",
  // #6346 (decisão B) — um Gerente ligou/desligou o interruptor por NÚMERO
  // "Permitir controle de entrada por API"; metadata: a sessão e o valor.
  "channel.group_api_control_changed",
  // #1941 — o passo OPCIONAL de configuração pronta aplicou o blueprint que a
  // pessoa aprovou na tela: ator, organização, id do blueprint, quantidade e
  // títulos aplicados. Quem aplicou o quê fica respondível sem abrir a tabela.
  "onboarding.blueprint_aplicado",
  // Pular o passo opcional também é decisão (mesma razão de
  // `onboarding.quadro_pulado`: sem rastro ninguém explica por que uma
  // configuração pronta não foi aplicada).
  "onboarding.blueprint_pulado",
  // A mesma loja da Nuvemshop está conectada em duas organizações, e um webhook
  // dela foi recusado com 409 em vez de ir para uma das duas. Sem organização no
  // topo; metadata: `store_id` e o evento. Ver `lib/nuvemshop/loja-em-varias-empresas.ts`.
  "nuvemshop.webhook_store_in_multiple_orgs",
  // A loja foi conectada em OUTRA organização e esta linha a perdeu: número
  // retirado, credenciais apagadas, status `disconnected`. Registrado na
  // organização que perdeu a loja, só com ids (`resource_id` é a integração;
  // metadata `store_id`). A trava do `store/redact` lê esta linha.
  "nuvemshop.store_released_to_other_org",
  // #6464, saída 2 — o revendedor marcou a comissão de uma indicadora num mês
  // e moeda como paga. Metadata: indicadora, competência (AAAA-MM), valor em
  // centavos, moeda e dia do pagamento; o `resource_id` é o id da linha em
  // `indicacao_repasses`. Só o caminho que CRIA a linha audita — repetir o
  // mesmo mês devolve a existente sem duplicar.
  "cobranca.indicacao_paga",
  // #6464, saída 2 — o revendedor estornou um repasse lançado errado. A linha
  // original NÃO é apagada: ganha `estornado_em`/`estornado_por`. Metadata: a
  // indicadora, competência, valor, moeda e dia do pagamento originais; o
  // `resource_id` é o id da linha estornada. Repetir o estorno não audita de
  // novo.
  "cobranca.indicacao_estornada",
  // Uma pessoa (admin) recusou um pedido LGPD que nada tinha executado (#6680).
  // `resource_id` é o pedido; metadata `refused_reason` (texto de quem recusou),
  // `request_type` e `status_anterior`.
  "lgpd.request_refused",
  // O pedido LGPD derivado para a organização que já teve a loja da Nuvemshop
  // não nasceu (#6680). Registrado na organização de DESTINO, só com ids:
  // `resource_id` é o ponteiro derivado em `webhook_events_log`; metadata
  // `store_id`, `external_customer_id`, `event_type` e `motivo`.
  "lgpd.derived_request_failed",
  // No nível da plataforma (sem `organization_id`): os ids dos pedidos
  // derivados criados a partir do pedido em `resource_id` (#6680). Nem o
  // destino recebe o id do pedido de origem, nem a origem vê os ids dos
  // derivados.
  "lgpd.derived_requests_created",
  // O admin da plataforma reenviou o convite do dono pela página da empresa em
  // `/admin` (#7208). `metadata`: `invite_id`, `email`, `email_dispatched`,
  // `email_changed` e `revoked_invites`. A emissão segue em `member.invited`.
  "tenant.owner_invite_resent",
  // Um sistema de voz de fora do CRM avisou que a ligação que ele FEZ para um
  // contato não foi atendida, e o CRM publicou `voice_call.outbound_unanswered`.
  // Topo: o token que avisou e o contato em `resource_id`; metadata: o `call_id`
  // do sistema de voz. O aviso repetido do mesmo `call_id` não grava de novo.
  "voice.outbound_unanswered_reported",
] as const;

/** Um código de auditoria. Derivado de `AUDIT_ACTIONS` — não redigite a lista. */
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

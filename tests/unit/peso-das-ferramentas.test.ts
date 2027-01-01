import type { FlexibleSchema } from "ai";
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import type { z } from "zod";
import { describe, expect, it } from "vitest";

import {
  AGENT_TOOL_DEFS,
  SCHEDULE_FOLLOWUP_COM_NEGOCIO,
} from "@/lib/agent-engine/agent/inbound-turn";
import {
  ESQUEMA_SEM_PADRAO_PADRAO,
  esquemaParaOProvedor,
} from "@/lib/agent-engine/edge/llm/stable-prefix";
import { shapeToZodObject } from "@/lib/ai/runtime/tools";
import { allTools } from "@/lib/mcp/tools";

/**
 * CERCA DE PESO POR FERRAMENTA.
 *
 * Toda ferramenta do agente vai INTEIRA em todo passo do turno (nome, descrição e
 * esquema), e o peso cresce calado: uma frase a mais numa descrição, um `.uuid()`
 * que traz 100 tokens de regex. Medido em 2026-10-31: o catálogo pesava 30.518
 * tokens, e um terço era `pattern` e `$schema` gerados pelo zod.
 *
 * A régua é o que vai no fio: o esquema passa por `esquemaParaOProvedor` com o
 * default ÚNICO do knob (`ESQUEMA_SEM_PADRAO_PADRAO`, importado, nunca literal),
 * e conta com o tokenizer o200k_base (gpt-tokenizer, já dependência). Não é o
 * tokenizer de todo provedor — é uma régua estável para comparar consigo mesma.
 *
 * Reprova quando:
 *  - uma ferramenta não tem teto, ou um teto não tem ferramenta;
 *  - uma ferramenta passa do teto — suba o teto E reescreva o motivo;
 *  - uma ferramenta fica abaixo de 90% do teto — CATRACA: desça o teto no mesmo PR
 *    (é o que obriga a baixar os tetos no PR que virar o default do knob);
 *  - a soma passa de TETO_TOTAL.
 */

const BASE = "linha de base, medida quando a cerca nasceu (2026-10-31)";
/** Módulo opcional `amigo` (#4227): só entram no catálogo com o módulo instalado. */
const AMIGO = "módulo amigo, fora do catálogo de quem não instalou";
const FEEGOW = "módulo opcional Feegow (#4783), medido no catálogo com o módulo instalado";
/** Módulo opcional `hotelaria` (T8 do plano da hotelaria): só entram com o módulo instalado E a empresa tendo ligado. */
const HOTELARIA = "módulo hotelaria, fora do catálogo de quem não instalou ou não ligou (medida na criação, 2026-12-11)";
/** Editar os assistentes de IA pelo ChatGPT: só admin, nunca montadas no turno do agente. */
const EDITAR_ASSISTENTES = "editar assistentes (só admin, por aplicativo conectado); nunca montada no turno do agente";

const TETO: Readonly<Record<string, { tokens: number; motivo: string }>> = {
  "crm_list_event_types": { tokens: 204, motivo: BASE },
  "crm_find_free_slots": { tokens: 941, motivo: "#2889: a descrição passou a dizer que cada horário traz `dia` (data civil completa, AAAA-MM-DD) e que `dia` deve ser OMITIDO em pedido aberto; o esquema aceita null no `dia` e no `dias_a_frente` (anyOf), que é o que o GPT manda no opcional que não usa" },
  "crm_list_appointments": { tokens: 1478, motivo: BASE },
  "crm_search_contacts": { tokens: 135, motivo: BASE },
  "crm_get_contact": { tokens: 188, motivo: BASE },
  "crm_create_contact": { tokens: 311, motivo: "#5900: ferramenta nova de cadastro sem mensagem, card ou conversa; medida na criação (2026-12-12)" },
  "crm_propose_contact_field": { tokens: 438, motivo: BASE },
  // #4517 — a ficha editável e os quatro comandos de conversa, medidos na
  // criação (2026-11-12) e remedidos neste head em 2026-11-18. Os quatro comandos
  // são pequenos de propósito: um input só (o id da conversa, mais a revisão
  // opcional) e uma descrição que ensina o EFEITO, não a rota.
  "crm_update_contact": {
    tokens: 627,
    motivo: "ferramenta nova de edição de ficha (#4517), medida na criação (2026-11-12)",
  },
  "crm_pause_ai": {
    tokens: 243,
    motivo: "ferramenta nova de pausa da IA (#4517), medida na criação (2026-11-12)",
  },
  "crm_resume_ai": {
    tokens: 244,
    motivo: "ferramenta nova de retomada da IA (#4517), medida na criação (2026-11-12)",
  },
  "crm_close_conversation": {
    tokens: 715,
    motivo: "PR 01: ganhou pré-condições de encerramento seguro condicional (safe_close, expected_status, expected_last_inbound_message_id, expected_assigned_to_user_id, expected_sector_id, idempotency_key), medido após merge com origin/main",
  },
  "crm_reopen_conversation": {
    tokens: 242,
    motivo: "ferramenta nova de reabertura por token (#4517), medida na criação (2026-11-12)",
  },
  "crm_list_conversations": { tokens: 283, motivo: BASE },
  "crm_get_conversation": { tokens: 228, motivo: BASE },
  "crm_get_conversation_history": {
    tokens: 240,
    motivo:
      "#4077: a descrição passou a dizer que cada mensagem traz o AUTOR (sent_by_user_id e sent_by_user_name) — sem isso a integração não sabia que o campo existia e atribuía a fala ao 'sistema'",
  },
  "crm_get_queue_status": { tokens: 83, motivo: BASE },
  "crm_count_conversations": { tokens: 117, motivo: "#4996 (item 2): ferramenta nova, só leitura, 1 filtro (status). Conta conversas por status sem paginar crm_list_conversations (que traz prévia de mensagem). Medido, não somado à mão" },
  "crm_list_leads": { tokens: 500, motivo: BASE },
  "crm_get_lead": { tokens: 202, motivo: BASE },
  "crm_count_leads": { tokens: 378, motivo: "#7567/#7388: a descrição avisa que by_status.lost exclui a troca de funil e que total, por_etapa e status=lost a incluem (+22). Antes, #4996: ganhou por_etapa (+31 tokens) e a descrição passou a dizer que por_etapa traz só o stage_id, em vez de 'nunca ids' (+8, pedido do mantenedor no #5192): com ele o agente conta todas as etapas de um funil numa chamada, em vez de uma chamada por etapa (ou de paginar crm_list_leads). Base: 317 da ferramenta nova (3 filtros — funil, etapa, status —, sem responsável, de propósito, para pesar menos)" },
  "crm_list_lead_attachments": {
    tokens: 265,
    motivo:
      "#4544: a descrição diz que o id vem daqui e vai para a leitura do documento (#4544, +6 com contrato e foto de documento na lista do QUANDO usar)",
  },
  "crm_get_lead_attachment": {
    tokens: 518,
    motivo:
      "#4544: a leitura devolve url_assinada de vida curta (+105) — a descrição precisa dizer QUANDO entregar o arquivo (voucher, contrato, foto de documento) e que o link EXPIRA, senão o agente promete um endereço que morre; e continua dizendo que imagem/binário NÃO é transcrito e que o teto é por chamada",
  },
  "crm_list_pipelines": { tokens: 143, motivo: "+25 de `motivos_de_perda`: a escrita de perda recusa motivo fora do funil, e nenhuma leitura dizia quais ele aceita. #4667: a descrição passou a dizer que a lista traz os CAMPOS do funil (key/label/type/escopo/options[].value) e que em `custom_fields` se usa a key daí; sem isso o agente inventava a chave" },
  "crm_get_pipeline_forecast": { tokens: 299, motivo: "#4322: a descrição passou a dizer que `truncado: true` marca valores parciais quando o funil passa do teto de leitura; sem isso o agente apresenta um recorte como o total. +18 de `vencidos`, que já está somado em meses e totais; sem isso o agente soma de novo" },
  "crm_search_knowledge": { tokens: 250, motivo: BASE },
  "crm_list_knowledge_sources": { tokens: 86, motivo: BASE },
  "crm_list_improvement_proposals": { tokens: 85, motivo: BASE },
  "crm_get_org_memory": { tokens: 114, motivo: BASE },
  "crm_save_org_memory": { tokens: 296, motivo: "a descrição diz que `pendente_de_aprovacao` decide se a anotação já vale ou espera uma pessoa aprovar; medida em 2026-12-23" },
  // Editar os assistentes de IA (só admin, por um aplicativo conectado como o
  // ChatGPT). Pesam aqui porque a cerca mede `allTools` inteira; no turno do
  // agente nenhuma é montada (`apenasHumano`, `lib/ai/runtime/tools.ts`).
  "crm_list_ai_agents": { tokens: 115, motivo: EDITAR_ASSISTENTES },
  "crm_get_ai_agent_version": { tokens: 294, motivo: EDITAR_ASSISTENTES },
  "crm_get_ai_agent_turn": { tokens: 265, motivo: EDITAR_ASSISTENTES },
  "crm_save_ai_agent_draft": { tokens: 1042, motivo: "editar assistentes: +478 com `configuracoes` (modelo, voz, ferramentas, passar para pessoa, dividir, imagens), +4 com o provedor aimlapi no enum, +23 com `agente_decide` no enum de `voz_quando` e a frase que diz ao modelo o que ele faz (#4228); nunca montada no turno do agente" },
  "crm_test_ai_agent_version": { tokens: 406, motivo: EDITAR_ASSISTENTES },
  "crm_publish_ai_agent_version": { tokens: 264, motivo: EDITAR_ASSISTENTES },
  "crm_rollback_ai_agent": { tokens: 235, motivo: EDITAR_ASSISTENTES },
  "crm_list_contact_orders": { tokens: 234, motivo: BASE },
  "crm_search_products": { tokens: 362, motivo: BASE },
  "crm_get_honorarios_contrato": { tokens: 253, motivo: BASE },
  "crm_list_honorarios_parcelas": { tokens: 222, motivo: BASE },
  "crm_preparar_proposta": { tokens: 132, motivo: BASE },
  "crm_describe_external_data": { tokens: 300, motivo: BASE },
  "crm_query_external_data": { tokens: 641, motivo: BASE },
  "crm_consultar_receita": { tokens: 403, motivo: BASE },
  "crm_list_privacy_requests": { tokens: 248, motivo: BASE },
  "crm_get_prospecting_site_audit": { tokens: 220, motivo: BASE },
  "crm_list_stages": { tokens: 330, motivo: "+57 de description e agent_stage_hint no retorno (#4319, recorte do #3915): o Operador precisa do CRITÉRIO da etapa para decidir para onde mover o card; +18 do parâmetro opcional incluir_fluxos e do campo fluxos na descrição (#6436, #6528): os fluxos de follow-up da etapa só vêm para quem pede" },
  "crm_list_tags": { tokens: 111, motivo: BASE },
  "crm_list_message_templates": { tokens: 146, motivo: BASE },
  "crm_render_message_template": { tokens: 597, motivo: BASE },
  "crm_list_webhook_sources": { tokens: 82, motivo: BASE },
  "crm_list_webhook_source_events": { tokens: 229, motivo: BASE },
  "crm_get_channel_status": { tokens: 94, motivo: "#5427, @diogoamorim2: estado da conexão de cada número, sem entrada; só leitura" },
  "crm_get_funnel_report": { tokens: 650, motivo: "ferramenta nova: o relatório do funil num período, para quem gerencia (`apenasHumano`, papel manager, fora do turno do agente). A descrição carrega a régua: o que mede, o que NÃO mede, o formato das datas e que a origem é dado de terceiro. +94 da revisão a frio, MEDIDO pelo próprio teste: a descrição passou a dizer que período já encerrado sai APROXIMADO (e onde a resposta diz o que distorce), os dois motivos de `taxa null`, e que a origem pode conter o que alguém digitou ali (2026-12-22). +15 da prova por chamada real, MEDIDO pelo próprio teste: um cliente de verdade apresentou a taxa de uma passagem como a conversão do funil, e a lista do que NÃO mede passou a abrir com a taxa do funil inteiro (2026-12-22). +0 da taxa do funil inteiro, MEDIDO pelo próprio teste: o relatório passou a dar essa taxa (`taxa_do_funil`), e a descrição foi reescrita no mesmo peso, com a definição no lugar do item que dizia não medi-la (2026-12-23)" },
  "crm_get_ignored_device_messages": { tokens: 228, motivo: "mensagens do aparelho a ignorar, por canal: leitura da lista; só administrador, fora do turno do agente (`apenasHumano`)" },
  "crm_set_ignored_device_messages": { tokens: 362, motivo: "mensagens do aparelho a ignorar, por canal: grava a lista (texto que a mensagem contém); só administrador, fora do turno do agente (`apenasHumano`)" },
  "crm_list_automation_rules": { tokens: 99, motivo: BASE },
  "crm_list_automation_runs": { tokens: 229, motivo: BASE },
  "crm_list_team_members": { tokens: 154, motivo: BASE },
  "crm_list_followups": { tokens: 472, motivo: BASE },
  "crm_list_at_risk_leads": {
    tokens: 255,
    motivo:
      "+6 da dica do argumento (o contact_id do item), devolvida quando o nome da ferramenta de retorno saiu da descrição: o Operador e o MCP externo dependem dela",
  },
  "crm_list_available_attendants": {
    tokens: 187,
    motivo:
      "+4 do campo capacity_unlimited (#5601) e +4 do campo online_any_time (A29 parte 2): o agente e o MCP externo precisam saber que capacity não vale para quem está sem limite e que a jornada não vale para quem recebe a qualquer hora",
  },
  "crm_list_human_cases": { tokens: 149, motivo: BASE },
  "crm_get_human_case": { tokens: 208, motivo: BASE },
  "crm_find_and_book_appointment": { tokens: 1155, motivo: BASE },
  "crm_book_appointment": { tokens: 1330, motivo: BASE },
  "crm_reschedule_appointment": { tokens: 610, motivo: "DES-1952: ganhou `idempotency_key` opcional (+38) — repetir a remarcação com a mesma chave não remarca de novo, no local e no Amigo (pedido do DeskVoice, R7). Base: 572" },
  "crm_cancel_appointment": { tokens: 275, motivo: BASE },
  "crm_confirm_appointment": { tokens: 318, motivo: BASE },
  "crm_set_appointment_outcome": { tokens: 263, motivo: BASE },
  "crm_delete_task": {
    tokens: 194,
    motivo:
      "ferramenta exclusiva do #4516 (a main nao tem esta): exclusao pelo MCP, medida na criacao (2026-11-12); +8 quando a descricao passou a apontar para `crm_update_task` com status done, e nao para a `crm_complete_task` que saiu (2026-11-30)",
  },
  "crm_create_lead": { tokens: 1003, motivo: "referencia_externa (Spec 25 R5): +70 do item escolhido e do funil opcional; a forma é conferida por refine, sem padrão no esquema" },
  "crm_update_lead": {
    tokens: 966,
    motivo:
      "#4666: a descrição diz que `tags` SUBSTITUI a lista inteira, e entram `tags_adicionar`/`tags_remover` — sem essas palavras o agente apagava etiqueta acreditando acrescentar",
  },
  "crm_move_lead_stage": { tokens: 380, motivo: BASE },
  "crm_link_contact_to_lead": { tokens: 508, motivo: "ferramenta nova (#1506 F3): vincula/desvincula pessoa ao negócio com papel; a descrição diz que o contato principal é recusado, que repetir atualiza o papel em vez de duplicar e que o agente nunca inventa o contact_id — medido na criação (2026-12-12)" },
  "crm_add_lead_note": { tokens: 221, motivo: "ferramenta nova: anotação de texto livre na linha do tempo do negócio; medida na criação (2026-12-29)" },
  "crm_retomar_lead": { tokens: 394, motivo: BASE },
  "crm_propose_lead_fields_from_document": { tokens: 583, motivo: BASE },
  "crm_save_lead_diagnosis": { tokens: 353, motivo: "capacidade nova (#4632, decisão D7): o agente qualificador grava o diagnóstico da empresa na ficha; a descrição diz QUANDO usar (o que ele concluiu da empresa, só do contato da conversa), que grava DIRETO com o selo e que não serve para dado pessoal nem para copiar a fala do cliente" },
  "crm_send_whatsapp_message": {
    tokens: 367,
    motivo:
      "#5034 + #5284 mensagens institucionais: +47 tokens do campo opcional `dispatch_mode` (operational|institutional) para aviso sem efeitos colaterais no atendimento (medido em 367 vs 320)",
  },
  // #4129 — capacidade de WIRE que envia o material da empresa como documento.
  // O peso é quase todo a descrição: é ela que ensina o integrador que o
  // arquivo NÃO é lido nem resumido. Medido na criação (2026-11-06), sem gordura.
  "crm_solicitar_pagamento": { tokens: 379, motivo: "cobrar na conversa (ADR-0009): +15 da frase de não confirmar nem cobrar de novo quem diz que pagou (Pix da empresa não avisa). Base: 364" },
  "crm_send_material": { tokens: 407, motivo: "material da empresa no caminho de mídia (#4129), medida na criação (2026-11-06)" },
  // #5836 — a capacidade de WIRE que faltava: sobe o arquivo que o próprio
  // integrador gerou e devolve o `storage_path` do envio. O peso é a descrição
  // (a que ensina o par upload → envio) e os quatro campos; medido na criação
  // em 304, sem gordura.
  "crm_upload_conversation_media": {
    tokens: 304,
    motivo: "ferramenta nova (#5836): upload de mídia por base64 na conversa, a primeira metade do envio sem link público; medida na criação (2026-12-07)",
  },
  "crm_publish_whatsapp_status": { tokens: 464, motivo: "ferramenta nova do módulo opcional status_whatsapp (#3463), medida na criação (2026-11-10); só é oferecida com o módulo ligado" },
  "crm_start_conversation_and_send": {
    tokens: 634,
    motivo: "phone_whatsapp opcional para o cadastro novo (DES-1950), medido em 2026-11-26",
  },
  "crm_create_conversation_draft": { tokens: 411, motivo: BASE },
  "crm_set_conversation_sector": { tokens: 383, motivo: "capacidade nova (#3881): a triagem da IA escolhe a FILA da conversa; a descrição precisa nomear os setores de exemplo e as recusas, senão o modelo tenta resolver fila com crm_assign_conversation (que é dono, não setor)" },
  "crm_assign_conversation": { tokens: 380, motivo: "+26 da frase que diz ao modelo que atribuir não interrompe o próprio turno e pode ir junto com a passagem (#3926, veio da main)" },
  "crm_manage_tags": { tokens: 229, motivo: BASE },
  "crm_create_stage": { tokens: 212, motivo: BASE },
  "crm_update_stage": { tokens: 611, motivo: BASE },
  "crm_archive_stage": { tokens: 454, motivo: BASE },
  "crm_update_pipeline_lost_reasons": { tokens: 316, motivo: "ferramenta nova: motivos de perda de um funil; só administrador, fora do turno do agente (`apenasHumano`); medida na criação (2026-12-30)" },
  "crm_create_webhook_source": { tokens: 363, motivo: BASE },
  "crm_set_webhook_source_active": { tokens: 199, motivo: BASE },
  "crm_set_automation_rule_active": { tokens: 232, motivo: BASE },
  "crm_schedule_followup": { tokens: 539, motivo: BASE },
  "crm_create_task": { tokens: 761, motivo: "`task_type` (tipo da tarefa) entrou no esquema em 2026-12-27; capacidade nova (#4838): tarefa da equipe pelo MCP, no pacote escalar; o peso é quase todo o regex que o zod gera para cada uuid e data — o mesmo das irmãs" },
  "crm_list_tasks": { tokens: 926, motivo: "`task_type` (tipo da tarefa) entrou no esquema em 2026-12-27; capacidade nova (#4838): tarefa da equipe pelo MCP, no pacote escalar; o peso é quase todo o regex que o zod gera para cada uuid e data — o mesmo das irmãs" },
  "crm_update_task": { tokens: 954, motivo: "`task_type` (tipo da tarefa) entrou no esquema em 2026-12-27; capacidade nova (#4838): tarefa da equipe pelo MCP, no pacote escalar; o peso é quase todo o regex que o zod gera para cada uuid e data — o mesmo das irmãs" },
  "crm_enroll_followup_flow": { tokens: 365, motivo: BASE },
  "crm_cancel_followup": { tokens: 254, motivo: BASE },
  "crm_close_demand": { tokens: 244, motivo: BASE },
  "crm_propose_reactivation": { tokens: 204, motivo: BASE },
  "crm_add_case_note": { tokens: 216, motivo: BASE },
  "crm_close_human_case": { tokens: 246, motivo: BASE },
  "crm_resume_ai_attendance": { tokens: 228, motivo: BASE },
  "crm_draft_proposal": { tokens: 1059, motivo: BASE },
  "crm_request_human_handoff": { tokens: 583, motivo: BASE },
  "get_lead_context": { tokens: 46, motivo: BASE },
  "send_message": { tokens: 454, motivo: "Medição do merge (#4129 + Spec 25 R4): `material_id` e a descrição do anexo da empresa entram no envio nativo ANTES da `imagem_url`, cujo bloco já estava na main — 422 é o peso real dos dois, não a soma dos dois tetos; +32 do campo `citando` (#4880, ponto 2), MEDIDO pelo próprio teste: o modelo precisa do rótulo no esquema, e a descrição foi encurtada ao mínimo que ainda diz de onde ele vem e o que acontece sem ele" },
  "update_lead_state": { tokens: 240, motivo: BASE },
  "schedule_followup": { tokens: 200, motivo: BASE },
  "save_lead_note": { tokens: 229, motivo: BASE },
  "get_lead_note": { tokens: 99, motivo: BASE },
  "search_knowledge": { tokens: 131, motivo: BASE },
  // #4133: nasceu com o modo `leitura_direta` (índice no contexto + leitura do
  // documento pelo id). Entra no lugar da busca quando o agente escolhe o modo;
  // o teto é o da primeira medição, sem gordura.
  "ler_documento": { tokens: 142, motivo: "ferramenta nova do modo leitura_direta (#4133), medida na criação (2026-11-06)" },
  "request_human_handoff": { tokens: 510, motivo: BASE },
  "read_skill_reference": { tokens: 154, motivo: BASE },
  "open_human_case": { tokens: 384, motivo: BASE },
  "provide_case_update": { tokens: 102, motivo: BASE },
  "send_template": { tokens: 227, motivo: BASE },
  "schedule_followup (com negócio)": { tokens: 314, motivo: BASE },
  "crm_hotelaria_reservas_do_hospede": { tokens: 272, motivo: HOTELARIA },
  "crm_hotelaria_disponibilidade": { tokens: 357, motivo: HOTELARIA },
  "crm_amigo_attendance_cancel": { tokens: 312, motivo: AMIGO },
  "crm_amigo_attendance_create": { tokens: 460, motivo: AMIGO },
  "crm_amigo_attendance_reschedule": { tokens: 595, motivo: AMIGO },
  "crm_amigo_attendance_status": { tokens: 315, motivo: AMIGO },
  "crm_amigo_attendances": { tokens: 465, motivo: AMIGO },
  "crm_amigo_calendar": { tokens: 379, motivo: AMIGO },
  "crm_amigo_doctor_dates": { tokens: 738, motivo: AMIGO },
  "crm_amigo_doctors_available": { tokens: 238, motivo: AMIGO },
  "crm_amigo_doctors": { tokens: 115, motivo: AMIGO },
  "crm_amigo_events": { tokens: 185, motivo: AMIGO },
  "crm_amigo_insurance_plans": { tokens: 210, motivo: AMIGO },
  "crm_amigo_insurance_products": { tokens: 134, motivo: AMIGO },
  "crm_amigo_insurances": { tokens: 149, motivo: AMIGO },
  "crm_amigo_link_patient": { tokens: 366, motivo: AMIGO },
  "crm_amigo_patient_attendances": { tokens: 573, motivo: AMIGO },
  "crm_amigo_patient_birthdays": { tokens: 140, motivo: AMIGO },
  "crm_amigo_patient_create": { tokens: 634, motivo: AMIGO },
  "crm_amigo_patient_doctors": { tokens: 260, motivo: AMIGO },
  "crm_amigo_patient_get": { tokens: 258, motivo: AMIGO },
  "crm_amigo_patient_search": { tokens: 284, motivo: AMIGO },
  "crm_amigo_patient_update": { tokens: 648, motivo: AMIGO },
  "crm_amigo_places": { tokens: 158, motivo: AMIGO },
  "crm_amigo_specialties": { tokens: 144, motivo: AMIGO },
  "crm_feegow_consultar_unidades": { tokens: 96, motivo: FEEGOW },
  "crm_feegow_consultar_locais": { tokens: 98, motivo: FEEGOW },
  "crm_feegow_consultar_profissionais": { tokens: 96, motivo: FEEGOW },
  "crm_feegow_consultar_especialidades": { tokens: 98, motivo: FEEGOW },
  "crm_feegow_consultar_procedimentos": { tokens: 99, motivo: FEEGOW },
  "crm_feegow_consultar_convenios": { tokens: 101, motivo: FEEGOW },
  "crm_feegow_consultar_planos": { tokens: 99, motivo: FEEGOW },
  "crm_feegow_consultar_buscar_paciente": { tokens: 237, motivo: FEEGOW },
  "crm_feegow_consultar_cadastro_paciente": { tokens: 232, motivo: FEEGOW },
  "crm_feegow_consultar_medicos_paciente": { tokens: 532, motivo: FEEGOW },
  "crm_feegow_consultar_consultas_paciente": { tokens: 531, motivo: FEEGOW },
  "crm_feegow_consultar_profissionais_disponiveis": { tokens: 374, motivo: FEEGOW },
  "crm_feegow_consultar_calendario": { tokens: 467, motivo: FEEGOW },
  "crm_feegow_consultar_vagas": { tokens: 479, motivo: FEEGOW },
  "crm_feegow_marcar_consulta": { tokens: 829, motivo: FEEGOW },
};

// 29952 até 2026-11-05; +142 com `ler_documento` (#4133), que só é montada no
// modo `leitura_direta` — nunca junto de `search_knowledge`; +54 com `imagem_url`
// no `send_message` (Spec 25 R4, #3276); +464 com `crm_publish_whatsapp_status`
// (#3463), que só entra no catálogo com o módulo `status_whatsapp` ligado; +37 na
// descrição de `crm_get_conversation_history`, que passou a dizer o AUTOR da
// mensagem (#4077).
// +638 com o material da empresa (#4129): 231 do `send_message` (o `material_id`
// e a sua descrição) e 407 da capacidade de wire `crm_send_material`, que entra
// no catálogo lido pelo integrador.
// O total é MEDIDO no merge com a main (31362 = 30724 medidos nela + 638 deste
// PR, remedido em 2026-11-14), não somado à mão.
// +7760 com as 23 ferramentas `crm_amigo_*` (#4227), que só entram no catálogo com
// o módulo `amigo` instalado. MEDIDO no merge com a main: 39122 = 31362 + 7760
// (2026-11-16).
// +65 com `referencia_externa` no `crm_create_lead` (#3328). MEDIDO no merge com a
// main: 39187 = 39122 + 65 (2026-11-16).
// +353 com `crm_save_lead_diagnosis` (#4632), o diagnóstico da empresa gravado
// na ficha pelo agente da prospecção. MEDIDO no merge com a main: 39537 = 39187 + 350
// (2026-11-16; o PR media +353 contra uma main mais velha).
// +672 com os documentos do negócio (#4544): 259 de `crm_list_lead_attachments`
// e 413 de `crm_get_lead_attachment`. MEDIDO no merge com a main: 40209 = 39537 + 672
// (2026-11-17, main de `0652fa6866`).
// +55 na descrição de `crm_list_pipelines`, que passou a dizer que a lista traz
// os CAMPOS do funil (#4667) — é o delta medido naquela entrada (63 → 118).
// +149 no `crm_update_lead` (#4666), que passou a dizer que `tags` substitui a
// lista inteira e ganhou `tags_adicionar`/`tags_remover`. MEDIDO no merge com a
// main pós-#4886 e #4684: 40675 (2026-11-18).
// +2556 com as três ferramentas de tarefa (#4838): 736 de `crm_create_task`, 901 de
// `crm_list_tasks` e 919 de `crm_update_task`. MEDIDO no merge com a main de 19/11
// (que já tinha 40730): 43286 (2026-11-19), não somado à mão.
// +2594 com as 7 ferramentas de editar os assistentes de IA (#4805; só admin, pelo
// ChatGPT; nenhuma vai para o turno do agente): 2116 das ferramentas e 478 de
// `configuracoes` no rascunho. MEDIDO no merge com a main de 20/11 (`4c7f1f2fd9`):
// 45880 = 43286 + 2594 (2026-11-20), não somado à mão.
// +39 de `crm_send_whatsapp_message` com media_storage_path e media_filename (#5034).
// MEDIDO no merge com a main de 20/11: 45919 = 45880 + 39 (2026-11-20), não somado à mão.
// +1.612 com as cinco ferramentas de #4517 (627 + 243 + 244 + 256 + 242), MEDIDO
// neste head em 2026-11-18 contra a main de então. MEDIDO de novo no merge com a
// main de 2026-11-22 (`b6c92fba97`, que já tinha 45919): 47531 = 45919 + 1612.
// +31 do `por_etapa` em `crm_count_leads` (#4996). MEDIDO no rebase sobre a main de
// 2026-11-23 (`da918574d`, que tinha 47531): 47562 = 47531 + 31, não somado à mão.
// +117 de `crm_count_conversations` (#4996, item 2). MEDIDO neste head sobre a main de
// 2026-11-24 (`ceaa51d67`, que tinha 47562): 47679 = 47562 + 117, não somado à mão.
// +8 da descrição de `crm_count_leads` corrigida (por_etapa traz stage_id). MEDIDO: 47687 = 47679 + 8.
// +431 com as DUAS ferramentas de tarefa que a main ainda não tem (#4516): 245 de
// `crm_complete_task` e 186 de `crm_delete_task`. As outras três da família
// (`list/create/update`) são as da main (#4838) e já estão contadas acima — o
// `lib/mcp/tools/tarefas.ts` deste PR é byte a byte o da main. MEDIDO na árvore
// mesclada com a main de 2026-11-24 (`4375600d37`, que já tinha 47687), não somado
// à mão: 48118 = 47687 + 431 (o teste imprime a tabela com a soma medida).
// +254 da sala em `crm_book_appointment` e `crm_find_and_book_appointment` (#5225, @paulolimajr77).
// MEDIDO no merge com a main de 2026-11-24 (`a33492d523`, que tinha 47687): 47941 = 47687 + 254,
// não somado à mão.
// +41 do `phone_whatsapp` em `crm_start_conversation_and_send` (DES-1950). MEDIDO neste
// head sobre a main de 2026-11-26 (`b2b5d4c0d`, que tinha 47945): 47986 = 47945 + 41.
// +38 do `idempotency_key` em `crm_reschedule_appointment` (DES-1952, #5300). MEDIDO no merge
// com a main de 2026-11-27 (`f28f722ae5`, que tinha 47986): 48024 = 47986 + 38, não somado à mão.
// +47 do `dispatch_mode` opcional em `crm_send_whatsapp_message` (#5284, mensagens
// institucionais). MEDIDO no merge com a main de 2026-11-27 (`127390e21e`, que tinha 48024).
// +459 em `crm_close_conversation` com as pré-condições de encerramento seguro condicional
// (#5311, @fcostamil-hub). MEDIDO no merge com a main de 2026-11-27 (`795f5f2379`, que tinha
// 48071): 48530 = 48071 + 459, não somado à mão.
// +431 das DUAS ferramentas de tarefa do #4516 (`crm_complete_task`/`crm_delete_task`), que a
// main ainda não tem; e +94 da `crm_get_channel_status` nova (#5427, @diogoamorim2). MEDIDO na
// árvore mesclada com a main de 2026-11-29 (`57fcf8d0e`, que tinha 48530), não somado à mão
// (o teste imprime a tabela com a soma medida): 49055 = 48530 + 431 + 94.
// −245 de `crm_complete_task`, que saiu (uma família de ferramentas de tarefa só:
// concluir é `crm_update_task` com status), e +8 da descrição de `crm_delete_task`.
// MEDIDO pelo próprio teste no head `fb76893fb4` + o conserto (2026-11-30), não
// somado à mão: 48818.
// +228 e +362 das DUAS ferramentas de "mensagens do aparelho a ignorar" (`crm_get_`/`crm_set_ignored_device_messages`),
// só de administrador. MEDIDO pelo próprio teste sobre a main de 2026-12-02 (`9de46c2c91`, que tinha 48818),
// não somado à mão: 49408 = 48818 + 228 + 362.
// +53 de `crm_find_free_slots` (#2889: cada horário passa a trazer `dia` completo, e `dia`/
// `dias_a_frente` aceitam null do modelo). MEDIDO pelo próprio teste neste head: a soma sem
// esta mudança media 49433 (o teto anterior, 49437, já estava 4 acima da medida), e 49486.
// +23 de `agente_decide` no enum de `voz_quando` do rascunho (#4228). O campo `falar`
// do `send_message` NÃO conta aqui: ele só entra no turno do agente em modo
// `agente_decide` (`CAMPO_FALAR`, fora de `AGENT_TOOL_DEFS`). MEDIDO pelo próprio teste
// na árvore do PR, não somado à mão: 49456 = 49433 (medido na main) + 23.
// Os dois crescimentos convivem no merge da onda 3846: +53 do #2889 e +23 do #4228 sobre a
// MESMA base (49433). MEDIDO pelo próprio teste na árvore mesclada (o total impresso na
// falha do `TETO_TOTAL = 0` foi 49509), não somado à mão: 49509 = 49433 + 53 + 23.
// +32 do campo `citando` do `send_message` (#4880, ponto 2) — a citação é opcional e o
// esquema é o único jeito de o modelo saber que o campo existe. MEDIDO pelo próprio teste
// nesta árvore (o total impresso na falha foi 49541), não somado à mão: 49541 = 49509 + 32.
// +304 de `crm_upload_conversation_media` (#5836). MEDIDO pelo próprio teste
// nesta árvore, não somado à mão: 49845 = 49541 + 304.
// +272 e +357 das duas leituras da hotelaria (`crm_hotelaria_reservas_do_hospede` e
// `crm_hotelaria_disponibilidade`, T8), que só entram no catálogo com o módulo `hotelaria`
// instalado e a empresa tendo ligado. MEDIDO pelo próprio teste nesta árvore (o total
// impresso na falha foi 50474), não somado à mão: 50474 = 49845 + 272 + 357.
// +508 de `crm_link_contact_to_lead` (#1506 F3). MEDIDO pelo próprio teste nesta
// árvore, não somado à mão: 50982 = 50474 + 508.
// +311 de `crm_create_contact` (#5900). MEDIDO pelo próprio teste nesta
// árvore, não somado à mão: 51293.
// +111 com a URL assinada de vida curta do anexo (#4544): +6 em
// `crm_list_lead_attachments` (contrato e foto de documento no QUANDO usar) e
// +105 em `crm_get_lead_attachment` (o link curto, quando entregar o arquivo e
// o aviso de que ele expira). MEDIDO pelo próprio teste nesta árvore, não
// somado à mão: 51404.
// Feegow (#4783): 55772 no catálogo combinado, medidos pelo teste após o merge da main 322bdb10f2.
// +18 de `vencidos` em `crm_get_pipeline_forecast`. MEDIDO pelo próprio teste nesta árvore: 55790.
// +18 de `incluir_fluxos` em `crm_list_stages` (#6436). MEDIDO pelo próprio teste nesta árvore: 55808.
// +541 de `crm_get_funnel_report` (relatório do funil por período, só de gestão). MEDIDO pelo
// próprio teste nesta árvore (o total impresso na falha foi 56349), não somado à mão.
// +94 na mesma ferramenta (período encerrado, `taxa null`, origem). MEDIDO pelo próprio teste: 56443.
// +15 na mesma ferramenta (cada taxa é de UMA passagem; não há taxa do funil inteiro). MEDIDO pelo
// próprio teste: 56458.
// +0 na mesma ferramenta (a taxa do funil inteiro passou a existir; a descrição foi reescrita no
// mesmo peso). MEDIDO pelo próprio teste: 56458.
// +11 da descrição de `crm_save_org_memory` (a anotação nasce pendente). MEDIDO: 56469 (2026-12-23).
// `crm_add_lead_note` (221). MEDIDO pelo próprio teste nesta árvore: 56688.
// +364 de `crm_solicitar_pagamento` (ADR-0009): só entra no turno de empresa com o módulo
// ligado, conta conectada e o agente autorizado (2026-12-29).
// +316 de `crm_update_pipeline_lost_reasons` (só administrador) e +25 em `crm_list_pipelines`.
// MEDIDO pelo próprio teste nesta árvore: 57393.
// +15 em `crm_solicitar_pagamento` (quem diz que pagou não é confirmado nem cobrado de novo):
// 57393 + 15 = 57408.
// +22 da descrição de `crm_count_leads` (by_status.lost exclui a troca de funil, #7567/#7388).
// MEDIDO pelo próprio teste nesta árvore: 57430.
// +85 do `task_type` nas três ferramentas de tarefa (criar, listar, atualizar): 57430 + 85 = 57515.
const TETO_TOTAL = 57515;

const VARIANTE = "schedule_followup (com negócio)";

const FERRAMENTAS: ReadonlyArray<{
  chave: string;
  nome: string;
  description: string;
  schema: FlexibleSchema<unknown>;
}> = [
  ...allTools.map((t) => ({
    chave: t.name,
    nome: t.name,
    description: t.description,
    schema: shapeToZodObject(t.inputSchema as Record<string, z.ZodTypeAny>),
  })),
  ...Object.entries(AGENT_TOOL_DEFS).map(([nome, d]) => ({
    chave: nome,
    nome,
    description: d.description,
    schema: d.inputSchema,
  })),
  {
    chave: VARIANTE,
    nome: "schedule_followup",
    description: SCHEDULE_FOLLOWUP_COM_NEGOCIO.description,
    schema: SCHEDULE_FOLLOWUP_COM_NEGOCIO.inputSchema,
  },
];

async function medir(): Promise<Map<string, number>> {
  const medidas = new Map<string, number>();
  for (const f of FERRAMENTAS) {
    const parameters = await esquemaParaOProvedor(f.schema, { semPadrao: ESQUEMA_SEM_PADRAO_PADRAO });
    medidas.set(f.chave, countTokens(JSON.stringify({ name: f.nome, description: f.description, parameters })));
  }
  return medidas;
}

/** A tabela como ela deveria estar — vai na mensagem de erro, pronta para colar. */
function tabelaSugerida(medidas: Map<string, number>): string {
  const linhas = [...medidas].map(([chave, n]) => {
    const motivo = TETO[chave]?.motivo;
    return `  ${JSON.stringify(chave)}: { tokens: ${n}, motivo: ${motivo === undefined || motivo === BASE ? "BASE" : JSON.stringify(motivo)} },`;
  });
  const total = [...medidas.values()].reduce((a, b) => a + b, 0);
  return `\nconst TETO = {\n${linhas.join("\n")}\n};\nconst TETO_TOTAL = ${total};\n`;
}

describe("o peso de cada ferramenta tem teto", () => {
  it("guarda de vacuidade: a cerca alcança o catálogo, as nativas e a variante", async () => {
    const medidas = await medir();
    expect(medidas.size).toBeGreaterThan(50);
    expect(medidas.has("crm_list_appointments")).toBe(true);
    expect(medidas.has("send_message")).toBe(true);
    expect(medidas.has(VARIANTE)).toBe(true);
  });

  it("⭐ cada ferramenta cabe no próprio teto, e a catraca não deixa o teto sobrar", async () => {
    const medidas = await medir();
    const problemas: string[] = [];
    for (const [chave, n] of medidas) {
      const teto = TETO[chave];
      if (teto === undefined) problemas.push(`${chave}: sem teto (mede ${n})`);
      else if (n > teto.tokens)
        problemas.push(`${chave}: cresceu ${n - teto.tokens} (mede ${n}, teto ${teto.tokens}) — suba o teto E reescreva o motivo`);
      else if (n < 0.9 * teto.tokens)
        problemas.push(`${chave}: mede ${n}, abaixo de 90% do teto ${teto.tokens} — desça o teto`);
    }
    for (const chave of Object.keys(TETO)) {
      if (!medidas.has(chave)) problemas.push(`${chave}: teto sem ferramenta — apague a linha`);
    }
    expect(problemas, tabelaSugerida(medidas)).toEqual([]);
  });

  it("a soma cabe em TETO_TOTAL", async () => {
    const medidas = await medir();
    const total = [...medidas.values()].reduce((a, b) => a + b, 0);
    expect(total, tabelaSugerida(medidas)).toBeLessThanOrEqual(TETO_TOTAL);
  });
});

/**
 * GET/PUT /api/v1/agenda/aviso — a configuração do aviso de agendamento no
 * WhatsApp do dono (migration 0753).
 *
 * O desenho é o da rota do aviso de caso (`app/api/v1/ai/cases/alerta`), e
 * pelas mesmas razões, escritas lá por extenso:
 *
 * - **A escrita é do RPC.** `fn_definir_aviso_de_agendamento` faz papel,
 *   suporte, MFA, E.164, conexão da organização, recusa do número da própria
 *   organização e confirmação de número de cliente na MESMA transação.
 * - **…e mesmo assim a guarda de suporte é chamada na primeira linha do PUT**,
 *   porque o gate `tests/unit/suporte-cobertura-de-efeitos.test.ts` casa o
 *   texto desta rota e a próxima versão dela pode deixar de passar pelo RPC.
 * - **`numero_de_cliente` é uma pergunta.** A tela mostra a consequência e
 *   reenvia com `confirma_contato: true`.
 *
 * O PUT limpa o memo do corte de número interno
 * (`lib/escalacao/numero-interno-de-aviso.ts`): o número novo passa a ser
 * interno nesta mesma instância na hora, não depois de 30 s.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { confereGrupoDaConexao } from "@/lib/agenda/grupo-do-aviso-de-agendamento";
import { lerEstadoDaTelaDoAvisoDeAgendamento } from "@/lib/agenda/tela-do-aviso-de-agendamento";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { extractBearer } from "@/lib/mcp/auth";
import { mascara } from "@/lib/escalacao/aviso-ao-suporte";
import {
  carregarModeloDoAviso,
  type MotivoDoModeloRecusado,
} from "@/lib/escalacao/modelo-do-aviso";
import { limparCacheDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";
import { criarDepsDeGrupos } from "@/lib/grupos/servico";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const RECURSO = "config_aviso_de_agendamento";

/**
 * Com `usa_numero_do_aviso_de_caso`, conexão e número não são enviados (e são
 * ignorados pelo RPC); sem ele, os dois são obrigatórios — a mesma forma do
 * CHECK da tabela.
 */
const corpo = z
  .object({
    usa_numero_do_aviso_de_caso: z.boolean(),
    channel_session_id: z.string().uuid().nullable().optional(),
    telefone: z
      .string()
      .trim()
      .regex(/^\+[1-9][0-9]{7,14}$/)
      .nullable()
      .optional(),
    /** Um grupo da mesma conexão, destino EXTRA; `null` tira o grupo. */
    grupo: z
      .string()
      .trim()
      .regex(/^[\d-]+@g\.us$/)
      .nullable()
      .optional(),
    ligado: z.boolean(),
    /**
     * Também lembrar antes de cada horário (migration 9326). Ausente = não
     * mexe na escolha salva — o formulário antigo continua valendo.
     */
    lembrar_antes: z.boolean().optional(),
    /**
     * O resumo das 7h só sai em dia com agendamento (migration 9434, #4988).
     * Ausente = não mexe na escolha salva, como `lembrar_antes`.
     */
    resumo_so_com_agendamento: z.boolean().optional(),
    /**
     * O modelo aprovado que leva o aviso pela conexão que só manda modelo
     * (migration 9812). `null` = texto livre, ou o modelo do aviso de caso
     * quando o número é o de lá. Ausente = não mexe na escolha salva.
     */
    modelo_id: z.string().uuid().nullable().optional(),
    /** `true` = "eu sei que este número é um cliente meu, e quero mesmo assim". */
    confirma_contato: z.boolean().optional(),
  })
  .strict()
  .refine((d) => d.usa_numero_do_aviso_de_caso || (!!d.channel_session_id && !!d.telefone), {
    message: "channel_session_id e telefone são obrigatórios sem o número do aviso de caso",
  });

const RECUSAS_DO_MODELO: Record<MotivoDoModeloRecusado, { status: 422 | 503; frase: string }> = {
  inexistente: {
    status: 422,
    frase: "Esse modelo não existe mais nesta conta. Escolha outro modelo aprovado.",
  },
  outra_conexao: {
    status: 422,
    frase: "Esse modelo não é da conexão escolhida. Escolha um dos modelos aprovados dela.",
  },
  nao_aprovado: {
    status: 422,
    frase: "Esse modelo ainda não está aprovado. Escolha um modelo aprovado.",
  },
  variaveis: {
    status: 422,
    frase: "O modelo precisa ter uma variável só, no texto — é nela que o aviso entra.",
  },
  indeterminado: {
    status: 503,
    frase: "Não foi possível conferir o modelo agora. Tente de novo em instantes.",
  },
};

/** O que cada exceção do RPC vira no wire. Os nomes são contrato da 0753. */
const RECUSAS_DO_RPC = {
  aviso_de_agendamento_forbidden: {
    code: "forbidden_role",
    status: 403 as const,
    frase: "Só quem administra a conta pode configurar o aviso de agendamento.",
  },
  aviso_de_agendamento_mfa_required: {
    code: "mfa_required",
    status: 403 as const,
    frase: "Confirme sua identidade para mudar o aviso de agendamento.",
  },
  aviso_de_agendamento_sem_aviso_de_caso: {
    code: "aviso_sem_aviso_de_caso",
    status: 422 as const,
    frase: "O aviso de caso ainda não tem número. Escolha um número só para a agenda.",
  },
  aviso_de_agendamento_telefone_invalido: {
    code: "validation_failed",
    status: 422 as const,
    frase: "Esse número não é válido. Use o código do país, por exemplo +55 31 99999-8888.",
  },
  aviso_de_agendamento_canal_invalido: {
    code: "aviso_canal_invalido",
    status: 422 as const,
    frase: "A conexão escolhida não existe mais nesta conta. Escolha outra.",
  },
  aviso_de_agendamento_numero_da_propria_org: {
    code: "aviso_numero_da_propria_org",
    status: 422 as const,
    frase:
      "Esse é um dos números conectados da sua conta. Ele não pode receber os avisos, senão um responde ao outro sem parar.",
  },
  aviso_de_agendamento_grupo_invalido: {
    code: "validation_failed",
    status: 422 as const,
    frase: "Esse grupo não é válido. Escolha um grupo da lista.",
  },
  aviso_de_agendamento_modelo_invalido: {
    code: "aviso_modelo_invalido",
    status: 422 as const,
    frase: "Esse modelo não é da conexão escolhida. Escolha um dos modelos aprovados dela.",
  },
  aviso_de_agendamento_sem_config: {
    code: "validation_failed",
    status: 422 as const,
    frase: "Salve primeiro o número que recebe os avisos.",
  },
  aviso_de_agendamento_numero_de_cliente: {
    code: "aviso_numero_de_cliente",
    status: 422 as const,
    frase:
      "Esse número já é de um cliente seu. Se você continuar, as mensagens dele param de chegar ao CRM.",
  },
} as const;

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  // Só a LEITURA aceita o token de integração (Spec 33): cada consulta da tela
  // filtra `organization_id` e o número sai mascarado. O PUT segue de sessão:
  // `fn_definir_aviso_de_agendamento` lê `auth.uid()`.
  if (extractBearer(req.headers.get("authorization"))) {
    const authz = await resolveAuthDual(req, {
      requestId,
      resource: RECURSO,
      role: "admin",
      scope: "mcp:read",
    });
    if (!authz.ok) return authz.response;
    const teto = await tetoDeEscritaDoToken(authz, "agenda_aviso", requestId);
    if (teto) return teto;
    return ok(await lerEstadoDaTelaDoAvisoDeAgendamento(authz.supabase, authz.organizationId), {
      requestId,
    });
  }

  const authz = await requireRole("admin", { requestId, resource: RECURSO });
  if (!authz.ok) return authz.response;

  const db = await createClient();
  return ok(await lerEstadoDaTelaDoAvisoDeAgendamento(db, authz.org.orgId), { requestId });
}

export async function PUT(req: NextRequest): Promise<Response> {
  // PRIMEIRO passo: acompanhamento somente-leitura não muda para onde vão os
  // avisos do cliente.
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: RECURSO });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  let bruto: unknown;
  try {
    bruto = await req.json();
  } catch {
    return fail("invalid_request", t("Body inválido."), 400, { requestId });
  }
  const parsed = corpo.safeParse(bruto);
  if (!parsed.success) {
    return fail("validation_failed", t("Body inválido."), 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }
  const dados = parsed.data;

  // Client de SESSÃO: o RPC lê `auth.uid()` para saber quem escreve.
  const db = await createClient();

  // O RPC confere só o formato do grupo; que ele é desta conexão, só o canal
  // sabe — a mesma lista que a tela mostra (`lib/agenda/grupo-do-aviso-de-agendamento.ts`).
  // O modelo também precisa ser validado contra a conexão de destino ANTES da
  // porta principal para não deixar conexão nova com modelo antigo em recusa 422 (#7593).
  const precisaEstadoAntes =
    Boolean(dados.grupo) || Boolean(dados.modelo_id && dados.usa_numero_do_aviso_de_caso);
  const antes = precisaEstadoAntes
    ? await lerEstadoDaTelaDoAvisoDeAgendamento(db, authz.org.orgId)
    : null;
  const conexaoDestino = dados.usa_numero_do_aviso_de_caso
    ? (antes?.aviso_de_caso?.channel_session_id ?? null)
    : (dados.channel_session_id ?? null);

  if (dados.grupo && antes) {
    const conferencia = await confereGrupoDaConexao(criarDepsDeGrupos(createAdminClient()), {
      organizationId: authz.org.orgId,
      channelSessionId: conexaoDestino,
      grupo: dados.grupo,
      grupoAtual: antes.config?.grupo ?? null,
      // A conexão EFETIVA de quando o grupo foi salvo: com o número do aviso
      // de caso, é a conexão dele, não a coluna (que fica nula).
      conexaoAtual: antes.config
        ? antes.config.usa_numero_do_aviso_de_caso
          ? (antes.aviso_de_caso?.channel_session_id ?? null)
          : antes.config.channel_session_id
        : null,
    });
    if (conferencia === "fora_da_conexao") {
      const recusa = RECUSAS_DO_RPC.aviso_de_agendamento_grupo_invalido;
      return fail(recusa.code, t(recusa.frase), recusa.status, { requestId });
    }
    if (conferencia === "sem_resposta") {
      return fail(
        "channel_unavailable",
        t(
          "O WhatsApp desta conexão não respondeu, e o grupo não pôde ser conferido. Tente de novo.",
        ),
        502,
        { requestId },
      );
    }
  }

  if (dados.modelo_id) {
    if (dados.usa_numero_do_aviso_de_caso && antes?.aviso_de_caso && !conexaoDestino) {
      const recusa = RECUSAS_DO_RPC.aviso_de_agendamento_modelo_invalido;
      return fail(recusa.code, t(recusa.frase), recusa.status, { requestId });
    }
    if (conexaoDestino) {
      const avaliacao = await carregarModeloDoAviso(db, {
        organizationId: authz.org.orgId,
        channelSessionId: conexaoDestino,
        modeloId: dados.modelo_id,
      });
      if (!avaliacao.ok) {
        const recusa = RECUSAS_DO_MODELO[avaliacao.motivo];
        return fail(
          recusa.status === 503 ? "unavailable" : "aviso_modelo_invalido",
          t(recusa.frase),
          recusa.status,
          {
            requestId,
          },
        );
      }
    }
  }
  const { data, error } = await db.rpc(
    "fn_definir_aviso_de_agendamento" as never,
    {
      p_org: authz.org.orgId,
      p_usa_numero_do_aviso_de_caso: dados.usa_numero_do_aviso_de_caso,
      p_channel: dados.usa_numero_do_aviso_de_caso ? null : (dados.channel_session_id ?? null),
      p_telefone: dados.usa_numero_do_aviso_de_caso ? null : (dados.telefone ?? null),
      p_ligado: dados.ligado,
      p_confirma_contato: dados.confirma_contato ?? false,
      p_grupo: dados.grupo ?? null,
    } as never,
  );

  if (error) {
    const recusa = Object.entries(RECUSAS_DO_RPC).find(([nome]) =>
      (error.message ?? "").includes(nome),
    )?.[1];
    if (recusa) return fail(recusa.code, t(recusa.frase), recusa.status, { requestId });
    return fail("internal_error", t("Não foi possível salvar o aviso."), 500, { requestId });
  }

  limparCacheDoNumeroInterno();
  const resultado = (data ?? {}) as { trocou_numero?: boolean; antes_ligado?: boolean };

  let antesLembrava: boolean | null = null;
  let lembreteGravado = false;
  let antesSoComAgendamento: boolean | null = null;
  let resumoGravado = false;
  let antesModelo: string | null = null;
  let modeloGravado = false;

  // O número entra MASCARADO: `api_audit_log` é append-only e a cascata de
  // LGPD não o alcança. Como as portas posteriores rodam em RPCs separados,
  // uma recusa nelas ainda precisa auditar o que a porta principal já gravou (#7593).
  const registrarAuditoria = (falha?: { etapa_recusada: string; erro_codigo: string }) => {
    void audit({
      action: "agenda.aviso_whatsapp_configurado",
      organizationId: authz.org.orgId,
      actorUserId: authz.user.id,
      resourceType: RECURSO,
      resourceId: authz.org.orgId,
      metadata: {
        usa_numero_do_aviso_de_caso: dados.usa_numero_do_aviso_de_caso,
        destino_mascarado:
          dados.usa_numero_do_aviso_de_caso || !dados.telefone ? null : mascara(dados.telefone),
        canal: dados.usa_numero_do_aviso_de_caso ? null : (dados.channel_session_id ?? null),
        trocou_numero: Boolean(resultado.trocou_numero),
        antes_ligado: Boolean(resultado.antes_ligado),
        depois_ligado: dados.ligado,
        confirmou_contato: dados.confirma_contato ?? false,
        com_grupo: Boolean(dados.grupo),
        ...(lembreteGravado
          ? { antes_lembrava: antesLembrava, depois_lembra: dados.lembrar_antes }
          : {}),
        ...(resumoGravado
          ? {
              antes_resumo_so_com_agendamento: antesSoComAgendamento,
              depois_resumo_so_com_agendamento: dados.resumo_so_com_agendamento,
            }
          : {}),
        ...(modeloGravado ? { antes_modelo: antesModelo, depois_modelo: dados.modelo_id } : {}),
        ...(falha ? { parcial: true, ...falha } : {}),
      },
    });
  };

  const recusarEtapaPosterior = (etapa: string, err: { message?: string | null }) => {
    const recusa = Object.entries(RECUSAS_DO_RPC).find(([nome]) =>
      (err.message ?? "").includes(nome),
    )?.[1];
    registrarAuditoria({ etapa_recusada: etapa, erro_codigo: recusa?.code ?? "internal_error" });
    if (recusa) return fail(recusa.code, t(recusa.frase), recusa.status, { requestId });
    return fail("internal_error", t("Não foi possível salvar o aviso."), 500, { requestId });
  };

  // O lembrete antes do horário é uma segunda porta (9326), depois da primeira:
  // a linha de configuração já existe aqui. Se ela recusar, o resto já foi
  // salvo — a resposta diz o que faltou, a auditoria registra a mutação parcial
  // e a tela relê o estado.
  if (dados.lembrar_antes !== undefined) {
    const lembrete = await db.rpc(
      "fn_definir_lembrete_do_aviso_de_agendamento" as never,
      { p_org: authz.org.orgId, p_lembrar: dados.lembrar_antes } as never,
    );
    if (lembrete.error) return recusarEtapaPosterior("lembrar_antes", lembrete.error);
    antesLembrava = Boolean(lembrete.data);
    lembreteGravado = true;
  }

  // O resumo só em dia com agendamento é a terceira porta (9434), pelo mesmo
  // motivo da do lembrete: a assinatura da primeira não muda.
  if (dados.resumo_so_com_agendamento !== undefined) {
    const resumo = await db.rpc(
      "fn_definir_resumo_do_aviso_de_agendamento" as never,
      { p_org: authz.org.orgId, p_so_com_agendamento: dados.resumo_so_com_agendamento } as never,
    );
    if (resumo.error) return recusarEtapaPosterior("resumo_so_com_agendamento", resumo.error);
    antesSoComAgendamento = Boolean(resumo.data);
    resumoGravado = true;
  }

  if (dados.modelo_id !== undefined) {
    const modelo = await db.rpc(
      "fn_definir_modelo_do_aviso_de_agendamento" as never,
      { p_org: authz.org.orgId, p_modelo: dados.modelo_id } as never,
    );
    if (modelo.error) return recusarEtapaPosterior("modelo_id", modelo.error);
    antesModelo = typeof modelo.data === "string" ? modelo.data : null;
    modeloGravado = true;
  }

  registrarAuditoria();

  return ok(await lerEstadoDaTelaDoAvisoDeAgendamento(db, authz.org.orgId), { requestId });
}

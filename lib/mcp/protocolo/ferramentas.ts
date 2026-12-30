/**
 * As duas leituras do Protocolo DeskLabs. Os nomes são fixos pelo protocolo, e
 * por isso não começam por `crm_`.
 *
 * Ficam FORA de `allTools` e do catálogo, como `crm_get_guide`: o catálogo é o
 * que o dono liga para o assistente que atende clientes, e conversa entre
 * sistemas não é capacidade de atendimento. Quem as registra é
 * `lib/mcp/server.ts`, só no servidor externo.
 */

import { TTL_MS } from "@/lib/api/idempotency";
import { ApiError } from "@/lib/api/types";
import { uuidV5 } from "@/lib/automation/actions/call-webhook";
import { env } from "@/lib/env";

import { recusaDeConfiguracao } from "../alcance-de-configuracao";
import { ensureRole, ensureScope, type McpAuthResult } from "../auth";
import { falhaInterna } from "../falha-interna";
import { versaoEmExecucao } from "../guia";
import type { McpToolDefinition } from "../types";
import { MAX_HOP, uuid, VERSAO_DO_PROTOCOLO, VERSOES_COMPATIVEIS } from "./contexto";
import { consultarRecibo, rotaDaChave } from "./recibo";

/** O protocolo manda ignorar campo desconhecido: é o que deixa um lado evoluir antes do outro. */
export const IGNORAM_DESCONHECIDO: ReadonlySet<string> = new Set(["desklabs_get_manifest", "desklabs_get_receipt"]);

/** Os nomes de capacidade da família: contrato publicado. A ferramenta vai em `tool`; quem não tem nome comum usa o dela. */
const CAPACIDADES: Readonly<Record<string, string>> = {
  crm_book_appointment: "appointments.book",
  crm_find_and_book_appointment: "appointments.check_and_book",
  crm_reschedule_appointment: "appointments.reschedule",
};
/** As que criam compromisso, que nasce `pending` no tipo que pede a confirmação da equipe. */
const PODEM_PEDIR_CONFIRMACAO: ReadonlySet<string> = new Set(["crm_book_appointment", "crm_find_and_book_appointment"]);

/** Namespace do `installation_id`. NUNCA TROCAR: a instalação passaria a ser outra para quem a guardou. */
const NAMESPACE_DA_INSTALACAO = "c0a7c8a4-6f0e-4b52-8a57-3f1c1d0e9b64";

/**
 * O id da instalação sai do endereço público dela.
 *
 * ponytail: trocar o domínio troca o id. Não há hoje um id gravado da instalação,
 * e criar um pede migration; se um vínculo passar a depender dele, é a hora.
 */
const idDaInstalacao = (): string => uuidV5(new URL(env.NEXT_PUBLIC_APP_URL).origin, NAMESPACE_DA_INSTALACAO);

/**
 * O manifesto só lista o que ESTE token executa: as mesmas conferências, pelas
 * mesmas funções, que `lib/mcp/server.ts` faz antes de rodar a ferramenta. A
 * empresa suspensa não precisa entrar: nela o próprio manifesto é recusado.
 */
function alcanca(auth: McpAuthResult, tool: McpToolDefinition): boolean {
  try {
    ensureScope(auth.scopes, tool.requiresScope);
    ensureRole(auth.role, tool.requiresRole);
  } catch {
    return false;
  }
  return recusaDeConfiguracao(tool, auth.scopes, auth.role) === null;
}

export function desklabsGetManifest(
  produto: string,
  auth: McpAuthResult,
  publicadas: () => readonly McpToolDefinition[],
): McpToolDefinition {
  return {
    name: "desklabs_get_manifest",
    description:
      "Para sistemas, não para conversa: o manifesto do Protocolo DeskLabs. Diz a versão do protocolo, a instalação, " +
      "a validade deste token e as ferramentas que ELE alcança, com quais delas honram a chave de idempotência.",
    inputSchema: {},
    category: "read",
    requiresRole: "viewer",
    requiresScope: "mcp:read",
    handler: async (_input, ctx) => {
      const { data, error } = await ctx.supabase
        .from("api_tokens")
        .select("expires_at")
        .eq("organization_id", ctx.organizationId)
        .eq("id", ctx.apiTokenId)
        .maybeSingle();
      if (error) throw new Error(`manifesto_falhou: ${falhaInterna(ctx, "desklabs_get_manifest", error)}`);
      const { data: comConfirmacao, error: erroDosTipos } = await ctx.supabase
        .from("calendar_event_types")
        .select("id")
        .eq("organization_id", ctx.organizationId)
        .eq("is_active", true)
        .eq("requires_confirmation", true)
        .limit(1);
      if (erroDosTipos) throw new Error(`manifesto_falhou: ${falhaInterna(ctx, "desklabs_get_manifest", erroDosTipos)}`);
      const pedeConfirmacao = (comConfirmacao ?? []).length > 0;
      const capabilities = publicadas().filter((t) => alcanca(auth, t)).map((t) => {
        const honored = rotaDaChave(t.name) !== null;
        return {
          name: CAPACIDADES[t.name] ?? t.name,
          kind: t.category === "read" ? "query" : "action",
          version: "1",
          tool: t.name,
          // Só a agenda foi conferida como reversível (cancelar desfaz). O resto
          // é declarado irreversível: errar para esse lado só pede mais cuidado.
          effect: t.category === "read" ? "none" : honored ? "reversible" : "irreversible",
          idempotency: { honored, ...(honored ? { ttl_seconds: TTL_MS / 1000 } : {}) },
          requires_approval: pedeConfirmacao && PODEM_PEDIR_CONFIRMACAO.has(t.name),
        };
      });
      return {
        // Nenhum perfil até o verificador do protocolo rodar no CI: declarar é
        // afirmar prova. O que falta está em docs/integracao/protocolo-desklabs.md.
        protocol: { version: VERSAO_DO_PROTOCOLO, compatible: VERSOES_COMPATIVEIS, profiles: [] },
        product: { name: produto, version: versaoEmExecucao() },
        installation_id: idDaInstalacao(),
        link: {
          id: ctx.apiTokenId,
          granted: capabilities.map((c) => c.name),
          ...(data?.expires_at ? { expires_at: new Date(data.expires_at).toISOString() } : {}),
        },
        capabilities,
        limits: { max_hop: MAX_HOP },
      };
    },
  };
}

const reciboShape = {
  idempotency_key: uuid.describe("a chave da operação cuja resposta se perdeu"),
};

export const desklabsGetReceipt: McpToolDefinition<typeof reciboShape> = {
  name: "desklabs_get_receipt",
  description:
    "Para sistemas, não para conversa: o recibo de uma marcação ou remarcação pela chave de idempotência, quando a " +
    "resposta se perdeu. Só identificadores e desfecho, nunca o conteúdo. `found: false` NÃO prova que nada foi feito " +
    "(`absence_is_proof: false`): confira a agenda ou repita com a mesma chave.",
  inputSchema: reciboShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const receipt = await consultarRecibo({
      organizationId: ctx.organizationId,
      chave: input.idempotency_key,
      // A correlação da chamada original só existe na auditoria. Aqui vai a de quem
      // consulta e, sem contexto, a própria chave: o recibo do protocolo não sai sem ela.
      correlationId: ctx.protocolo?.correlation_id ?? input.idempotency_key,
      requestId: ctx.requestId,
    }).catch((erro: unknown) => {
      if (erro instanceof ApiError) throw erro;
      // A mensagem do banco fica no log; quem chamou recebe o `request_id`.
      throw new Error(`recibo_falhou: ${falhaInterna(ctx, "desklabs_get_receipt", erro)}`);
    });
    return { found: receipt !== null, ...(receipt === null ? {} : { receipt }), absence_is_proof: false };
  },
};

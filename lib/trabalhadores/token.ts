import { createHash, randomBytes } from "node:crypto";

import { ROLE_RANK, type Role } from "@/lib/auth/types";
import { ESCOPO_SO_MCP, PREFIXO_DE_EXECUCAO } from "@/lib/mcp/auth";
import { allTools } from "@/lib/mcp/tools";
import type { createAdminClient } from "@/lib/supabase/admin";

import type { Autonomia, Funcao } from "./contratos";
import { ESCOPO_DE_AGIR, ferramentasPermitidas } from "./ferramentas";

type Admin = ReturnType<typeof createAdminClient>;

/** `teto_de_acessos`: a empresa está no limite de tokens ativos, e só ela libera um. */
export class ErroDoToken extends Error {
  constructor(public readonly codigo: "autor_sem_acesso" | "sem_ferramenta" | "teto_de_acessos" | "execucao_encerrada") {
    super(codigo);
    this.name = "ErroDoToken";
  }
}

export interface EmitirToken {
  orgId: string;
  execucaoId: string;
  posseId: string;
  autor: string;
  /** O que `fn_trabalhadores_reivindicar` devolveu: o menor entre quem pediu, quem retomou e quem delegou. */
  papel: Role;
  prazoEm: string;
  funcoes: readonly Funcao[];
  autonomia: Autonomia;
  /** A lista efetiva do perfil (`perfis.ts`). O que não couber na porta é cortado aqui. */
  ferramentas: readonly string[];
}

/** O maior papel que a lista exige, nunca acima do que a execução tem. */
function papelDoToken(ferramentas: readonly string[], daExecucao: Role): Role {
  const exigido = allTools
    .filter((t) => ferramentas.includes(t.name))
    .reduce<Role>((maior, t) => (ROLE_RANK[t.requiresRole] > ROLE_RANK[maior] ? t.requiresRole : maior), "agent");
  return ROLE_RANK[exigido] < ROLE_RANK[daExecucao] ? exigido : daExecucao;
}

/**
 * O acesso de UMA execução, chamado logo depois de reivindicar. Grava na execução o token e a lista de
 * ferramentas; sem isso, nenhuma chamada passa. O texto do token só existe neste retorno: não se guarda
 * nem se registra. O banco o revoga quando a execução termina, é cancelada ou é varrida.
 */
export async function emitirTokenDaExecucao(admin: Admin, e: EmitirToken): Promise<{ token: string; tokenId: string; ferramentas: string[] }> {
  const ferramentas = ferramentasPermitidas(e.ferramentas, e.funcoes, e.autonomia);
  if (ferramentas.length === 0) throw new ErroDoToken("sem_ferramenta");

  const vinculo = await admin
    .from("user_organizations")
    .select("user_id")
    .eq("organization_id", e.orgId)
    .eq("user_id", e.autor)
    .not("accepted_at", "is", null)
    .is("revoked_at", null)
    .in("role", ["manager", "admin"])
    .maybeSingle();
  if (vinculo.error) throw new Error(vinculo.error.message);
  if (!vinculo.data) throw new ErroDoToken("autor_sem_acesso");

  const prefix = `dsk_tarefa_${randomBytes(8).toString("hex")}`;
  const token = `${prefix}_${randomBytes(32).toString("base64url")}`;
  const criado = await admin
    .from("api_tokens")
    .insert({
      organization_id: e.orgId,
      created_by: e.autor,
      name: `trabalhador:${e.execucaoId}`,
      prefix,
      token_hash: `\\x${createHash("sha256").update(token).digest("hex")}`,
      scopes: [
        ESCOPO_SO_MCP,
        "mcp:read",
        ESCOPO_DE_AGIR,
        `${PREFIXO_DE_EXECUCAO}${e.execucaoId}`,
        `role:${papelDoToken(ferramentas, e.papel)}`,
      ],
      expires_at: e.prazoEm,
    })
    .select("id")
    .single();
  if (criado.error) {
    if (criado.error.code === "PT409") throw new ErroDoToken("teto_de_acessos");
    throw new Error(criado.error.message);
  }
  const tokenId = criado.data.id as string;

  // Um token por execução, e só para quem ainda tem a posse dela.
  const ligada = await admin
    .from("trabalhadores_execucoes")
    .update({ api_token_id: tokenId, ferramentas })
    .eq("organization_id", e.orgId)
    .eq("id", e.execucaoId)
    .eq("posse_id", e.posseId)
    .eq("situacao", "rodando")
    .is("api_token_id", null)
    .select("id");
  if (ligada.error || (ligada.data ?? []).length !== 1) {
    const revogado = await admin
      .from("api_tokens")
      .update({ revoked_at: new Date().toISOString() })
      .eq("organization_id", e.orgId)
      .eq("id", tokenId);
    if (ligada.error) throw new Error(ligada.error.message);
    if (revogado.error) throw new Error(revogado.error.message);
    throw new ErroDoToken("execucao_encerrada");
  }
  return { token, tokenId, ferramentas };
}

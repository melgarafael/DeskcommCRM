import "server-only";
import { carregarBinding } from "@/lib/agent-engine/edge/llm/binding-do-ponto";
import { escolherModeloDoProvedor, type ModeloDoCatalogo } from "@/lib/ai/agents/escolher-modelo";
import { lerLoginCodex } from "@/lib/ai/credenciais/login-codex";
import { validarParProvedorModelo } from "@/lib/ai/par-provedor-modelo";
import { PROVEDOR_POR_ASSINATURA, PROVEDOR_POR_ID } from "@/lib/ai/pontos/provedores";
import { provedorOferecido } from "@/lib/ai/pontos/provedores-oferecidos";
import { getSkillsPool } from "@/lib/ai/skills/db";
import { createAdminClient } from "@/lib/supabase/admin";
import { chamadasDoAssistente } from "./pontos";

type Opcao = { id: string; nome: string; provider: string; modelo: string };
export type ConexaoDoFunil =
  | { estado: "pronta" | "indisponivel" }
  | {
      estado: "configurar";
      assinatura: boolean;
      opcoes: Opcao[];
      pendente: boolean;
      recusada: boolean;
      semModelo: boolean;
    };

type Credencial = {
  id: string;
  provider: string;
  label: string;
  validada: boolean;
  recusada: boolean;
  modelos: string[] | null;
};

// Só metadados da empresa. A chamada real continua no motor, inclusive orçamento,
// renovação, restrições do provedor e recusa de chaves da instalação.
export async function conexaoDoFunil(orgId: string, revisar = false): Promise<ConexaoDoFunil> {
  try {
    const db = getSkillsPool();
    const admin = createAdminClient();
    const [vinculo, oferecido, org, chaves] = await Promise.all([
      carregarBinding(db, orgId, chamadasDoAssistente.conversa.purpose),
      provedorOferecido(admin),
      db.query<{
        llm: { provider?: string; default_model?: string; enabled_models?: string[] } | null;
      }>("select settings->'llm' as llm from organizations where id=$1", [orgId]),
      db.query<Credencial>(
        `select id, provider, label, validated_at is not null as validada,
          validation_error is not null as recusada, models_available as modelos
        from ai_provider_credentials where organization_id=$1 and is_active order by created_at desc`,
        [orgId],
      ),
    ]);
    if (!org.rows.length) return { estado: "indisponivel" };
    const padrao = org.rows[0]?.llm;
    const provider = vinculo?.provider ?? padrao?.provider ?? "anthropic";
    const modelo = vinculo ? vinculo.model_id : padrao?.default_model;
    const permitidos = padrao?.enabled_models ?? [];
    const permitido = (id: string) => !permitidos.length || permitidos.includes(id);
    const assinatura = oferecido(PROVEDOR_POR_ASSINATURA);
    const chavesDeTexto = chaves.rows.filter((c) => oferecido(c.provider));
    const validas = chavesDeTexto.filter((c) => c.validada && !c.recusada);
    const loginInvalido =
      validas.some((c) => c.provider === PROVEDOR_POR_ASSINATURA) &&
      !(await lerLoginCodex({ admin, orgId }));
    const ativas = validas.filter((c) => !loginInvalido || c.provider !== PROVEDOR_POR_ASSINATURA);
    const atual = ativas.find(
      (c) => c.provider === provider && (!vinculo?.credential_id || c.id === vinculo.credential_id),
    );
    if (
      !revisar &&
      atual &&
      modelo &&
      permitido(modelo) &&
      validarParProvedorModelo(provider, modelo).valido
    )
      return { estado: "pronta" };

    const provedores = [...new Set(ativas.map((c) => c.provider))];
    const catalogo = provedores.length
      ? (
          await db.query<ModeloDoCatalogo & { provider: string }>(
            `
      select provider, model_id, is_default_for_provider, supports_tools,
        input_price_per_million_cents, output_price_per_million_cents
      from ai_models where provider = any($1::text[]) and deprecated_at is null`,
            [provedores],
          )
        ).rows
      : [];
    const opcoes: Opcao[] = [];
    for (const c of ativas) {
      const modelos =
        c.provider === PROVEDOR_POR_ASSINATURA
          ? (c.modelos ?? []).map((model_id) => ({
              model_id,
              supports_tools: true,
              is_default_for_provider: false,
              input_price_per_million_cents: null,
              output_price_per_million_cents: null,
            }))
          : catalogo.filter((m) => m.provider === c.provider);
      const escolha = escolherModeloDoProvedor(
        modelos.filter(
          (m) =>
            permitido(m.model_id) &&
            (!c.modelos?.length || c.modelos.includes(m.model_id)) &&
            validarParProvedorModelo(c.provider, m.model_id).valido,
        ),
      );
      if (escolha.escolhido)
        opcoes.push({
          id: c.id,
          provider: c.provider,
          nome: PROVEDOR_POR_ID.get(c.provider)?.rotulo + " · " + c.label,
          modelo: escolha.modelId,
        });
    }
    return {
      estado: "configurar",
      assinatura,
      opcoes,
      pendente: chavesDeTexto.some(
        (c) => !c.validada && !c.recusada && c.provider !== PROVEDOR_POR_ASSINATURA,
      ),
      recusada:
        loginInvalido ||
        chavesDeTexto.some(
          (c) => c.recusada || (!c.validada && c.provider === PROVEDOR_POR_ASSINATURA),
        ),
      semModelo: opcoes.length < ativas.length,
    };
  } catch {
    return { estado: "indisponivel" };
  }
}

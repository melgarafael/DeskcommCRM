"use server";

/**
 * LIGAR/DESLIGAR UM MÓDULO PARA ESTA EMPRESA (#5178, emenda D3.1 da ADR-0002).
 *
 * O teto é a INSTALAÇÃO: quem instala Honorários/Comandas/Serviços é quem
 * administra o servidor, em `/admin/modulos`. Aqui a empresa só pode DESCER —
 * dizer "aqui não" a um módulo que a instalação tem. Por isso o interruptor
 * mora em `organizations.settings.<módulo>.ativa`, e não em
 * `organization_modules`: módulo de TABELA decide pela própria linha, nunca pela
 * camada de flags.
 *
 * ⚠️ AUSENTE = SEGUE A INSTALAÇÃO. Só `ativa: false` desliga, e a leitura
 * correspondente está em `lib/organizacao/capacidades.ts`
 * (`empresaDesligouModulo`). Não "conserte" isto para `=== true` como as
 * cadências: as três telas já estão em uso, e todo escritório que usa Honorários
 * perderia a tela no próximo `update.sh`, sem aviso.
 *
 * ⚠️ SERVICE ROLE COM `organization_id` DE FONTE CONFIÁVEL, e `settings` é jsonb
 * COMPARTILHADO: ler, mesclar NO NÍVEL DA CHAVE e gravar. Um
 * `update({ settings: { honorarios } })` ingênuo apagaria `branding`,
 * `conversions`, `crm`, `fidelidade` e o resto em silêncio — mesmo defeito que
 * `definirOuvidoriaDaEmpresa` documenta.
 *
 * ⚠️ ADMIN: quem desliga é o mesmo papel que responde pelos dados da empresa.
 * DESLIGAR segue livre mesmo com o módulo fora da instalação, para nenhuma
 * empresa ficar presa com a chave ligada; LIGAR exige a instalação.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { supportWriteError } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { MODULO_DA_CAPACIDADE_DA_EMPRESA } from "@/lib/organizacao/capacidades";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * O vocabulário da TELA é o do produto (`honorarios`, `comandas`, `servicos`);
 * o da instalação é `honorarios`, `financeiro`, `catalogo_servicos`. O
 * casamento mora em `MODULO_DA_CAPACIDADE_DA_EMPRESA`, num lugar só.
 */
const modulosSchema = z.strictObject({
  capacidade: z.enum(["honorarios", "comandas", "servicos"]),
  ativa: z.boolean(),
});

export type ModuloDaEmpresaInput = z.infer<typeof modulosSchema>;

export type ResultadoDoModuloDaEmpresa =
  | { ok: true }
  | {
      ok: false;
      error:
        | "validation_failed"
        | "unauthenticated"
        | "forbidden_tenant"
        | "forbidden_role"
        | "mfa_required"
        | "modulo_nao_instalado"
        | "erro_ao_gravar";
    };

export async function definirModuloDaEmpresa(
  entrada: ModuloDaEmpresaInput,
): Promise<ResultadoDoModuloDaEmpresa> {
  // Server Action é endpoint público: o tipo do parâmetro não chega ao servidor.
  const lido = modulosSchema.safeParse(entrada);
  if (!lido.success) return { ok: false, error: "validation_failed" };

  const user = await loadAuthUser();
  if (!user) return { ok: false, error: "unauthenticated" };
  if (supportWriteError(user.support)) return { ok: false, error: "forbidden_role" };
  const org = await resolveActiveOrg(user);
  if (!org) return { ok: false, error: "forbidden_tenant" };
  if (ROLE_RANK[org.role] < ROLE_RANK.admin) return { ok: false, error: "forbidden_role" };
  if (await mfaEmDivida()) return { ok: false, error: "mfa_required" };

  const { chave, modulo } = MODULO_DA_CAPACIDADE_DA_EMPRESA[lido.data.capacidade];
  const admin = createAdminClient();
  if (lido.data.ativa && !(await moduloLigado(admin, modulo))) {
    return { ok: false, error: "modulo_nao_instalado" };
  }

  const { data: atual, error: erroLeitura } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", org.orgId)
    .maybeSingle();
  if (erroLeitura) return { ok: false, error: "erro_ao_gravar" };

  const settings = ((atual as { settings?: unknown } | null)?.settings ?? {}) as Record<
    string,
    unknown
  >;
  const daChave =
    settings[chave] && typeof settings[chave] === "object"
      ? (settings[chave] as Record<string, unknown>)
      : {};
  const novo = {
    ...settings,
    // Mescla no nível da CHAVE: `financeiro` guarda também o caixa, e `catalogo`
    // guarda a apresentação e a capacidade do produto. Trocar o objeto inteiro
    // apagaria irmãos.
    [chave]: { ...daChave, ativa: lido.data.ativa },
  };

  const { error } = await admin.from("organizations").update({ settings: novo }).eq("id", org.orgId);
  if (error) {
    logger.error("[modulos-da-empresa] a gravação do interruptor falhou", {
      organization_id: org.orgId,
      capacidade: lido.data.capacidade,
      error: error.message.slice(0, 120),
    });
    return { ok: false, error: "erro_ao_gravar" };
  }

  await audit({
    action: "settings.modulo_da_empresa_updated",
    actorUserId: user.id,
    organizationId: org.orgId,
    resourceType: "organization",
    resourceId: org.orgId,
    metadata: { capacidade: lido.data.capacidade, modulo, ativa: lido.data.ativa },
  });

  // O menu e as telas leem `capacidades_ligadas` do layout de `/app`: sem
  // invalidar, a porta continuaria lá até um recarregamento completo.
  revalidatePath("/app", "layout");
  return { ok: true };
}

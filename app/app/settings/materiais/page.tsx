/**
 * Configurações → Materiais da empresa: a tela onde a empresa CADASTRA o
 * arquivo que o agente envia (catálogo em PDF, tabela de preços, depoimento em
 * vídeo) e vê o que já está cadastrado (#5326).
 *
 * ── Por que a leitura é pelo cliente da SESSÃO e a escrita é pela rota ──────
 *
 * A 9222 libera `select` a membro da organização e reserva a escrita ao
 * `service_role`: linha de material forjada pelo PostgREST apontaria para um
 * arquivo que ninguém conferiu. Aqui não há exceção — a tela lê pela RLS (o que
 * a política já entrega) e quem grava é `POST /api/v1/materiais`, com a régua de
 * tipo e tamanho do módulo — ou `PATCH /api/v1/materiais/:id`, que altera.
 *
 * A URL do arquivo é assinada por service role porque o bucket é PRIVADO e o
 * navegador não tem como assinar nada — e só caminho que é DESTA organização é
 * assinado (`materialPertenceAOrganizacao`): a coluna é gravável pelo PostgREST,
 * e sem essa conferência uma linha adulterada viraria arquivo alheio aberto para
 * o cliente desta empresa.
 *
 * ── O papel ────────────────────────────────────────────────────────────────
 *
 * `manager`, como o catálogo de produtos: cadastrar o que a IA manda ao cliente
 * é decisão de quem gerencia a empresa, e a rota cobra o mesmo papel de novo —
 * esconder a tela é cortesia, não autorização.
 */
import { redirect } from "next/navigation";

import { CabecalhoDaSubTela } from "@/components/settings/CabecalhoDaSubTela";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { BUCKET_DOS_MATERIAIS, materialPertenceAOrganizacao } from "@/lib/materiais/materiais";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { MateriaisDaEmpresa, type AgenteDoMaterial, type MaterialDaEmpresa } from "./_client";

export const metadata = { title: "Materiais da empresa" };
export const dynamic = "force-dynamic";

interface LinhaDoMaterial {
  id: string;
  nome: string;
  mime: string;
  tamanho: number | string;
  quando_enviar: string | null;
  storage_path: string;
  ativo: boolean;
}

export default async function MateriaisDaEmpresaPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (!(user.is_platform_admin && !user.support) && ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) {
    redirect("/403");
  }
  const orgId = activeOrg.orgId;
  const idioma = user.idioma;

  const supabase = await createClient();
  const [{ data: linhas, error: erroMateriais }, { data: agentes }] = await Promise.all([
    supabase
      .from("crm_materiais")
      .select("id, nome, mime, tamanho, quando_enviar, storage_path, ativo")
      .eq("organization_id", orgId)
      // Sem filtro de `ativo`: o desativado aparece na tela, na seção dele, com
      // o botão de reativar (#6078). Quem deixa de vê-lo é o agente.
      .order("nome", { ascending: true }),
    supabase
      .from("ai_agents")
      .select("id, name")
      .eq("organization_id", orgId)
      .order("name", { ascending: true }),
  ]);

  // "Não consegui perguntar" não pode virar "sua empresa não tem material":
  // a segunda é uma afirmação sobre o trabalho de quem cadastrou.
  if (erroMateriais) {
    throw new Error(traduzir("Não consegui ler os materiais da empresa.", idioma));
  }

  const materiaisLidos = (linhas ?? []) as unknown as LinhaDoMaterial[];
  const agentesLidos = ((agentes ?? []) as unknown as { id: string; name: string }[]).map(
    (a): AgenteDoMaterial => ({ id: a.id, nome: a.name }),
  );

  // Os vínculos: um material pode ser de mais de um agente, e é a lista que
  // decide se ele CHEGA ao turno.
  const porMaterial = new Map<string, string[]>();
  if (materiaisLidos.length > 0) {
    const { data: vinculos, error: erroVinculos } = await supabase
      .from("crm_materiais_do_agente")
      .select("material_id, agent_id")
      .eq("organization_id", orgId);
    // Mesmo motivo de `erroMateriais`: sem esta guarda, a falha de leitura
    // viraria "Não ligado a nenhum agente" em todo material.
    if (erroVinculos) {
      throw new Error(traduzir("Não consegui ler os materiais da empresa.", idioma));
    }
    for (const v of (vinculos ?? []) as unknown as { material_id: string; agent_id: string }[]) {
      const atual = porMaterial.get(v.material_id) ?? [];
      atual.push(v.agent_id);
      porMaterial.set(v.material_id, atual);
    }
  }

  // Assinatura só do que é DESTA organização e está na forma que a rota grava.
  const caminhos = materiaisLidos
    .map((m) => m.storage_path)
    .filter((c) => materialPertenceAOrganizacao(c, orgId));
  const urls = new Map<string, string>();
  if (caminhos.length > 0) {
    const { data: assinadas } = await createAdminClient()
      .storage.from(BUCKET_DOS_MATERIAIS)
      .createSignedUrls(caminhos, 3600);
    for (const a of assinadas ?? []) {
      if (a.path && a.signedUrl) urls.set(a.path, a.signedUrl);
    }
  }

  const materiais: MaterialDaEmpresa[] = materiaisLidos.map((m) => ({
    id: m.id,
    nome: m.nome,
    mime: m.mime,
    tamanho: Number(m.tamanho) || 0,
    quando_enviar: m.quando_enviar ?? "",
    storage_path: m.storage_path,
    url: urls.get(m.storage_path) ?? null,
    agentes: porMaterial.get(m.id) ?? [],
    ativo: m.ativo,
  }));

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto p-6">
      {/* Sem `titulo`: o `_client` já desenha o `<h1>` da tela. */}
      <CabecalhoDaSubTela idioma={idioma} />

      <MateriaisDaEmpresa materiais={materiais} agentes={agentesLidos} />
    </div>
  );
}

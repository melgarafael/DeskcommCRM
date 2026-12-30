import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import {
  buscaValeConsulta,
  normalizarTermoDeBusca,
  termoSeguroParaOr,
  termoSemAcento,
} from "@/lib/inbox/termo-de-busca";
import type { BuscaDaTarefa, VinculoDaTarefa } from "./rascunho-de-tarefa";

const limite = 8;
type Consulta = { busca: BuscaDaTarefa } | { escolha: VinculoDaTarefa };
type Resultado = { opcoes: VinculoDaTarefa[] } | { erro: string };

const indisponivel = { erro: "Não consegui conferir o contato ou o negócio. Tente novamente." };
const refinar = { erro: "Pode informar o nome completo do contato ou mais detalhes do negócio?" };

// A mesma leitura de sessão serve à escolha por nome e à reconfirmação pelos IDs.
export async function consultarVinculos(
  org: string,
  usuario: string,
  requestId: string,
  consulta: Consulta,
): Promise<Resultado> {
  const busca = "busca" in consulta ? consulta.busca : null;
  const escolha = "escolha" in consulta ? consulta.escolha : null;
  const comNegocio = Boolean(busca?.com_negocio || busca?.titulo_negocio || escolha?.lead_id);
  if (busca && !buscaValeConsulta(busca.contato)) return refinar;

  const recursos = comNegocio ? (["contacts", "crm_leads"] as const) : (["contacts"] as const);
  for (const resource of recursos) {
    const auth = await requireRole("viewer", { requestId, resource });
    if (!auth.ok || auth.org.orgId !== org || auth.user.id !== usuario)
      return { erro: "Sem acesso para conferir o vínculo da tarefa." };
  }

  const db: SupabaseClient<Database> = await createClient();
  const padrao = busca
    ? "*" + termoSemAcento(termoSeguroParaOr(normalizarTermoDeBusca(busca.contato))) + "*"
    : null;
  if (!comNegocio) {
    let contatos = db
      .from("contacts")
      .select("id,name,display_name")
      .eq("organization_id", org)
      .eq("is_personal", false)
      .eq("is_anonymized", false)
      .is("is_merged_into", null);
    if (padrao) contatos = contatos.like("busca_sem_acento", padrao);
    else if (escolha) contatos = contatos.eq("id", escolha.contact_id);
    const pessoas = await contatos.order("id").limit(limite + 1);
    if (pessoas.error) return indisponivel;
    if (pessoas.data.length > limite) return refinar;
    if (!pessoas.data.length)
      return { erro: "Não encontrei um contato disponível. Qual é o nome completo?" };

    const opcoes = pessoas.data.map((c) => ({
      contact_id: c.id,
      contato: nomeDoContato(c) ?? "",
      lead_id: null,
      negocio: null,
    }));
    return opcoes.every((opcao) => opcao.contato) ? { opcoes } : refinar;
  }
  // Limitar depois do JOIN permite refinar pelo título mesmo se há muitos homônimos.
  let negocios = db
    .from("crm_leads")
    .select("id,title,contato:contact_id!inner(id,name,display_name)")
    .eq("organization_id", org)
    .eq("status", "open")
    .eq("contato.organization_id", org)
    .eq("contato.is_personal", false)
    .eq("contato.is_anonymized", false)
    .is("contato.is_merged_into", null);
  if (padrao) negocios = negocios.like("contato.busca_sem_acento", padrao);
  if (escolha?.lead_id)
    negocios = negocios.eq("id", escolha.lead_id).eq("contact_id", escolha.contact_id);
  if (busca?.titulo_negocio)
    negocios = negocios.ilike("title", "*" + termoSeguroParaOr(busca.titulo_negocio) + "*");
  const cards = await negocios.order("id").limit(limite + 1);
  if (cards.error) return indisponivel;
  if (cards.data.length > limite) return refinar;
  const opcoes = cards.data.map((card) => ({
    contact_id: card.contato.id,
    contato: nomeDoContato(card.contato) ?? "",
    lead_id: card.id,
    negocio: card.title,
  }));
  if (opcoes.some((opcao) => !opcao.contato)) return refinar;
  return opcoes.length
    ? { opcoes }
    : {
        erro: "Não encontrei um negócio aberto para esse contato. Pode conferir o nome ou o título?",
      };
}

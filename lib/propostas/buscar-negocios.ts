/**
 * OS NEGÓCIOS QUE PODEM RECEBER UMA PROPOSTA, buscados no BANCO.
 *
 * A tela "Nova proposta" carregava os 300 negócios mais recentes e filtrava
 * essa fatia no navegador: negócio fora dela não existia para a busca, e nem
 * abrir pela ficha (`?lead_id=`) o pré-selecionava.
 *
 * `crm_leads.title` não tem coluna sem acento (contatos têm, migration 9098).
 * Por isso o título vai por expressão regular com as variantes de cada letra,
 * para a busca continuar achando "Instalação" por `instalacao` (#4413).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  buscaValeConsulta,
  normalizarTermoDeBusca,
  palavrasDaBusca,
  termoSeguroParaOr,
  termoSemAcento,
} from "@/lib/inbox/termo-de-busca";

export interface NegocioParaProposta {
  id: string;
  title: string | null;
  contact_id: string;
  contact: {
    id: string;
    name: string | null;
    display_name: string | null;
    phone_number: string | null;
  } | null;
}

/** Teto de UMA resposta, não do que se alcança: quem tem mais, digita. */
export const NEGOCIOS_POR_BUSCA = 50;

const CAMPOS_DO_CONTATO = "id, name, display_name, phone_number";
const CAMPOS = `id, title, contact_id, created_at, contacts (${CAMPOS_DO_CONTATO})`;
const CAMPOS_COM_CONTATO = `id, title, contact_id, created_at, contacts!inner (${CAMPOS_DO_CONTATO})`;

const VARIANTES: Record<string, string> = {
  a: "aáàâãäå",
  c: "cç",
  e: "eéèêë",
  i: "iíìîï",
  n: "nñ",
  o: "oóòôõö",
  u: "uúùûü",
};

/** As palavras digitadas, na ordem, aceitando acento em cada letra. */
export function padraoDoTitulo(busca: string): string {
  return palavrasDaBusca(busca)
    .map((palavra) =>
      [...palavra]
        .map((letra) => {
          const variantes = VARIANTES[letra];
          // As duas caixas por extenso: dobrar a caixa de letra acentuada
          // depende do locale do banco, que o self-host não garante.
          if (variantes) return `[${variantes}${variantes.toUpperCase()}]`;
          return letra.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
        })
        .join(""),
    )
    .join(".*");
}

interface Linha {
  id: string;
  title: string | null;
  contact_id: string;
  created_at: string;
  contacts: NegocioParaProposta["contact"] | NonNullable<NegocioParaProposta["contact"]>[];
}

function paraNegocio(linha: Linha): NegocioParaProposta {
  const contato = Array.isArray(linha.contacts) ? (linha.contacts[0] ?? null) : linha.contacts;
  return { id: linha.id, title: linha.title, contact_id: linha.contact_id, contact: contato };
}

function negociosDaOrg(db: SupabaseClient, organizationId: string, campos: string) {
  // `crm_proposals.contact_id` é NOT NULL: sem contato não há proposta.
  return db
    .from("crm_leads")
    .select(campos)
    .eq("organization_id", organizationId)
    .not("contact_id", "is", null);
}

/** Os mais recentes ou, com termo, os que casam título, nome ou telefone. */
export async function buscarNegociosParaProposta(
  db: SupabaseClient,
  organizationId: string,
  busca = "",
): Promise<NegocioParaProposta[]> {
  const recentes = (campos: string) =>
    negociosDaOrg(db, organizationId, campos)
      .order("created_at", { ascending: false })
      .limit(NEGOCIOS_POR_BUSCA);

  // Só pontuação ou uma letra casaria a organização inteira.
  if (busca.trim() === "" || !buscaValeConsulta(busca)) {
    const { data, error } = await recentes(CAMPOS);
    if (error) throw error;
    return ((data ?? []) as unknown as Linha[]).map(paraNegocio);
  }

  const nome = termoSemAcento(termoSeguroParaOr(normalizarTermoDeBusca(busca)));
  const doContato = [`busca_sem_acento.like.*${nome}*`];
  const digitos = busca.replace(/\D/g, "");
  if (digitos.length >= 4 && /^[\d\s()+.-]+$/.test(busca.trim())) {
    doContato.push(`phone_number.ilike.*${digitos}*`);
  }

  const [porTitulo, porContato] = await Promise.all([
    negociosDaOrg(db, organizationId, CAMPOS)
      .filter("title", "imatch", padraoDoTitulo(busca))
      .order("created_at", { ascending: false })
      .limit(NEGOCIOS_POR_BUSCA),
    negociosDaOrg(db, organizationId, CAMPOS_COM_CONTATO)
      .or(doContato.join(","), { referencedTable: "contacts" })
      .order("created_at", { ascending: false })
      .limit(NEGOCIOS_POR_BUSCA),
  ]);
  const erro = porTitulo.error ?? porContato.error;
  if (erro) throw erro;

  const porId = new Map<string, Linha>();
  for (const linha of [...(porTitulo.data ?? []), ...(porContato.data ?? [])] as unknown as Linha[]) {
    porId.set(linha.id, linha);
  }
  return [...porId.values()]
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, NEGOCIOS_POR_BUSCA)
    .map(paraNegocio);
}

/** O negócio de onde a pessoa veio (`?lead_id=`), por mais antigo que seja. */
export async function negocioParaPropostaPorId(
  db: SupabaseClient,
  organizationId: string,
  leadId: string,
): Promise<NegocioParaProposta | null> {
  const { data } = await negociosDaOrg(db, organizationId, CAMPOS).eq("id", leadId).maybeSingle();
  return data ? paraNegocio(data as unknown as Linha) : null;
}

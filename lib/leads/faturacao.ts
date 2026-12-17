/**
 * A FATURAÇÃO DO NEGÓCIO — a quem a venda é faturada e com que dados fiscais
 * (issue #6420, fatia 1).
 *
 * ─── O caso medido ─────────────────────────────────────────────────────────
 *
 * Uma pessoa compra em nome da empresa dela. A fatura tem de sair para a
 * empresa (firma, NIF/NIPC e morada fiscal), e a entrega vai para a morada da
 * pessoa. Até aqui o negócio não tinha onde guardar isso: a saída era escrever
 * os dados fiscais em campos de texto do funil, invisíveis para qualquer régua.
 *
 * ─── Por que a escolha é um campo e não um módulo ──────────────────────────
 *
 * O módulo Empresas (`lib/crm-b2b`) é desenhado para o Brasil (`cnpj`, `state`
 * com 2 letras, enriquecimento pela Receita) e pode estar desligado na
 * instalação. A fatia mínima que o autor pediu — «só o 2, com campos simples
 * (firma, NIF, morada fiscal) no negócio» — vive nas colunas
 * `crm_leads.billing_*` (migration 9752), sem depender do módulo.
 *
 * ─── O país manda no documento ─────────────────────────────────────────────
 *
 * Portugal valida o NIF pelo perfil do país (`lib/legal/perfil-do-pais.ts`,
 * a mesma régua do contato desde a #1033): `DOCUMENTO_PT.valida` confere o
 * dígito de controlo da Autoridade Tributária. O rótulo de tela também vem do
 * perfil: em PT é «NIF/NIPC» (nunca «CNPJ»), no Brasil segue o vocabulário de
 * sempre. Os demais países mantêm o comportamento anterior (sem validação de
 * documento nesta fatia) — o país entra com a sua régua quando o perfil dele
 * for revisado, pela mesma doutrina do #928.
 */
import { z } from "zod";

import type { PerfilDoPais } from "@/lib/legal/perfil-do-pais";

/** Os dois destinos possíveis da fatura. `null`/ausente = o próprio contato (hoje). */
export const DESTINOS_DE_FATURACAO = ["contact", "company"] as const;
export type DestinoDeFaturacao = (typeof DESTINOS_DE_FATURACAO)[number];

/**
 * A forma dos campos de faturação no schema do negócio. Mora aqui, ao lado da
 * régua, para `createLeadSchema` e `updateLeadSchema` espalharem o MESMO shape
 * — duas cópias divergiriam no primeiro campo novo.
 */
export const camposDeFaturacao = {
  /** `contact` = o próprio contato (comportamento de hoje); `company` = os dados abaixo. */
  billing_to: z.enum(DESTINOS_DE_FATURACAO).nullable().optional(),
  /** A firma (razão social / denominação social) da empresa faturada. */
  billing_company_name: z.string().max(200).nullable().optional(),
  /** O NIF/NIPC da empresa. Em PT passa pelo `valida` do perfil do país. */
  billing_tax_id: z.string().max(30).nullable().optional(),
  /** A morada fiscal, quando ela difere da morada de entrega. */
  billing_address: z.string().max(500).nullable().optional(),
  /**
   * `true` = a morada de faturação é a de entrega (a do contato), e
   * `billing_address` fica vazio. `false` = a morada fiscal é a digitada.
   */
  billing_address_same_as_delivery: z.boolean().optional(),
};

/** O recorte de faturação de um negócio (lido do banco ou vindo do corpo). */
export interface FaturacaoDoNegocio {
  billing_to?: DestinoDeFaturacao | null;
  billing_company_name?: string | null;
  billing_tax_id?: string | null;
  billing_address?: string | null;
  billing_address_same_as_delivery?: boolean | null;
}

/** Os campos de faturação que mencionam escrita — usados para decidir se o handler lê o país. */
export const CAMPOS_DE_FATURACAO = [
  "billing_to",
  "billing_company_name",
  "billing_tax_id",
  "billing_address",
  "billing_address_same_as_delivery",
] as const;

/** `true` quando o corpo menciona ao menos um campo de faturação. */
export function mencionaFaturacao(input: object): boolean {
  const registro = input as Record<string, unknown>;
  return CAMPOS_DE_FATURACAO.some((campo) => registro[campo] !== undefined);
}

/**
 * O rótulo de tela do número fiscal da empresa, pelo país da organização.
 *
 * Em Portugal a fatura de empresa usa o NIF/NIPC («NIF/NIPC», como o próprio
 * caso pede — nunca «CNPJ»). No Brasil o vocabulário é o de sempre, o do
 * perfil (`CNPJ`). País novo traz o seu pelo `empresa.rotuloNumero`.
 */
export function rotuloDoNumeroFiscal(perfil: PerfilDoPais): string {
  if (perfil.codigo === "PT") return "NIF/NIPC";
  return perfil.empresa.rotuloNumero;
}

/** A recusa de uma faturação inválida: qual campo e qual frase mostrar. */
export interface RecusaDeFaturacao {
  campo: keyof FaturacaoDoNegocio;
  mensagem: string;
}

/** Texto vazio (nulo, ausente ou só espaços) não preenche campo obrigatório. */
function preenchido(valor: string | null | undefined): boolean {
  return typeof valor === "string" && valor.trim().length > 0;
}

/**
 * A régua da faturação à empresa, pelo perfil do país.
 *
 * `null` = pode gravar. Quando `billing_to` não é `company` nada é exigido: a
 * fatura é do próprio contato, que é o comportamento de hoje e não pode
 * travar um PATCH que só mexe no título.
 *
 * Quando é `company`: firma e NIF/NIPC são obrigatórios; em PT o NIF/NIPC
 * passa pelo `valida` do perfil (a mesma função do contato, #1033); a morada
 * fiscal só é obrigatória quando a pessoa DESMARCA «igual à de entrega».
 *
 * O Brasil não ganha validação de documento nesta fatia (o comportamento de
 * hoje é seguir sem régua de CNPJ no negócio) — a régua local por país entra
 * quando o perfil do país definir a dela.
 */
export function validarFaturacaoDoNegocio(
  perfil: PerfilDoPais,
  dados: FaturacaoDoNegocio,
): RecusaDeFaturacao | null {
  if (dados.billing_to !== "company") return null;

  if (!preenchido(dados.billing_company_name)) {
    return {
      campo: "billing_company_name",
      mensagem: "Informe a firma da empresa para faturar à empresa.",
    };
  }
  if (!preenchido(dados.billing_tax_id)) {
    return {
      campo: "billing_tax_id",
      mensagem: "Informe o NIF/NIPC da empresa para faturar à empresa.",
    };
  }
  if (perfil.codigo === "PT" && !perfil.documento.valida((dados.billing_tax_id ?? "").trim())) {
    return { campo: "billing_tax_id", mensagem: "NIF/NIPC inválido" };
  }
  if (dados.billing_address_same_as_delivery === false && !preenchido(dados.billing_address)) {
    return { campo: "billing_address", mensagem: "Informe a morada fiscal da empresa." };
  }
  return null;
}

/** Os valores do formulário de faturação (strings para os inputs). */
export interface ValoresDeFaturacaoNoFormulario {
  billing_to: DestinoDeFaturacao;
  billing_company_name: string;
  billing_tax_id: string;
  billing_address: string;
  billing_address_same_as_delivery: boolean;
}

/** Lê a faturação GRAVADA para o estado inicial do formulário. */
export function faturacaoParaOFormulario(lead: FaturacaoDoNegocio): ValoresDeFaturacaoNoFormulario {
  return {
    billing_to: lead.billing_to === "company" ? "company" : "contact",
    billing_company_name: lead.billing_company_name ?? "",
    billing_tax_id: lead.billing_tax_id ?? "",
    billing_address: lead.billing_address ?? "",
    billing_address_same_as_delivery: lead.billing_address_same_as_delivery !== false,
  };
}

/**
 * Monta o recorte de faturação que vai no PATCH.
 *
 * Campos da empresa só viajam quando o destino é `company`: trocar para «o
 * próprio contato» limpa o que estava lá, para a próxima leitura não mostrar
 * uma firma que não é a faturada. A morada fiscal também é limpa quando a
 * pessoa marcou «igual à de entrega» — guardar uma morada que não vale é dado
 * órfão.
 */
export function faturacaoParaOPatch(valores: ValoresDeFaturacaoNoFormulario): FaturacaoDoNegocio {
  if (valores.billing_to !== "company") {
    return {
      billing_to: "contact",
      billing_company_name: null,
      billing_tax_id: null,
      billing_address: null,
      billing_address_same_as_delivery: true,
    };
  }
  const texto = (valor: string) => (valor.trim().length > 0 ? valor.trim() : null);
  const mesmaMorada = valores.billing_address_same_as_delivery;
  return {
    billing_to: "company",
    billing_company_name: texto(valores.billing_company_name),
    billing_tax_id: texto(valores.billing_tax_id),
    billing_address: mesmaMorada ? null : texto(valores.billing_address),
    billing_address_same_as_delivery: mesmaMorada,
  };
}

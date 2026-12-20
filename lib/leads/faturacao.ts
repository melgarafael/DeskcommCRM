/**
 * A FATURAÇÃO DO NEGÓCIO — a quem a venda é faturada e com que dados fiscais
 * (issue #6420, fatia 1).
 *
 * ─── O caso medido ─────────────────────────────────────────────────────────
 *
 * Uma pessoa compra em nome da empresa dela. A fatura tem de sair para a
 * empresa (razão social, número fiscal e endereço fiscal), e a entrega vai para
 * o endereço da pessoa. Até aqui o negócio não tinha onde guardar isso: a
 * saída era escrever os dados fiscais em campos de texto do funil, invisíveis
 * para qualquer régua.
 *
 * ─── Módulo opcional, desligado por padrão ─────────────────────────────────
 *
 * A faturação do negócio entra como MÓDULO OPCIONAL da instalação
 * (`faturacao_do_negocio`, ligado em Admin › Sistema), desligado de fábrica: a
 * maioria das instalações não precisa dos campos fiscais no negócio. O código
 * dos campos vive nas colunas `crm_leads.billing_*` (migration 9752) e ganha
 * um portão na tela (`useModulosLigados`) e na API (`moduloLigado` em
 * `lib/faturacao-do-negocio/modulo.ts`), sem depender do módulo Empresas
 * (`lib/crm-b2b`, que é desenhado para o Brasil).
 *
 * ─── O país manda no documento ─────────────────────────────────────────────
 *
 * Portugal valida o NIF pelo perfil do país (`lib/legal/perfil-do-pais.ts`,
 * a mesma régua do contato desde a #1033): `DOCUMENTO_PT.valida` confere o
 * dígito de controlo da Autoridade Tributária. O rótulo de tela também vem do
 * perfil (`empresa.rotuloNumero`): no Brasil é «CNPJ», em Portugal «NIPC» — e
 * o catálogo pt-PT pode mostrar «NIF/NIPC». Nunca um rótulo fixo. Os demais
 * países mantêm o comportamento anterior (sem validação de documento nesta
 * fatia) — o país entra com a sua régua quando o perfil dele for revisado,
 * pela mesma doutrina do #928.
 */
import { z } from "zod";

import type { PerfilDoPais } from "@/lib/legal/perfil-do-pais";

/** O módulo opcional da instalação que liga a faturação do negócio (#6420). */
export const MODULO_FATURACAO_DO_NEGOCIO = "faturacao_do_negocio" as const;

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
  /** A razão social (denominação social) da empresa faturada. */
  billing_company_name: z.string().max(200).nullable().optional(),
  /** O número fiscal da empresa: o rótulo sai do perfil do país (CNPJ/NIPC). Em PT passa pelo `valida`. */
  billing_tax_id: z.string().max(30).nullable().optional(),
  /** O endereço fiscal, quando difere do endereço de entrega. */
  billing_address: z.string().max(500).nullable().optional(),
  /**
   * `true` = o endereço de cobrança é o de entrega (o do contato), e
   * `billing_address` fica vazio. `false` = o endereço fiscal é o digitado.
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
 * Vem do perfil do país (`empresa.rotuloNumero`): no Brasil é «CNPJ», em
 * Portugal «NIPC». Nunca um rótulo fixo: a frase de recusa é a mesma para todo
 * país, e o que muda é o vocabulário de quem lê.
 */
export function rotuloDoNumeroFiscal(perfil: PerfilDoPais): string {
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
 * Quando é `company`: razão social e número fiscal são obrigatórios; em PT o
 * número passa pelo `valida` do perfil (a mesma função do contato, #1033); o
 * endereço fiscal só é obrigatório quando a pessoa DESMARCA «igual ao de
 * entrega».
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

  const rotulo = rotuloDoNumeroFiscal(perfil);
  if (!preenchido(dados.billing_company_name)) {
    return {
      campo: "billing_company_name",
      mensagem: "Informe a razão social da empresa para faturar à empresa.",
    };
  }
  if (!preenchido(dados.billing_tax_id)) {
    return {
      campo: "billing_tax_id",
      mensagem: `Informe o ${rotulo} da empresa para faturar à empresa.`,
    };
  }
  if (perfil.codigo === "PT" && !perfil.documento.valida((dados.billing_tax_id ?? "").trim())) {
    return { campo: "billing_tax_id", mensagem: `${rotulo} inválido` };
  }
  if (dados.billing_address_same_as_delivery === false && !preenchido(dados.billing_address)) {
    return { campo: "billing_address", mensagem: "Informe o endereço fiscal da empresa." };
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

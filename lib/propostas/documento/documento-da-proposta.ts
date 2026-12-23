// lib/propostas/documento/documento-da-proposta.ts
import type { SupabaseClient } from "@supabase/supabase-js";

import { fusoDaOrganizacao } from "../data-no-fuso";
import { resolverModelo, type ModeloResolvido } from "../modelos/resolver";
import { montarDadosDoDocumento, type ContatoParaDocumento, type DadosDaPropostaParaDocumento } from "./montar-dados";
import { lerNegocioDoDocumento } from "./negocio-do-documento";
import { renderizarDocumento, type SecaoRenderizada } from "./renderer";
import { substituirVariaveisEmHtml } from "./variaveis";
import { ondePreencher, rotuloDaVariavel, type OndePreencher } from "./rotulos-das-variaveis";

export interface PropostaParaDocumento extends DadosDaPropostaParaDocumento {
  template_slug: string | null;
  secoes_editadas: unknown;
}

export interface SecaoDoDocumento extends SecaoRenderizada {
  editada: boolean;
}

export interface CampoFaltando {
  caminho: string;
  rotulo: string;
  onde: OndePreencher;
  secoes: string[];
}

export interface DocumentoDaProposta {
  modelo: ModeloResolvido;
  secoes: SecaoDoDocumento[];
  /** Uma entrada por OCORRÊNCIA (a mesma variável em duas seções conta duas). */
  pendencias: string[];
  /** Uma entrada por VARIÁVEL, na ordem em que aparece no documento. */
  camposFaltando: CampoFaltando[];
  htmlRenderizado?: string | null;
}

/** `secoes_editadas` é jsonb sem CHECK: só entra o que for texto. */
export function lerSecoesEditadas(valor: unknown): Record<string, string> {
  if (valor === null || typeof valor !== "object" || Array.isArray(valor)) return {};
  const saida: Record<string, string> = {};
  for (const [chave, texto] of Object.entries(valor as Record<string, unknown>)) {
    if (typeof texto === "string") saida[chave] = texto;
  }
  return saida;
}

const CAMINHOS_DO_TOTAL: ReadonlySet<string> = new Set(["investment.total_formatted", "proposta.total"]);

function camposFaltandoDe(
  secoes: SecaoDoDocumento[],
  rotulosDoNegocio?: Readonly<Record<string, string>>,
): CampoFaltando[] {
  const porCaminho = new Map<string, CampoFaltando>();
  for (const secao of secoes) {
    for (const caminho of secao.faltantes) {
      const existente = porCaminho.get(caminho);
      if (existente) {
        if (!existente.secoes.includes(secao.id)) existente.secoes.push(secao.id);
        continue;
      }
      porCaminho.set(caminho, {
        caminho,
        rotulo: rotuloDaVariavel(caminho, rotulosDoNegocio),
        onde: ondePreencher(caminho),
        secoes: [secao.id],
      });
    }
  }
  return [...porCaminho.values()];
}

/**
 * O ÚNICO lugar que resolve modelo + dados + reescritas + pendências (D1 da
 * spec de 26/09). A rota do documento, a trava de envio, o snapshot e o PDF
 * chamam esta função — antes o cálculo estava copiado em três pontos.
 *
 * É também o único lugar que lê o NEGÓCIO da proposta (#4533): `db` e
 * `organizationId` já estão aqui, e a leitura do card (`crm_leads` +
 * `pipelines.settings.fields`) é de apoio — falhar nela deixa o documento
 * exatamente como era.
 *
 * Não lança para "sem modelo": devolve `null`, e quem chama segue o caminho
 * da proposta sem documento.
 */
export async function montarDocumentoDaProposta(
  db: SupabaseClient,
  organizationId: string,
  proposta: PropostaParaDocumento,
  contato: ContatoParaDocumento | null,
): Promise<DocumentoDaProposta | null> {
  if (!proposta.template_slug) return null;
  const modelo = await resolverModelo(db, organizationId, proposta.template_slug);
  if (!modelo) return null;

  // A leitura do card é de APOIO: `null` (sem `lead_id`, sem linha, banco
  // recusando) devolve o documento de antes, com as três fontes de sempre.
  const [negocio, fuso] = await Promise.all([
    lerNegocioDoDocumento(db, organizationId, proposta.lead_id ?? null, proposta.moeda),
    proposta.valid_until ? fusoDaOrganizacao(db, organizationId) : undefined,
  ]);

  const dados = montarDadosDoDocumento(proposta, contato, negocio?.dados ?? null, fuso);
  const renderizado = renderizarDocumento(modelo, dados);
  const html = modelo.layoutHtml ? substituirVariaveisEmHtml(modelo.layoutHtml, dados) : null;
  const editadas = lerSecoesEditadas(proposta.secoes_editadas);
  // Modelo que dispensa a tabela de itens aceita proposta sem preço: o total
  // não é campo a preencher, e cobrá-lo travaria o envio que o modelo permite.
  const exigido = (caminho: string) => modelo.mostrarItens !== false || !CAMINHOS_DO_TOTAL.has(caminho);
  const faltantesDoHtml = html ? html.faltantes.filter(exigido) : null;
  const secoes: SecaoDoDocumento[] = renderizado.secoes.map((s) =>
    editadas[s.id] !== undefined
      ? { ...s, body: editadas[s.id]!, faltantes: [], editada: true }
      : { ...s, faltantes: s.faltantes.filter(exigido), editada: false },
  );

  return {
    modelo,
    secoes,
    pendencias: faltantesDoHtml ?? secoes.flatMap((s) => s.faltantes),
    camposFaltando: faltantesDoHtml
      ? camposFaltandoDe([{ id: "layout_html", title: "Layout HTML", body: "", faltantes: faltantesDoHtml, editada: false }], negocio?.rotulos)
      : camposFaltandoDe(secoes, negocio?.rotulos),
    htmlRenderizado: html?.textoRenderizado ?? null,
  };
}

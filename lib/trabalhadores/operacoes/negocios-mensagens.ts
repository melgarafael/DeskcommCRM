import { hashDoCorpo } from "@/lib/api/idempotency";
import { STATUS_SAUDAVEL } from "@/lib/channels/health";
import { renderTemplatePreview, type BlocoDaPrevia } from "@/lib/channels/meta/render-template";
import { isStatusSendable } from "@/lib/channels/meta/template-binding";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { midiasDaRespostaRapida } from "@/lib/followup/midia-da-resposta-rapida";
import { idsDeModeloCitados } from "@/lib/followup/modelos-citados";
import { ehMidiaDeAudio, ehMidiaDeVideo } from "@/lib/templates/midias";

import type { CampoDeProposta, ModeloDaSequencia, NumeroDeSaida, SequenciaDaProposta } from "../respostas";
import { lerLinha } from "./crm-comum";
import type { CtxOperacao } from "./tipos";

type Ctx = Pick<CtxOperacao, "admin" | "orgId">;

async function linhasDe<T>(ctx: Ctx, tabela: string, colunas: string, coluna: string, valores: readonly string[]): Promise<T[]> {
  if (valores.length === 0) return [];
  const { data, error } = await ctx.admin.from(tabela).select(colunas).eq("organization_id", ctx.orgId).in(coluna, valores);
  if (error) throw new Error(`${tabela}: ${error.message}`);
  return (data ?? []) as T[];
}

// ── Modelos ──────────────────────────────────────────────────────────────────

interface TextoPronto {
  id: string;
  body: string;
  midias: unknown;
}
interface ModeloDoCanal {
  id: string;
  name: string;
  language: string;
  status: string;
  parameter_format: string;
  components: unknown;
}

const textosDoBloco = (b: BlocoDaPrevia): string[] => [b.cabecalho ?? "", b.corpo];
const botoesDoBloco = (b: BlocoDaPrevia): string[] => b.botoes.map((x) => `[${x.texto}]`);

function doCanal(m: ModeloDoCanal): { texto: string; arquivos: ModeloDaSequencia["arquivos"] } {
  const previa = renderTemplatePreview(m.components, {}, { name: m.name, language: m.language, parameterFormat: m.parameter_format });
  const blocos = [previa, ...previa.cards];
  const partes = [...textosDoBloco(previa), previa.rodape ?? "", ...botoesDoBloco(previa), ...previa.cards.flatMap((c) => [...textosDoBloco(c), ...botoesDoBloco(c)])];
  const formatos = blocos.flatMap((b) => (b.midia ? [b.midia.formato] : []));
  return {
    texto: partes.filter((x) => x !== "").join("\n\n"),
    arquivos: formatos.map((f) => (f === "image" ? "imagem" : f === "video" ? "video" : "arquivo")),
  };
}

/**
 * O texto de cada modelo que a sequência cita e a impressão de todos eles. A versão da sequência não muda depois de
 * publicada, mas o modelo mora fora dela e pode mudar a qualquer hora. `impressao` nula: ela não cita nenhum.
 */
export async function lerModelosCitados(
  ctx: Ctx, grafo: unknown,
): Promise<{ modelos: Record<string, ModeloDaSequencia>; impressao: string | null }> {
  const lido = flowGraphSchema.safeParse(grafo);
  const ids = lido.success ? idsDeModeloCitados(lido.data.nodes).sort() : [];
  if (ids.length === 0) return { modelos: {}, impressao: null };
  const colunas = "id, name, language, status, parameter_format, components";
  const [prontos, citados] = await Promise.all([
    linhasDe<TextoPronto>(ctx, "message_templates", "id, body, midias", "id", ids),
    linhasDe<ModeloDoCanal>(ctx, "meta_templates", colunas, "id", ids),
  ]);
  // Na hora do envio vale a definição do número da conversa, que pode ser outra linha com o mesmo nome e idioma.
  const mesmoNome = (await linhasDe<ModeloDoCanal>(ctx, "meta_templates", colunas, "name", [...new Set(citados.map((m) => m.name))]))
    .filter((m) => citados.some((c) => c.name === m.name && c.language === m.language));
  const porId = <T extends { id: string }>(linhas: T[]) => [...linhas].sort((a, b) => (a.id < b.id ? -1 : 1));

  const modelos: Record<string, ModeloDaSequencia> = {};
  for (const m of citados) {
    const definicoes = porId(mesmoNome.filter((x) => x.name === m.name && x.language === m.language));
    const lidas = definicoes.map(doCanal);
    modelos[m.id] = {
      tipo: "aprovado",
      textos: [...new Set(lidas.map((x) => x.texto))],
      arquivos: [...new Set(lidas.flatMap((x) => x.arquivos))],
      pode_sair: definicoes.some((x) => isStatusSendable(x.status)),
    };
  }
  for (const m of prontos) {
    const midias = midiasDaRespostaRapida(m.midias, ctx.orgId, m.id);
    modelos[m.id] = {
      tipo: "pronto",
      textos: m.body.trim() ? [m.body] : [],
      arquivos: midias.ok ? midias.midias.map((x) => (ehMidiaDeAudio(x) ? "audio" : ehMidiaDeVideo(x) ? "video" : "imagem")) : [],
      pode_sair: midias.ok,
    };
  }
  const conteudo = { ids, prontos: porId(prontos), aprovados: porId(mesmoNome) };
  return { modelos, impressao: hashDoCorpo(JSON.parse(JSON.stringify(conteudo))) };
}

// ── Números ──────────────────────────────────────────────────────────────────

interface Numero {
  id: string;
  nome: string | null;
  telefone: string | null;
  conectado: boolean;
}

export async function lerNumeros(ctx: Ctx, ids: readonly string[]): Promise<Map<string, Numero>> {
  const linhas = await linhasDe<{ id: string; display_name: string | null; phone_number: string | null; status: string; archived_at: string | null }>(
    ctx, "channel_sessions", "id, display_name, phone_number, status, archived_at", "id", [...new Set(ids)],
  );
  return new Map(
    linhas.map((l) => [
      l.id,
      { id: l.id, nome: l.display_name || null, telefone: l.phone_number || null, conectado: l.status === STATUS_SAUDAVEL && l.archived_at === null },
    ]),
  );
}

/** O número como a pessoa vai ver, guardado no item para a aplicação comparar. */
export const retratoDoNumero = (n: Numero | undefined) => (n ? { numero_telefone: n.telefone, numero_conectado: n.conectado } : {});

const soDigitos = (v: unknown) => (typeof v === "string" ? v.replace(/\D/g, "") : "");

/** Outro telefone na mesma conexão, ou a conexão que caiu. A que já estava caída foi mostrada assim, e só muda se o telefone mudar. */
export function numeroMudou(antes: Record<string, unknown> | null, agora: Numero | undefined): boolean {
  // Proposta preparada antes de o retrato existir.
  if (typeof antes?.numero_conectado !== "boolean") return false;
  return !agora || soDigitos(antes.numero_telefone) !== soDigitos(agora.telefone) || (antes.numero_conectado && !agora.conectado);
}

// ── Na tela ──────────────────────────────────────────────────────────────────

export const lerGrafo = async (ctx: Ctx, versao: unknown): Promise<unknown> =>
  typeof versao === "string" ? ((await lerLinha<{ graph: unknown }>(ctx, "followup_flow_versions", versao, "graph"))?.graph ?? null) : null;

/**
 * O que a pessoa lê antes de aprovar. O desenho vem da versão gravada na proposta, que não muda; o texto de modelo só
 * aparece enquanto é o mesmo de quando ela foi preparada.
 */
export async function lerSequenciaDaProposta(
  ctx: Ctx,
  p: { conteudo: unknown; base: Record<string, unknown>; itens: ReadonlyArray<{ antes: Record<string, unknown> | null; depois: Record<string, unknown> }> },
): Promise<SequenciaDaProposta> {
  const canal = (i: (typeof p.itens)[number]) => (typeof i.depois.canal_id === "string" ? i.depois.canal_id : null);
  const canais = [...new Set(p.itens.flatMap((i) => canal(i) ?? []))];
  const [grafo, numeros] = await Promise.all([lerGrafo(ctx, p.base.versao_ativa), lerNumeros(ctx, canais)]);
  const { modelos, impressao } = await lerModelosCitados(ctx, grafo);
  const mudaram = impressao !== (p.base.modelos_de_mensagem ?? null);
  return {
    fluxo_id: (p.conteudo as { fluxo_id: string }).fluxo_id,
    grafo: grafo as CampoDeProposta,
    modelos: mudaram ? {} : modelos,
    modelos_mudaram: mudaram,
    numeros: canais.map((id): NumeroDeSaida => {
      const n = numeros.get(id);
      return {
        id,
        nome: n?.nome ?? null,
        telefone: n?.telefone ?? null,
        conectado: n?.conectado ?? false,
        mudou: p.itens.some((i) => canal(i) === id && numeroMudou(i.antes, n)),
      };
    }),
  };
}

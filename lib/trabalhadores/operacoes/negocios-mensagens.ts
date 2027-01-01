import { hashDoCorpo } from "@/lib/api/idempotency";
import { STATUS_SAUDAVEL } from "@/lib/channels/health";
import { aJanelaRegulatoriaSeAplica } from "@/lib/channels/janela";
import { linhaDoEspelho } from "@/lib/channels/linha-do-espelho";
import { renderTemplatePreview, type BlocoDaPrevia } from "@/lib/channels/meta/render-template";
import { slotKey } from "@/lib/channels/meta/build-components";
import { isStatusSendable } from "@/lib/channels/meta/template-binding";
import { deriveTemplateContract } from "@/lib/channels/meta/template-contract";
import { variavelPreenchivelPeloFluxo, type VariaveisDoModelo } from "@/lib/channels/meta/variaveis-do-fluxo";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { midiasDaRespostaRapida } from "@/lib/followup/midia-da-resposta-rapida";
import { idsDeModeloCitados } from "@/lib/followup/modelos-citados";
import { ehMidiaDeAudio, ehMidiaDeVideo } from "@/lib/templates/midias";

import type { CampoDeProposta, ModeloDoPasso, NumeroDeSaida, SaidaDoModelo, SequenciaDaProposta } from "../respostas";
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
  name: string;
  language: string;
  status: string;
  parameter_format: string;
  components: unknown;
}

const textosDoBloco = (b: BlocoDaPrevia): string[] => [b.cabecalho ?? "", b.corpo];
const botoesDoBloco = (b: BlocoDaPrevia): string[] => b.botoes.map((x) => [`[${x.texto}]`, x.url ?? x.telefone ?? ""].join(" ").trim());
/** O exemplo só serve à aprovação do modelo: não chega ao cliente. */
const semExemplos = (components: unknown): unknown => JSON.parse(JSON.stringify(components ?? null, (chave, v) => (chave === "example" ? undefined : v)));

function doCanal(m: ModeloDoCanal): { texto: string; arquivos: SaidaDoModelo["arquivos"] } {
  const previa = renderTemplatePreview(m.components, {}, { name: m.name, language: m.language, parameterFormat: m.parameter_format });
  const blocos = [previa, ...previa.cards];
  const partes = [...textosDoBloco(previa), previa.rodape ?? "", ...botoesDoBloco(previa), ...previa.cards.flatMap((c) => [...textosDoBloco(c), ...botoesDoBloco(c)])];
  const formatos = blocos.flatMap((b) => (b.midia ? [b.midia.formato] : []));
  return {
    texto: partes.filter((x) => x !== "").join("\n\n"),
    arquivos: formatos.map((f) => (f === "image" ? "imagem" : f === "video" ? "video" : "arquivo")),
  };
}

type ModeloDeUmPasso = Omit<SaidaDoModelo, "canais"> & { tipo: ModeloDoPasso["tipo"]; marca: unknown };

/** O que o motor faria com o modelo deste passo neste número: as mesmas recusas, na mesma ordem de `resolveModeloAprovado`. */
function aprovadoNoNumero(m: ModeloDoCanal | null, origens: VariaveisDoModelo | undefined): ModeloDeUmPasso {
  const nada = { tipo: "aprovado" as const, texto: "", arquivos: [], usa_cadastro: false, marca: null };
  if (!m) return { ...nada, recusa: "fora_do_numero" };
  const { slots } = deriveTemplateContract({
    name: m.name, language: m.language, parameter_format: m.parameter_format, components: m.components as never,
  });
  const recusa = !isStatusSendable(m.status)
    ? "nao_liberado"
    : slots.some((s) => !variavelPreenchivelPeloFluxo(s))
      ? "pede_arquivo_ou_link"
      : slots.some((s) => !origens?.[slotKey(s.address, s.key)])
        ? "variavel_sem_origem"
        : null;
  return { ...nada, ...doCanal(m), recusa, usa_cadastro: slots.length > 0, marca: [m.status, m.parameter_format, semExemplos(m.components)] };
}

/**
 * O modelo de cada passo, como sai por cada número do lote, e a impressão do que é mostrado, por número. O modelo mora
 * fora da versão da sequência e pode mudar a qualquer hora. `impressoes` nula: a sequência não cita nenhum.
 */
export async function lerModelosDosPassos(
  ctx: Ctx, grafo: unknown, canais: readonly string[],
): Promise<{ modelos: Record<string, ModeloDoPasso>; impressoes: Record<string, string> | null }> {
  const lido = flowGraphSchema.safeParse(grafo);
  const ids = lido.success ? idsDeModeloCitados(lido.data.nodes) : [];
  if (!lido.success || ids.length === 0) return { modelos: {}, impressoes: null };
  const [prontos, citados, sessoes] = await Promise.all([
    linhasDe<TextoPronto>(ctx, "message_templates", "id, body, midias", "id", ids),
    linhasDe<{ id: string; name: string; language: string }>(ctx, "meta_templates", "id, name, language", "id", ids),
    linhasDe<{ id: string; provider: string | null }>(ctx, "channel_sessions", "id, provider", "id", canais),
  ]);
  const definicoes = new Map<string, ModeloDoCanal | null>();
  for (const canal of canais) {
    for (const c of citados) {
      const r = await linhaDoEspelho<ModeloDoCanal>(ctx.admin, "name, language, status, parameter_format, components", {
        organizationId: ctx.orgId, name: c.name, language: c.language, channelSessionId: canal,
      });
      if (r.error) throw new Error(`meta_templates: ${r.error.message}`);
      definicoes.set(`${canal}|${c.id}`, r.data);
    }
  }
  const noNumero = (id: string, canal: string, origens: VariaveisDoModelo | undefined, soAprovado: boolean): ModeloDeUmPasso => {
    const pronto = soAprovado ? undefined : prontos.find((m) => m.id === id);
    const midias = pronto && midiasDaRespostaRapida(pronto.midias, ctx.orgId, id);
    if (pronto && midias && (!midias.ok || pronto.body || midias.midias.length > 0)) {
      return {
        tipo: "pronto",
        texto: pronto.body,
        arquivos: midias.ok ? midias.midias.map((x) => (ehMidiaDeAudio(x) ? "audio" : ehMidiaDeVideo(x) ? "video" : "imagem")) : [],
        recusa: midias.ok ? null : "arquivo_recusado",
        usa_cadastro: false,
        // Trocar a imagem por outra não muda o que a tela escreve, mas muda o que o cliente recebe.
        marca: pronto.midias,
      };
    }
    if (citados.some((m) => m.id === id)) return aprovadoNoNumero(definicoes.get(`${canal}|${id}`) ?? null, origens);
    return { tipo: "aprovado", texto: "", arquivos: [], recusa: "nao_existe", usa_cadastro: false, marca: null };
  };

  const modelos: Record<string, ModeloDoPasso> = {};
  const mostrado: Record<string, unknown[]> = Object.fromEntries(canais.map((c) => [c, []]));
  for (const n of lido.data.nodes) {
    if (n.type !== "action" || n.config.mode === "text") continue;
    const c = n.config;
    const id = c.mode === "template" ? c.template_id : c.fallback_template_id;
    if (!id) continue;
    const saidas = new Map<string, SaidaDoModelo>();
    let tipo: ModeloDoPasso["tipo"] = "aprovado";
    for (const canal of canais) {
      // O plano B da IA só entra onde há janela de 24 horas, e não tem de onde tirar variável.
      if (c.mode === "ai_message" && !aJanelaRegulatoriaSeAplica(sessoes.find((x) => x.id === canal)?.provider ?? null)) continue;
      const { marca, tipo: deste, ...saida } = noNumero(id, canal, c.mode === "template" ? c.template_values : undefined, c.mode === "ai_message");
      tipo = deste;
      mostrado[canal]!.push([n.id, deste, saida, marca]);
      const igual = JSON.stringify(saida);
      saidas.set(igual, { ...saida, canais: [...(saidas.get(igual)?.canais ?? []), canal] });
    }
    modelos[n.id] = { tipo, saidas: [...saidas.values()] };
  }
  return { modelos, impressoes: Object.fromEntries(Object.entries(mostrado).map(([canal, x]) => [canal, hashDoCorpo(JSON.parse(JSON.stringify(x)))])) };
}

// ── Números ──────────────────────────────────────────────────────────────────

interface Numero {
  id: string;
  nome: string | null;
  telefone: string | null;
  conectado: boolean;
  so_modelo_apos_24h: boolean;
}

export async function lerNumeros(ctx: Ctx, ids: readonly string[]): Promise<Map<string, Numero>> {
  const linhas = await linhasDe<{ id: string; display_name: string | null; phone_number: string | null; status: string; archived_at: string | null; provider: string | null }>(
    ctx, "channel_sessions", "id, display_name, phone_number, status, archived_at, provider", "id", [...new Set(ids)],
  );
  return new Map(
    linhas.map((l) => [
      l.id,
      {
        id: l.id, nome: l.display_name || null, telefone: l.phone_number || null,
        conectado: l.status === STATUS_SAUDAVEL && l.archived_at === null, so_modelo_apos_24h: aJanelaRegulatoriaSeAplica(l.provider),
      },
    ]),
  );
}

/** O número como a pessoa vai ver, guardado no item para a aplicação comparar. */
export const retratoDoNumero = (n: Numero | undefined) => (n ? { numero_telefone: n.telefone, numero_conectado: n.conectado } : {});

const soDigitos = (v: unknown) => (typeof v === "string" ? v.replace(/\D/g, "") : "");

/**
 * Outro telefone na mesma conexão, ou a conexão que caiu. Telefone que ainda não se sabia e passou a aparecer não é troca.
 * A conexão que já estava caída foi mostrada assim, e só muda se o telefone mudar.
 */
export function numeroMudou(antes: Record<string, unknown> | null, agora: Numero | undefined): boolean {
  // Proposta preparada antes de o retrato existir.
  if (typeof antes?.numero_conectado !== "boolean") return false;
  const telefone = soDigitos(antes.numero_telefone);
  return !agora || (telefone !== "" && telefone !== soDigitos(agora.telefone)) || (antes.numero_conectado && !agora.conectado);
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
): Promise<Omit<SequenciaDaProposta, "apresentacao">> {
  const canal = (i: (typeof p.itens)[number]) => (typeof i.depois.canal_id === "string" ? i.depois.canal_id : null);
  const canais = [...new Set(p.itens.flatMap((i) => canal(i) ?? []))];
  const [grafo, numeros] = await Promise.all([lerGrafo(ctx, p.base.versao_ativa), lerNumeros(ctx, canais)]);
  const { modelos, impressoes } = await lerModelosDosPassos(ctx, grafo, canais);
  const vistas = p.base.modelos_de_mensagem as Record<string, string> | undefined;
  const estado = !impressoes ? "iguais" : !vistas ? "sem_registro" : canais.every((c) => vistas[c] === impressoes[c]) ? "iguais" : "mudaram";
  return {
    fluxo_id: (p.conteudo as { fluxo_id: string }).fluxo_id,
    grafo: grafo as CampoDeProposta,
    modelos: estado === "iguais" ? modelos : {},
    estado_dos_modelos: estado,
    numeros: canais.map((id): NumeroDeSaida => {
      const n = numeros.get(id);
      return {
        id,
        nome: n?.nome ?? null,
        telefone: n?.telefone ?? null,
        conectado: n?.conectado ?? false,
        so_modelo_apos_24h: n?.so_modelo_apos_24h ?? false,
        mudou: p.itens.some((i) => canal(i) === id && numeroMudou(i.antes, n)),
      };
    }),
  };
}

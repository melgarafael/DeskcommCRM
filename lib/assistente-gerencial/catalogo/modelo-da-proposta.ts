import "server-only";
import { randomUUID } from "node:crypto";
import type { Json } from "@/lib/database.types";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { definirCaminho } from "@/lib/propostas/briefing-caminho";
import { ondePreencher, rotuloDaVariavel } from "@/lib/propostas/documento/rotulos-das-variaveis";
import { extrairVariaveis } from "@/lib/propostas/documento/variaveis";
import { listarModelosAtivos } from "@/lib/propostas/modelos/catalogo-da-organizacao";
import { resolverModelo } from "@/lib/propostas/modelos/resolver";
import type { Cadastro, PassoCadastro } from "./cadastro-comercial-schema";
import { Impedimento, mudou, type ContextoPlano } from "./preparar-plano";

type Documento = NonNullable<Extract<Cadastro, { tipo: "proposta" }>["documento"]>;
type Modelo = NonNullable<PassoCadastro["modelo"]>;
export type ModelosConsultados = Map<string, Modelo>;

// Só o servidor conhece a versão e o conteúdo consultados. Nunca se aceita
// uma versão indicada pelo modelo de linguagem, nem HTML ou texto de seção.
async function lerModelo(c: ContextoPlano, slug: string) {
  const ativos = await listarModelosAtivos(c.db, c.org, true);
  const ativo = ativos.find((m) => m.slug === slug);
  if (!ativo) throw new Impedimento("Consulte um modelo ativo de proposta.");
  const m = await resolverModelo(c.db, c.org, slug, true);
  if (
    !m ||
    ativo.version !== m.version ||
    (ativo.origem === "plataforma") !== (m.origem === "base")
  )
    throw new Impedimento(mudou);
  const campos = new Map<string, string>();
  for (const s of m.sections) {
    for (const caminho of extrairVariaveis(s.body)) {
      // A mesma porta do editor. O aceite do cliente pertence à conversa
      // de atendimento e nunca pode ser escrito pelo operador como variável.
      const partes = caminho.split(".");
      if (
        ondePreencher(caminho) !== "briefing" ||
        partes.length > 12 ||
        caminho.length > 160 ||
        partes.some((p) => !p || Object.hasOwn(Object.prototype, p) || p === "prototype") ||
        ["nucleo", "confirmacao", "schedule", "numero", "escopo"].includes(partes[0]!) ||
        caminho === "client" ||
        caminho === "commercial_terms"
      )
        continue;
      campos.set(caminho, rotuloDaVariavel(caminho));
    }
  }
  const modelo: Modelo = { slug, nome: ativo.nome, versao: m.version, assinatura: hashDoCorpo(m) };
  return { modelo, campos };
}

export async function consultarDocumentoDaProposta(
  c: ContextoPlano,
  slug: string,
  fontes: ModelosConsultados,
) {
  const { modelo, campos } = await lerModelo(c, slug);
  const referencia = randomUUID();
  fontes.set(referencia, modelo);
  return {
    referencia,
    versao: modelo.versao,
    campos_editaveis: [...campos].map(([campo, rotulo]) => ({ campo, rotulo })),
  };
}

export async function conferirModelo(c: ContextoPlano, doc: Documento, esperado?: Modelo) {
  if (doc.referencia === null) {
    if (esperado || doc.campos.length)
      throw new Impedimento("Consulte o modelo antes de preencher os campos do documento.");
    if (!doc.nucleo && !doc.escopo && !doc.pagamento && !doc.prazo_dias_uteis)
      throw new Impedimento("Informe o que deseja acrescentar ao rascunho.");
    return undefined;
  }
  if (!esperado)
    throw new Impedimento("Consulte o modelo da proposta novamente antes de preparar o rascunho.");
  const { modelo, campos } = await lerModelo(c, esperado.slug);
  if (hashDoCorpo(modelo) !== hashDoCorpo(esperado)) throw new Impedimento(mudou);
  const usados: string[] = [];
  for (const { campo } of doc.campos) {
    if (
      !campos.has(campo) ||
      usados.some((k) => k === campo || k.startsWith(campo + ".") || campo.startsWith(k + "."))
    )
      throw new Impedimento("Confira os campos editáveis do modelo e informe cada valor uma vez.");
    usados.push(campo);
  }
  return modelo;
}

export function colunasDoDocumento(p: PassoCadastro) {
  if (p.cadastro.tipo !== "proposta" || !p.cadastro.documento) return;
  const doc = p.cadastro.documento;
  if (Boolean(doc.referencia) !== Boolean(p.modelo)) throw new Impedimento(mudou);
  let briefing: Record<string, unknown> = {
    ...(doc.nucleo && { nucleo: doc.nucleo }),
    ...(doc.escopo && { escopo: doc.escopo }),
  };
  for (const { campo, valor } of doc.campos) briefing = definirCaminho(briefing, campo, valor);
  return {
    template_slug: p.modelo?.slug ?? null,
    template_version: p.modelo?.versao ?? null,
    pagamento: doc.pagamento,
    prazo_dias_uteis: doc.prazo_dias_uteis,
    briefing_json: Object.keys(briefing).length ? (briefing as Json) : null,
  };
}

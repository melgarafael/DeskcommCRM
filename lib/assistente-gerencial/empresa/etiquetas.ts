import "server-only";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { GET, POST } from "@/app/api/v1/tags/vocabulario/route";
import { tagsPageResultSchema, corDeEtiquetaSchema } from "@/lib/schemas/tags";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { Impedimento, mudou } from "../catalogo/preparar-plano";
import { assinarPlano } from "../assinatura-do-plano";
import { telasDaSessao, type Sessao } from "./acesso";
import {
  pedidoDeEtiquetas,
  type Etiqueta,
  type PedidoDeEtiquetas,
  consultarEtiquetas,
} from "./etiquetas-schema";
const url = "http://localhost/api/v1/tags/vocabulario";
const mensagem =
  "Não consegui conferir o vocabulário de etiquetas. Confira a tela de Tags e suas permissões.";
async function ler(c: Sessao) {
  if (!(await telasDaSessao(c)).has("/app/settings/tags")) throw new Impedimento(mensagem);
  const res = await GET(new NextRequest(url, { headers: { "x-expected-organization-id": c.org } }));
  if (!res.ok) throw new Impedimento(mensagem);
  const { data, meta } = await res.json();
  const l = tagsPageResultSchema.safeParse({ total: meta?.total, items: data });
  if (!l.success || l.data.total !== l.data.items.length) throw new Impedimento(mensagem);
  return l.data.items;
}
export function identificar(itens: Awaited<ReturnType<typeof ler>>, nome: string) {
  const lista = itens.filter((x) => x.tag.trim().toLowerCase() === nome.trim().toLowerCase());
  if (lista.length > 1)
    throw new Impedimento(
      "Há etiquetas que diferem só por espaços ou maiúsculas. Confira os usos na tela de Tags.",
    );
  const x = lista[0];
  if (!x) return null;
  return {
    nome: x.tag,
    cor: x.cor,
    contatos: x.uso_em_contatos,
    negocios: x.uso_em_leads,
    conversas: x.uso_em_conversas,
    regras: x.em_regras,
    no_vocabulario: x.no_vocabulario,
  };
}
export async function impacto(c: Sessao, nomes: string[]) {
  const lista = await ler(c);
  return consultarEtiquetas.parse({ nomes }).nomes.map((nome, i) => {
    const x = identificar(lista, nome);
    return {
      ordem: i + 1,
      existe: !!x,
      ...(x
        ? {
            contatos: x.contatos,
            negocios: x.negocios,
            conversas: x.conversas,
            regras: x.regras,
            no_vocabulario: x.no_vocabulario,
          }
        : {}),
    };
  });
}
export async function proporEtiquetas(c: Sessao, pedido: PedidoDeEtiquetas) {
  const { etiquetas } = pedidoDeEtiquetas.parse(pedido);
  const itens = await ler(c);
  const passos = etiquetas.map(({ nome, cor }): Etiqueta => {
    const x = identificar(itens, nome);
    if (x && cor && x.cor?.toLowerCase() !== cor.toLowerCase())
      throw new Impedimento("Já existe uma etiqueta com outra cor. Quer manter a cor atual?");
    return {
      tipo: "etiqueta",
      id: randomUUID(),
      instante: new Date().toISOString(),
      modo: x ? "usar" : "criar",
      nome: x?.nome ?? nome,
      cor: x ? x.cor : corDeEtiquetaSchema.parse(cor ?? "#0d9488"),
      base: hashDoCorpo({ x }),
    };
  });
  return assinarPlano({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    fuso: "UTC",
    publico: null,
    conferidos: [],
    passos,
    vence: new Date(Date.now() + 900000).toISOString(),
  });
}
export async function revisarEtiqueta(c: Sessao, p: Etiqueta, incerto: boolean) {
  const x = identificar(await ler(c), p.nome);
  if (hashDoCorpo({ x }) === p.base) return;
  if (incerto && p.modo === "criar" && x?.no_vocabulario && x.nome === p.nome && x.cor === p.cor)
    return;
  throw new Impedimento(mudou);
}
export async function criarEtiqueta(c: Sessao, p: Etiqueta, antes: () => Promise<void>) {
  await revisarEtiqueta(c, p, false);
  if (p.modo === "usar") return;
  await antes();
  const res = await POST(
    new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-expected-organization-id": c.org },
      body: JSON.stringify({ acao: "criar", tag: p.nome, cor: p.cor }),
    }),
  );
  if (!res.ok) throw new Impedimento(res.status === 409 ? mudou : mensagem);
}
export async function conferirEtiqueta(c: Sessao, p: Etiqueta) {
  const x = identificar(await ler(c), p.nome);
  if (
    !x ||
    x.nome !== p.nome ||
    x.cor !== p.cor ||
    (p.modo === "criar" ? !x.no_vocabulario : hashDoCorpo({ x }) !== p.base)
  )
    throw new Impedimento(mudou);
  return { id: p.id, versao: p.instante, estado: hashDoCorpo({ x }) };
}

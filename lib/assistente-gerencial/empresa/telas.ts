import "server-only";
import { periodoPassaDoTeto } from "@/lib/relatorios/janela";
import { destinoDaEmpresa } from "./destino";
import { z } from "zod";
import { NAV_CATALOG, type NavMetadata } from "@/lib/navigation/catalogo";
import { roleAtLeast } from "@/lib/auth/types";
import { contextoDaSessao, type Sessao } from "./acesso";
import { fontes, consultarAreas, type consultaDeAreas } from "./leituras";
import { paineis, consultarPainel, type Painel } from "./paineis";
import { telasDosAjustes } from "./schema";

const periodo = z
  .strictObject({ de: z.iso.date(), ate: z.iso.date() })
  .refine((p) => p.de <= p.ate && !periodoPassaDoTeto(p.de, p.ate));
export const pedidoDeTelas = z
  .strictObject({
    titular: z.string().trim().min(2).max(160).optional(),
    periodo: periodo.optional(),
    telas: z.array(z.string().trim().min(2).max(100)).min(1).max(6),
  })
  .refine(
    (p) =>
      !p.titular || (!p.periodo && p.telas.length === 1 && p.telas[0] === "/app/lgpd/requests"),
  );
const chave = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]/g, "");
const nomesDeUso = new Map<string, string>([
  ["relatoriododia", paineis.relatorios_diarios],
  ["relatoriodiario", paineis.relatorios_diarios],
  ["relatoriosdiarios", paineis.relatorios_diarios],
  ["paineldevendas", paineis.vendas_do_mes],
  ["metas", paineis.metas_do_mes],
  ["origemdosnegocios", paineis.origens_dos_negocios],
  ["materiais", paineis.materiais],
  ["modulos", paineis.modulos_da_empresa],
]);
type Area = z.infer<typeof consultaDeAreas>["areas"][number];
const origens = new Map<string, Area[]>();
for (const [area, f] of Object.entries(fontes))
  origens.set(f.tela, [...(origens.get(f.tela) ?? []), area as Area]);
for (const area of ["loja_integrada", "nuvemshop", "yampi"] as const)
  origens.set("/app/integrations/" + area.replace("_", "-"), [area]);
type Contexto = Awaited<ReturnType<typeof contextoDaSessao>>;
export function localizarTela(
  pedido: string,
  ctx: Pick<Contexto, "telas" | "modulos" | "capacidades" | "papel">,
) {
  const opcoes: readonly NavMetadata[] = NAV_CATALOG;
  const nome = pedido.includes("/") ? "" : chave(pedido);
  const alternativa = nomesDeUso.get(nome);
  const candidatas = opcoes.filter(
    (t) =>
      destinoDaEmpresa(t.href) &&
      (pedido === t.href || (nome !== "" && (nome === chave(t.label) || alternativa === t.href))),
  );
  const permitidas = candidatas.filter(
    (t) => !t.agenciaOnly && roleAtLeast(ctx.papel, t.minRole ?? "viewer"),
  );
  if (!permitidas.length) return { estado: "sem_acesso_ou_nao_encontrada" } as const;
  if (permitidas.length > 1)
    return {
      estado: "escolher_tela",
      opcoes: permitidas
        .filter((t) => ctx.telas.has(t.href))
        .map((t) => ({ nome: t.label, secao: t.section, caminho: t.href })),
    } as const;
  const [t] = permitidas;
  if (!t || !ctx.telas.has(t.href)) {
    if (t?.modulo && !ctx.modulos.includes(t.modulo))
      return { estado: "modulo_indisponivel" } as const;
    if (t?.capacidade && !ctx.capacidades.includes(t.capacidade))
      return { estado: "recurso_indisponivel_na_empresa" } as const;
    return { estado: "fora_da_interface" } as const;
  }
  return {
    estado: "visivel",
    nome: t.label,
    caminho: t.href,
    finalidade: t.description,
    consultas: origens.get(t.href) ?? [],
    preferencias: Object.entries(telasDosAjustes)
      .filter(([, caminho]) => caminho === t.href)
      .map(([grupo]) => grupo),
  } as const;
}
export async function conferirTelas(c: Sessao, pedido: z.infer<typeof pedidoDeTelas>, texto = "") {
  const { telas: nomes, periodo: intervalo, titular } = pedidoDeTelas.parse(pedido);
  const ctx = await contextoDaSessao(c);
  const telas = nomes.map((n) => localizarTela(n, ctx));
  if (titular) {
    const t = telas[0]!;
    if (t.estado !== "visivel") return [{ ...t, ordem: 1 }];
    const { consultarTitular } = await import("./titular");
    const leitura = await consultarTitular(c, titular, texto);
    return [{ ...t, ordem: 1, leituras: [leitura] }];
  }
  const areas = intervalo
    ? []
    : [...new Set(telas.flatMap((t) => (t.estado === "visivel" ? t.consultas : [])))];
  const medidas: Awaited<ReturnType<typeof consultarAreas>> = [];
  for (let i = 0; i < areas.length; i += 6)
    medidas.push(...(await consultarAreas(c, { areas: areas.slice(i, i + 6) })));
  const adicionais = new Map<string, Awaited<ReturnType<typeof consultarPainel>>>();
  for (const [area, caminho] of Object.entries(paineis))
    if (telas.some((t) => t.estado === "visivel" && t.caminho === caminho))
      adicionais.set(caminho, await consultarPainel(c, area as Painel, ctx, intervalo));
  return telas.map((t, i) =>
    t.estado === "visivel"
      ? {
          ...t,
          ordem: i + 1,
          ...(intervalo && !adicionais.has(t.caminho) && { limite: "periodo_indisponivel" }),
          leituras: [
            ...medidas.filter((x) => t.consultas.includes(x.area)),
            ...(adicionais.has(t.caminho) ? [adicionais.get(t.caminho)!] : []),
          ],
        }
      : { ...t, ordem: i + 1 },
  );
}

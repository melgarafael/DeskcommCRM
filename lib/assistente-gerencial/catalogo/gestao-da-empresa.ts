import "server-only";
import { requireRole } from "@/lib/auth/require-role";
import { isConfigured as lojaConfigurada } from "@/lib/nuvemshop/config";
import { NextRequest } from "next/server";
import { z } from "zod";
import { GET as contatosNovos } from "@/app/api/v1/metrics/contatos-novos/route";
import { janelaDoDesempenho } from "@/lib/metrics/periodo-do-desempenho";
import { fusoUtilizavel } from "@/lib/tempo/fusos";
import { acesso, Impedimento, type ContextoPlano } from "./preparar-plano";
import { setoresDaEmpresa } from "./setor-da-equipe";
import type { leituraDeGestao } from "./gestao-da-empresa-schema";
import { createAdminClient } from "@/lib/supabase/admin";

import { indicadoresDoOperador } from "./indicadores-do-operador";
import { consultarEquipe, consultarPrivacidade } from "./equipe-e-privacidade";

export const nomesDaGestao = {
  contagem_de_negocios: "Abrir funil",
  previsao: "Abrir funil",
  risco: "Radar",
  equipe: "Equipe",
  privacidade: "Solicitações LGPD",
  setores: "Equipe",
  contatos_novos: "Desempenho",
  loja_nuvemshop: "Nuvemshop",
  recursos_opcionais: "Recursos opcionais",
} satisfies Record<z.infer<typeof leituraDeGestao>["area"], string>;

const telas = {
  contagem_de_negocios: "/app/kanban",
  previsao: "/app/kanban",
  risco: "/app/radar",
  equipe: "/app/team",
  privacidade: "/app/lgpd/requests",
  contatos_novos: "/app/metrics",
  loja_nuvemshop: "/app/integrations/nuvemshop",
  setores: "/app/team",
  recursos_opcionais: "/app/settings/recursos",
} as const;
const resumo = z.object({
  total: z.number(),
  com_anuncio: z.number(),
  sem_anuncio: z.number(),
  anuncios: z.array(
    z.object({ titulo: z.string().nullable(), ad_id: z.string().nullable(), total: z.number() }),
  ),
});
export async function consultarGestao(
  c: ContextoPlano,
  p: z.infer<typeof leituraDeGestao>,
  visiveis: readonly string[],
) {
  const tela = telas[p.area];
  if (!visiveis.includes(tela)) throw new Impedimento("Sem permissão para esta operação.");
  if (p.area === "previsao" || p.area === "contagem_de_negocios" || p.area === "risco")
    return { tela, ...(await indicadoresDoOperador(c, p)) };
  if (p.area === "equipe") return { tela, ...(await consultarEquipe(c, p.nome)) };
  if (p.area === "privacidade")
    return { tela, ...(await consultarPrivacidade(c, p.pessoa, visiveis)) };
  if (p.area === "loja_nuvemshop") {
    const a = await requireRole("admin", {
      requestId: c.requestId,
      resource: "tenant_integrations",
    });
    if (!a.ok || a.org.orgId !== c.org || a.user.id !== c.usuario)
      throw new Impedimento("Sem permissão para esta operação.");
    if (!lojaConfigurada()) return { tela, estado: "indisponivel_na_instalacao" };
    const { data } = await createAdminClient()
      .from("tenant_integrations")
      .select("status,last_sync_at")
      .eq("organization_id", c.org)
      .eq("provider", "nuvemshop")
      .maybeSingle()
      .throwOnError();
    return {
      tela,
      estado: data?.status ?? "sem_conexao",
      ultima_sincronizacao: data?.last_sync_at ?? null,
    };
  }
  if (p.area === "setores") {
    const rows = await setoresDaEmpresa(c, { nome: p.nome });
    return {
      tela,
      setores: rows.slice(0, 20).map((s) => ({ nome: s.name, descricao: s.description })),
      parcial: rows.length > 20,
    };
  }
  if (p.area === "recursos_opcionais") {
    await acesso(c, "recursos_opcionais");
    const { MODULOS_DA_EMPRESA, RECURSOS_OPCIONAIS, estadoDoRecurso } =
      await import("@/lib/recursos-opcionais/catalogo");
    const { fontesDaEmpresa } = await import("@/lib/recursos-opcionais/estado");
    const normal = (s: string) =>
      s
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
    const termo = normal(p.busca);
    const recursos = [
      ...MODULOS_DA_EMPRESA,
      ...RECURSOS_OPCIONAIS.filter((r) => r.nivel === "organizacao" || r.nivel === "agente"),
    ].filter((r) => normal(r.nome).includes(termo) || normal(r.id).includes(termo));
    const fontes = await fontesDaEmpresa(createAdminClient(), c.org);
    return {
      tela,
      recursos: recursos.slice(0, 20).map((r) => ({
        nome: r.nome,
        funcao: r.oQueFaz,
        nivel: r.nivel,
        estado:
          r.modulo && !fontes.modulos?.includes(r.modulo)
            ? "indisponivel"
            : estadoDoRecurso(r, fontes),
        quem_decide: r.quemDecide,
      })),
      parcial: recursos.length > 20,
    };
  }
  await acesso(c, "metrics");
  const { data } = await c.db
    .from("organizations")
    .select("timezone")
    .eq("id", c.org)
    .single()
    .throwOnError();
  const fuso = fusoUtilizavel(data.timezone);
  const j = janelaDoDesempenho(p, fuso);
  if (!("janela" in j)) throw new Impedimento("Informe um período válido de até 90 dias.");
  const url = new URL("http://localhost/api/v1/metrics/contatos-novos");
  url.search = new URLSearchParams({ from: j.janela.from, to: j.janela.to }).toString();
  const res = await contatosNovos(new NextRequest(url));
  if (!res.ok)
    throw new Impedimento(
      res.status === 422
        ? "Escolha um período menor para medir todos os contatos."
        : "O relatório de contatos novos está indisponível.",
    );
  const resultado = resumo.parse((await res.json()).data);
  return {
    tela,
    de: p.de,
    ate: p.ate,
    fuso,
    janela: j.janela,
    origem: "Ficha criada no período. Anúncio atribuído pelo primeiro toque registrado.",
    ...resultado,
    anuncios: resultado.anuncios.slice(0, 20),
    anuncios_omitidos: Math.max(0, resultado.anuncios.length - 20),
  };
}

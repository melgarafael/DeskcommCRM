import "server-only";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { assinarPlano } from "../assinatura-do-plano";
import { Impedimento, mudou } from "../catalogo/preparar-plano";
import { telasDaSessao, type Sessao } from "./acesso";
import {
  campos,
  telasDosAjustes,
  pedidoDeAjustes,
  type Ajuste,
  type Grupo,
  type Campo,
  type PedidoDeAjustes,
} from "./schema";

// Importações literais. O modelo nunca escolhe uma URL, verbo, cabeçalho ou corpo HTTP.
import { nativa } from "./preferencias-nativas-schema";
function exigeAdmin(g: Grupo) {
  return g === "cadastro" || nativa(g) || rotas[g].admin;
}
const rotas = {
  espera: {
    rota: "agenda/lista-de-espera",
    sub: "config",
    admin: false,
    abrir: () => import("@/app/api/v1/agenda/lista-de-espera/route"),
  },
  assinatura: {
    rota: "settings/assinatura",
    sub: "",
    admin: false,
    abrir: () => import("@/app/api/v1/settings/assinatura/route"),
  },
  atendimento: {
    rota: "settings/atendimento",
    sub: "satisfacao",
    admin: true,
    abrir: () => import("@/app/api/v1/settings/atendimento/route"),
  },
  agenda: {
    rota: "agenda/configuracao",
    sub: "",
    admin: false,
    abrir: () => import("@/app/api/v1/agenda/configuracao/route"),
  },
  campanhas: {
    rota: "settings/campanhas",
    sub: "configuracao",
    admin: false,
    abrir: () => import("@/app/api/v1/settings/campanhas/route"),
  },
  propostas: {
    rota: "settings/proposals",
    sub: "",
    admin: false,
    abrir: () => import("@/app/api/v1/settings/proposals/route"),
  },
  operacao: {
    rota: "operacao/configuracao",
    sub: "relatorio",
    admin: true,
    abrir: () => import("@/app/api/v1/operacao/configuracao/route"),
  },
  atrito: {
    rota: "metrics/atrito",
    sub: "regua",
    admin: false,
    abrir: () => import("@/app/api/v1/metrics/atrito/route"),
  },
  orcamento: {
    rota: "ai/budget",
    sub: "",
    admin: true,
    abrir: () => import("@/app/api/v1/ai/budget/route"),
  },
} as const;
const registro = z.record(z.string(), z.unknown());
type Bloco = z.infer<typeof registro>;
const indisponivel =
  "Não consegui conferir esta configuração. Confira o acesso e o módulo na tela da empresa.";
function bloco(valor: unknown) {
  const r = registro.safeParse(valor);
  if (!r.success) throw new Impedimento(indisponivel);
  return r.data;
}
function valorDe(d: Bloco, c: Campo) {
  const v = d[campos[c].chave];
  if (campos[c].grupo === "cadastro" && typeof v === "string") return v;
  if (
    (v === null && (campos[c].grupo === "campanhas" || campos[c].grupo === "espera")) ||
    (campos[c].limites ? typeof v === "number" && Number.isSafeInteger(v) : typeof v === "boolean")
  )
    return v as boolean | number | null;
  throw new Impedimento(indisponivel);
}
function relevantes(g: Grupo, d: Bloco) {
  if (g === "orcamento")
    return {
      alarm_threshold_pct: d.alarm_threshold_pct,
      monthly_limit_cents: d.monthly_limit_cents,
      enforcement_mode: d.enforcement_mode,
    };
  if (g === "atrito") return { abandono_horas: d.abandono_horas };
  return d;
}
async function ler(c: Sessao, g: Grupo, visiveis: Set<string>) {
  if (!visiveis.has(telasDosAjustes[g])) throw new Impedimento(indisponivel);
  if (g === "cadastro") {
    const { lerCadastro } = await import("./cadastro");
    return lerCadastro(c);
  }
  if (nativa(g)) {
    const { lerPreferencia } = await import("./preferencias-nativas");
    return lerPreferencia(c, g);
  }
  const r = rotas[g],
    url = "http://localhost/api/v1/" + r.rota;
  const rota = await r.abrir();
  const res = await rota.GET(new NextRequest(url));
  if (!res.ok) throw new Impedimento(indisponivel);
  const raiz = bloco(bloco(await res.json()).data);
  if (g === "espera" && raiz.config === null)
    return {
      d: {
        ativa: null,
        prazo_maximo_minutos: null,
        margem_antes_minutos: null,
        prazo_minimo_minutos: null,
      },
      rota,
      url,
    };
  const d = r.sub ? bloco(raiz[r.sub]) : raiz;
  return { d, rota, url };
}
export async function preferencias(c: Sessao, grupos: Grupo[]) {
  const telas = await telasDaSessao(c);
  return Promise.all(
    [...new Set(grupos)].map(async (grupo) => {
      try {
        const { d } = await ler(c, grupo, telas);
        const valores = Object.fromEntries(
          (Object.keys(campos) as Campo[])
            .filter((k) => campos[k].grupo === grupo)
            .map((k) => [k, valorDe(d, k)]),
        );
        return {
          grupo,
          valores,
          exige_administrador: exigeAdmin(grupo),
          ...(grupo === "orcamento"
            ? {
                limite_centavos_usd: z.number().parse(d.monthly_limit_cents),
                consumo_centavos_usd: z.number().parse(d.current_month_consumed_cents),
                incompleto: z.boolean().parse(d.gasto_incompleto),
                bloqueado: z.boolean().parse(d.blocked_now),
              }
            : {}),
        };
      } catch {
        return { grupo, indisponivel: true };
      }
    }),
  );
}
function montar(g: Grupo, d: Bloco, mudancas: Ajuste["alteracoes"]) {
  const delta = Object.fromEntries(mudancas.map((m) => [campos[m.campo].chave, m.valor]));
  const novo = { ...d, ...delta };
  if (g === "espera") {
    const { prazo_minimo_minutos: min, prazo_maximo_minutos: max } = novo;
    if (
      typeof min !== "number" ||
      typeof max !== "number" ||
      min > max ||
      typeof novo.margem_antes_minutos !== "number" ||
      typeof novo.ativa !== "boolean"
    )
      throw new Impedimento(
        "Informe o prazo mínimo, o máximo, a margem em minutos e se deseja ativar a lista de espera.",
      );
  }
  if (g === "campanhas") {
    for (const [a, b, estrito] of [
      ["janela_inicio_hora", "janela_fim_hora", true],
      ["intervalo_segundos", "intervalo_max_segundos", false],
    ] as const) {
      const inicio = novo[a],
        fim = novo[b];
      if (
        typeof inicio === "number" &&
        typeof fim === "number" &&
        (inicio > fim || (estrito && inicio === fim))
      )
        throw new Impedimento("Confira a ordem dos horários e dos intervalos de envio.");
    }
  }
  const corpo =
    g === "operacao"
      ? { relatorio: delta }
      : g === "orcamento" || g === "atrito"
        ? delta
        : g === "atendimento"
          ? { ligado: d.ligado, ...delta }
          : novo;
  return { corpo, esperado: hashDoCorpo(relevantes(g, novo)) };
}
export async function prepararAjustes(c: Sessao, entrada: PedidoDeAjustes) {
  const { alteracoes } = pedidoDeAjustes.parse(entrada);
  const grupos = [...new Set(alteracoes.map((m) => campos[m.campo].grupo))];
  const telas = await telasDaSessao(c, grupos.some(exigeAdmin));
  if (grupos.length > 12) throw new Impedimento("Escolha até doze configurações por revisão.");
  const passos: Ajuste[] = [];
  for (const grupo of grupos) {
    const { d } = await ler(c, grupo, telas);
    const lista = alteracoes
      .filter((m) => campos[m.campo].grupo === grupo)
      .map((m) => ({ ...m, anterior: valorDe(d, m.campo) }))
      .filter((m) => m.anterior !== m.valor);
    if (!lista.length) continue;
    const { esperado } = montar(grupo, d, lista);
    passos.push({
      tipo: "ajuste",
      id: randomUUID(),
      instante: new Date().toISOString(),
      grupo,
      base: hashDoCorpo(relevantes(grupo, d)),
      esperado,
      alteracoes: lista,
    });
  }
  if (!passos.length)
    throw new Impedimento(
      "Os valores solicitados já estão configurados. Nenhuma alteração necessária.",
    );
  return assinarPlano({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    fuso: "UTC",
    publico: null,
    conferidos: [],
    passos,
    vence: new Date(Date.now() + 15 * 60000).toISOString(),
  });
}
async function atual(c: Sessao, p: Ajuste) {
  const dados = await ler(c, p.grupo, await telasDaSessao(c, exigeAdmin(p.grupo)));
  return { ...dados, estado: hashDoCorpo(relevantes(p.grupo, dados.d)) };
}
export async function revisarAjuste(c: Sessao, p: Ajuste, incerto: boolean) {
  const { estado } = await atual(c, p);
  if (estado !== p.base && !(incerto && estado === p.esperado)) throw new Impedimento(mudou);
}
export async function aplicarAjuste(c: Sessao, p: Ajuste, antes: () => Promise<void>) {
  const dados = await atual(c, p);
  const { d, estado } = dados;
  if (estado !== p.base) throw new Impedimento(mudou);
  const { corpo, esperado } = montar(p.grupo, d, p.alteracoes);
  if (esperado !== p.esperado) throw new Impedimento(mudou);
  await antes();
  if ("executar" in dados) {
    if (!(await dados.executar(corpo)))
      throw new Impedimento(
        "O CRM recusou a alteração. Confira suas permissões e a preferência da empresa.",
      );
    return;
  }
  const { rota, url } = dados;
  const res = await rota.PATCH(
    new NextRequest(url, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-request-id": c.requestId },
      body: JSON.stringify(corpo),
    }),
  );
  if (!res.ok)
    throw new Impedimento(
      "A configuração não foi confirmada pela tela de origem. Confira o resultado antes de repetir.",
    );
}
export async function conferirAjuste(c: Sessao, p: Ajuste) {
  const { estado, d } = await atual(c, p);
  if (estado !== p.esperado || !p.alteracoes.every((m) => valorDe(d, m.campo) === m.valor))
    throw new Impedimento(mudou);
  // A versão identifica a revisão assinada. O estado vem exclusivamente da releitura nativa.
  return { id: p.id, versao: p.instante, estado };
}

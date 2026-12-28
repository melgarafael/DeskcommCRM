import "server-only";
import { NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { aparenciaDeSettings } from "@/lib/aparencia/ajustes";
import { GATILHO_ETAPA_PARADA, configDaEtapaParada } from "@/lib/automation/gatilhos-de-tempo";
import { configComNovoPrazo } from "@/lib/automation/prazos-da-etapa-parada";
import { lerPreferenciaDeLembrete } from "@/lib/tarefas/preferencia-de-lembrete";
import { tiposDeLinkHabilitados } from "@/lib/leads/tipos-por-organizacao";
import { Impedimento, mudou, termo, unico } from "../preparar-plano";
import type { Sessao } from "./acesso";
import type { TarefaNativa } from "./operacoes-schema";
type Ajuste = Extract<
  TarefaNativa,
  { acao: "tipos_de_link" | "densidade_da_tela" | "prazo_de_etapa_parada" | "meus_lembretes" }
>;
export function ajusteDaTela(q: TarefaNativa): q is Ajuste {
  return (
    q.acao === "tipos_de_link" ||
    q.acao === "densidade_da_tela" ||
    q.acao === "prazo_de_etapa_parada" ||
    q.acao === "meus_lembretes"
  );
}
function exigir(ok: unknown, mensagem = mudou): asserts ok {
  if (!ok) throw new Impedimento(mensagem);
}
const patch = (c: Sessao, rota: string, dados: object) =>
  new NextRequest("http://localhost/api/v1/" + rota, {
    method: "PATCH",
    headers: { "X-Expected-Organization-Id": c.org, "Content-Type": "application/json" },
    body: JSON.stringify(dados),
  });
async function etapa(c: Sessao, nome: string) {
  const db = await createClient();
  const { data } = await db
    .from("automation_rules")
    .select("id,trigger_config,is_active,updated_at")
    .eq("organization_id", c.org)
    .eq("trigger_event", GATILHO_ETAPA_PARADA)
    .ilike("name", termo(nome))
    .limit(2)
    .throwOnError();
  const r = unico(data, "Informe o nome exato de uma regra de etapa parada.");
  exigir(r.is_active === false, "Pause a regra antes de mudar o prazo da etapa.");
  const config = z.record(z.string(), z.unknown()).parse(r.trigger_config);
  const valida = configDaEtapaParada(config);
  exigir(valida && r.updated_at);
  return { id: r.id, config, dias: valida.dias, versao: r.updated_at };
}
async function pessoal(c: Sessao) {
  const db = await createClient();
  const { data, error } = await db.auth.getUser();
  exigir(!error && data.user?.id === c.usuario);
  const pref = lerPreferenciaDeLembrete(data.user.user_metadata);
  exigir(
    !pref.whatsapp,
    "Confira os canais externos na tela de notificações antes de mudar os lembretes.",
  );
  return pref;
}
async function identidade(c: Sessao) {
  const db = await createClient();
  return (await db.from("organizations").select("settings").eq("id", c.org).single().throwOnError())
    .data.settings;
}
const resumo = (alvo: string, valor: string, estado: unknown) => ({
  alvo,
  anterior: null,
  valor_anterior: valor,
  base: hashDoCorpo(estado),
});
export async function lerAjuste(c: Sessao, q: Ajuste) {
  switch (q.acao) {
    case "prazo_de_etapa_parada": {
      const r = await etapa(c, q.regra);
      return resumo(r.id, String(r.dias), r);
    }
    case "meus_lembretes": {
      const r = await pessoal(c);
      return resumo(c.usuario, String(r.antecedencia_min), r);
    }
    case "tipos_de_link": {
      const tipos = tiposDeLinkHabilitados(await identidade(c));
      return resumo(c.org, tipos.join(", "), tipos);
    }
    case "densidade_da_tela": {
      const a = aparenciaDeSettings(await identidade(c));
      return resumo(c.org, a.densidade, a);
    }
  }
}
export function valorDoAjuste(q: Ajuste) {
  switch (q.acao) {
    case "prazo_de_etapa_parada":
      return String(q.dias);
    case "meus_lembretes":
      return String(q.minutos);
    case "tipos_de_link":
      return tiposDeLinkHabilitados({ links_de_contato: { tipos: q.tipos } }).join(", ");
    case "densidade_da_tela":
      return q.densidade;
  }
}
export async function salvarAjuste(c: Sessao, q: Ajuste, base: string) {
  switch (q.acao) {
    case "prazo_de_etapa_parada": {
      const { PATCH } = await import("@/app/api/v1/automation-rules/[id]/route");
      const r = await etapa(c, q.regra);
      exigir(hashDoCorpo(r) === base);
      const res = await PATCH(
        patch(c, "automation-rules/" + r.id, {
          trigger_event: GATILHO_ETAPA_PARADA,
          trigger_config: configComNovoPrazo(r.config, q.dias),
        }),
        {
          params: Promise.resolve({ id: r.id }),
          revisao: { empresa: c.org, usuario: c.usuario, ativa: false, versao: r.versao },
        },
      );
      exigir(res.ok);
      return r.id;
    }
    case "meus_lembretes": {
      const { updateTaskReminderPrefs } =
        await import("@/app/actions/settings/updateTaskReminderPrefs");
      const a = await pessoal(c);
      exigir(hashDoCorpo(a) === base);
      exigir((await updateTaskReminderPrefs({ ...a, antecedencia_min: q.minutos })).ok);
      return c.usuario;
    }
    case "tipos_de_link": {
      const { PATCH } = await import("@/app/api/v1/settings/links-de-contato/route");
      exigir((await lerAjuste(c, q)).base === base);
      exigir((await PATCH(patch(c, "settings/links-de-contato", { tipos: q.tipos }))).ok);
      return c.org;
    }
    case "densidade_da_tela": {
      const { definirAparenciaDaOrganizacao } =
        await import("@/app/actions/settings/definirAparenciaDaOrganizacao");
      const a = aparenciaDeSettings(await identidade(c));
      exigir(hashDoCorpo(a) === base);
      exigir((await definirAparenciaDaOrganizacao({ ...a, densidade: q.densidade })).ok);
      return c.org;
    }
  }
}

import { z } from "zod";
import { conditionsSchema, evaluateConditions } from "@/lib/automation/conditions";
import { actionSchema } from "@/lib/schemas/webhooks";
import { acesso, type ContextoPlano } from "./preparar-plano";
import { estadoDoCanalDeSaida } from "./canal-de-saida";
import { PROVIDERS_DE_TELEFONE } from "@/lib/channels/capabilities";

const primeiraSaida = z.tuple([actionSchema]);

export async function ensaiarPrimeiraMensagem(
  c: ContextoPlano,
  regra: {
    conditions: unknown;
    actions: unknown;
    trigger_event: string;
    trigger_config: unknown;
    is_active: boolean;
  },
) {
  const acoes = primeiraSaida.safeParse(regra.actions);
  if (!acoes.success || !["contact.phone_added", "contact.tag_added"].includes(regra.trigger_event))
    return null;
  const acao = acoes.data[0];
  if (acao.type !== "send_whatsapp_message") return null;
  const config = z
    .strictObject({ uma_vez_por_contato: z.literal(true), webhook_source_id: z.null().optional() })
    .safeParse(regra.trigger_config);
  const filtro = conditionsSchema.safeParse(regra.conditions);
  if (!config.success || !filtro.success || !Array.isArray(filtro.data)) return null;
  const tags: string[] = [],
    adicionadas: string[] = [];
  for (const f of filtro.data) {
    if (!("field" in f)) return null;
    if (f.field === "contact.tags" && f.op === "contains") tags.push(f.value);
    else if (f.field === "event.added_tags" && f.op === "contains") adicionadas.push(f.value);
    else if (f.field !== "contact.phone_number" || f.op !== "is_not_empty") return null;
  }
  // O avaliador recebe os campos efetivos da regra relida. Nenhum contato é consultado.
  const avaliar = (etiquetas: string[], telefone: string | null, novas: string[]) =>
    evaluateConditions(filtro.data, {
      contact: { tags: etiquetas, phone_number: telefone },
      event: { added_tags: novas },
    });
  const telefone = "telefone fictício";
  await acesso(c, "channel_sessions");
  const { data: canal } = await c.db
    .from("channel_sessions")
    .select("status,provider,metadata")
    .eq("organization_id", c.org)
    .eq("id", acao.config.channel_session_id)
    .in("provider", [...PROVIDERS_DE_TELEFONE])
    .is("archived_at", null)
    .maybeSingle()
    .throwOnError();
  return {
    estado: "ensaio_da_primeira_mensagem",
    canal: estadoDoCanalDeSaida(canal),
    regra_ativa: regra.is_active,
    limite: "uma_vez_por_contato",
    passa_com_todas_as_condicoes: avaliar(tags, telefone, adicionadas),
    passa_sem_telefone: avaliar(tags, null, adicionadas),
    controles: [...new Set(tags)].map((tag) => ({
      etiqueta_ausente: tag,
      passa: avaliar(
        tags.filter((t) => t !== tag),
        telefone,
        adicionadas,
      ),
    })),
    ...(adicionadas.length > 0 && {
      passa_quando_outra_etiqueta_muda: avaliar(tags, telefone, []),
    }),
    destino_do_atendimento: "a_conferir_na_execucao",
    continuacao_de_conversa: "restrita_ao_canal_de_origem",
    primeiro_contato_autorizado:
      "primeiro_contato" in acao.config && !!acao.config.primeiro_contato,
    envio_realizado: false,
  };
}

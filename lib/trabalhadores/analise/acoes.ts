import type { SupabaseClient } from "@supabase/supabase-js";

import { criarTarefaHandler } from "@/app/api/v1/tasks/_handler";
import { ApiError } from "@/lib/api/types";

import { LIMITES, TAREFA_ENCERRADA, type CategoriaDeAchado, type SituacaoDaTarefa, type SituacaoDoAchado } from "../contratos";
import type { AchadoMudou, PedidoSobreAchado } from "../respostas";
import { ler, RecusaDaAnalise } from "./banco";
import { idDaTarefaDaEquipe } from "./consulta";
import { temEmailOuTelefone } from "./texto";

interface Quem {
  admin: SupabaseClient;
  orgId: string;
  /** A pessoa logada. Um trabalhador nunca age sobre o próprio achado. */
  autor: string;
  requestId: string;
}
interface AchadoAtual {
  id: string;
  relatorio_id: string;
  categoria: CategoriaDeAchado;
  situacao: SituacaoDoAchado;
  tarefa_id: string | null;
  redigido_em: string | null;
}

const TITULO: Readonly<Record<CategoriaDeAchado, string>> = {
  pergunta_sem_resposta: "pergunta sem resposta",
  resposta_fora_do_ensinado: "resposta fora do que foi ensinado",
  cliente_esperando: "cliente esperando",
  motivo_de_perda: "motivo de perda",
  sem_proximo_passo: "cliente sem próximo passo",
  transferencia_evitavel: "transferência evitável",
  oportunidade: "oportunidade",
  resposta_ao_pedido: "resposta ao pedido",
};
const apagado = () =>
  new RecusaDaAnalise("achado_redigido", "O texto deste achado foi apagado a pedido do cliente. Não dá para criar uma tarefa com ele.");

export async function agirNoAchado({ admin, orgId, autor, requestId }: Quem, achadoId: string, pedido: PedidoSobreAchado): Promise<AchadoMudou | null> {
  const achado = await ler<AchadoAtual | null>(
    "achado",
    admin
      .from("trabalhadores_achados").select("id, relatorio_id, categoria, situacao, tarefa_id, redigido_em")
      .eq("organization_id", orgId).eq("id", achadoId).maybeSingle(),
  );
  if (!achado) return null;
  const mudar = async (campos: { situacao: SituacaoDoAchado; motivo_ignorado: string | null }) => {
    await ler("achado", admin.from("trabalhadores_achados").update(campos).eq("organization_id", orgId).eq("id", achadoId));
    return { id: achadoId, situacao: campos.situacao, tarefa_id: null };
  };

  switch (pedido.acao) {
    case "confere":
      if (pedido.texto && temEmailOuTelefone(pedido.texto)) {
        throw new RecusaDaAnalise("dado_de_contato", "Tire telefone, e-mail e números longos da explicação: ela vai para as próximas análises.");
      }
      await ler(
        "resposta sobre o achado",
        admin.from("trabalhadores_correcoes").upsert(
          {
            organization_id: orgId, achado_id: achadoId, autor, confere: pedido.confere === true, texto: pedido.texto ?? null,
            // Resposta nova no lugar de uma que tinha sido apagada.
            redigida_em: null,
            // Quem muda de resposta respondeu agora: a validade da correção conta desta data.
            created_at: new Date().toISOString(),
          },
          { onConflict: "organization_id,achado_id,autor" },
        ),
      );
      return { id: achadoId, situacao: achado.situacao, tarefa_id: null };
    case "monitorar":
      return mudar({ situacao: "monitorando", motivo_ignorado: null });
    case "ignorar":
      return mudar({ situacao: "ignorado", motivo_ignorado: pedido.texto ?? null });
    case "resolver":
      return mudar({ situacao: "resolvido", motivo_ignorado: null });
    case "preparar_correcao":
    case "criar_tarefa": {
      if (pedido.responsavel_id) {
        if (achado.redigido_em) throw apagado();
        const tarefa_da_equipe_id = await criarTarefaDaEquipe({ admin, orgId, autor, requestId }, achado, pedido.responsavel_id);
        return { id: achadoId, situacao: achado.situacao, tarefa_id: null, tarefa_da_equipe_id };
      }
      const aberta = achado.tarefa_id && (await tarefaAberta(admin, orgId, achado.tarefa_id));
      if (aberta) return { id: achadoId, situacao: achado.situacao, tarefa_id: achado.tarefa_id };
      if (achado.redigido_em) throw apagado();
      const tarefa_id = await criarTarefa({ admin, orgId, autor, requestId }, achado, pedido);
      const situacao = pedido.acao === "preparar_correcao" ? "em_correcao" : achado.situacao;
      // `redigido_em` de novo, na mesma escrita: o texto pode ter sido apagado enquanto a tarefa nascia.
      const ligar = admin
        .from("trabalhadores_achados").update({ situacao, tarefa_id })
        .eq("organization_id", orgId).eq("id", achadoId).is("redigido_em", null);
      const ligados = await ler<{ id: string }[]>(
        "ligar tarefa ao achado",
        (achado.tarefa_id ? ligar.eq("tarefa_id", achado.tarefa_id) : ligar.is("tarefa_id", null)).select("id"),
      );
      if (ligados.length === 1) return { id: achadoId, situacao, tarefa_id };
      // Outro clique ligou a tarefa dele primeiro, ou o texto saiu: esta sobra é cancelada.
      const cancelada = await admin.rpc("fn_trabalhadores_mudar", { p_org: orgId, p_tarefa: tarefa_id, p_acao: "cancelar", p_autor: autor });
      if (cancelada.error && cancelada.error.message !== "trabalhadores_tarefa_encerrada") {
        throw new Error(`cancelar tarefa que sobrou: ${cancelada.error.message}`);
      }
      const agora = await ler<AchadoMudou & { redigido_em: string | null }>(
        "achado",
        admin.from("trabalhadores_achados").select("id, situacao, tarefa_id, redigido_em").eq("organization_id", orgId).eq("id", achadoId).single(),
      );
      if (agora.redigido_em) {
        // A observação de quem pediu pode citar o cliente.
        await ler(
          "apagar o texto da sobra",
          admin
            .from("trabalhadores_tarefas").update({ titulo: "[redigido]", pedido: "[redigido]", redigido_em: new Date().toISOString() })
            .eq("organization_id", orgId).eq("id", tarefa_id).is("redigido_em", null),
        );
        throw apagado();
      }
      return { id: agora.id, situacao: agora.situacao, tarefa_id: agora.tarefa_id };
    }
  }
}

async function tarefaAberta(admin: SupabaseClient, orgId: string, id: string): Promise<boolean> {
  const tarefa = await ler<{ situacao: SituacaoDaTarefa } | null>(
    "tarefa do achado",
    admin.from("trabalhadores_tarefas").select("situacao").eq("organization_id", orgId).eq("id", id).maybeSingle(),
  );
  return tarefa !== null && !TAREFA_ENCERRADA.includes(tarefa.situacao);
}

/** Tarefa comum, pela mesma porta da tela de Tarefas, que confere se a pessoa é da equipe. */
async function criarTarefaDaEquipe({ admin, orgId, autor, requestId }: Quem, achado: AchadoAtual, responsavel: string): Promise<string> {
  const id = idDaTarefaDaEquipe(achado.id);
  const existe = async () => {
    const tarefa = await ler<{ assigned_to: string | null } | null>(
      "tarefa da equipe",
      admin.from("crm_tasks").select("assigned_to").eq("organization_id", orgId).eq("id", id).maybeSingle(),
    );
    // O achado dá uma tarefa só: dizer "criada" aqui esconderia que ela está com outra pessoa, ou sem ninguém.
    if (tarefa && tarefa.assigned_to !== responsavel) {
      throw new RecusaDaAnalise("achado_ja_entregue", "Este achado já virou uma tarefa da equipe, e ela não está com esta pessoa. Para trocar, mude o responsável em Tarefas.");
    }
    return tarefa !== null;
  };
  if (await existe()) return id;
  const contato = await contatoUnico(admin, orgId, await conversasDoAchado(admin, orgId, achado.id));
  try {
    await criarTarefaHandler(admin, { organization_id: orgId, actor: { type: "user", id: autor }, requestId }, {
      id,
      title: `Resolver: ${TITULO[achado.categoria]}`,
      // Sem o texto do achado: ele nasceu de conversa de cliente e não sairia daqui quando fosse apagado lá.
      description: `Veio de uma análise de conversas. Gerentes e administradores veem o achado e as provas em /app/trabalhadores/analises/${achado.relatorio_id}`,
      priority: "medium",
      status: "pending",
      contact_id: contato,
      assigned_to: responsavel,
    });
  } catch (erro) {
    // Dois cliques: o outro gravou primeiro.
    if (await existe()) return id;
    if (erro instanceof ApiError && erro.status === 422) {
      throw new RecusaDaAnalise("responsavel_fora", "Esta pessoa não pode receber tarefas. Escolha outra.");
    }
    throw erro;
  }
  return id;
}

/** O cliente do achado, quando as provas são todas de um só e ele ainda pode aparecer. */
async function contatoUnico(admin: SupabaseClient, orgId: string, conversas: string[]): Promise<string | null> {
  if (conversas.length === 0) return null;
  const linhas = await ler<{ contact_id: string | null }[]>(
    "conversas do achado",
    admin.from("conversations").select("contact_id").eq("organization_id", orgId).eq("is_group", false).in("id", conversas),
  );
  const contatos = [...new Set(linhas.map((l) => l.contact_id))];
  if (contatos.length !== 1 || !contatos[0]) return null;
  const contato = await ler<{ id: string } | null>(
    "contato do achado",
    admin
      .from("contacts").select("id")
      .eq("organization_id", orgId).eq("id", contatos[0]).eq("is_personal", false).eq("is_anonymized", false).maybeSingle(),
  );
  return contato?.id ?? null;
}

async function conversasDoAchado(admin: SupabaseClient, orgId: string, achadoId: string): Promise<string[]> {
  const provas = await ler<{ conversation_id: string | null }[]>(
    "provas",
    admin.from("trabalhadores_provas").select("conversation_id").eq("organization_id", orgId).eq("achado_id", achadoId),
  );
  return [...new Set(provas.flatMap((p) => p.conversation_id ?? []))].slice(0, LIMITES.itensPorLote);
}

async function criarTarefa({ admin, orgId, autor }: Quem, achado: AchadoAtual, pedido: PedidoSobreAchado): Promise<string> {
  // Com os vínculos, o texto da tarefa é apagado junto quando um desses clientes sair do cadastro.
  const conversas = await conversasDoAchado(admin, orgId, achado.id);
  const correcao = pedido.acao === "preparar_correcao";
  // Nada do achado entra aqui: o texto dele nasceu de conversa de cliente. Quem o mostra, como dado e só
  // enquanto existe, é `trabalho_ver`, pela referência em `origem_id`.
  return ler<string>(
    "criar tarefa do achado",
    admin.rpc("fn_trabalhadores_criar_tarefa", {
      p_org: orgId,
      p_autor: autor,
      p_dados: {
        titulo: `${correcao ? "Corrigir" : "Resolver"}: ${TITULO[achado.categoria]}`,
        pedido: [
          correcao
            ? "Prepare uma proposta que corrija o achado de origem desta tarefa. Não aplique nada: a proposta passa por revisão."
            : "Trate o achado de origem desta tarefa.",
          ...(pedido.texto ? [`Observação de quem pediu: ${pedido.texto}`] : []),
        ].join("\n\n"),
        tipo: correcao ? "preparar" : "investigar",
        origem: "achado",
        origem_id: achado.id,
        trabalhador_id: pedido.trabalhador_id ?? null,
        vinculos: conversas.map((alvo_id) => ({ tipo: "conversa", alvo_id })),
      },
    }),
  );
}

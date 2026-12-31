import { CabecalhoDaSubTela } from "@/components/settings/CabecalhoDaSubTela";
import { tituloDaAgenda } from "@/lib/agenda/apresentacao";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { ROLE_RANK } from "@/lib/auth/types";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { organizacaoEnviaEmail } from "@/lib/email/envio-da-organizacao";
import { clientePelaAgendaLigado, colegasPodemMexerNaAgendaLigado, meetAbertoLigado } from "@/lib/schemas/settings";
import { regraDaOrganizacao } from "@/lib/agenda/colegas-na-agenda";
import { listSelectableChannels } from "@/lib/channels/selectable";
import { rotuloDoEstadoDoCanal } from "@/lib/channels/estado";
import { rotulosDosResponsaveisDaAgenda } from "@/lib/agenda/rotulos-dos-responsaveis";
import { rotuloDoResponsavel } from "@/lib/agenda/identidade-do-responsavel";
import { modelosQueOLembreteEnvia } from "@/lib/agenda/lembrete-por-modelo";
import { COLUNAS_DO_TIPO_DE_AGENDAMENTO } from "@/lib/agenda/consulta";
import { microsoftEstaConfigurada } from "@/lib/agenda/microsoft/config";
import { PROVEDOR_MICROSOFT } from "@/lib/agenda/tipos";

import { TiposDeAgendamentoClient, type TipoRow } from "./_client";

export const dynamic = "force-dynamic";

/**
 * TIPOS DE AGENDAMENTO — a configuração que o produto prometia e não tinha.
 *
 * ─── Por que aqui, e não dentro da Agenda ────────────────────────────────
 *
 * O comentário do `lib/navigation/registry.ts` já dizia, antes de esta tela
 * existir: *"Os TIPOS de agendamento e a disponibilidade — que são configuração
 * de verdade — vão para Configurações quando existirem."* A Agenda é onde o dia
 * ACONTECE; aqui é onde ele se configura.
 *
 * ─── O que estava faltando ───────────────────────────────────────────────
 *
 * A `calendar_event_types` tem dez categorias no CHECK, duração, buffers,
 * antecedência mínima, janela de agendamento e local — e não havia como criar ou
 * editar um tipo por lugar nenhum. Toda organização recebia três tipos semeados
 * (`fn_semear_tipos_de_agendamento`) e ficava com eles para sempre; uma clínica
 * que quisesse "Retorno de 15 minutos" não tinha caminho.
 */
export default async function TiposDeAgendamentoPage() {
  const user = await requireAuth();
  // `t` local em vez do hook: esta página é componente de SERVIDOR, e lá o
  // idioma vem resolvido em `user.idioma` (a cadeia pessoa → organização →
  // padrão vive em `lib/auth/server.ts`).
  const t = (texto: string) => traduzir(texto, user.idioma);
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  // `viewer` vê a lista (é informação de operação: quanto dura uma consulta);
  // criar e alterar é `manager`, e a rota cobra de novo — a tela esconder não é
  // autorização, é cortesia.
  const podeEditar =
    (user.is_platform_admin && !user.support) || ROLE_RANK[activeOrg.role] >= ROLE_RANK.manager;

  const supabase = await createClient();
  const outlookConfigurado = await microsoftEstaConfigurada();
  const { data: contasDoOutlook } = await supabase
    .from("calendar_connections")
    .select("id")
    .eq("organization_id", activeOrg.orgId)
    .eq("user_id", user.id)
    .eq("provider", PROVEDOR_MICROSOFT)
    .neq("status", "disconnected")
    .limit(1);
  // ⚠️ O `error` NÃO é descartável, e descartá-lo já mentiu para quem opera.
  //
  // Medido em 2026-09-16: esta consulta pedia `reminder_extra_offsets_minutes`,
  // coluna que o banco daquela instalação não tinha (migration 0254 nunca
  // aplicada). O PostgREST recusava a consulta INTEIRA, `data` vinha `null`, e
  // a tela dizia "Nenhum tipo de agendamento ainda" — com QUATRO tipos ativos
  // no banco, um deles o "Retirada de pedido" que a API recusava recriar por
  // duplicidade. Erro de leitura virou afirmação sobre os dados, e as duas
  // telas passaram a discordar sem que nenhuma estivesse "quebrada" aos olhos
  // de quem olhava.
  //
  // Lista vazia e falha de leitura são fatos diferentes, e a tela tem de
  // dizer qual dos dois aconteceu.
  const [
    { data: tipos, error: erroTipos },
    { data: pessoas },
    { data: org },
    { data: canais, error: erroCanais },
    { data: setores },
    { data: modelos, error: erroModelos },
  ] = await Promise.all([
    supabase
      .from("calendar_event_types")
      .select(COLUNAS_DO_TIPO_DE_AGENDAMENTO)
      .eq("organization_id", activeOrg.orgId)
      .order("is_active", { ascending: false })
      .order("name"),
    supabase
      .from("user_organizations")
      .select("user_id, role")
      .eq("organization_id", activeOrg.orgId)
      .is("revoked_at", null),
    // A regra "Clientes pela agenda" mora em `organizations.settings.crm`. LER
    // pela sessão funciona (a policy de leitura é de membro); gravar é só pela
    // RPC, que a action chama.
    supabase.from("organizations").select("settings").eq("id", activeOrg.orgId).maybeSingle(),
    listSelectableChannels(supabase, activeOrg.orgId)
      .then((data) => ({ data, error: null }))
      .catch((error: unknown) => ({
        data: [],
        error: { message: error instanceof Error ? error.message : String(error) },
      })),
    // Os modelos aprovados que o lembrete consegue mandar fora da janela de 24 h.
    // Falha de leitura é dita como falha (e o seletor fica travado, preservando a
    // escolha guardada), nunca como "nenhum modelo".
    // Os setores de Equipe → Atendimento (#5304): a terceira posição da agenda
    // dos colegas escolhe entre eles. Leitura pela sessão; a policy é de membro.
    supabase
      .from("attendant_sectors")
      .select("id, name")
      .eq("organization_id", activeOrg.orgId)
      .order("name")
      .then(({ data }) => ({ data: data ?? [] })),
    modelosQueOLembreteEnvia(supabase, activeOrg.orgId)
      .then((data) => ({ data, error: null }))
      .catch((error: unknown) => ({
        data: [],
        error: { message: error instanceof Error ? error.message : String(error) },
      })),
  ]);

  // A consulta acima já restringiu os IDs à organização ativa e a membros não revogados.
  // Nome válido primeiro; sem nome, e-mail do mesmo usuário. Não chamar a rota ampla da equipe.
  const identidades = await rotulosDosResponsaveisDaAgenda((pessoas ?? []).map((p) => String(p.user_id)), t);

  return (
    <div className="flex h-full flex-col gap-6 p-6">
      <CabecalhoDaSubTela titulo={tituloDaAgenda(org?.settings) ?? t("Agendamentos")} idioma={user.idioma}>
        <p className="mt-1 text-sm text-text-muted">
          {t(
            "O que se pode marcar, quanto dura e quem atende. É isto que a tela de marcar e o agente de IA oferecem ao cliente.",
          )}
        </p>
      </CabecalhoDaSubTela>
      <TiposDeAgendamentoClient
        tituloDaAgenda={tituloDaAgenda(org?.settings)}
        tiposIniciais={(tipos ?? []) as TipoRow[]}
        erroCanais={erroCanais ? erroCanais.message : null}
        canais={canais.map((c) => ({
          id: c.id,
          nome: `${t(c.display_name)}${c.phone_number && c.display_name !== c.phone_number ? ` · ${c.phone_number}` : ""}${c.status === "WORKING" ? "" : ` · ${rotuloDoEstadoDoCanal(c.status, t)}`}`,
        }))}
        erroModelos={erroModelos ? erroModelos.message : null}
        emailDisponivel={await organizacaoEnviaEmail(createAdminClient(), activeOrg.orgId)}
        // O rótulo leva o número dono: o modelo só sai por ele. Modelo de número
        // que não está mais entre os canais da organização não é oferecido.
        modelos={modelos.flatMap((m) => {
          const canal = canais.find((c) => c.id === m.channel_session_id);
          if (!canal) return [];
          return [{ id: m.id, nome: `${m.name} (${m.language}) · ${t(canal.display_name)}` }];
        })}
        erroDeLeitura={erroTipos ? erroTipos.message : null}
        pessoas={(pessoas ?? []).map((p) => ({
          id: String(p.user_id),
          papel: String(p.role),
          nome:
            rotuloDoResponsavel(String(p.user_id), identidades.get(String(p.user_id))?.display_label, null, t),
        }))}
        usuarioAtualId={user.id}
        podeConfigurarGoogle={ROLE_RANK[activeOrg.role] >= ROLE_RANK.agent}
        outlook={
          outlookConfigurado || contasDoOutlook?.length ? { configurado: outlookConfigurado } : undefined
        }
        podeEditar={podeEditar}
        clientePelaAgendaLigado={clientePelaAgendaLigado(org?.settings)}
        // A OPÇÃO DA AGENDA (migration 0343, issue #978): LIGADA por padrão, e a
        // régua de "ligado" é a ausência da chave — quem já instalou está no
        // padrão sem ter nada gravado. Mesma leitura do banco.
        colegasPodemMexerNaAgendaLigado={colegasPodemMexerNaAgendaLigado(org?.settings)}
        // A regra inteira (#5304): o booleano ao lado é só o piso das duas
        // posições antigas; o modo e os setores vêm daqui.
        regraDosColegas={regraDaOrganizacao(org?.settings)}
        setoresDaOrg={(setores ?? []).map((s) => ({ id: String(s.id), nome: String(s.name) }))}
        // `manager` aqui, e não o `admin` de clientes: esta é regra da AGENDA, a
        // mesma tela dos prazos, e não reescreve dado nenhum. A RPC cobra de novo.
        podeMudarAgendaDosColegas={ROLE_RANK[activeOrg.role] >= ROLE_RANK.manager}
        // `admin`, e não `manager` como os prazos ao lado: ligar reescreve as
        // etiquetas de todo contato com histórico. A RPC cobra de novo.
        podeLigarClientePelaAgenda={ROLE_RANK[activeOrg.role] >= ROLE_RANK.admin}
        // A opção da issue #2063 (migration 0648): DESLIGADA por padrão, e
        // só o `true` explícito liga — a mesma régua de `meetAbertoLigado`.
        meetAbertoLigado={meetAbertoLigado(org?.settings)}
        // `manager` como a irmã ao lado: é regra da AGENDA e não reescreve
        // dado nenhum. A RPC cobra de novo.
        podeMudarMeetAberto={ROLE_RANK[activeOrg.role] >= ROLE_RANK.manager}
      />
    </div>
  );
}

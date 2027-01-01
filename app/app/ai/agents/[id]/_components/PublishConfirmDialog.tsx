"use client";
/**
 * A CAIXA DE PUBLICAR MOSTRA O QUE MUDA — e não mais só o tamanho do texto.
 *
 * Ela dizia "N caracteres a mais": uma troca de mesmo tamanho aparecia como
 * "sem alteração", e materiais, funis e o resto da versão nem apareciam. Quem
 * confirmava não tinha como saber o que estava pondo no ar.
 *
 * Agora ela compara a versão publicada com o rascunho, campo a campo:
 *   - as instruções, linha a linha, pelo MESMO componente do Histórico
 *     (`DiffDoTexto`, em `VersionDiff.tsx`);
 *   - todo o resto que a versão carrega, com o rótulo que o campo tem no
 *     formulário e o NOME do material, do funil, do número — nunca o nome da
 *     coluna.
 *
 * Os campos comparados são os de `LinhaDaVersao`, os mesmos que entram na
 * impressão que o servidor confere antes de publicar (`impressaoDaVersao`): o
 * que a pessoa vê aqui é o que vai ao ar, ou a publicação é recusada.
 */
import * as React from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useT } from "@/hooks/i18n/useT";

import { linhaDoRascunhoClonado, type LinhaDaVersao } from "@/lib/ai/agents/linha-da-versao";
import { gatilhoComparavel, textoEstavel } from "@/lib/ai/agents/mesmo-rascunho";
import { PROVEDORES } from "@/lib/ai/pontos/provedores";
import { callbacksHabilitados } from "@/lib/followup/callback-policy";
import type { AgentVersionRow } from "@/hooks/ai/useAgentVersions";

import { DiffDoTexto, Pills } from "./VersionDiff";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft: AgentVersionRow;
  published: AgentVersionRow | null;
  onConfirm: () => void;
  isPending: boolean;
  /**
   * Nome de material, funil, fluxo, número, chave e capacidade, por id
   * (`nomesParaACaixaDePublicar`). Sem nome, funil, material e fluxo aparecem
   * como "item que não existe mais" (`RESOLVIDOS_PELA_PAGINA`); os outros, pelo
   * próprio id.
   */
  nomes?: Record<string, string>;
  /**
   * A página não conseguiu ler todos os itens citados: o que falta em `nomes`
   * pode existir, então aparece pelo id, nunca como "item que não existe mais".
   */
  nomesIncompletos?: boolean;
  /** A publicação foi recusada porque o rascunho mudou com a caixa aberta. */
  rascunhoMudou?: boolean;
  /**
   * A página está sendo buscada de novo (acabou de salvar, ou de ser recusada):
   * o que a caixa mostra pode já não ser o rascunho de agora, então confirmar
   * espera o conteúdo novo chegar.
   */
  rascunhoChegando?: boolean;
}

type Campo = keyof LinhaDaVersao;
type Traduz = (texto: string) => string;

/**
 * Como cada campo da versão se chama PARA QUEM OPERA: o rótulo que o mesmo
 * campo tem no formulário, nunca o nome da coluna.
 *
 * `Record<Campo, …>` de propósito: campo novo em `LinhaDaVersao` sem rótulo
 * aqui não compila. O que entra na impressão conferida pelo servidor e o que a
 * caixa sabe mostrar não têm como se separar em silêncio.
 */
const ROTULO_DO_CAMPO: Record<Campo, string> = {
  system_prompt: "Instruções",
  provider: "Empresa",
  model: "Modelo",
  credential_id: "Chave de acesso",
  tool_ids: "Capacidades",
  trigger_config: "Quando ele entra em ação",
  channel_session_id: "Número conectado",
  max_steps: "Ações por atendimento (1 a 25)",
  token_budget: "Volume de texto por atendimento",
  cost_budget_cents: "Custo máximo por atendimento (centavos)",
  history_message_window: "Mensagens anteriores que ele lê",
  history_token_window: "Tamanho máximo desse histórico",
  handoff_keywords: "Palavras que chamam uma pessoa na hora",
  handoff_tool_enabled: "Deixar o agente chamar uma pessoa quando perceber que não é caso dele",
  handoff_legal_enabled:
    "Passar para uma pessoa quando o cliente falar de assunto jurídico (Procon, advogado, processo)",
  image_vision_enabled: "Ver as fotos que o cliente envia",
  proposal_ai_draft_enabled: "Deixar o agente rascunhar uma proposta quando o cliente pedir orçamento",
  cases_enabled: "Deixar o agente pedir uma tarefa a alguém e seguir conversando",
  operator_enabled: "Deixar o agente organizar o sistema depois de cada conversa",
  operator_model: "A inteligência que ele usa para organizar",
  operator_tool_ids: "O que ele pode mexer no sistema",
  pipeline_ids: "Funis",
  knowledge_source_ids: "Materiais que ele consulta",
  skill_names: "Skills",
  split_messages: "Responder em várias mensagens curtas (como uma pessoa digita)",
  split_max_chars: "Tamanho máximo por bolha (80–4000)",
  inbound_debounce_ms: "Esperar antes de responder (segundos)",
  reply_min_interval_ms: "Pausa entre uma resposta e a próxima (segundos)",
  followup: "Follow-up",
  voz_enabled: "Enviar nota de voz, não só texto",
  voz_quando: "Quando falar",
  voz_max_por_conversa: "Máximo de notas de voz por conversa em 24 horas",
};

/** As opções de "Quando falar", com as frases do seletor do formulário. */
const QUANDO_FALA: Record<LinhaDaVersao["voz_quando"], string> = {
  espelhar: "Só quando o cliente mandar áudio",
  quando_pede: "Quando o cliente mandar ou pedir áudio",
  agente_decide: "O agente decide quando falar",
  sempre: "Sempre",
  nunca: "Nunca (desligado, sem apagar a configuração)",
};

/**
 * `openai` → "OpenAI (GPT)".
 *
 * A caixa mostrava o id cru (`Provider: openai`) — inglês de manual, e um nome
 * que o dono da clínica não reconhece. O rótulo é o MESMO da lista que ele já
 * viu na tela de Credenciais; quem não estiver nessa lista (id semeado por
 * migration antiga, provedor renomeado) cai no próprio id, que é melhor do que
 * sumir com a informação.
 */
function rotuloDoProvedor(id: string): string {
  return PROVEDORES.find((p) => p.id === id)?.rotulo ?? id;
}

/** Numa lista da versão, o que importa é o que entrou e o que saiu. */
function entrouESaiu(antes: unknown, depois: unknown) {
  const a = Array.isArray(antes) ? (antes as string[]) : [];
  const d = Array.isArray(depois) ? (depois as string[]) : [];
  return { entrou: d.filter((x) => !a.includes(x)), saiu: a.filter((x) => !d.includes(x)) };
}

function ligadoOuNao(valor: boolean, t: Traduz): string {
  return valor ? t("Ligado") : t("Desligado");
}

/** Um valor solto do jeito que o formulário o mostra — nome no lugar de id, segundos no lugar de milissegundos. */
function valorLegivel(campo: Campo, valor: unknown, t: Traduz, nome: (id: string) => string): string {
  // Sem chave escolhida não é "vazio": é a chave que veio na instalação.
  if (campo === "credential_id" && valor == null) return t("Chave da instalação");
  if (valor == null || valor === "") return "—";
  if (typeof valor === "boolean") return ligadoOuNao(valor, t);
  if (campo === "provider") return rotuloDoProvedor(String(valor));
  if (campo === "voz_quando") {
    const quando = valor as LinhaDaVersao["voz_quando"];
    return quando in QUANDO_FALA ? t(QUANDO_FALA[quando]) : String(valor);
  }
  if (campo === "inbound_debounce_ms" || campo === "reply_min_interval_ms") {
    return String(Math.round(Number(valor) / 1000));
  }
  return nome(String(valor));
}

/**
 * O valor de um campo do jeito que a COMPARAÇÃO o lê: o que dá no mesmo para o
 * atendimento não é mudança.
 *   - Follow-up: sem a chave de retornos o agente pode marcá-los
 *     (`callbacksHabilitados`), então ausente e ligado são iguais, e a caixa não
 *     acusa "Follow-up: alterado" em quem não mexeu nele.
 *   - Gatilho: `gatilhoComparavel`, a mesma régua do Histórico — lista do público
 *     vazia (como a tela grava) e ausente (como a API grava) são iguais.
 */
function comparavel(campo: Campo, valor: unknown): unknown {
  if (campo === "trigger_config") return gatilhoComparavel(valor);
  if (campo !== "followup") return valor ?? null;
  const f = (valor ?? {}) as Partial<AgentVersionRow["followup"]>;
  return {
    ...f,
    enabled: f.enabled ?? false,
    callback_enabled: callbacksHabilitados(f),
    flow_pointer_ids: f.flow_pointer_ids ?? [],
  };
}

/**
 * Sem versão publicada não há "antes". A comparação é contra o vazio nos campos
 * que a pessoa lê (o texto e as listas); o resto entra igual ao rascunho — a
 * caixa mostra o que vai ao ar pela primeira vez, sem uma linha por ajuste de
 * fábrica.
 */
function antesDaPrimeiraPublicacao(draft: AgentVersionRow): AgentVersionRow {
  return {
    ...draft,
    system_prompt: "",
    tool_ids: [],
    operator_tool_ids: [],
    handoff_keywords: [],
    pipeline_ids: [],
    knowledge_source_ids: [],
  };
}

/**
 * Os campos cujos ids a página resolve POR INTEIRO: os funis e materiais vivos,
 * mais os que alguma versão da tela cita, arquivados inclusive, e os fluxos de
 * follow-up citados (`itensCitadosForaDaListaViva`). Sem nome aqui, o item foi
 * apagado, e o uuid não diria isso a ninguém.
 *
 * Número, chave e capacidade ficam de fora: a lista deles não traz o arquivado,
 * e o catálogo de capacidades ainda pode estar chegando. Dizer "não existe mais"
 * de quem existe seria pior do que o id.
 */
const RESOLVIDOS_PELA_PAGINA = new Set<Campo>(["pipeline_ids", "knowledge_source_ids", "followup"]);

/**
 * id → nome, para a caixa dizer "Tabela de preços", e não um identificador.
 *
 * Arquivado aparece pelo nome, com a MESMA marca que tem no editor
 * (`FunisDoAgente`, `BasesDoAgente`): é o caso em que o nome mais faz falta,
 * porque desmarcar o arquivado é o que o editor pede para voltar a salvar.
 */
export function nomesParaACaixaDePublicar(
  fontes: {
    materiais: ReadonlyArray<{ id: string; name: string; is_active?: boolean }>;
    funis: ReadonlyArray<{ id: string; name: string }>;
    funisArquivados: ReadonlyArray<{ id: string; name: string }>;
    fluxos: ReadonlyArray<{ id: string; name: string }>;
    canais: ReadonlyArray<{ id: string; display_name: string }>;
    credenciais: ReadonlyArray<{ id: string; label: string }>;
    capacidades: ReadonlyArray<{ name: string; rotulo: string }>;
  },
  t: Traduz,
): Record<string, string> {
  const nomes: Record<string, string> = {};
  for (const m of fontes.materiais) {
    nomes[m.id] = m.is_active === false ? `${m.name} (${t("arquivado no acervo")})` : m.name;
  }
  for (const f of fontes.funis) nomes[f.id] = f.name;
  for (const f of fontes.funisArquivados) nomes[f.id] = `${f.name} ${t("(arquivado em Funis)")}`;
  for (const f of fontes.fluxos) nomes[f.id] = f.name;
  for (const c of fontes.canais) nomes[c.id] = c.display_name;
  for (const c of fontes.credenciais) nomes[c.id] = c.label;
  for (const c of fontes.capacidades) nomes[c.name] = c.rotulo;
  return nomes;
}

export function PublishConfirmDialog({
  open,
  onOpenChange,
  draft,
  published,
  onConfirm,
  isPending,
  nomes,
  nomesIncompletos,
  rascunhoMudou,
  rascunhoChegando,
}: Props) {
  const t = useT();
  const antes = linhaDoRascunhoClonado(published ?? antesDaPrimeiraPublicacao(draft));
  const depois = linhaDoRascunhoClonado(draft);
  // A MESMA régua da impressão: canônica, com nulo e ausente valendo o mesmo.
  const mudou = (Object.keys(ROTULO_DO_CAMPO) as Campo[]).filter(
    (campo) => textoEstavel(comparavel(campo, antes[campo])) !== textoEstavel(comparavel(campo, depois[campo])),
  );
  const nomePara = (campo: Campo) => (id: string) =>
    nomes?.[id] ?? (RESOLVIDOS_PELA_PAGINA.has(campo) && !nomesIncompletos ? t("item que não existe mais") : id);

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="max-w-2xl">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("Publicar v")}
            {draft.version_number}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {published ? (
              <>
                {t("Esta versão se tornará a ativa no atendimento. A versão atual (")}
                {`v${published.version_number}`}
                {t(") continua guardada no histórico, mas deixa de atender.")}
              </>
            ) : (
              t("Esta versão se tornará a ativa no atendimento. É a primeira publicação deste agente.")
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {rascunhoMudou ? (
          <p
            role="alert"
            data-testid="rascunho-mudou"
            className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-xs text-amber-700 dark:text-amber-400"
          >
            {t(
              "O rascunho mudou depois que você abriu esta caixa, e nada foi publicado. O que aparece abaixo já é o conteúdo novo: confira e publique de novo.",
            )}
          </p>
        ) : null}

        <div
          data-testid="o-que-muda"
          className="max-h-[55vh] space-y-2 overflow-y-auto rounded-md border border-border/60 p-3 text-xs"
        >
          {mudou.length === 0 ? (
            <p>{t("Este rascunho é igual à versão publicada: publicar não muda o atendimento.")}</p>
          ) : (
            <>
              {mudou
                .filter((campo) => campo !== "system_prompt")
                .map((campo) => (
                  <Mudanca
                    key={campo}
                    campo={campo}
                    antes={antes[campo]}
                    depois={depois[campo]}
                    nome={nomePara(campo)}
                    t={t}
                  />
                ))}
              {mudou.includes("system_prompt") ? (
                <div data-campo="system_prompt" className="space-y-1">
                  <strong>{t(ROTULO_DO_CAMPO.system_prompt)}:</strong>
                  <DiffDoTexto
                    antes={String(antes.system_prompt ?? "")}
                    depois={String(depois.system_prompt ?? "")}
                  />
                </div>
              ) : (
                <p data-campo="system_prompt">{t("As instruções não mudaram.")}</p>
              )}
            </>
          )}
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>{t("Cancelar")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={(evento) => {
              // A caixa fica aberta até o servidor responder: se o rascunho mudou,
              // é nela que o conteúdo novo aparece. Quem a fecha é a publicação
              // que deu certo, no formulário.
              evento.preventDefault();
              onConfirm();
            }}
            disabled={isPending || rascunhoChegando}
          >
            {isPending ? t("Publicando…") : `${t("Publicar v")}${draft.version_number}`}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Um campo que mudou, do jeito que o tipo dele pede: lista, objeto ou valor solto. */
function Mudanca({
  campo,
  antes,
  depois,
  nome,
  t,
}: {
  campo: Campo;
  antes: unknown;
  depois: unknown;
  nome: (id: string) => string;
  t: Traduz;
}) {
  const rotulo = <strong>{t(ROTULO_DO_CAMPO[campo])}:</strong>;

  if (campo === "followup") return <MudancaDoFollowup antes={antes} depois={depois} nome={nome} t={t} />;

  if (Array.isArray(antes) || Array.isArray(depois)) {
    const { entrou, saiu } = entrouESaiu(antes, depois);
    // Skills: `null` é "todas" e lista é "lista própria" — trocar de um para o
    // outro é a mudança que importa, mesmo com a lista vazia.
    const modoMudou = campo === "skill_names" && (antes == null) !== (depois == null);
    return (
      <div data-campo={campo} className="flex flex-wrap items-center gap-2">
        {rotulo}
        {modoMudou ? (
          <span>
            {`${antes == null ? t("todas") : t("lista própria")} → ${depois == null ? t("todas") : t("lista própria")}`}
          </span>
        ) : null}
        <Pills tone="add" items={entrou.map(nome)} />
        <Pills tone="del" items={saiu.map(nome)} />
        {/* Mesmos itens em outra ordem: mudou, e não há o que listar. */}
        {!modoMudou && entrou.length + saiu.length === 0 ? <span>{t("alterado")}</span> : null}
      </div>
    );
  }

  // Um conjunto de ajustes (o gatilho): diz que mudou, sem despejar a estrutura.
  if ((antes && typeof antes === "object") || (depois && typeof depois === "object")) {
    return (
      <p data-campo={campo}>
        {rotulo} {t("alterado")}
      </p>
    );
  }

  return (
    <p data-campo={campo}>
      {rotulo} {`${valorLegivel(campo, antes, t, nome)} → ${valorLegivel(campo, depois, t, nome)}`}
    </p>
  );
}

/** O follow-up guarda vários ajustes num campo só: cada um vira a sua linha. */
function MudancaDoFollowup({
  antes,
  depois,
  nome,
  t,
}: {
  antes: unknown;
  depois: unknown;
  nome: (id: string) => string;
  t: Traduz;
}) {
  type Followup = Partial<AgentVersionRow["followup"]> | null | undefined;
  const a = antes as Followup;
  const d = depois as Followup;
  const linhas: React.ReactNode[] = [];

  if ((a?.enabled ?? false) !== (d?.enabled ?? false)) {
    linhas.push(
      <p key="enabled">
        <strong>{t("Habilitar gatilhos automáticos de follow-up")}:</strong>{" "}
        {`${ligadoOuNao(a?.enabled ?? false, t)} → ${ligadoOuNao(d?.enabled ?? false, t)}`}
      </p>,
    );
  }
  if (callbacksHabilitados(a) !== callbacksHabilitados(d)) {
    linhas.push(
      <p key="callback">
        <strong>{t("Permitir que o agente marque novos retornos por conta própria")}:</strong>{" "}
        {`${ligadoOuNao(callbacksHabilitados(a), t)} → ${ligadoOuNao(callbacksHabilitados(d), t)}`}
      </p>,
    );
  }
  const fluxos = entrouESaiu(a?.flow_pointer_ids, d?.flow_pointer_ids);
  if (fluxos.entrou.length + fluxos.saiu.length > 0) {
    linhas.push(
      <div key="fluxos" className="space-y-1">
        <Pills label={t("Fluxos adicionados")} tone="add" items={fluxos.entrou.map(nome)} />
        <Pills label={t("Fluxos removidos")} tone="del" items={fluxos.saiu.map(nome)} />
      </div>,
    );
  }
  // O que sobra (o horário de envio, e o que a versão vier a guardar aqui).
  const resto = (f: Followup) =>
    textoEstavel({ ...f, enabled: null, callback_enabled: null, flow_pointer_ids: null });
  if (linhas.length === 0 || resto(a) !== resto(d)) {
    linhas.push(
      <p key="resto">
        <strong>{t(ROTULO_DO_CAMPO.followup)}:</strong> {t("alterado")}
      </p>,
    );
  }

  return (
    <div data-campo="followup" className="space-y-2">
      {linhas}
    </div>
  );
}

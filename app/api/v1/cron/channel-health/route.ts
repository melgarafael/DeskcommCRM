/**
 * channel-health — o vigia que PERGUNTA se a conexão está de pé.
 *
 * ─── Por que perguntar, se o webhook já conta ──────────────────────────────
 *
 * Porque o webhook emudece exatamente quando mais falta. Ele avisa em segundos
 * enquanto o transporte está vivo; quando o transporte morre, o container cai ou
 * a assinatura do webhook se perde, não chega evento nenhum — e "nenhum evento"
 * é indistinguível de "tudo bem". A coluna segue dizendo `WORKING` para sempre.
 *
 * Foi assim que uma desconexão real passou horas despercebida numa instalação de
 * verdade: nada quebrou, nada alertou, e o dono só descobriu ao estranhar que
 * ninguém escrevia e ir olhar por conta própria.
 *
 * Este cron fecha esse buraco pelo único jeito que existe: fazendo a pergunta.
 * Silêncio deixa de ser resposta.
 *
 * ─── O que ele NÃO faz ─────────────────────────────────────────────────────
 *
 * Não reinicia sessão derrubada pela plataforma (`FAILED`/`SCAN_QR_CODE`);
 * reinicia só a sessão que diz `WORKING` e está muda (#5557). Religar sozinho
 * uma conexão que caiu por bloqueio da plataforma é a receita para transformar
 * uma suspensão temporária em definitiva — e reconectar exige, com frequência,
 * um humano com o celular na mão. A exceção é a sessão que AFIRMA estar
 * conectada, tem envio sem ack e não recebe entrada: aí o transporte está vivo
 * e o canal é que ficou mudo; o restart do transporte não desloga nem pede QR.
 *
 * ─── E o watchdog do worker, que RELIGA? ───────────────────────────────────
 *
 * `lib/agent-engine/edge/crm/session-reconciler.ts` religa — e as duas regras
 * não se contradizem porque falam de estados diferentes. Ele retoma APENAS
 * `STOPPED`, que é a sessão que o transporte não iniciou (contêiner reiniciado,
 * com a credencial intacta no volume), e NUNCA `FAILED` nem `SCAN_QR_CODE`, que
 * são justamente os estados de sessão derrubada pela plataforma ou deslogada. É
 * sobre esses dois que o parágrafo acima fala, e sobre eles nada religa sozinho.
 *
 * Se alguém for afrouxar aquele filtro, é este parágrafo que precisa cair
 * primeiro — e a razão dele continua de pé.
 *
 * Auth: Bearer INTERNAL_CRON_SECRET|INTERNAL_SECRET (fail-closed), como os demais.
 *
 * NOTA DE DEPLOY: o agendamento vive no serviço `scheduler` do
 * `docker-compose.prod.yml` — não há `vercel.json` neste repo (self-host).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import {
  CHANNEL_SESSION_REF_COLUMNS,
  DEFAULT_CHANNEL_PROVIDER,
  capabilitiesOf,
  getAdapter,
  resolveSessionRef,
  canalConhecidoSemMensagem,
  type ChannelProvider,
  type ChannelSessionRef,
} from "@/lib/channels";
import { PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO } from "@/lib/channels/capabilities";
import {
  defeitoDoNumero,
  julgarQueda,
  motivoParaGravar,
  sincronizarSaudeDaConexao,
} from "@/lib/channels/health";
import { restartsEsgotados } from "@/lib/channels/starting-preso";
import { sincronizarSessaoTravada } from "@/lib/channels/sessao-travada";
import { normalizarIdioma, type Idioma } from "@/lib/i18n/idiomas";
import { fusoUtilizavel } from "@/lib/tempo/fusos";
import { ehNomeDeSessaoE2E } from "@/lib/channels/sessoes-e2e";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { recursoOcioso } from "@/lib/cron/piso-ocioso";

export const dynamic = "force-dynamic";

/** Teto por rodada. Cada sessão é uma chamada de rede ao transporte. */
const LIMITE = 50;

/**
 * Teto de RESTARTS por rodada (#5557). Cada restart é uma chamada de escrita ao
 * transporte e uma janela de segundos sem canal; uma varredura que reinicia
 * todas as sessões de uma vez transformaria um problema local num apagão.
 */
const LIMITE_DE_REINICIOS_POR_RODADA = 2;

/**
 * Linhas lidas por página — a varredura pagina, e isso não é otimização.
 *
 * O filtro de categoria (voz, sessão de teste) mora no seam
 * (`canalConhecidoSemMensagem`, `ehNomeDeSessaoE2E`) e roda DEPOIS da leitura:
 * reescrevê-lo em SQL criaria uma segunda cópia da lista, que envelhece ao lado
 * da primeira e passa verde sozinha. A consequência de ler só `LIMITE` linhas é
 * a metade silenciosa do #5722: 50 linhas de seed/voz enchem os 50 lugares e a
 * instalação inteira fica sem sonda. Então a leitura vai de página em página até
 * juntar `LIMITE` linhas SONDÁVEIS.
 */
const PAGINA = 100;

/**
 * Teto de páginas por rodada — o limite DECLARADO da varredura.
 *
 * A ordem (mais antigo primeiro) faz a fila andar sozinha: as linhas que sobram
 * nesta rodada são as sondadas mais recentemente e chegam à cabeça nas rodadas
 * seguintes, sem cursor em memória e sem tabela de estado nova. O teto existe
 * para uma tabela patológica (milhares de linhas de categoria, que nunca são
 * carimbadas) não transformar cada batida de cinco minutos num varredor da
 * tabela inteira. Acima disso a cobertura completa deixa de ser garantida numa
 * rodada — é o preço de não gravar "sondado" em quem nunca foi sondado.
 */
const PAGINAS_MAX = 20;

/**
 * O teto de UMA organização nesta rodada (#5722).
 *
 * A fila por antiguidade de sonda já garante que toda linha sai da cabeça, mas
 * não garante que uma organização com muitas sessões MUDAS não ocupe todas as
 * vagas de uma rodada: as mudas voltam para a cabeça a cada batida (o anti-pisco
 * precisa observá-las de novo) e a oficial da outra organização fica esperando.
 * Com `organizações` orgs elegíveis na janela lida, cada uma leva no máximo
 * `LIMITE - (organizações - 1)` linhas: sobra pelo menos um lugar para cada
 * outra, e a dominante continua usando o orçamento quando está sozinha.
 *
 * O piso é 1: uma instalação com mais organizações do que lugares dá a vez a
 * `LIMITE` delas por rodada, e as demais entram nas seguintes — a fila carimba
 * quem foi sondado, então ninguém fica de fora para sempre.
 */
function tetoDaOrganizacao(organizacoes: number): number {
  return Math.max(1, LIMITE - Math.max(0, organizacoes - 1));
}

type LinhaDeSessao = ChannelSessionRef & {
  id: string;
  organization_id: string;
  status: string | null;
  /** O porquê de um número de pé com defeito (`motivoParaGravar`); a tela de Conexões o mostra. */
  status_reason: string | null;
  display_name: string | null;
  phone_number: string | null;
  warmup_started_at: string | null;
  is_warmup_complete: boolean;
  archived_at: string | null;
  /** Observações ruins SEGUIDAS — é onde o anti-pisco guarda a contagem. */
  consecutive_health_fails: number | null;
  /** Quando a sessão entrou no status atual — é a idade que o aviso de `STARTING` usa. */
  last_status_change_at: string | null;
  /**
   * A VEZ da sessão na fila: a varredura ordena por esta coluna e a carimba a
   * cada TENTATIVA. `null` = nunca sondada — a cabeça.
   */
  health_probe_at: string | null;
  /** Onde o vigia do worker guarda as tentativas de restart (`vigia_starting`). */
  metadata: Record<string, unknown> | null;
};

/** Epoch ms do carimbo, ou `null` quando ele não veio/é ilegível. */
function msDoCarimbo(carimbo: string | null | undefined): number | null {
  if (!carimbo) return null;
  const ms = Date.parse(carimbo);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * A sessão tem vez neste vigia?
 *
 * As duas categorias que NÃO têm, e o motivo de cada uma:
 *
 *   - Canal CONHECIDO que não transporta mensagem não tem saúde de mensagem a
 *     vigiar — e a linha de chamada de voz (spec 18) é uma dessas. É decisão de
 *     escopo, não erro, e um `warn` por sessão de voz a cada minuto seria ruído
 *     perpétuo. É `canalConhecidoSemMensagem` e não `!transportaMensagem`
 *     justamente para que um provider DESCONHECIDO não caia aqui em silêncio:
 *     ele segue para o `getAdapter`, que lança, e o `catch` da iteração deixa o
 *     rastro.
 *   - Sessão de teste não é conexão de ninguém (#1032): os seeds do e2e gravam
 *     em `channel_sessions` e nada apaga a linha, então ela continua aqui entre
 *     uma suíte e outra — parada, num status que abre aviso. A pergunta
 *     transformaria esse resíduo de teste em alarme permanente na Central de
 *     quem opera, e é o alarme que ninguém lê que faz o alarme verdadeiro
 *     deixar de ser lido. O nome vem do seam (`resolveSessionRef`), como no
 *     resto do vigia: a lista é a MESMA que a limpeza de fim de suíte apaga.
 *
 * Mora numa função porque tem DOIS leitores com a mesma pergunta: a leitura em
 * páginas (para não gastar os 50 lugares com categoria) e o laço de sonda (para
 * contar `ignoradas`). Duas cópias divergiriam no dia em que alguém mexesse numa
 * delas.
 */
function temVez(s: LinhaDeSessao): boolean {
  if (canalConhecidoSemMensagem(s.provider)) return false;
  return !ehNomeDeSessaoE2E(resolveSessionRef(s));
}

/** Segundos desde o carimbo, ou `null` quando ele não veio/é ilegível. */
function segundosDesde(carimbo: string | null | undefined, agoraMs: number): number | null {
  if (!carimbo) return null;
  const ms = Date.parse(carimbo);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.floor((agoraMs - ms) / 1000));
}

/** Falhou a leitura, o aviso sai em português — nunca deixa de sair. */
async function idiomaDaOrganizacao(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
): Promise<Idioma> {
  const { data } = await admin.from("organizations").select("locale").eq("id", organizationId).maybeSingle();
  return normalizarIdioma((data as { locale?: string | null } | null)?.locale);
}

/**
 * Idioma E fuso da organização, numa consulta só.
 *
 * O aviso da sessão travada é GRAVADO e lido depois por quem opera aquela
 * organização: a hora tem de sair no relógio dela. O contêiner roda em UTC, e
 * sem `organizations.timezone` o "não recebe desde 16:50" mostraria a hora do
 * servidor — o defeito que o parecer do #5660 apontou.
 */
async function contextoDaOrganizacao(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
): Promise<{ idioma: Idioma; fuso: string }> {
  const { data } = await admin
    .from("organizations")
    .select("locale, timezone")
    .eq("id", organizationId)
    .maybeSingle();
  const linha = data as { locale?: string | null; timezone?: string | null } | null;
  return {
    idioma: normalizarIdioma(linha?.locale),
    fuso: fusoUtilizavel(linha?.timezone),
  };
}

/**
 * O QUE RODA DEPOIS DO PORTÃO DO PISO OCIOSO (#3773), na ordem do arquivo.
 *
 * O portão abaixo é saída antecipada da ROTA INTEIRA: em instalação ociosa a
 * rota sai antes de tudo isto. `tests/unit/cron-passa-pelo-portao.test.ts` lê o
 * AST deste arquivo e reprova quando o que está de fato abaixo do portão diverge
 * desta lista — passo novo que não roda na instalação parada não pode nascer
 * sem alguém ver.
 */
const PASSOS_DEPOIS_DO_PORTAO = [
  "const admin",
  "const lidas",
  "const vistas",
  "let brutos",
  "for",
  "const organizacoes",
  "const teto",
  "const porOrganizacao",
  "const sessoes",
  "let comVez",
  "for (l of lidas)",
  "let verificadas",
  "const desfechos",
  "let ignoradas",
  "for (s of sessoes)",
  "return",
] as const;
void PASSOS_DEPOIS_DO_PORTAO;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  // O PISO OCIOSO (#3731): Sem sessão de canal ativa não há saúde de canal a vigiar.
  // A saída vem antes de qualquer consulta da rodada, e o portão responde de um
  // retrato em memória (`lib/cron/piso-ocioso.ts`): esta rota ia ao PostgREST a
  // cada batida só para descobrir que a fila está vazia.
  if (await recursoOcioso("canal_vigiado")) return ok({ pulado: "recurso_ocioso" }, { requestId });

  const admin = createAdminClient();

  // Arquivada não é vigiada: ela foi desligada de propósito, e avisar que uma
  // conexão aposentada está parada é exatamente o ruído que faz o operador
  // ignorar a Central.
  //
  // ─── A FILA: quem foi sondado há mais tempo vem primeiro (#5722) ──────────
  //
  // `health_probe_at` ordena a varredura (nulos primeiro: quem nunca foi
  // sondado é a cabeça) e `id` desempata, para a ordem ser ESTÁVEL entre
  // rodadas. Sem ordenação nenhuma, o Postgres devolve o mesmo lote de 50 toda
  // vez: a sessão oficial de outra organização ficou com o transporte em
  // `FAILED` e a coluna em `WORKING` por três rodadas seguidas, porque o vigia
  // nunca chegou a perguntar por ela. Com a fila nas LINHAS (e não num cursor em
  // memória) a vez sobrevive ao reinício do agendador.
  //
  // A coluna é PRÓPRIA de propósito. `last_health_check_at` significa "última
  // verificação BEM-SUCEDIDA": a tela de Conexões mostra a idade dela e a
  // ferramenta MCP `crm_get_channel_status` a entrega aos agentes — carimbá-la
  // numa pergunta sem resposta faria um transporte fora do ar aparecer como
  // "Verificado agora". E a fila precisa carimbar a TENTATIVA, inclusive a que
  // lança: a linha que só é carimbada no sucesso fica na cabeça para sempre.
  const lidas: LinhaDeSessao[] = [];
  const vistas = new Set<string>();
  let brutos = 0;

  for (let pagina = 0; pagina < PAGINAS_MAX && brutos < LIMITE; pagina++) {
    const { data, error } = await admin
      .from("channel_sessions")
      // A string do select fica LITERAL (com o template do seam) para o cliente
      // tipado inferir as colunas; por constante, ele devolve `GenericStringError`.
      .select(
        `id, organization_id, status, status_reason, display_name, phone_number, warmup_started_at, is_warmup_complete, archived_at, consecutive_health_fails, last_status_change_at, health_probe_at, metadata, ${CHANNEL_SESSION_REF_COLUMNS}`,
      )
      .is("archived_at", null)
      .order("health_probe_at", { ascending: true, nullsFirst: true })
      .order("id", { ascending: true })
      .range(pagina * PAGINA, pagina * PAGINA + PAGINA - 1);

    if (error) {
      logger.error("[channel-health] query falhou", { detail: error.message, requestId });
      return fail("internal_error", error.message, 500, { requestId });
    }

    const paginaDeLinhas = (data ?? []) as LinhaDeSessao[];
    const novas = paginaDeLinhas.filter((l) => !vistas.has(l.id));

    for (const l of novas) {
      vistas.add(l.id);
      lidas.push(l);
      if (temVez(l)) brutos++;
    }

    // Página incompleta = fim da tabela. Nenhuma linha nova = o recorte não
    // andou (offset ignorado, ou a tabela mudando sob a leitura): para em vez de
    // reler a mesma página até o teto e sondar a mesma sessão vinte vezes.
    if (paginaDeLinhas.length < PAGINA || novas.length === 0) break;
  }

  // ─── A FATIA POR ORGANIZAÇÃO (#5722) ──────────────────────────────────────
  //
  // A leitura já trouxe as linhas na ordem da fila. A seleção respeita o teto
  // por organização (ver `tetoDaOrganizacao`): as linhas de categoria entram na
  // lista (é delas que sai `ignoradas`), mas não consomem lugar; a linha que
  // passa do teto da própria organização espera a rodada seguinte, e a fila
  // garante que a espera não é permanente.
  const organizacoes = new Set(
    lidas.filter((l) => temVez(l)).map((l) => l.organization_id),
  );
  const teto = tetoDaOrganizacao(organizacoes.size);
  const porOrganizacao = new Map<string, number>();
  const sessoes: LinhaDeSessao[] = [];
  let comVez = 0;

  for (const l of lidas) {
    if (!temVez(l)) {
      sessoes.push(l);
      continue;
    }
    if (comVez >= LIMITE) break;

    const usadas = porOrganizacao.get(l.organization_id) ?? 0;
    if (usadas >= teto) continue;

    porOrganizacao.set(l.organization_id, usadas + 1);
    sessoes.push(l);
    comVez++;
  }

  let verificadas = 0;
  const desfechos: Record<string, number> = {};
  let ignoradas = 0;

  for (const s of sessoes) {
    if (!temVez(s)) {
      ignoradas++;
      continue;
    }

    try {
      const agora = new Date().toISOString();

      // O CARIMBO DA VEZ vem antes da pergunta, e é ele que faz a fila andar: a
      // leitura ordena por `health_probe_at`, então a linha carimbada sai da
      // cabeça e a rodada seguinte começa onde esta parou. Antes da pergunta, e
      // não depois, porque a sonda que LANÇA — provider que o banco aceita e
      // esta imagem não conhece, transporte que estoura —, a que volta
      // `reachable:false` e a que sai pelo `continue` abaixo também precisam
      // sair: carimbada só no sucesso, uma linha muda ocuparia um dos 50 lugares
      // em toda rodada, e o bloqueio seria permanente e silencioso.
      await admin
        .from("channel_sessions")
        .update({ health_probe_at: agora })
        .eq("id", s.id)
        .eq("organization_id", s.organization_id);

      const sessionRef = resolveSessionRef(s);

      // Pergunta ao CANAL, não ao provider: quem tem sessão para consultar
      // implementa `checkHealth`; quem não tem simplesmente não o expõe, e o
      // vigia segue adiante sem nunca perguntar QUEM ele é — o invariante 1 da
      // doutrina.
      //
      // DENTRO do try, e a diferença é a rodada inteira: `getAdapter` falha
      // FECHADO (`unknown_channel_provider`), e o `catch` desta iteração fica
      // logo abaixo. Enquanto a chamada morava fora, um provider que o banco já
      // aceita e esta imagem ainda não conhece — o clone que aplicou o baseline
      // antes de puxar a imagem nova — abortava `handle()` no meio do laço:
      // TODOS os tenants seguintes daquela rodada ficavam sem vigia, e o
      // operador via 500 no cron sem nenhuma pista de qual linha o derrubou.
      const providerDoCanal = (s.provider ?? DEFAULT_CHANNEL_PROVIDER) as ChannelProvider;
      const adapter = getAdapter(providerDoCanal);
      if (!adapter.checkHealth || !sessionRef) continue;

      const saude = await adapter.checkHealth({
        organizationId: s.organization_id,
        sessionRef,
      });
      verificadas++;

      // `last_health_check_at` continua querendo dizer "última verificação
      // BEM-SUCEDIDA" — é a idade que a tela de Conexões e o MCP mostram. Só a
      // resposta que chegou (`reachable:true`) carimba; a sonda que voltou
      // `reachable:false` anda na fila pela coluna da vez, não por esta.
      if (saude.reachable) {
        await admin
          .from("channel_sessions")
          .update({ last_health_check_at: agora })
          .eq("id", s.id)
          .eq("organization_id", s.organization_id);
      }

      // ─── UMA pergunta que falha não é uma conexão caída ──────────────────
      //
      // Medido: a conexão oficial piscou por 5 minutos e as duas mensagens
      // mandadas nesse intervalo ficaram em `queued` para sempre. Não houve
      // queda — a pergunta ao provedor falhou uma vez.
      //
      // Queda só vale depois de CONFIRMACOES_PARA_QUEDA observações seguidas.
      // Recuperação, não: uma observação boa zera na hora, porque demorar a
      // acreditar na volta segue barrando envio de um canal que já voltou. O
      // contador só é escrito quando muda: a rodada comum (de pé, contador
      // zero) não paga uma escrita por sessão.
      const contadorAnterior = s.consecutive_health_fails ?? 0;
      const julgamento = julgarQueda(saude, contadorAnterior);
      if (julgamento.contador !== contadorAnterior) {
        await admin
          .from("channel_sessions")
          .update({ consecutive_health_fails: julgamento.contador })
          .eq("id", s.id)
          .eq("organization_id", s.organization_id);
      }

      // Enquanto não confirma, o mundo segue como estava: nem status novo no
      // banco, nem aviso. É o pisco sendo absorvido.
      if (julgamento.contador > 0 && !julgamento.confirmada) {
        desfechos.aguardando_confirmacao = (desfechos.aguardando_confirmacao ?? 0) + 1;
        continue;
      }

      // O status novo vale para o banco, mas SÓ quando deu para perguntar:
      // gravar por cima com um erro de rede transitório trocaria informação boa
      // por ruído, e é o mesmo cuidado que a tela de conexões já toma.
      let statusFinal = s.status;
      /** O status mudou NESTA rodada — a idade do status anterior não vale mais. */
      let mudouAgora = false;
      if (saude.reachable && saude.status && saude.status !== s.status) {
        statusFinal = saude.status;
        mudouAgora = true;
        const agora = new Date().toISOString();
        await admin
          .from("channel_sessions")
          .update({ status: saude.status, last_status_change_at: agora })
          .eq("id", s.id)
          .eq("organization_id", s.organization_id);
      }

      // O número de pé com defeito (não recebe, envio restrito) não muda de
      // status — barrar o envio seria pior —, então o defeito vai para o
      // motivo, que a tela de Conexões mostra. Só o motivo que esta regra
      // escreve é tocado (`motivoParaGravar`).
      const motivo = motivoParaGravar(saude, s.status_reason);
      if (motivo !== undefined) {
        await admin
          .from("channel_sessions")
          .update({ status_reason: motivo })
          .eq("id", s.id)
          .eq("organization_id", s.organization_id);
      }

      const apelido = s.display_name ?? s.phone_number ?? "sem nome";
      // The first WORKING webhook starts warmup, even if the phone has yet to
      // be mirrored. Those connections still need a reconnection alert.
      const initialPairing = s.provider === PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO
        && s.warmup_started_at === null && s.is_warmup_complete === false
        && saude.reachable && (saude.status === "SCAN_QR_CODE" || saude.status === "FAILED");
      const desfecho = await sincronizarSaudeDaConexao(
        admin,
        {
          id: s.id,
          organization_id: s.organization_id,
          status: statusFinal,
          status_reason: s.status_reason,
          phone_number: initialPairing ? s.phone_number : undefined,
        },
        // A IDADE do status vai junto: é o que separa um boot de trinta segundos
        // de uma sessão presa em `STARTING` há três dias (#4870). O contador do
        // vigia (`vigia_starting.esgotado`) sobe o aviso para crítico quando as
        // tentativas automáticas de restart acabaram.
        {
          ...saude,
          segundosNoStatus: mudouAgora ? 0 : segundosDesde(s.last_status_change_at, Date.now()),
          restartsEsgotados: restartsEsgotados(s.metadata),
        },
        apelido,
        "varredura",
        // O aviso do número de pé com defeito sai no idioma da organização. A
        // leitura só acontece nesse caso, que é raro — a rodada comum não paga
        // uma consulta a mais por sessão.
        defeitoDoNumero(saude.detail) ? await idiomaDaOrganizacao(admin, s.organization_id) : "pt-BR",
      );
      desfechos[desfecho] = (desfechos[desfecho] ?? 0) + 1;

      // ─── A SESSÃO QUE DIZ `WORKING` E ESTÁ MUDA (#5557) ──────────────────
      //
      // Roda DEPOIS de `sincronizarSaudeDaConexao`: a saúde já atualizou o
      // status desta rodada, e é sobre ele que a regra decide.
      //
      // O restart é uma CAPACIDADE do canal, não do provider: quem sabe
      // reiniciar sem exigir novo pareamento implementa `restartSession`, e
      // quem não implementa (a sessão oficial, por exemplo) não entra aqui —
      // mesmo idioma do `checkHealth` acima, e nenhum nome de transporte nesta
      // rota (invariante 1 da doutrina de canal).
      //
      // `isConfigured()` é o mesmo portão que existia como `if (cliente)`: sem
      // credencial no ambiente não há sessão para reiniciar, e tentar mesmo
      // assim gravaria um `warn` por sessão a cada rodada — o ruído que a
      // categoria de voz já evita.
      // O sinal depende do `ack` POR MENSAGEM, que só a conexão com aparelho
      // pareado grava. Perguntar isto — e não QUAL é o canal — é o invariante 1
      // da doutrina; num canal sem `ack`, todo envio pareceria sem confirmação
      // e o alarme dispararia em massa.
      const confirmaAck = capabilitiesOf(providerDoCanal).confirmaAckPorMensagem;
      if (
        adapter.restartSession &&
        adapter.isConfigured() &&
        confirmaAck &&
        (desfechos.reiniciada ?? 0) < LIMITE_DE_REINICIOS_POR_RODADA
      ) {
        const reiniciarSessao = adapter.restartSession.bind(adapter);
        const desfechoTravada = await sincronizarSessaoTravada(
          {
            admin,
            reiniciar: (nome) =>
              reiniciarSessao({ organizationId: s.organization_id, sessionRef: nome }),
            // O aviso é GRAVADO e lido depois por quem opera esta organização:
            // idioma E fuso dela são resolvidos só no ramo que escreve o aviso.
            contextoDaOrganizacao: () => contextoDaOrganizacao(admin, s.organization_id),
          },
          {
            id: s.id,
            organization_id: s.organization_id,
            sessionRef,
            status: statusFinal,
            apelido,
            // Uma reconexão abre EPISÓDIO novo: envio preso de antes dela não
            // é evidência do estado de agora (ver o sinal compartilhado).
            mudancaDeStatusEm: msDoCarimbo(s.last_status_change_at),
          },
        );
        if (desfechoTravada !== "sem_mudanca") {
          desfechos[desfechoTravada] = (desfechos[desfechoTravada] ?? 0) + 1;
        }
      }
    } catch (err) {
      // Uma sessão problemática não derruba o lote — as outras ainda precisam
      // ser vigiadas, e é justamente numa rodada assim que alguma pode ter caído.
      logger.warn("[channel-health] falhou numa sessão", {
        sessionId: s.id,
        detail: err instanceof Error ? err.message : "erro",
        requestId,
      });
    }
  }

  return ok({ sessoes: sessoes.length, verificadas, ignoradas, ...desfechos }, { requestId });
}

export const GET = handle;
export const POST = handle;

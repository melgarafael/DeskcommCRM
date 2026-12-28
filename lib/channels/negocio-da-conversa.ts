import type { SupabaseClient } from "@supabase/supabase-js";

import { conversaIniciadaPeloCelular } from "@/lib/channels/conversa-iniciada-pelo-celular";

/**
 * A CONEXÃO DECIDE SE A CONVERSA NOVA ABRE NEGÓCIO (issue #4670).
 *
 * ─── A chave, e por que ela é POR CONEXÃO ──────────────────────────────────
 *
 * Uma empresa com vários números usa só alguns para vender: os outros são de
 * suporte, de pós-venda, o celular de um vendedor. Até aqui toda conversa nova,
 * em qualquer número, nascia como card no funil padrão — e o funil enchia de
 * negócio que alguém precisava perder à mão. A chave que existia
 * (`organizations.settings.crm.entrada_automatica_no_funil`) é da organização
 * inteira e vale só para a conversa que o CRM abre: não responde a este pedido.
 *
 * `channel_sessions.conversa_nova_cria_negocio` é `not null default true`, então
 * o DEFAULT é o comportamento de toda instalação de antes: quem só atualiza
 * continua criando card em todo número, e só quem desliga um número vê
 * diferença. Nenhuma tela precisa ser aberta para nada mudar.
 *
 * ─── Onde a decisão é lida, e por quê ──────────────────────────────────────
 *
 * Um lugar só, `garantirLeadDaConversa` (`lib/leads/nascimento-do-lead.ts`), que
 * já é o ponto único dos quatro caminhos que fazem nascer card (pós-entrada,
 * mensagem enviada pelo celular, ligação do voice-agent e conversa aberta pelo
 * CRM) e de qualquer chamador futuro. Recusar em cada chamador seria a mesma
 * regra escrita quatro vezes — e divergindo na primeira correção.
 *
 * A conversa chega ao nascimento pelo `conversationId`, e é dela que sai a
 * conexão (`conversations.channel_session_id`). Uma consulta EMBUTIDA traz as
 * duas coisas de uma vez: o caminho quente da ingestão paga UMA leitura, e só
 * quando um card nasceria (o "já existe" já saiu antes).
 *
 * ─── Falha de leitura: NÃO cria o card nesta mensagem ──────────────────────
 *
 * A recusa aqui é a única do arquivo que é `fail-closed`, e é de propósito: a
 * mensagem seguinte tenta de novo, e o nascimento já é idempotente por contato
 * (RPC com advisory lock). Criar o card que a chave mandou não criar é o erro
 * que NÃO se desfaz sozinho — alguém teria de perceber e apagar à mão; não criar
 * agora se desfaz na próxima mensagem, sem ninguém olhar.
 *
 * ⚠️ A EXCEÇÃO É A COLUNA AUSENTE, e ela não é falha de leitura: num clone que
 * subiu o código sem rodar a migration, o PostgREST devolve 42703 e a chave
 * simplesmente não existe. Aí a resposta certa é o comportamento de hoje
 * (cria), pela mesma razão de `lib/channels/archived.ts`: ausência de coluna
 * significa "nada foi desligado", e recusar todo card por causa de uma migration
 * pendente é a instalação inteira parar de pôr gente no funil.
 *
 * ─── Uma conversa SEM conexão — e a ligação, que não é conversa ────────────
 *
 * Conversa não encontrada (ou conexão ausente da linha embutida) NÃO é falha:
 * não há chave a consultar, e o nascimento segue como hoje. Isso não é hipótese
 * teórica: o voice-agent chama `garantirLeadDaConversa` com o id da LINHA DE
 * CHAMADA em `conversationId` (`workers/voice-agent/index.ts`), que não é uma
 * linha de `conversations`. Recusar aí faria toda ligação de número novo parar
 * de abrir demanda — o oposto do que este arquivo existe para fazer.
 */

/** A coluna da chave. Exportada para a leitura da conexão e para os testes. */
export const COLUNA_DA_CHAVE = "conversa_nova_cria_negocio";

/**
 * A opção da PORTA DO CELULAR (#6462), ao lado da chave principal: quando o
 * operador fala primeiro pelo aparelho conectado, o card nasce na hora
 * (`na_hora`, o padrão e o comportamento de toda instalação de antes) ou só
 * quando o contato responder (`quando_responder`)?
 */
export const COLUNA_DO_MODO_DO_CELULAR = "conversa_pelo_celular_cria_negocio";

export const MODOS_DO_CELULAR = ["na_hora", "quando_responder"] as const;
export type ModoDoCelular = (typeof MODOS_DO_CELULAR)[number];
export const MODO_PADRAO_DO_CELULAR: ModoDoCelular = "na_hora";

/** Leitura do valor bruto: fora do vocabulário cai no padrão (`na_hora`). */
export function modoDoCelular(valor: unknown): ModoDoCelular {
  return valor === "quando_responder" ? "quando_responder" : "na_hora";
}

/** Por qual porta a conversa está pedindo o card. */
export type PortaDaConversa = "entrada" | "celular";

/**
 * `cria` é a decisão; `colunaAusente` só aparece quando o banco não tem a
 * migration — é o comportamento de hoje, com o aviso para quem depura.
 *
 * `aguardandoResposta` (#6462): a fala do operador pelo celular foi adiada
 * porque a conexão está em `quando_responder` — não é a chave principal dizendo
 * "não" (esse caso é `cria: false` sem esta marca). `iniciadaPeloCelular`: a
 * conversa tem a marca de que começou pelo celular e o card vai nascer agora —
 * na resposta do contato, a origem do negócio tem de dizer isso; em qualquer
 * porta, a marca sai quando o card nascer ou o perdido reabrir.
 */
export type DecisaoDaConexao =
  | {
      cria: boolean;
      colunaAusente?: true;
      aguardandoResposta?: true;
      iniciadaPeloCelular?: true;
    }
  | { erro: string };

/**
 * Códigos de "essa coluna não existe": `42703` é o SQLSTATE do Postgres (o que
 * volta quando a coluna aparece num `select`) e `PGRST204` é a recusa do próprio
 * PostgREST. Mesma dupla de `lib/channels/archived.ts`, e aqui a detecção é
 * igualmente estreita: exige que a mensagem NOMEIE a coluna.
 */
const COLUNA_AUSENTE = new Set(["42703", "PGRST204"]);

function ehColunaAusente(error: { code?: string | null; message?: string | null }): boolean {
  if (!COLUNA_AUSENTE.has(error.code ?? "")) return false;
  const mensagem = error.message ?? "";
  // A consulta lê as duas colunas (a chave principal e a opção do celular): se
  // qualquer uma delas ainda não existe, a migration está pendente.
  return mensagem.includes(COLUNA_DA_CHAVE) || mensagem.includes(COLUNA_DO_MODO_DO_CELULAR);
}

/**
 * Só a coluna da #6462 falta (a migration dela está pendente, a da #4670 não).
 * Aí a chave principal EXISTE e continua decidindo: uma conexão desligada não
 * pode voltar a criar card só porque a opção nova ainda não chegou ao banco.
 */
function faltaSoAColunaDoCelular(error: { code?: string | null; message?: string | null }): boolean {
  return ehColunaAusente(error) && !(error.message ?? "").includes(COLUNA_DA_CHAVE);
}

/**
 * A decisão da conexão da conversa, para o nascimento do card.
 *
 * Uma leitura só, com a organização no filtro junto com a conversa — o mesmo
 * critério de tenancy de todo o resto do repositório: id de conversa não é
 * segredo, e `organization_id` na consulta é o que impede uma organização de
 * ler a chave da outra.
 */
export async function conversaAbreNegocio(
  db: SupabaseClient,
  organizationId: string,
  conversationId: string,
  opcoes?: { porta?: PortaDaConversa },
): Promise<DecisaoDaConexao> {
  const ler = (colunasDaConexao: string) =>
    db
      .from("conversations")
      // Embutida (many-to-one) numa ida só ao banco, e pela COLUNA da chave
      // estrangeira (`channel_sessions:channel_session_id`), que é a forma que o
      // resto do repo já usa no caminho de envio — e a que o dublê de `pg` dos
      // invariantes entende (`tests/pg-como-supabase.ts`).
      //
      // As DUAS chaves da conexão (#4670 e #6462) e o `metadata` da conversa (a
      // marca de que ela começou pelo celular) vêm na MESMA leitura: o caminho
      // quente da ingestão não paga ida a mais para decidir a porta do celular.
      .select(`channel_session_id, metadata, channel_sessions:channel_session_id(${colunasDaConexao})`)
      .eq("organization_id", organizationId)
      .eq("id", conversationId)
      .maybeSingle();

  let { data, error } = await ler(`${COLUNA_DA_CHAVE}, ${COLUNA_DO_MODO_DO_CELULAR}`);
  // Banco sem a coluna do celular: relê só a chave principal (o modo fica no
  // padrão `na_hora`, que é o que a coluna ausente significa). Mesma releitura
  // de `lerOpcoesDoCanal` para a tela.
  if (error && faltaSoAColunaDoCelular(error)) ({ data, error } = await ler(COLUNA_DA_CHAVE));

  if (error) {
    if (ehColunaAusente(error)) return { cria: true, colunaAusente: true };
    // Falha de VERDADE: não cria nesta mensagem (ver o cabeçalho). A próxima
    // resolve — o nascimento é idempotente por contato.
    return { erro: (error.message ?? "falha ao ler a conexão").slice(0, 120) };
  }

  const conversa = data as { channel_sessions?: unknown; metadata?: unknown } | null;
  const conexao = conversa?.channel_sessions as Record<string, unknown> | null | undefined;
  const valor = conexao?.[COLUNA_DA_CHAVE];
  // Só o `false` explícito recusa. Linha ausente, relação ausente ou valor nulo
  // caem no comportamento de hoje: a chave que existe é booleana `not null`, e
  // qualquer coisa fora isso não é a chave dizendo "não".
  if (valor === false) return { cria: false };

  const porta = opcoes?.porta ?? "entrada";
  // A opção da porta do celular (#6462) só vale para a fala do OPERADOR pelo
  // aparelho. A conversa RECEBIDA (anúncio, orgânico) ignora o valor: nenhum
  // dos dois modos muda o caminho de quem chega.
  if (porta === "celular" && modoDoCelular(conexao?.[COLUNA_DO_MODO_DO_CELULAR]) === "quando_responder") {
    return { cria: false, aguardandoResposta: true };
  }

  // Na resposta do contato, a conversa que começou pelo celular mantém a marca
  // para o card nascer com origem `whatsapp_operador` (ver
  // `lib/channels/conversa-iniciada-pelo-celular.ts`). Vale em QUALQUER porta:
  // se a conexão voltou para `na_hora` e o operador falou de novo antes da
  // resposta, o card nasce pelo celular (a origem já é a do operador) e a marca
  // tem de sair do mesmo jeito.
  const iniciadaPeloCelular = conversaIniciadaPeloCelular(conversa?.metadata);
  return {
    cria: true,
    ...(iniciadaPeloCelular ? { iniciadaPeloCelular: true as const } : {}),
  };
}

/** Leitura para o cartão da conexão. `null` = não achei a conexão (ou está arquivada). */
export async function lerNegocioDoCanal(
  db: SupabaseClient,
  organizationId: string,
  canalId: string,
): Promise<boolean | null> {
  const { data, error } = await db
    .from("channel_sessions")
    .select(COLUNA_DA_CHAVE)
    .eq("organization_id", organizationId)
    .eq("id", canalId)
    .maybeSingle();
  if (error || !data) return null;
  return (data as Record<string, unknown>)[COLUNA_DA_CHAVE] !== false;
}

/**
 * Gravação pelo cartão da conexão, com a organização no filtro e a linha
 * devolvida no `select` — sem linha, não houve gravação (`null`, e a rota
 * responde 404 em vez de dizer "salvo" para um canal que não é desta
 * organização).
 */
export async function salvarNegocioDoCanal(
  db: SupabaseClient,
  organizationId: string,
  canalId: string,
  cria: boolean,
): Promise<boolean | null> {
  const { data, error } = await db
    .from("channel_sessions")
    .update({ [COLUNA_DA_CHAVE]: cria })
    .eq("organization_id", organizationId)
    .eq("id", canalId)
    .select("id")
    .maybeSingle();
  if (error || !data) return null;
  return cria;
}

/**
 * Leitura das DUAS opções do cartão da conexão numa ida só: a chave principal
 * (#4670) e a porta do celular (#6462). `null` = conexão não encontrada (ou de
 * outra organização). Valor ausente ou fora do vocabulário cai no padrão do
 * banco (`true` e `na_hora`), que é o comportamento de toda instalação de antes.
 */
export async function lerOpcoesDoCanal(
  db: SupabaseClient,
  organizationId: string,
  canalId: string,
): Promise<{ ligado: boolean; modoDoCelular: ModoDoCelular } | null> {
  const { data, error } = await db
    .from("channel_sessions")
    .select(`${COLUNA_DA_CHAVE}, ${COLUNA_DO_MODO_DO_CELULAR}`)
    .eq("organization_id", organizationId)
    .eq("id", canalId)
    .maybeSingle();
  if (error) {
    // Instalação que subiu o código antes da migration: a tela tem de continuar
    // lendo a chave da #4670 e mostrar o padrão de hoje, não sumir com a conexão.
    if (!ehColunaAusente(error)) return null;
    const legado = await db
      .from("channel_sessions")
      .select(COLUNA_DA_CHAVE)
      .eq("organization_id", organizationId)
      .eq("id", canalId)
      .maybeSingle();
    if (legado.error || !legado.data) return null;
    return {
      ligado: (legado.data as Record<string, unknown>)[COLUNA_DA_CHAVE] !== false,
      modoDoCelular: MODO_PADRAO_DO_CELULAR,
    };
  }
  if (!data) return null;
  const linha = data as Record<string, unknown>;
  return {
    ligado: linha[COLUNA_DA_CHAVE] !== false,
    modoDoCelular: modoDoCelular(linha[COLUNA_DO_MODO_DO_CELULAR]),
  };
}

/** Leitura da opção da porta do celular. `null` = conexão não encontrada. */
export async function lerModoDoCelularDoCanal(
  db: SupabaseClient,
  organizationId: string,
  canalId: string,
): Promise<ModoDoCelular | null> {
  const { data, error } = await db
    .from("channel_sessions")
    .select(COLUNA_DO_MODO_DO_CELULAR)
    .eq("organization_id", organizationId)
    .eq("id", canalId)
    .maybeSingle();
  if (error || !data) return null;
  return modoDoCelular((data as Record<string, unknown>)[COLUNA_DO_MODO_DO_CELULAR]);
}

/** Gravação da opção da porta do celular, com organização no filtro e linha devolvida. */
export async function salvarModoDoCelularDoCanal(
  db: SupabaseClient,
  organizationId: string,
  canalId: string,
  modo: ModoDoCelular,
): Promise<ModoDoCelular | null> {
  const { data, error } = await db
    .from("channel_sessions")
    .update({ [COLUNA_DO_MODO_DO_CELULAR]: modo })
    .eq("organization_id", organizationId)
    .eq("id", canalId)
    .select("id")
    .maybeSingle();
  if (error || !data) return null;
  return modo;
}

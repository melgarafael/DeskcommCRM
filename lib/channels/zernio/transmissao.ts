/**
 * A transmissão pelo parceiro — os broadcasts dele (`/v2/broadcasts`; até
 * 11/12/2026, `/v1/broadcasts`).
 *
 * Fonte: a especificação publicada (https://docs.zernio.com/api/openapi, versão
 * 1.290.1, lida em 16/10/2026) e a prova real do mesmo dia (2 destinatários,
 * entregues em 1 a 3 s). O caminho é sempre o mesmo: criar o rascunho com o
 * modelo → pôr os telefones → mandar → ler o relatório por destinatário.
 *
 * Três coisas que a documentação não diz e a prova mediu:
 *
 *  - O `variableMapping` não é aplicado: a variável chegou ao celular como
 *    "{{1}}". O valor que sai é o TEXTO de cada parâmetro de `components`. Por
 *    isso vai o valor já escrito nos dois lugares — se um dia o mapeamento
 *    passar a valer, ele diz a mesma coisa.
 *  - O nome que o parceiro guarda de cada contato é o número (`contactName`),
 *    inclusive de quem o CRM conhece pelo nome. Nome por destinatário não
 *    existe aqui — e é por isso que a campanha só transmite texto fixo.
 *  - O `profileId` obrigatório não está na conexão: vem da conta — na v2, em
 *    `GET /v2/accounts/{accountId}` (um id simples).
 *
 * O que a v2 mudou para este caminho (openapi-v2 lido em 11/12/2026):
 *
 *  - Criar e mandar pedem `Idempotency-Key`, e mandar responde 202 com uma
 *    TAREFA (`broadcast_send`), não com o estado da transmissão.
 *  - Até 1.000 telefones por chamada de destinatários (eram 20.000).
 *  - O relatório por destinatário vem em páginas por CURSOR, não por
 *    deslocamento — ver `destinatarios`.
 *  - "Não dá neste estado" (mandar o que já saiu, cancelar o que acabou) é
 *    409 `invalid_resource_state`, não 400 — ver `ehEstadoQueNaoPermite`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  ErroDaTransmissao,
  digitosDoTelefone,
  type DestinatarioDaTransmissao,
  type EscopoDaTransmissao,
  type EstadoDaTransmissao,
  type OpsDeTransmissao,
} from "../transmissao-tipos";
import { chamarV2 } from "./api-v2";
import { resolveZernioCreds, type ZernioCredentials } from "./credentials";

/** A v2 aceita até 1.000 telefones por chamada de destinatários. */
const TELEFONES_POR_CHAMADA = 1_000;

const ESTADOS: ReadonlySet<string> = new Set(["draft", "scheduled", "sending", "completed", "failed", "cancelled"]);
const STATUS_DO_DESTINATARIO: ReadonlySet<string> = new Set(["pending", "sent", "delivered", "read", "failed"]);

type Bruto = Record<string, unknown>;

function texto(v: unknown): string | null {
  if (typeof v === "string" && v.trim() !== "") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

function estadoDe(v: unknown): EstadoDaTransmissao {
  const s = texto(v);
  if (s && ESTADOS.has(s)) return s as EstadoDaTransmissao;
  throw new ErroDaTransmissao(502, "estado_desconhecido", `estado de transmissão desconhecido: ${s ?? "vazio"}`);
}

export function destinatarioDoParceiro(r: Bruto): DestinatarioDaTransmissao | null {
  const telefone = digitosDoTelefone(texto(r.platformIdentifier));
  const status = texto(r.status);
  if (!telefone || !status || !STATUS_DO_DESTINATARIO.has(status)) return null;
  return {
    telefone,
    status: status as DestinatarioDaTransmissao["status"],
    idDaMensagem: texto(r.messageId),
    codigoDoErro: texto(r.errorCode),
    erro: texto(r.errorExplanation) ?? texto(r.error),
    enviadoEm: texto(r.sentAt),
    entregueEm: texto(r.deliveredAt),
    lidoEm: texto(r.readAt),
  };
}

export async function transmissaoDoParceiro(
  admin: SupabaseClient,
  escopo: EscopoDaTransmissao,
): Promise<OpsDeTransmissao | null> {
  const { data } = await admin
    .from("channel_sessions")
    .select("zernio_account_id")
    .eq("organization_id", escopo.organizationId)
    .eq("id", escopo.channelSessionId)
    .maybeSingle();
  const accountId = (data as { zernio_account_id?: string | null } | null)?.zernio_account_id ?? null;
  if (!accountId) return null;

  let credenciais: ZernioCredentials | null = null;
  /** Lido uma vez por rodada: a mesma conta, a mesma resposta. */
  let perfilDaConta: string | null = null;
  async function creds(): Promise<ZernioCredentials> {
    credenciais ??= await resolveZernioCreds(admin, { organizationId: escopo.organizationId, accountId: accountId! });
    if (!credenciais) throw new ErroDaTransmissao(401, "sem_credencial", "a conexão não tem credencial do provedor");
    return credenciais;
  }

  async function chamar<T extends Bruto>(
    metodo: "GET" | "POST" | "DELETE",
    caminho: string,
    opcoes: { corpo?: unknown; consulta?: Record<string, string | undefined>; idempotente?: boolean } = {},
  ): Promise<T> {
    const r = await chamarV2<T>(await creds(), metodo, caminho, opcoes);
    if (!r.ok) {
      throw new ErroDaTransmissao(
        r.status,
        r.erro.codigo ?? `http_${r.status}`,
        `${r.status} ${r.erro.mensagem ?? r.statusText}`.trim(),
      );
    }
    return (r.json ?? {}) as T;
  }

  async function perfil(): Promise<string> {
    if (perfilDaConta) return perfilDaConta;
    const conta = await chamar<{ profileId?: unknown }>("GET", `/accounts/${encodeURIComponent(accountId!)}`);
    const id = texto(conta.profileId);
    if (!id) throw new ErroDaTransmissao(404, "sem_perfil", "a conta do provedor não tem perfil para a transmissão");
    perfilDaConta = id;
    return id;
  }

  /**
   * O cursor de cada página do relatório, pelo deslocamento em que ela começa.
   *
   * O contrato (`OpsDeTransmissao.destinatarios`) pagina por DESLOCAMENTO, e as
   * duas leituras da campanha andam página a página a partir do zero, na mesma
   * rodada. A v2 só pagina por cursor: guardar o cursor de "depois de N lidos"
   * deixa o contrato como está. Um deslocamento sem cursor guardado é leitura
   * fora de ordem — recusar é melhor que devolver a página errada.
   */
  const cursores = new Map<string, Map<number, string>>();

  async function lerEstado(id: string): Promise<{ estado: EstadoDaTransmissao }> {
    // Na v2 a transmissão vem na raiz; `broadcast` fica para a forma antiga.
    const j = await chamar<{ broadcast?: Bruto; status?: unknown }>("GET", `/broadcasts/${encodeURIComponent(id)}`);
    return { estado: estadoDe(j.status ?? j.broadcast?.status) };
  }

  return {
    async criar({ nome, modelo }) {
      const template: Bruto = { name: modelo.name, language: modelo.language };
      if (modelo.components.length > 0) template.components = modelo.components;
      if (modelo.valoresDoCorpo.length > 0) {
        template.variableMapping = Object.fromEntries(
          modelo.valoresDoCorpo.map((valor, i) => [String(i + 1), { field: "custom", customValue: valor }]),
        );
      }
      const j = await chamar<{ broadcast?: Bruto }>("POST", "/broadcasts", {
        corpo: {
          profileId: await perfil(),
          accountId,
          platform: "whatsapp",
          name: nome.slice(0, 200),
          template,
        },
        idempotente: true,
      });
      const id = texto(j.broadcast?.id);
      if (!id) throw new ErroDaTransmissao(502, "sem_id", "o provedor não devolveu o id da transmissão");
      return { id };
    },

    async adicionar(id, telefones) {
      let adicionados = 0;
      let pulados = 0;
      for (let i = 0; i < telefones.length; i += TELEFONES_POR_CHAMADA) {
        const lote = telefones.slice(i, i + TELEFONES_POR_CHAMADA).map((t) => `+${digitosDoTelefone(t)}`);
        const j = await chamar<{ added?: unknown; skipped?: unknown }>(
          "POST",
          `/broadcasts/${encodeURIComponent(id)}/recipients`,
          { corpo: { phones: lote } },
        );
        adicionados += Number(j.added ?? 0) || 0;
        pulados += Number(j.skipped ?? 0) || 0;
      }
      return { adicionados, pulados };
    },

    async enviar(id) {
      // 202 com a TAREFA de envio: `queued`/`running` é "saindo"; `failed` é a
      // recusa, com o motivo da tarefa; `succeeded` já terminou, e quem diz o
      // estado final é a própria transmissão.
      const tarefa = await chamar<{ status?: unknown; errors?: unknown }>(
        "POST",
        `/broadcasts/${encodeURIComponent(id)}/send`,
        { idempotente: true },
      );
      const status = texto(tarefa.status);
      if (status === "failed") {
        const primeiro = Array.isArray(tarefa.errors) ? (tarefa.errors[0] as Bruto | undefined) : undefined;
        throw new ErroDaTransmissao(
          502,
          texto(primeiro?.code) ?? "envio_falhou",
          texto(primeiro?.message) ?? "o provedor recusou o envio da transmissão",
        );
      }
      if (status === "succeeded") return lerEstado(id);
      return { estado: "sending" };
    },

    ler: lerEstado,

    async destinatarios(id, { pular, quantos }) {
      const daTransmissao = cursores.get(id) ?? new Map<number, string>();
      cursores.set(id, daTransmissao);
      const cursor = pular === 0 ? undefined : daTransmissao.get(pular);
      if (pular !== 0 && !cursor) {
        throw new ErroDaTransmissao(502, "pagina_fora_de_ordem", `o relatório só se lê em ordem (deslocamento ${pular} sem cursor)`);
      }
      const j = await chamar<{ data?: Bruto[]; pagination?: Bruto; summary?: Bruto }>(
        "GET",
        `/broadcasts/${encodeURIComponent(id)}/recipients`,
        { consulta: { limit: String(Math.min(Math.max(quantos, 1), 100)), cursor } },
      );
      // Sem lista ou sem `hasMore` não há leitura: tratar como página vazia daria
      // por limpo um rascunho desconhecido e por falha quem o provedor entregou.
      const brutos = j.data;
      if (!Array.isArray(brutos) || typeof j.pagination?.hasMore !== "boolean") {
        throw new ErroDaTransmissao(502, "relatorio_inesperado", "o relatório de destinatários veio em formato inesperado");
      }
      const proximo = texto(j.pagination.nextCursor);
      if (proximo) daTransmissao.set(pular + brutos.length, proximo);
      return {
        itens: brutos.map(destinatarioDoParceiro).filter((d): d is DestinatarioDaTransmissao => d !== null),
        temMais: j.pagination.hasMore === true && brutos.length > 0 && proximo !== null,
        lidos: brutos.length,
        total: typeof j.summary?.total === "number" ? j.summary.total : null,
      };
    },

    async cancelar(id) {
      try {
        await chamar("POST", `/broadcasts/${encodeURIComponent(id)}/cancel`);
      } catch (err) {
        // "Não dá para cancelar neste estado": já terminou, ou nem saiu do
        // rascunho. Nos dois casos não há o que parar, e não é falha de quem cancela.
        if (err instanceof ErroDaTransmissao && err.ehEstadoQueNaoPermite) return;
        throw err;
      }
    },

    async descartar(id) {
      try {
        await chamar("DELETE", `/broadcasts/${encodeURIComponent(id)}`);
        return true;
      } catch (err) {
        if (err instanceof ErroDaTransmissao) {
          if (err.status === 404) return true;
          // Só rascunho se apaga; a v2 recusa o resto com 409
          // `invalid_resource_state`. Outro status lança, e a campanha pausa sem
          // esquecer o id.
          if (err.ehEstadoQueNaoPermite || err.status === 409) return false;
        }
        throw err;
      }
    },
  };
}

/**
 * O cliente da API do serviço de conexão (easyCoexistence).
 *
 * ─── O que ele resolve ──────────────────────────────────────────────────────
 *
 * Conectar o número oficial mantendo o app WhatsApp Business no celular
 * (coexistência) exige o Embedded Signup, e o Embedded Signup exige um Tech
 * Provider da Meta — que quem instala o CRM no próprio servidor em geral não é
 * (`docs/doctrine/restricao-de-canal.md`). O serviço é um Tech Provider: a pessoa
 * conecta o número lá, e esta API devolve o token da Meta DAQUELE número.
 *
 * ─── A chave é de quem usa, e não fica aqui ─────────────────────────────────
 *
 * Cada empresa usa a chave da conta DELA. A chave serve para duas chamadas (buscar
 * a credencial do número e apontar a entrega para cá) e é descartada: depois disso
 * o envio vai direto à Meta e a entrada é conferida pelo segredo do número. Guardar
 * uma chave que não é mais usada seria só mais um segredo para vazar.
 *
 * Nenhuma função daqui põe a chave, o token ou o segredo em log ou em mensagem.
 */
import { z } from "zod";

import { PREFIXO_DO_SEGREDO } from "./webhook";

/** O nome que a tela mostra. Vem do servidor: nome de provedor não sai de `lib/channels/`. */
export const ROTULO_DO_SERVICO = "easyCoexistence";
export const URL_DE_CADASTRO_DO_SERVICO =
  "https://easycoexistence.com/signup?utm_source=crm_open_source&utm_medium=integration&utm_campaign=conexao_por_servico";

const BASE = "https://easycoexistence.com/api/v1";
const TEMPO_LIMITE_MS = 15_000;

export const chaveDoServicoSchema = z
  .string()
  .trim()
  .regex(/^ec_live_[A-Za-z0-9_-]{16,200}$/);

export type MotivoDaFalha =
  /** 401: a chave não existe ou foi revogada. */
  | "chave_recusada"
  /** 403: a conta ainda não conectou nenhum número. */
  | "sem_numero"
  /** 402: assinatura inativa, ou esperando o cartão. */
  | "cobranca"
  | "muitas_tentativas"
  /** 404/409: o número saiu da conta. */
  | "numero_indisponivel"
  /** O serviço falou com a Meta e ela recusou. */
  | "meta_recusou"
  /** Rede, tempo esgotado, 5xx ou resposta fora do contrato. Não é culpa da chave. */
  | "fora_do_ar";

export type Resposta<T> = { ok: true; valor: T } | { ok: false; motivo: MotivoDaFalha; status: number | null };

function motivoDoStatus(status: number): MotivoDaFalha {
  if (status === 401) return "chave_recusada";
  if (status === 402) return "cobranca";
  if (status === 403) return "sem_numero";
  if (status === 404 || status === 409) return "numero_indisponivel";
  if (status === 429) return "muitas_tentativas";
  if (status === 502) return "meta_recusou";
  return "fora_do_ar";
}

async function chamar<T>(
  chave: string,
  caminho: string,
  contrato: z.ZodType<T>,
  corpo?: Record<string, unknown>,
): Promise<Resposta<T>> {
  let resposta: Response;
  let json: unknown;
  try {
    resposta = await fetch(`${BASE}${caminho}`, {
      method: corpo ? "PUT" : "GET",
      headers: {
        Authorization: `Bearer ${chave}`,
        ...(corpo ? { "Content-Type": "application/json" } : {}),
      },
      ...(corpo ? { body: JSON.stringify(corpo) } : {}),
      // A chave não segue redirecionamento: a API não redireciona, e se um dia
      // redirecionar é preferível parar a entregá-la a outro endereço.
      redirect: "error",
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
    json = await resposta.json().catch(() => null);
  } catch {
    return { ok: false, motivo: "fora_do_ar", status: null };
  }
  if (!resposta.ok) return { ok: false, motivo: motivoDoStatus(resposta.status), status: resposta.status };
  const lido = contrato.safeParse(json);
  if (!lido.success) return { ok: false, motivo: "fora_do_ar", status: resposta.status };
  return { ok: true, valor: lido.data };
}

const idDaMeta = z.string().regex(/^\d{5,30}$/);

const numeroSchema = z.object({
  id: z.string().min(1),
  phone: z.string().nullish(),
  name: z.string().nullish(),
  waba_id: idDaMeta.nullish(),
  phone_number_id: idDaMeta.nullish(),
  status: z.string(),
  kind: z.string().nullish(),
  token_ready: z.boolean(),
});

export interface NumeroNoServico {
  id: string;
  /** O ID do número na Meta: diz se conectar troca o número em produção ou só a credencial dele. */
  phoneNumberId: string | null;
  telefone: string | null;
  nome: string | null;
  /** `false` = o serviço ainda não tem o token do número (ou o suspendeu). */
  pronto: boolean;
  /** O número continua também no app WhatsApp Business do celular. */
  coexistencia: boolean;
}

const paraATela = (n: z.infer<typeof numeroSchema>): NumeroNoServico => ({
  id: n.id,
  phoneNumberId: n.phone_number_id ?? null,
  telefone: n.phone ?? null,
  nome: n.name ?? null,
  pronto: n.token_ready && Boolean(n.waba_id && n.phone_number_id),
  coexistencia: n.kind === "coexistence",
});

export async function listarNumeros(chave: string): Promise<Resposta<NumeroNoServico[]>> {
  const r = await chamar(chave, "/connections", z.object({ data: z.array(numeroSchema) }));
  return r.ok ? { ok: true, valor: r.valor.data.map(paraATela) } : r;
}

const credencialSchema = numeroSchema.extend({
  credentials: z.object({ access_token: z.string().min(20).nullish() }),
});

export interface CredencialDoNumero {
  phoneNumberId: string;
  wabaId: string;
  token: string;
  coexistencia: boolean;
}

/** A credencial da Meta do número. `null` = o serviço ainda não a tem. */
export async function buscarCredencial(chave: string, id: string): Promise<Resposta<CredencialDoNumero | null>> {
  const r = await chamar(chave, `/connections/${encodeURIComponent(id)}?credentials=1`, credencialSchema);
  if (!r.ok) return r;
  const { phone_number_id, waba_id, kind, credentials } = r.valor;
  if (!phone_number_id || !waba_id || !credentials.access_token) return { ok: true, valor: null };
  return {
    ok: true,
    valor: {
      phoneNumberId: phone_number_id,
      wabaId: waba_id,
      token: credentials.access_token,
      coexistencia: kind === "coexistence",
    },
  };
}

const entregaSchema = z.object({
  forward_url: z.string().nullish(),
  webhook_url: z.string().nullish(),
  forward_secret: z.string().startsWith(PREFIXO_DO_SEGREDO).optional(),
});

/** Para onde as mensagens deste número vão HOJE. `null` = para lugar nenhum. */
export async function destinoAtual(chave: string, id: string): Promise<Resposta<string | null>> {
  const r = await chamar(chave, `/connections/${encodeURIComponent(id)}/inbound`, entregaSchema);
  return r.ok ? { ok: true, valor: r.valor.forward_url ?? r.valor.webhook_url ?? null } : r;
}

/**
 * Aponta a entrega do número para `url` e devolve o segredo da assinatura.
 *
 * `rotate_secret` SEMPRE: o serviço só mostra o segredo quando o cria, e sem isto a
 * reconexão de um número que já apontava para cá voltaria sem segredo nenhum.
 */
export async function apontarEntrega(chave: string, id: string, url: string): Promise<Resposta<string>> {
  const r = await chamar(chave, `/connections/${encodeURIComponent(id)}/inbound`, entregaSchema, {
    mode: "managed",
    forward_url: url,
    rotate_secret: true,
  });
  if (!r.ok) return r;
  return r.valor.forward_secret
    ? { ok: true, valor: r.valor.forward_secret }
    : { ok: false, motivo: "fora_do_ar", status: 200 };
}

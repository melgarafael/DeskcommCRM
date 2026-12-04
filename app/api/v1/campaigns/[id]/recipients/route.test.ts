/**
 * O CÓDIGO DA FALHA VAI AO LADO DA FRASE (#5386).
 *
 * A tela da campanha só consegue oferecer o caminho para liberar o modo de
 * teste do número se a linha do destinatário disser QUE falha foi — o texto
 * cru ("Envio automático bloqueado pelo modo de teste do canal.") não diz de
 * quem é o modo nem onde mudar. Este teste prende as duas pontas do payload:
 * `codigo_da_falha` novo, e `motivo_da_falha` com a MESMA frase de antes para
 * todos os outros consumidores.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { FRASES_DA_PLATAFORMA } from "@/lib/channels/erro-da-plataforma";

import { GET } from "./route";

vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(),
  tetoDeEscritaDoToken: vi.fn(),
}));

const ORG = "22222222-2222-4222-8222-222222222222";
const CAMPANHA = "33333333-3333-4333-8333-333333333333";
const TEXTO_DO_MODO_DE_TESTE = "Envio automático bloqueado pelo modo de teste do canal.";

type Linha = Record<string, unknown>;

function destinatario(extra: Linha): Linha {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    organization_id: ORG,
    campaign_id: CAMPANHA,
    contact_id: "44444444-4444-4444-8444-444444444444",
    channel_session_id: null,
    status: "failed",
    eligibility_status: "eligible",
    exclusion_reason: null,
    sent_at: null,
    delivered_at: null,
    read_at: null,
    replied_at: null,
    opted_out_at: null,
    last_error_code: null,
    last_error_detail: null,
    created_at: "2026-11-28T12:00:00.000Z",
    contacts: { name: "Ana", display_name: null },
    ...extra,
  };
}

/** Client PostgREST de mentira: só a cadeia que a rota usa, devolvendo as linhas. */
function bancada(linhas: Linha[]) {
  const consulta: Record<string, unknown> = {};
  for (const metodo of ["eq", "order", "limit", "select", "or"]) {
    consulta[metodo] = () => consulta;
  }
  consulta.then = (resolver: (valor: { data: Linha[]; error: null }) => unknown) =>
    Promise.resolve({ data: linhas, error: null }).then(resolver);
  return { from: () => consulta };
}

async function listar(linhas: Linha[]) {
  vi.mocked(resolveAuthDual).mockResolvedValue({
    ok: true,
    supabase: bancada(linhas),
    organizationId: ORG,
    via: "session",
    idioma: "pt-BR",
  } as unknown as Awaited<ReturnType<typeof resolveAuthDual>>);
  const resposta = await GET(
    new NextRequest(`http://localhost/api/v1/campaigns/${CAMPANHA}/recipients?limit=10`),
    { params: Promise.resolve({ id: CAMPANHA }) },
  );
  expect(resposta.status).toBe(200);
  const corpo = (await resposta.json()) as { data: Array<Record<string, unknown>> };
  return corpo.data;
}

describe("destinatários: o código da falha ao lado da frase", () => {
  beforeEach(() => {
    vi.mocked(tetoDeEscritaDoToken).mockResolvedValue(null);
  });

  it("modo de teste do canal: devolve o código e mantém a frase crua intacta", async () => {
    const [linha] = await listar([
      destinatario({ last_error_code: "pre_go_live", last_error_detail: TEXTO_DO_MODO_DE_TESTE }),
    ]);

    expect(linha!.codigo_da_falha).toBe("pre_go_live");
    // O `motivo_da_falha` não muda: o inbox e os outros consumidores dependem do
    // texto que já estava no ar antes desta issue.
    expect(linha!.motivo_da_falha).toBe(TEXTO_DO_MODO_DE_TESTE);
  });

  it("rodada achatou o código em send_failed: o detalhe da trava devolve pre_go_live", async () => {
    const [linha] = await listar([
      destinatario({ last_error_code: "send_failed", last_error_detail: TEXTO_DO_MODO_DE_TESTE }),
    ]);

    expect(linha!.codigo_da_falha).toBe("pre_go_live");
    expect(linha!.motivo_da_falha).toBe(TEXTO_DO_MODO_DE_TESTE);
  });

  it("acesso não verificado tem código próprio", async () => {
    const [linha] = await listar([
      destinatario({
        last_error_code: "pre_go_live_indisponivel",
        last_error_detail: "Não foi possível verificar o acesso da IA. Nenhuma mensagem foi enviada.",
      }),
    ]);

    expect(linha!.codigo_da_falha).toBe("pre_go_live_indisponivel");
  });

  it("outra falha continua com o código e a frase de antes", async () => {
    const [linha] = await listar([
      destinatario({ last_error_code: "131050", last_error_detail: "Meta chose not to deliver" }),
    ]);

    expect(linha!.codigo_da_falha).toBe("131050");
    expect(linha!.motivo_da_falha).toBe(FRASES_DA_PLATAFORMA["131050"]);
  });

  it("falha sem código conhecido não vira modo de teste", async () => {
    const [linha] = await listar([
      destinatario({ last_error_code: "send_failed", last_error_detail: "O provedor caiu" }),
    ]);

    expect(linha!.codigo_da_falha).toBe("send_failed");
    expect(linha!.motivo_da_falha).toBe("O provedor caiu");
  });

  it("destinatário que não falhou não carrega código nem frase", async () => {
    const [linha] = await listar([destinatario({ status: "pending" })]);

    expect(linha!.codigo_da_falha).toBeNull();
    expect(linha!.motivo_da_falha).toBeNull();
  });
});

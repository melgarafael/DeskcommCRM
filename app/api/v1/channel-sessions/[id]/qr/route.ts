import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * GET /api/v1/channel-sessions/[id]/qr — proxy do QR de UM canal específico.
 *
 * Como o onboarding, faz proxy do WAHA para o browser poder <img src="..." />
 * sem expor a API key — mas resolve a sessão por `id` (multi-número), não pelo
 * nome derivado do org. organization_id vem da sessão autenticada.
 *
 * Canal EXCLUÍDO (arquivado) é recusado aqui, e não lá no WAHA. Escanear um QR é
 * o ato que RELIGA um número: se ele aparecer para um canal arquivado, o operador
 * pareia o aparelho e a linha continua arquivada — o mesmo "vivo e surdo" que a
 * rota de reconectar recusa, só que consumado no celular, fora do nosso alcance.
 *
 * Hoje o WAHA responderia 404 (a exclusão deslogou e apagou a sessão lá), mas
 * essa é uma correção EMPRESTADA do estado de um sistema externo, não uma decisão
 * nossa: basta a sessão sobreviver do outro lado para o QR voltar a aparecer.
 * Quem resolve um canal para religá-lo decide sobre `archived_at` — as três rotas
 * irmãs (conectar oficial, reconectar, retomar o onboarding) decidem, esta
 * faltava.
 *
 * Canal OFICIAL também não passa daqui: ele não tem sessão no transporte (nem QR
 * a mostrar), e o `null` seguia para a URL como se fosse nome de sessão.
 *
 * Número RESTRITO pelo WhatsApp (timelock 463 / capping 475) responde 409
 * `numero_restrito` sem pedir o QR ao WAHA (#5892): parear de novo durante a
 * restrição é exatamente o que a documentação do transporte desaconselha, e o
 * número restrito perde os dispositivos já conectados. `?confirmar_restrito=true`
 * é a saída de quem escolheu seguir mesmo assim na tela.
 */
import { NextResponse } from "next/server";

import { mfaEmDivida } from "@/lib/auth/server";
import { requireRole } from "@/lib/auth/require-role";
import { ARCHIVED_AT, queryTolerantToMissingArchived } from "@/lib/channels/archived";
import { CODIGO_NUMERO_RESTRITO, restricaoQuePedeConfirmacao } from "@/lib/channels/restricao-na-reconexao";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { traduzir } from "@/lib/i18n/dicionario";
import { comIdDaRequisicao, fail } from "@/lib/api/wrappers";
import { cabecalhosDoArquivo } from "@/lib/messaging/media/midia-no-navegador";
import {
  aceiteDoRiscoRegistrado,
  lerConfiguracaoDoAceiteDoRiscoNoQr,
} from "@/lib/instalacao/aceite-do-risco-no-qr-servidor";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const { id } = await params;

  // O QR é o segredo do pareamento, e lê-lo é ato de administração: a mesma
  // régua das rotas irmãs (session, pairing-code, reconnect) — `admin` e, de
  // quem tem segundo fator, a prova na sessão.
  const auth = await requireRole("admin", { resource: "channel_sessions_qr" });
  if (!auth.ok) return auth.response;
  if (await mfaEmDivida()) {
    return comIdDaRequisicao(
      new NextResponse(null, { status: 403, headers: { "x-mfa": "required" } }),
      _req,
    );
  }
  const activeOrg = auth.org;
  const t = (texto: string) => traduzir(texto, auth.user.idioma);

  const supabase = await createClient();
  const buscar = (colunas: string) =>
    supabase
      .from("channel_sessions")
      .select(colunas)
      .eq("organization_id", activeOrg.orgId)
      .eq("id", id)
      .maybeSingle();
  // Tolerante à coluna ausente: num clone sem a migration 0106 nada está
  // arquivado, e exigir a coluna aqui apagaria o QR de quem está pareando agora
  // — o passo mais frágil da primeira instalação.
  const { data: sessionRaw } = await queryTolerantToMissingArchived(
    () => buscar(`waha_session_name, status, status_reason, metadata, ${ARCHIVED_AT}`),
    () => buscar("waha_session_name, status, status_reason, metadata"),
  );
  const session = sessionRaw as {
    waha_session_name: string | null;
    status?: string | null;
    status_reason?: string | null;
    metadata?: Record<string, unknown> | null;
    archived_at?: string | null;
  } | null;
  if (!session) return comIdDaRequisicao(new NextResponse(null, { status: 404 }), _req);
  // 409, não 404: o canal ESTÁ na organização — foi excluído. O corpo é vazio
  // porque quem consome isto é um <img>; o cabeçalho é para quem depura.
  if (session.archived_at) {
    return comIdDaRequisicao(new NextResponse(null, {
      status: 409,
      headers: { "x-channel-state": "archived" },
    }), _req);
  }
  // Canal oficial não pareia por QR: `waha_session_name` é NULL nele por CHECK.
  // Afirmar `string` aqui (era um cast) só adiava a mentira até a URL, que virava
  // `/api/null/auth/qr` — 404 do transporte, indistinguível de "o QR ainda não
  // ficou pronto", que é exatamente o estado em que a tela fica insistindo.
  if (!session.waha_session_name) {
    return comIdDaRequisicao(new NextResponse(null, {
      status: 409,
      headers: { "x-channel-state": "no-session" },
    }), _req);
  }

  // Número RESTRITO (#5892): o QR é o ato de PAREAR de novo, e é justamente o
  // que o transporte pede para não fazer durante o bloqueio — o número restrito
  // perde os dispositivos conectados, e cada pareamento atrasa a volta. A
  // recusa vem antes de qualquer chamada ao WAHA.
  const restricao = restricaoQuePedeConfirmacao(session.status_reason, {
    status: session.status,
    confirmou: new URL(_req.url).searchParams.get("confirmar_restrito") === "true",
    metadata: session.metadata,
  });
  if (restricao) {
    // 409 com corpo JSON: quem consome isto é o `<img>` do diálogo, que já
    // mostra a imagem quebrada — o cabeçalho deixa a causa legível para quem
    // depura, e o corpo carrega o mesmo contrato das rotas irmãs.
    return comIdDaRequisicao(
      NextResponse.json(
        {
          error: {
            code: CODIGO_NUMERO_RESTRITO,
            message: t(
              "O WhatsApp restringiu este número para contatos novos: parear de novo não desfaz a restrição e pode desconectar o aparelho. Aguarde o prazo terminar.",
            ),
            details: { ate: restricao.ate, codigo: restricao.codigo },
          },
        },
        { status: 409, headers: { "x-channel-state": CODIGO_NUMERO_RESTRITO } },
      ),
      _req,
    );
  }

  // Aceite do risco (#6286): a trava mora AQUI, não só na caixa da tela. Quem
  // chamar esta rota direto (ou renderizar o `<img>` sem a caixa) recebe 409
  // enquanto não existir, para esta pessoa, organização, sessão e versão do
  // texto, um `channel.qr_risk_accepted` gravado no log de auditoria. A opção
  // desligada (padrão) não consulta nada e o fluxo é o de antes. Configuração
  // que não pôde ser lida fecha (503): "não sei se exige" não vira "não exige".
  const configuracaoDoAceite = await lerConfiguracaoDoAceiteDoRiscoNoQr(createAdminClient());
  if (!configuracaoDoAceite.lida) {
    return fail("unavailable", t("Não foi possível conferir se esta instalação exige o aceite do risco. Tente novamente em instantes."), 503, {
      requestId: _req.headers.get("x-request-id") ?? undefined,
      headers: { "cache-control": "no-store, max-age=0" },
    });
  }
  if (configuracaoDoAceite.exigir) {
    const aceitou = await aceiteDoRiscoRegistrado(createAdminClient(), {
      organizationId: activeOrg.orgId,
      actorUserId: auth.user.id,
      sessaoId: id,
      textoHash: configuracaoDoAceite.textoHash,
    });
    if (!aceitou) {
      return comIdDaRequisicao(
        NextResponse.json(
          {
            error: {
              code: "qr_risk_acceptance_required",
              message: t("É preciso aceitar o aviso de risco antes de mostrar o QR Code."),
            },
          },
          { status: 409, headers: { "x-channel-state": "qr_risk_acceptance_required" } },
        ),
        _req,
      );
    }
  }

  const baseUrl = process.env.WAHA_API_BASE_URL;
  const apiKey = process.env.WAHA_API_KEY;
  if (!baseUrl || !apiKey || apiKey === "dev_plaintext_change_me") {
    return comIdDaRequisicao(new NextResponse(null, { status: 503 }), _req);
  }

  const upstream = await fetch(
    `${baseUrl}/api/${encodeURIComponent(session.waha_session_name)}/auth/qr?format=image`,
    { headers: { "X-Api-Key": apiKey }, cache: "no-store" },
  );
  if (!upstream.ok) {
    return comIdDaRequisicao(new NextResponse(null, {
      status: upstream.status,
      headers: { "x-waha-status": String(upstream.status) },
    }), _req);
  }

  const ct = upstream.headers.get("content-type") ?? "image/png";
  const buf = await upstream.arrayBuffer();
  return comIdDaRequisicao(new NextResponse(buf, {
    status: 200,
    headers: { ...cabecalhosDoArquivo(ct), "cache-control": "no-store, max-age=0" },
  }), _req);
}

/**
 * GET /api/v1/pagamentos/cobrancas — as cobranças que quem pede enxerga. A sessão
 * escolhe as linhas (a RLS segue a visibilidade da conversa); o servidor completa.
 * Serve a lista Pagamentos de clientes e o cartão da conversa (`conversation_id`).
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { codificarCursor, decodificarCursor } from "@/lib/campanhas/schemas";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import { COLUNAS_DA_COBRANCA, TABELA_DE_COBRANCAS, cobrancaParaTela, type Cobranca } from "@/lib/pagamentos/cobranca";
import { SITUACOES_DO_RECEBIMENTO } from "@/lib/pagamentos/vocabulario";
import { createClient } from "@/lib/supabase/server";

import { portaoDosPagamentos } from "../_portao";

export const dynamic = "force-dynamic";

const filtro = z.object({
  situacao: z.enum(SITUACOES_DO_RECEBIMENTO).optional(),
  conversation_id: z.string().uuid().optional(),
  id: z.string().uuid().optional(),
  cursor: z.string().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

type ComContato = Cobranca & {
  contato: { name: string | null; display_name: string | null; phone_number: string | null; is_personal: boolean | null; personal_owner_user_id: string | null } | null;
};

export async function GET(req: NextRequest) {
  const p = await portaoDosPagamentos("viewer", false);
  if (!p.ok) return p.response;
  const { admin, organizationId, requestId, t } = p;
  const f = filtro.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  const cursor = f.success && f.data.cursor ? decodificarCursor(f.data.cursor) : null;
  if (!f.success || (f.data.cursor && !cursor)) return fail("validation_failed", t("Pedido inválido."), 400, { requestId });
  const { situacao, conversation_id, id, limit } = f.data;
  try {
    const sessao = await createClient();
    let busca = sessao
      .from(TABELA_DE_COBRANCAS)
      .select("id, created_at")
      .eq("organization_id", organizationId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(limit + 1);
    if (situacao) busca = busca.eq("status", situacao);
    if (conversation_id) busca = busca.eq("conversation_id", conversation_id);
    if (id) busca = busca.eq("id", id);
    if (cursor) busca = busca.or(`created_at.lt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.lt.${cursor.id})`);
    const { data: visiveis, error } = await busca;
    if (error) throw new Error(`cobranças ilegíveis (${error.code})`);
    const pagina = (visiveis ?? []).slice(0, limit) as { id: string; created_at: string }[];
    const ultima = pagina.at(-1);
    const temMais = (visiveis ?? []).length > limit;

    let linhas: ComContato[] = [];
    if (pagina.length > 0) {
      const { data, error: erroDasLinhas } = await admin
        .from(TABELA_DE_COBRANCAS)
        .select(`${COLUNAS_DA_COBRANCA}, contato:contacts!pagamento_recebimentos_contato_fk(name, display_name, phone_number, is_personal, personal_owner_user_id)`)
        .eq("organization_id", organizationId)
        .in("id", pagina.map((l) => l.id))
        .order("created_at", { ascending: false })
        .order("id", { ascending: false });
      if (erroDasLinhas) throw new Error(`cobranças ilegíveis (${erroDasLinhas.code})`);
      // Contato pessoal só aparece para quem o marcou, como na conversa.
      linhas = (data as unknown as ComContato[]).filter((l) => !l.contato?.is_personal || l.contato.personal_owner_user_id === p.user.id);
    }
    return ok(
      linhas.map((l) => ({ ...cobrancaParaTela(l), contato: l.contato ? rotuloDoContato(l.contato) : null })),
      { requestId, meta: { has_more: temMais, cursor: temMais && ultima ? codificarCursor(ultima) : null }, headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    return p.falhou(e);
  }
}

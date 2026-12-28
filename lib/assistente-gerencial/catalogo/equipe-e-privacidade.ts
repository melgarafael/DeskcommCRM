import "server-only";
import { requireRole } from "@/lib/auth/require-role";
import { computeSlaBucket } from "@/lib/lgpd/balde-de-sla";
import { statusEncerradosIn } from "@/lib/lgpd/status-encerrados";
import { createAdminClient } from "@/lib/supabase/admin";
import { lerPaginado } from "@/lib/supabase/pagina";
import { nomesDosAtendentesCom } from "@/lib/users/nome-do-atendente";
import { acesso, Impedimento, type ContextoPlano } from "./preparar-plano";
import { contatoComercial } from "./venda-do-operador";

export async function consultarEquipe(c: ContextoPlano, nome: string | null) {
  await acesso(c, "team");
  const { linhas, erro, truncado } = await lerPaginado((inicio, fim, contar) =>
    c.db
      .from("user_organizations")
      .select("user_id,role,accepted_at", contar ? { count: "exact" } : {})
      .eq("organization_id", c.org)
      .is("revoked_at", null)
      .order("created_at")
      .order("user_id")
      .range(inicio, fim),
  );
  if (erro) throw new Impedimento("Não consegui conferir a equipe.");
  const grupos = new Map<string, { aceitos: number; pendentes: number }>();
  for (const m of linhas) {
    const grupo = grupos.get(m.role) ?? { aceitos: 0, pendentes: 0 };
    if (m.accepted_at) grupo.aceitos++;
    else grupo.pendentes++;
    grupos.set(m.role, grupo);
  }
  // A função de nomes exige serviço. Só recebe IDs que a sessão viu, na mesma empresa.
  const admin = createAdminClient();
  const pessoas = [];
  let semNome = 0;
  for (let inicio = 0; inicio < linhas.length; inicio += 100) {
    const lote = linhas.slice(inicio, inicio + 100);
    const nomes = await nomesDosAtendentesCom(
      admin,
      c.org,
      lote.map((m) => m.user_id),
    );
    for (const m of lote) {
      const visivel = nomes.get(m.user_id);
      if (!visivel) {
        semNome++;
        continue;
      }
      if (nome && nome.localeCompare(visivel, "pt-BR", { sensitivity: "base" }) !== 0) continue;
      pessoas.push({ nome: visivel, papel: m.role, convite_pendente: m.accepted_at === null });
    }
  }
  if (nome && (pessoas.length > 1 || truncado))
    throw new Impedimento("Não consigo identificar uma única pessoa. Confira a lista da equipe.");
  return {
    parcial: truncado,
    sem_nome_visivel: semNome,
    pessoas: pessoas.slice(0, 20),
    nomes_omitidos: Math.max(0, pessoas.length - 20),
    ...(!nome && { por_papel: Object.fromEntries(grupos) }),
  };
}

export async function consultarPrivacidade(
  c: ContextoPlano,
  pessoa: string | null,
  visiveis: readonly string[],
) {
  const a = await requireRole("admin", { requestId: c.requestId, resource: "lgpd_requests" });
  if (
    !a.ok ||
    a.org.orgId !== c.org ||
    a.user.id !== c.usuario ||
    (pessoa && !visiveis.includes("/app/contacts"))
  )
    throw new Impedimento("Sem permissão para esta operação.");
  const contato = pessoa ? await contatoComercial(c, pessoa) : null;
  const { linhas, erro, truncado } = await lerPaginado((inicio, fim, contar) => {
    let q = c.db
      .from("lgpd_requests")
      .select("request_type,status,received_at,due_at,emergency", contar ? { count: "exact" } : {})
      .eq("organization_id", c.org)
      .not("status", "in", statusEncerradosIn());
    if (contato) q = q.eq("contact_id", contato);
    return q.order("due_at", { ascending: true, nullsFirst: false }).order("id").range(inicio, fim);
  });
  if (erro) throw new Impedimento("Não consegui conferir os pedidos de privacidade.");
  const agora = new Date();
  const prazos = { overdue: 0, critical: 0, warning: 0, ok: 0, sem_prazo: 0 };
  const tipos = new Map<string, number>();
  for (const l of linhas) {
    tipos.set(l.request_type, (tipos.get(l.request_type) ?? 0) + 1);
    prazos[l.due_at ? computeSlaBucket(l.due_at, l.received_at, agora, l.status) : "sem_prazo"]++;
  }
  return {
    escopo: contato ? "contato consultado" : "empresa",
    parcial: truncado,
    abertos: linhas.length,
    por_tipo: Object.fromEntries(tipos),
    prazos,
    emergencias: linhas.filter((l) => l.emergency).length,
    primeiro_prazo: linhas[0]?.due_at ?? null,
    ...(contato && {
      pedidos: linhas
        .slice(0, 10)
        .map((l) => ({ tipo: l.request_type, estado: l.status, prazo: l.due_at })),
      omitidos: Math.max(0, linhas.length - 10),
      ...(tipos.has("redact") && {
        atencao: "Exclusão em aberto. Não proponha contato, campanha nem coleta de novos dados.",
      }),
    }),
  };
}

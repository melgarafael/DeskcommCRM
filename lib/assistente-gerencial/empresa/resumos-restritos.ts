import { z } from "zod";
const total = z.number().int().nonnegative();
const data = z.iso.datetime({ offset: true }).nullable();
const permissao =
  /^(?:mcp|config|crm|contacts|conversations|agenda|tasks|leads|webhooks|messages|reports|automation|ai|campaigns|products|metrics|knowledge|team|channels|agents|tags|pipelines|integrations|templates|finance|inbox|proposals|events|sales|companies|calls|cases|materials|audit):(read|write)$/;
export function resumoRestrito(area: string, conteudo: unknown, agora = Date.now()) {
  if (area === "tokens") {
    const tokens = z
      .array(z.object({ scopes: z.array(z.string()), revoked_at: data, expires_at: data }))
      .parse(conteudo);
    return {
      itens_na_consulta: tokens.length,
      amostra: tokens.slice(0, 12).map((x, i) => {
        const escopos = x.scopes.filter((s) => permissao.test(s) || s === "aud:mcp");
        return {
          posicao: i + 1,
          estado: x.revoked_at
            ? "revogado"
            : x.expires_at && Date.parse(x.expires_at) <= agora
              ? "vencido"
              : "sem_revogacao_ou_vencimento_registrado",
          expira_em: x.expires_at,
          escopos_declarados: escopos,
          outros_escopos: x.scopes.length - escopos.length,
        };
      }),
      permissoes_efetivas_nao_testadas: true,
    };
  }
  if (area === "radar") {
    return z
      .object({
        total,
        counts: z.object({ critico: total, em_risco: total, em_voo: total }),
        total_sem_proximo_passo: total,
      })
      .parse(conteudo);
  }
  if (area === "execucoes") {
    const { resumo } = z.object({ resumo: z.object({ total, erros: total }) }).parse(conteudo);
    return { execucoes_na_consulta: resumo.total, erros_na_consulta: resumo.erros };
  }
  if (area === "telefonia") {
    if (conteudo === null) return { configurada: false };
    return {
      configurada: true,
      ativa: z.object({ is_active: z.boolean() }).parse(conteudo).is_active,
      registro_no_provedor_nao_testado: true,
    };
  }
  if (area === "aviso_agenda") {
    const r = z
      .object({
        config: z.object({ ligado: z.boolean() }).nullable(),
        entregas: z.array(z.object({ erro_codigo: z.string().nullable(), enviado_em: data })),
      })
      .parse(conteudo);
    return {
      configurado: !!r.config,
      ligado: r.config?.ligado ?? false,
      registros_na_consulta: r.entregas.length,
      com_erro: r.entregas.filter((d) => d.erro_codigo).length,
      com_envio_registrado: r.entregas.filter((d) => d.enviado_em).length,
    };
  }
  return null;
}

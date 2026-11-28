import { tool } from "@/lib/agent-engine/edge/llm/run-model-call";
import { z } from "zod";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { Modulo } from "@/curso/licao";
import { logger } from "@/lib/logger";
import { roleAtLeast, type Role } from "@/lib/auth/types";
import { NAV_CATALOG, type NavMetadata } from "@/lib/navigation/catalogo";

const pasta = path.join(process.cwd(), "curso", "licoes");
let acervo: Promise<Modulo[]> | undefined;

async function carregarLicoes() {
  const arquivos = (await readdir(pasta)).filter((nome) => nome.endsWith(".json")).sort();
  const modulos = await Promise.all(
    arquivos.map(async (nome) => {
      const texto = await readFile(path.join(pasta, nome), "utf8");
      try {
        return Modulo.parse(JSON.parse(texto));
      } catch {
        logger.warn("assistente.modulo_do_curso_invalido", { arquivo: nome });
        return null;
      }
    }),
  );
  return modulos.filter((m) => m !== null);
}

const palavrasComuns = new Set(
  "como para onde fica quero posso fazer uma pelo pela dos das que meu minha tela sobre com qual consigo esta crm".split(
    " ",
  ),
);
function palavras(texto: string) {
  return texto
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((p) => p.length > 1 && !palavrasComuns.has(p));
}

export async function consultarManual(
  assunto: string,
  papel: Role,
  visiveis: readonly string[],
  atual: string,
) {
  acervo ??= carregarLicoes().catch((erro) => {
    acervo = undefined;
    throw erro;
  });
  const modulos = await acervo;
  const termos = [...new Set(palavras(assunto))];
  const pontos = (texto: string) => {
    const termosDoTexto = new Set(palavras(texto));
    return termos.filter((t) => termosDoTexto.has(t)).length;
  };
  const catalogo: readonly NavMetadata[] = NAV_CATALOG;
  const resultados = catalogo
    .filter(
      (d) =>
        !d.agenciaOnly && visiveis.includes(d.href) && roleAtLeast(papel, d.minRole ?? "viewer"),
    )
    .flatMap((d) => {
      const base = pontos(d.label) * 3 + pontos(d.description);
      const licoes = modulos
        .filter((m) => m.tela === d.href)
        .flatMap((m) =>
          m.licoes
            .filter((l) => roleAtLeast(papel, l.papel))
            .map((l) => ({
              licao: l,
              nota:
                pontos(l.titulo) * 3 + Math.max(0, ...l.busca.map(pontos)) * 3 + pontos(l.objetivo),
            })),
        )
        .sort((a, b) => b.nota - a.nota);
      const melhor = licoes[0];
      const nota = base + (melhor?.nota ?? 0);
      if (!nota) return [];
      return [
        {
          nota: nota + Number(d.href === atual),
          titulo: d.label,
          href: d.href,
          descricao: d.description,
          ...(melhor?.nota
            ? { licao: melhor.licao.titulo, passos: melhor.licao.passos.map((p) => p.texto) }
            : {}),
        },
      ];
    });
  const ordenados = resultados.sort((a, b) => b.nota - a.nota);
  const minimo = (ordenados[0]?.nota ?? 0) / 2;
  return ordenados
    .filter((r) => r.nota >= minimo)
    .slice(0, 3)
    .map(({ nota: _nota, ...r }) => r);
}

export function ferramentaDoManual(
  papel: Role,
  destinos: readonly string[],
  atual: string,
  referencias?: Map<string, { rotulo: string; href: string }>,
  aoEncontrar?: (resultado: Awaited<ReturnType<typeof consultarManual>>[number]) => void,
) {
  return tool({
    description:
      "Busca instruções no curso e no catálogo desta versão do CRM. Use para dúvidas de operação e navegação. Exemplos do curso não são dados da empresa.",
    inputSchema: z.strictObject({ assunto: z.string().trim().min(2).max(200) }),
    execute: async ({ assunto }) => {
      try {
        const resultados = await consultarManual(assunto, papel, destinos, atual);
        const principal = resultados[0];
        if (principal) {
          aoEncontrar?.(principal);
          referencias?.set(principal.href, { rotulo: principal.titulo, href: principal.href });
        }
        return { origem: "manual_do_produto", resultados };
      } catch {
        return { estado: "manual_indisponivel" };
      }
    },
  });
}

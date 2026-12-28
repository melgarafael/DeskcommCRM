import { tool } from "@/lib/agent-engine/edge/llm/run-model-call";
import { z } from "zod";
import followups from "@/curso/licoes/follow-ups.json";
import webhooks from "@/curso/licoes/webhooks.json";
import { Modulo } from "@/curso/licao";
import { roleAtLeast, type Role } from "@/lib/auth/types";
import { NAV_CATALOG, type NavMetadata } from "@/lib/navigation/catalogo";

// O build inclui as duas aulas das superfícies atendidas pelo editor.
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

// O assunto sugerido pelo modelo ajuda a localizar a área, mas pode introduzir
// um vínculo que a pessoa não pediu. Dê preferência a títulos e expressões
// de busca da aula quando a própria pergunta traz a ação e o objeto.
function termosDaIntencao(texto: string) {
  return palavras(texto)
    .filter((t) => !["de", "do", "da", "um", "na", "no", "em", "ao", "por"].includes(t))
    .map((t) => (/^(cadastr(ar|o|ando)|adicionar|incluir|anotar)$/.test(t) ? "criar" : t));
}

export async function consultarManual(
  assunto: string,
  papel: Role,
  visiveis: readonly string[],
  atual: string,
  modulos = [followups, webhooks].map((licao) => Modulo.parse(licao)),
  pergunta?: string,
) {
  const termos = [...new Set(palavras(assunto))];
  // Na busca entre áreas, um termo raro presente nos passos (ex. QR)
  // distingue aulas que compartilham palavras como "número" e "mensagem".
  const porPalavra = new Map<string, number>();
  if (pergunta) {
    const comuns = new Set(
      "me um da de do em no na os as por ai ele eh foi se eu manual ensina".split(" "),
    );
    const alvo = new Set([...termos, ...palavras(pergunta)].filter((t) => !comuns.has(t)));
    for (const modulo of modulos.filter((m) => visiveis.includes(m.tela))) {
      const texto = modulo.licoes
        .filter((l) => roleAtLeast(papel, l.papel))
        .flatMap((l) => [l.titulo, l.objetivo, ...l.busca, ...l.passos.map((p) => p.texto)])
        .join(" ");
      for (const palavra of new Set(palavras(texto))) {
        if (alvo.has(palavra)) porPalavra.set(palavra, (porPalavra.get(palavra) ?? 0) + 1);
      }
    }
  }
  const originais = new Set(
    termosDaIntencao((pergunta ?? "").replace(/\bsem\s+(?:(?:um|uma)\s+)?[^\s,.?!]+/gi, "")),
  );
  function correspondencia(texto: string) {
    const termos = new Set(termosDaIntencao(texto));
    if (termos.size < 2) return 0;
    let peso = 0;
    for (const termo of termos) {
      if (!originais.has(termo)) return 0;
      peso += termo === "criar" ? 0.5 : 1;
    }
    return peso * 8;
  }
  const relevancia = (texto: string) => {
    let soma = 0;
    for (const t of new Set(palavras(texto))) {
      const frequencia = porPalavra.get(t);
      if (frequencia) soma += Math.log(1 + modulos.length / frequencia);
    }
    return soma;
  };
  const pontos = (texto: string) => {
    const termosDoTexto = new Set(palavras(texto));
    return termos.filter((t) => termosDoTexto.has(t)).length;
  };
  // Quando o operador já deu o nome da tela, uma aula de outra área
  // não deve deslocá-la. Um pedido de ação mais específico continua
  // sendo classificado pelos títulos e pelos passos das aulas.
  const normalizar = (s: string) =>
    s
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const consulta = pergunta || assunto;
  const inicio = /^\s*onde\s/i.test(consulta) ? consulta.split("?", 1)[0]! : consulta;
  const alvo = normalizar(inicio).replace(
    /^(?:onde (?:encontro|fica|acho|esta)|como (?:abro|acesso|chego em)|abrir|acessar) (?:(?:o|a|os|as) )?(?:(?:tela|menu|pagina) (?:de |da |do )?)?/,
    "",
  );
  const catalogo: readonly NavMetadata[] = NAV_CATALOG;
  const resultados = catalogo
    .filter(
      (d) =>
        !d.agenciaOnly && visiveis.includes(d.href) && roleAtLeast(papel, d.minRole ?? "viewer"),
    )
    .flatMap((d) => {
      const base =
        pontos(d.label) * 3 +
        pontos(d.description) +
        (pergunta ? 2 * relevancia(d.label + " " + d.description) : 0);
      const licoes = modulos
        .filter((m) => m.tela === d.href)
        .flatMap((m) =>
          m.licoes
            .filter((l) => roleAtLeast(papel, l.papel))
            .map((l) => ({
              licao: l,
              nota: pergunta
                ? Math.max(...[l.titulo, ...l.busca].map(correspondencia)) +
                  relevancia(l.titulo) * 2 +
                  Math.max(0, ...l.busca.map(relevancia)) +
                  relevancia(l.objetivo) +
                  2 * Math.max(0, ...l.passos.map((p) => relevancia(p.texto)))
                : pontos(l.titulo) * 3 +
                  Math.max(0, ...l.busca.map(pontos)) * 3 +
                  pontos(l.objetivo),
            })),
        )
        .sort((a, b) => b.nota - a.nota);
      const melhor = licoes[0];
      const nota = base + (melhor?.nota ?? 0);
      const exato = !!alvo && normalizar(d.label) === alvo;
      if (!nota && !exato) return [];
      return [
        {
          exato,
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
  const exatos = resultados.filter((r) => r.exato);
  // Nomes repetidos podem representar telas distintas. Não descarte uma
  // opção autorizada só porque ela não tem tantas aulas quanto a outra.
  const ordenados = (exatos.length ? exatos : resultados).sort((a, b) => b.nota - a.nota);
  const minimo = (ordenados[0]?.nota ?? 0) / 2;
  return ordenados
    .filter((r) => r.exato || r.nota >= minimo)
    .slice(0, 3)
    .map(({ nota: _nota, exato: _exato, ...r }) => r);
}

export function ferramentaDoManual(papel: Role, destinos: readonly string[], atual: string) {
  return tool({
    description:
      "Busca instruções no curso e no catálogo desta versão do CRM. Use para dúvidas de operação e navegação. Exemplos do curso não são dados da empresa.",
    inputSchema: z.strictObject({ assunto: z.string().trim().min(2).max(200) }),
    execute: async ({ assunto }) => {
      try {
        const resultados = await consultarManual(assunto, papel, destinos, atual);
        return { origem: "manual_do_produto", resultados };
      } catch {
        return { estado: "manual_indisponivel" };
      }
    },
  });
}

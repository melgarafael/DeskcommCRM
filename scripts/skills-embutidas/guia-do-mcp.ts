/**
 * O manual que o servidor MCP entrega (`crm_get_guide`) tem UMA fonte: os
 * roteiros em Markdown de `PASTA_DOS_ROTEIROS`, dentro da skill de operação —
 * a pasta que `scripts/instalar-guias.sh` já distribui a quem tem o repositório.
 *
 * ## Por que módulo gerado, e não ler o `.md` em produção
 *
 * `.agents` não entra na imagem (`.dockerignore`, vigiado por
 * `tests/unit/skills-embutidas.test.ts`), e o estágio final só carrega o
 * standalone do Next: um `readFileSync` daria ENOENT na VPS de quem instalou.
 * Como módulo TS, o texto entra no bundle e chega pela atualização normal. É a
 * mesma saída de `lib/branding/regua-do-produto.ts`. O preço é o arquivo
 * gerado ser commitado e precisar de um gate; o gate está no teste acima.
 *
 * O manifesto abaixo decide QUAIS roteiros são servidos e em que ordem. O
 * título vem da primeira linha do próprio roteiro.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const PASTA_DOS_ROTEIROS = ".agents/skills/deskcomm-operacao/references/pelo-mcp";
export const ARQUIVO_GERADO = "lib/mcp/guia/conteudo.gerado.ts";

export const ROTEIROS = [
  {
    id: "inventario",
    quando: "Primeiro contato, ou quando pedirem o que a instalação tem: funis, etapas, números, equipe, assistentes.",
  },
  {
    id: "fila-e-atencao",
    quando: "Quando perguntarem o que precisa de atenção agora, ou pedirem para atribuir conversa e criar tarefa.",
  },
  {
    id: "cadastro-e-agenda",
    quando: "Quando pedirem para cadastrar contato, abrir negócio, mover de etapa ou marcar compromisso. Diz o que cada passo exige do token.",
  },
  {
    id: "retornos-e-follow-up",
    quando: "Quando pedirem para voltar a falar com um cliente mais adiante, ou para pôr um contato num fluxo de follow-up.",
  },
  {
    id: "retrato-do-funil",
    quando: "Quando pedirem números do funil: por etapa, previsão, negócios em risco, conversão num período. Diz também o que não dá para medir por aqui.",
  },
  {
    id: "diagnostico-do-assistente",
    quando: "Quando o assistente de IA não responde, responde errado ou o teste falha. Diz o que cala o assistente e quem resolve. Só leitura e teste.",
  },
  {
    id: "ajustar-o-assistente",
    quando: "Quando pedirem para melhorar ou corrigir as instruções de um assistente de IA: rascunho, teste e, só a pedido, publicação.",
  },
] as const;

const CABECALHO = `// GERADO por \`pnpm skills:sync\` a partir dos roteiros da skill de operação.
// NÃO EDITE: mude o roteiro (a pasta está em scripts/skills-embutidas/guia-do-mcp.ts)
// e rode o comando. tests/unit/skills-embutidas.test.ts reprova a divergência.

export interface RoteiroDoGuia {
  id: string;
  titulo: string;
  quando: string;
  texto: string;
}

`;

export function gerarConteudoDoGuia(raiz: string): string {
  const roteiros = ROTEIROS.map((r) => {
    const texto = readFileSync(join(raiz, PASTA_DOS_ROTEIROS, `${r.id}.md`), "utf8").trim();
    const titulo = /^# (.+)$/.exec(texto.split("\n", 1)[0] ?? "")?.[1];
    if (!titulo) throw new Error(`${PASTA_DOS_ROTEIROS}/${r.id}.md não abre com "# título"`);
    return { id: r.id, titulo, quando: r.quando, texto };
  });
  return `${CABECALHO}export const GUIA: ReadonlyArray<RoteiroDoGuia> = ${JSON.stringify(roteiros, null, 2)};\n`;
}

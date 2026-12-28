/**
 * O NÚCLEO do conferidor de publicação do canal de recados (desenho: C13) —
 * puro: sem rede, sem disco, sem `process.exit`.
 *
 * Quem decide o que é aceito é o LEITOR REAL do produto (`verificarArquivo` e
 * `lerRecado`). Daqui só sai a explicação, em português, do que ele decidiu: o
 * leitor descarta sem dizer por quê, e quem publica precisa saber qual recado
 * caiu e o que consertar.
 */
import { verificarArquivo, type ContextoDaVerificacao } from "@/lib/recados/assinatura";
import { ArquivoSchema, EnvelopeSchema, lerRecado, RecadoSchema } from "@/lib/recados/conteudo";
import { destinoPermitido, type DestinoDeOportunidade } from "@/lib/recados/destinos";

export interface Descarte {
  /** A posição no arquivo, a partir de 1. */
  readonly posicao: number;
  readonly id: string;
  readonly motivo: string;
}

export interface Conferencia {
  /** `null` = o arquivo foi aceito. Senão, por que as instalações não o aceitariam. */
  readonly recusa: string | null;
  readonly aceitos: number;
  readonly descartados: readonly Descarte[];
}

function motivoDaRecusa(situacao: "ilegivel" | "atualize" | "recusado" | "replay", temChave: boolean): string {
  if (situacao === "ilegivel") {
    return "O arquivo não tem o formato esperado: um JSON com `assinaturas` e `conteudo`, de formato 1, com até 30 recados.";
  }
  if (!temChave) {
    return "Este produto ainda não tem chave pública de recados (o canal está dormente), então nada pode ser conferido. Para conferir um arquivo de teste, informe a chave pública dele em RECADOS_CHAVE_PUBLICA.";
  }
  if (situacao === "atualize") {
    return "Nenhuma assinatura do arquivo é de uma chave que este produto conhece (ou o formato é mais novo que o desta versão). As instalações diriam: atualize para voltar a receber.";
  }
  if (situacao === "replay") return "O arquivo é mais antigo que um que já foi aceito.";
  return "A assinatura não confere com a chave do produto, a chave foi revogada ou a data de emissão está mais de 24 horas no futuro. As instalações mostrariam: um arquivo de recados foi recusado.";
}

/** Por que o leitor real descartou este item. Só explica: quem descartou foi `lerRecado`. */
function motivoDoDescarte(bruto: unknown, oportunidades?: readonly DestinoDeOportunidade[]): string {
  const lido = RecadoSchema.safeParse(bruto);
  if (!lido.success) {
    const campos = [...new Set(lido.error.issues.map((i) => i.path.join(".") || "o recado inteiro"))];
    return `fora do formato. Confira: ${campos.join(", ")}`;
  }
  const { tipo, acao } = lido.data;
  const gravidade = lido.data.tipo === "aviso" ? lido.data.gravidade : null;
  if (acao && destinoPermitido(tipo, gravidade, acao.url, oportunidades) === null) {
    return `o endereço do botão está fora da lista de destinos aceitos para este tipo de recado: ${acao.url}`;
  }
  return "a validade não serve: `expira_em` tem de ser depois de `publicado_em`, e no máximo 90 dias depois";
}

const idDe = (bruto: unknown): string =>
  typeof bruto === "object" && bruto !== null && "id" in bruto && typeof bruto.id === "string" ? bruto.id : "(sem id)";

export function conferirArquivo(corpo: unknown, ctx: ContextoDaVerificacao): Conferencia {
  const resultado = verificarArquivo(corpo, ctx);
  if (resultado.situacao !== "aceito") {
    return { recusa: motivoDaRecusa(resultado.situacao, ctx.chaves.length > 0), aceitos: 0, descartados: [] };
  }

  // Aceito: o envelope e o conteúdo já passaram por estes mesmos schemas.
  const brutos = ArquivoSchema.parse(JSON.parse(EnvelopeSchema.parse(corpo).conteudo)).recados;
  const descartados: Descarte[] = [];
  const vistos = new Set<string>();
  brutos.forEach((bruto, indice) => {
    const recado = lerRecado(bruto, ctx.destinosDeOportunidade);
    if (recado && !vistos.has(recado.id)) {
      vistos.add(recado.id);
      return;
    }
    descartados.push({
      posicao: indice + 1,
      id: idDe(bruto),
      motivo: recado
        ? "o id repete o de um recado anterior do arquivo (vale o primeiro)"
        : motivoDoDescarte(bruto, ctx.destinosDeOportunidade),
    });
  });
  return { recusa: null, aceitos: resultado.arquivo.recados.length, descartados };
}

/** O relatório para quem publica, e o código de saída: 0 só com o arquivo aceito e nada descartado. */
export function relatorio(c: Conferencia): { readonly linhas: readonly string[]; readonly codigo: 0 | 1 } {
  if (c.recusa !== null) return { linhas: ["ARQUIVO RECUSADO. Nenhum recado apareceria.", c.recusa], codigo: 1 };
  const linhas = [`${c.aceitos} recado(s) aceito(s), ${c.descartados.length} descartado(s).`];
  for (const d of c.descartados) linhas.push(`  - recado ${d.posicao} (${d.id}): ${d.motivo}`);
  linhas.push(
    c.descartados.length === 0
      ? "Tudo certo: as instalações mostram o arquivo inteiro."
      : "NÃO está certo: os recados descartados não aparecem em instalação nenhuma. Corrija, assine de novo e confira outra vez.",
  );
  return { linhas, codigo: c.descartados.length === 0 ? 0 : 1 };
}

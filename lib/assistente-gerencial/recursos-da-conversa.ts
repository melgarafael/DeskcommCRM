import { toolSearch, type ToolSet } from "ai";

// O SDK mantém a descoberta só durante uma geração. Nunca compartilhe ferramentas
// com outra aba ou pessoa: cada definição fecha sobre a sessão que a criou.
const imediatas = new Set([
  "perguntar_ao_operador",
  "organizar_objetivo",
  "consultar_manual",
  "consultar_implantacao",
  "rastrear_atendimento",
  "preparar_tarefa",
]);

export function recursosDaConversa(ferramentas: ToolSet): ToolSet {
  const nomes = Object.keys(ferramentas).filter((nome) => !imediatas.has(nome));
  if (!nomes.length) return ferramentas;

  // A IA escolhe os nomes pelo sentido do pedido. Nunca buscamos palavras
  // na fala do operador. O SDK intersecta o resultado com as opções desta geração.
  const busca = toolSearch({
    search: ({ query }) => query.split(/[,\s]+/),
    maxResults: nomes.length,
  });
  const recursos: ToolSet = {};
  for (const [nome, definicao] of Object.entries(ferramentas)) {
    recursos[nome] = imediatas.has(nome) ? definicao : { ...definicao, deferLoading: true };
  }
  recursos.abrir_recursos = {
    ...busca,
    description:
      "Habilita ferramentas para o próximo passo. Em query indique os nomes exatos separados por vírgula. Inclua de uma vez as consultas e revisões necessárias, mesmo de áreas diferentes. Aguarde as definições para usá-las. Pode abrir outras depois. Não consulta dados nem altera nada. Opções: " +
      nomes.join(", "),
  };
  return recursos;
}

export function passosDeTrabalho(
  steps: readonly { toolCalls?: readonly { toolName: string }[] }[],
) {
  // Uma abertura isolada não consome o passo reservado à revisão depois da
  // consulta. Se o passo também leu dados, conta normalmente. O teto total fica.
  return steps.filter(
    ({ toolCalls }) => !toolCalls?.length || toolCalls.some((c) => c.toolName !== "abrir_recursos"),
  ).length;
}

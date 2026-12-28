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

// A revisão precisa de referências assinadas pelas consultas do mesmo turno.
// Ofereça os contratos juntos, sem executar a consulta nem ampliar a sessão.
const consultasPorRevisao = new Map([
  ["revisar_operacao_ia", ["consultar_registro_comercial", "consultar_operacao_ia"]],
  ["revisar_registro_comercial", ["consultar_registro_comercial", "consultar_tarefas_da_equipe"]],
  ["revisar_apoio_inbox", ["consultar_atendimento"]],
  ["revisar_desfecho", ["consultar_atendimento"]],
  ["revisar_compromisso", ["consultar_agenda_e_canais"]],
]);

export function recursosDaConversa(ferramentas: ToolSet): ToolSet {
  const nomes = Object.keys(ferramentas).filter((nome) => !imediatas.has(nome));
  if (!nomes.length) return ferramentas;

  // A IA escolhe os nomes pelo sentido do pedido. Nunca buscamos palavras
  // na fala do operador. O SDK intersecta o resultado com as opções desta geração.
  const busca = toolSearch({
    search: ({ query }) => {
      const solicitadas = query.split(/[,\s]+/).filter((nome) => nomes.includes(nome));
      return [
        ...new Set(solicitadas.flatMap((nome) => [nome, ...(consultasPorRevisao.get(nome) ?? [])])),
      ].filter((nome) => nomes.includes(nome));
    },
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
      nomes.join(", ") +
      (nomes.includes("revisar_operacao_ia")
        ? ". Para retornos, inscrição em acompanhamento, sugestão de reativação e pausa ou retomada da IA abra revisar_operacao_ia."
        : "") +
      (nomes.includes("revisar_registro_comercial")
        ? " Para participantes, perda, ganho ou retomada de negócio e etiquetas abra revisar_registro_comercial."
        : "") +
      (nomes.includes("consultar_oportunidade") && nomes.includes("preparar_objetivo")
        ? " Para gravar diagnóstico da ficha ou sugerir um campo por arquivo consulte primeiro consultar_oportunidade e depois use preparar_objetivo."
        : ""),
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

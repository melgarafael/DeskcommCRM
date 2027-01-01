/**
 * Textos das capacidades de editar os assistentes de IA (`lib/mcp/tools/catalogo/agentes.ts`)
 * e o motivo de não serem marcáveis no seletor do assistente. A chave é o português.
 * O relatório de gestão (`lib/mcp/tools/catalogo/evolucao.ts`) segue a mesma regra e mora aqui.
 */
export const TEXTOS_MCP_AGENTES = {
  "Ver os assistentes e suas versões": { es: "Ver los asistentes y sus versiones" },
  "Ler as instruções de um assistente": { es: "Leer las instrucciones de un asistente" },
  "Ver por que o assistente respondeu assim": { es: "Ver por qué el asistente respondió así" },
  "Corrigir as instruções num rascunho": { es: "Corregir las instrucciones en un borrador" },
  "Testar um rascunho com uma mensagem": { es: "Probar un borrador con un mensaje" },
  "Publicar uma versão do assistente": { es: "Publicar una versión del asistente" },
  "Voltar o assistente a uma versão anterior": { es: "Volver el asistente a una versión anterior" },
  "Lista os assistentes de IA da empresa com o número que cada um atende, a versão que está valendo e se há um rascunho em preparo.": { es: "Lista los asistentes de IA de la empresa con el número que atiende cada uno, la versión vigente y si hay un borrador en preparación." },
  "Mostra o texto de instruções e as configurações de uma versão do assistente — a que está valendo, o rascunho ou uma versão antiga.": { es: "Muestra el texto de instrucciones y la configuración de una versión del asistente: la vigente, el borrador o una versión antigua." },
  "Mostra, numa conversa, as últimas respostas do assistente junto com a versão das instruções que ele usou, o que consultou e se alguma regra barrou o envio.": { es: "Muestra, en una conversación, las últimas respuestas del asistente junto con la versión de las instrucciones que usó, lo que consultó y si alguna regla bloqueó el envío." },
  "Grava uma correção nas instruções de um ou mais assistentes como RASCUNHO. O que os clientes recebem não muda até alguém publicar.": { es: "Guarda una corrección en las instrucciones de uno o más asistentes como BORRADOR. Lo que reciben los clientes no cambia hasta que alguien publique." },
  "Simula uma mensagem de cliente e mostra o que o assistente responderia com aquela versão. Nada é enviado a ninguém; o teste consome créditos do modelo de IA.": { es: "Simula un mensaje de cliente y muestra lo que el asistente respondería con esa versión. No se envía nada a nadie; la prueba consume créditos del modelo de IA." },
  "Coloca uma versão para valer: a partir da próxima mensagem, os clientes passam a ser atendidos com essas instruções. A anterior fica no histórico.": { es: "Pone una versión en vigor: a partir del próximo mensaje, los clientes son atendidos con esas instrucciones. La anterior queda en el historial." },
  "Copia uma versão antiga do histórico e a coloca para valer de novo, desfazendo uma publicação que piorou o atendimento.": { es: "Copia una versión antigua del historial y la vuelve a poner en vigor, deshaciendo una publicación que empeoró la atención." },
  "Assistentes de IA": { es: "Asistentes de IA" },
  "Conversas e assistentes de IA": { es: "Conversaciones y asistentes de IA" },
  "Rascunho do assistente de IA": { es: "Borrador del asistente de IA" },
  "Teste do assistente de IA": { es: "Prueba del asistente de IA" },
  "Atendimento dos clientes": { es: "Atención a los clientes" },
  "Esta capacidade é de quem administra a empresa, por um aplicativo conectado como o ChatGPT. Um assistente não lê nem altera as próprias instruções.": { es: "Esta capacidad es de quien administra la empresa, mediante una aplicación conectada como ChatGPT. Un asistente no lee ni modifica sus propias instrucciones." },
  "Ver o relatório do funil por período": { es: "Ver el informe del embudo por período" },
  "Mostra, para um período, quantos negócios passaram de cada etapa para a seguinte, quantos dias levou até fechar e de que origem vieram os ganhos e as perdas. Para um período que já acabou, a conta é aproximada. Não lê o cadastro dos clientes; a origem de cada negócio aparece como foi digitada, com tamanho limitado, e pode trazer o que alguém escreveu ali.": { es: "Muestra, para un período, cuántos negocios pasaron de cada etapa a la siguiente, cuántos días tardaron en cerrarse y de qué origen vinieron las ganancias y las pérdidas. Para un período que ya terminó, la cuenta es aproximada. No lee la ficha de los clientes; el origen de cada negocio aparece tal como fue escrito, con tamaño limitado, y puede traer lo que alguien escribió allí." },
  "Este relatório é de quem gerencia a empresa, por um aplicativo conectado como o ChatGPT. O assistente que atende clientes não consulta os números do negócio.": { es: "Este informe es de quien gestiona la empresa, mediante una aplicación conectada como ChatGPT. El asistente que atiende a los clientes no consulta los números del negocio." },
} as const;

/** Os modelos de IA que o dono da instalação paga (`lib/ai/modelos-do-plano/regra.ts`). */
export const TEXTOS_MODELOS_DO_PLANO = {
  "Este modelo não está incluído no seu plano. Para usá-lo, cadastre a sua própria chave em IA › Credenciais, ou escolha um dos modelos incluídos.": {
    es: "Este modelo no está incluido en tu plan. Para usarlo, carga tu propia clave en IA › Credenciales, o elige uno de los modelos incluidos.",
    en: "This model isn't included in your plan. To use it, add your own key in AI › Credentials, or pick one of the included models.",
  },
  "Pede chave própria": { es: "Requiere clave propia", en: "Needs your own key" },
  "Modelos de IA incluídos nos planos": { es: "Modelos de IA incluidos en los planes", en: "AI models included in the plans" },
  "Seus clientes só podem trocar o atendente para um destes modelos, que a sua chave paga. Para usar outro, eles cadastram a própria chave.": {
    es: "Tus clientes solo pueden cambiar el asistente a uno de estos modelos, que paga tu clave. Para usar otro, cargan su propia clave.",
    en: "Your customers can only switch the assistant to one of these models, which your key pays for. To use another, they add their own key.",
  },
  "Nenhum marcado: os clientes podem usar qualquer modelo com a sua chave.": {
    es: "Ninguno marcado: los clientes pueden usar cualquier modelo con tu clave.",
    en: "None selected: customers can use any model with your key.",
  },
  "Modelos marcados:": { es: "Modelos marcados:", en: "Models selected:" },
  "Preço de entrada e de saída por 1 milhão de tokens. O modelo com que cada empresa começou vale sempre. Quem já atendia com outro modelo segue até 01/02/2027, com aviso na Central.": {
    es: "Precio de entrada y de salida por 1 millón de tokens. El modelo con el que empezó cada empresa vale siempre. Quien ya atendía con otro modelo sigue hasta el 01/02/2027, con un aviso en la Central.",
    en: "Input and output price per 1 million tokens. The model each company started with is always allowed. Companies already answering with another model keep going until 01/02/2027, with a notice in the Notification center.",
  },
  "Modelos de IA só para esta empresa": { es: "Modelos de IA solo para esta empresa", en: "AI models just for this company" },
  "Libere aqui um modelo mais caro só para ela. A sua chave paga, e o gasto entra no limite de IA do plano dela: com um modelo mais caro, o limite chega antes.": {
    es: "Habilita aquí un modelo más caro solo para ella. Lo paga tu clave, y el gasto entra en el límite de IA de su plan: con un modelo más caro, el límite llega antes.",
    en: "Allow a more expensive model just for them. Your key pays, and the spend counts toward their plan's AI limit: with a pricier model, the limit is reached sooner.",
  },
  "Nenhum a mais: valem os modelos incluídos nos planos.": { es: "Ninguno adicional: valen los modelos incluidos en los planes.", en: "No extras: the models included in the plans apply." },
  "Em todos os planos": { es: "En todos los planes", en: "In every plan" },
  "Salvar modelos": { es: "Guardar modelos", en: "Save models" },
  "Modelos salvos.": { es: "Modelos guardados.", en: "Models saved." },
  "Escolha os modelos da lista.": { es: "Elige los modelos de la lista.", en: "Pick the models from the list." },
  // Na hora de responder (`regra.ts`, `modeloDoPlanoNaExecucao`): aviso na Central, Execuções e mídia.
  "A IA não respondeu com o modelo {modelo}: ele não está incluído no plano desta empresa": {
    es: "La IA no respondió con el modelo {modelo}: no está incluido en el plan de esta empresa",
    en: "AI did not reply with the model {modelo}: it isn't included in this company's plan",
    fr: "L'IA n'a pas répondu avec le modèle {modelo} : il n'est pas inclus dans le forfait de cette entreprise",
  },
  "A IA vai deixar de usar o modelo {modelo} pela chave da instalação em {data}": {
    es: "La IA dejará de usar el modelo {modelo} con la clave de la instalación el {data}",
    en: "AI will stop using the model {modelo} with the installation key on {data}",
    fr: "L'IA cessera d'utiliser le modèle {modelo} avec la clé de l'installation le {data}",
  },
  "O ponto \"{ponto}\" está usando o modelo {modelo}, que não faz parte do plano desta empresa. Fora do plano, um modelo só roda com a chave da própria empresa. Para voltar a responder, escolha um dos modelos incluídos em Agente de IA › Provedores, ou cadastre e valide a chave de {provedor} em IA › Credenciais. Se a empresa precisa deste modelo pela instalação, peça a quem administra o servidor para liberá-lo no plano dela.": {
    es: "El punto \"{ponto}\" está usando el modelo {modelo}, que no forma parte del plan de esta empresa. Fuera del plan, un modelo solo funciona con la clave de la propia empresa. Para volver a responder, elige uno de los modelos incluidos en Agente de IA › Proveedores, o carga y valida la clave de {provedor} en IA › Credenciales. Si la empresa necesita este modelo por la instalación, pide a quien administra el servidor que lo habilite en su plan.",
    en: "The \"{ponto}\" point is using the model {modelo}, which isn't part of this company's plan. Outside the plan, a model only runs with the company's own key. To reply again, pick one of the included models in AI Agent › Providers, or add and validate the {provedor} key in AI › Credentials. If the company needs this model through the installation, ask whoever runs the server to allow it in its plan.",
    fr: "Le point \"{ponto}\" utilise le modèle {modelo}, qui ne fait pas partie du forfait de cette entreprise. Hors forfait, un modèle ne fonctionne qu'avec la clé de l'entreprise elle-même. Pour répondre à nouveau, choisissez un des modèles inclus dans Agent IA › Fournisseurs, ou ajoutez et validez la clé {provedor} dans IA › Identifiants. Si l'entreprise a besoin de ce modèle via l'installation, demandez à la personne qui administre le serveur de l'autoriser dans son forfait.",
  },
  "Até {data} ele segue respondendo.": {
    es: "Hasta el {data} sigue respondiendo.",
    en: "Until {data} it keeps replying.",
    fr: "Jusqu'au {data}, il continue de répondre.",
  },
  "A IA não respondeu porque este modelo não está incluído no plano desta empresa, e fora do plano um modelo só roda com a chave da própria empresa. Escolha um modelo incluído em Agente de IA › Provedores, cadastre e valide a chave da empresa em IA › Credenciais, ou peça a quem administra o servidor para liberar o modelo no plano dela.": {
    es: "La IA no respondió porque este modelo no está incluido en el plan de esta empresa, y fuera del plan un modelo solo funciona con la clave de la propia empresa. Elige un modelo incluido en Agente de IA › Proveedores, carga y valida la clave de la empresa en IA › Credenciales, o pide a quien administra el servidor que habilite el modelo en su plan.",
    en: "AI did not reply because this model isn't included in this company's plan, and outside the plan a model only runs with the company's own key. Pick an included model in AI Agent › Providers, add and validate the company key in AI › Credentials, or ask whoever runs the server to allow the model in its plan.",
    fr: "L'IA n'a pas répondu car ce modèle n'est pas inclus dans le forfait de cette entreprise, et hors forfait un modèle ne fonctionne qu'avec la clé de l'entreprise elle-même. Choisissez un modèle inclus dans Agent IA › Fournisseurs, ajoutez et validez la clé de l'entreprise dans IA › Identifiants, ou demandez à la personne qui administre le serveur d'autoriser le modèle dans son forfait.",
  },
  "o modelo {modelo} não está incluído no plano desta empresa e só roda com a chave dela, então {o_que_nao_saiu} ao provedor": {
    es: "el modelo {modelo} no está incluido en el plan de esta empresa y solo funciona con su clave, así que {o_que_nao_saiu} al proveedor",
    en: "the model {modelo} isn't included in this company's plan and only runs with its own key, so {o_que_nao_saiu} to the provider",
    fr: "le modèle {modelo} n'est pas inclus dans le forfait de cette entreprise et ne fonctionne qu'avec sa propre clé, donc {o_que_nao_saiu} au fournisseur",
  },
  "Para resolver, escolha um modelo incluído em Agente de IA › Provedores, ou cadastre e valide a chave da empresa em IA › Credenciais.": {
    es: "Para resolverlo, elige un modelo incluido en Agente de IA › Proveedores, o carga y valida la clave de la empresa en IA › Credenciales.",
    en: "To fix it, pick an included model in AI Agent › Providers, or add and validate the company key in AI › Credentials.",
    fr: "Pour résoudre, choisissez un modèle inclus dans Agent IA › Fournisseurs, ou ajoutez et validez la clé de l'entreprise dans IA › Identifiants.",
  },
} as const;

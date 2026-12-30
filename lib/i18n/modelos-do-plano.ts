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
  "Preço de entrada e de saída por 1 milhão de tokens. O que já está em uso continua funcionando, e o modelo padrão de cada empresa vale sempre.": {
    es: "Precio de entrada y de salida por 1 millón de tokens. Lo que ya está en uso sigue funcionando, y el modelo predeterminado de cada empresa vale siempre.",
    en: "Input and output price per 1 million tokens. What is already in use keeps working, and each company's default model is always allowed.",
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
} as const;

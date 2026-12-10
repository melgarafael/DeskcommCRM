/** Textos do módulo opcional Hotelaria (migration 9636). */
export const TEXTOS_HOTELARIA = {
  "Hotelaria (hotéis, resorts e pousadas)": { es: "Hotelería (hoteles, resorts y posadas)" },
  "Reservas de qualquer sistema de hotel (PMS) chegam por webhook ou API, com tradutor de campos na tela: o hóspede vira contato, a reserva entra no funil e a jornada de mensagens anda pelas automações. Sem instalar, não existe tabela, tela, rota, ferramenta da IA nem robô de hotelaria.": {
    es: "Las reservas de cualquier sistema hotelero (PMS) llegan por webhook o API, con un traductor de campos en pantalla: el huésped se vuelve contacto, la reserva entra en el embudo y el recorrido de mensajes avanza por las automatizaciones. Sin instalar, no existe tabla, pantalla, ruta, herramienta de la IA ni robot de hotelería.",
  },
  "Reservas de qualquer sistema de hotel chegam por webhook ou API: o hóspede vira contato, a reserva entra no funil e a jornada anda pelas automações.": {
    es: "Las reservas de cualquier sistema hotelero llegan por webhook o API: el huésped se vuelve contacto, la reserva entra en el embudo y el recorrido avanza por las automatizaciones.",
  },
  "Hotelaria da empresa": { es: "Hotelería de la empresa" },
  "Esta empresa recebe reservas de hotéis, resorts ou pousadas. Desligada, nenhuma tela, gatilho ou ferramenta da IA de hotelaria aparece para ela.": {
    es: "Esta empresa recibe reservas de hoteles, resorts o posadas. Desactivada, no le aparece ninguna pantalla, disparador ni herramienta de la IA de hotelería.",
  },
  // Linha do tempo do card da reserva (lib/leads/activity-vocabulary.ts).
  "Reserva recebida do hotel": { es: "Reserva recibida del hotel" },
  "Status da reserva mudou": { es: "Cambió el estado de la reserva" },
  "Datas da reserva mudaram": { es: "Cambiaron las fechas de la reserva" },
  // API de reservas (app/api/v1/hotelaria/reservas).
  "Hotelaria não está ligada nesta empresa.": { es: "La hotelería no está activada en esta empresa." },
  "O corpo precisa ser um JSON válido.": { es: "El cuerpo debe ser un JSON válido." },
  "Informe o propriedade_id da reserva.": { es: "Indique el propriedade_id de la reserva." },
  "Idempotency-Key deve ser UUID.": { es: "Idempotency-Key debe ser un UUID." },
  "Falha ao receber a reserva.": { es: "Error al recibir la reserva." },
  "Propriedade não encontrada nesta empresa.": { es: "Propiedad no encontrada en esta empresa." },
  "A reserva não segue o contrato. Confira os campos listados.": {
    es: "La reserva no sigue el contrato. Revise los campos indicados.",
  },
  "Filtro de reservas inválido.": { es: "Filtro de reservas inválido." },
  "Falha ao listar as reservas.": { es: "Error al listar las reservas." },
} as const;

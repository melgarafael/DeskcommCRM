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
  // Gatilhos de automação (T5): labels.ts, RuleEditor, CamposDaEstadia.
  "Quando uma reserva for confirmada": { es: "Cuando se confirme una reserva" },
  "Quando o hóspede fizer check-in": { es: "Cuando el huésped haga el check-in" },
  "Quando o hóspede fizer check-out": { es: "Cuando el huésped haga el check-out" },
  "Quando uma reserva for cancelada": { es: "Cuando se cancele una reserva" },
  "Quando o hóspede não comparecer": { es: "Cuando el huésped no se presente" },
  "Quando as datas da reserva mudarem": { es: "Cuando cambien las fechas de la reserva" },
  "Alguns dias antes ou depois da chegada ou da saída": {
    es: "Algunos días antes o después de la llegada o de la salida",
  },
  "Escolha se conta da chegada ou da saída e quantos dias (de -30 a 30).": {
    es: "Elija si cuenta desde la llegada o desde la salida y cuántos días (de -30 a 30).",
  },
  "O aviso sai no dia da chegada ou da saída mais N dias, uma vez por reserva, às 9h no fuso do hotel. Use N negativo para antes: -1 é a véspera da chegada. Reserva cancelada não recebe aviso.": {
    es: "El aviso sale el día de la llegada o de la salida más N días, una vez por reserva, a las 9 h en el huso horario del hotel. Use N negativo para antes: -1 es la víspera de la llegada. Una reserva cancelada no recibe aviso.",
  },
  "Contar a partir da": { es: "Contar desde la" },
  Chegada: { es: "Llegada" },
  "Dias (de -30 a 30)": { es: "Días (de -30 a 30)" },
  Hotel: { es: "Hotel" },
  // Catálogo de variáveis (lib/variaveis/catalogo.ts): grupo e descrições.
  Hospedagem: { es: "Hospedaje" },
  "Quarto da reserva do hóspede": { es: "Habitación de la reserva del huésped" },
  "Data de chegada da reserva (use {{reserva.chegada|data}} para o formato do idioma)": {
    es: "Fecha de llegada de la reserva (use {{reserva.chegada|data}} para el formato del idioma)",
  },
  "Data de saída da reserva (use {{reserva.saida|data}} para o formato do idioma)": {
    es: "Fecha de salida de la reserva (use {{reserva.saida|data}} para el formato del idioma)",
  },
  "Nome do hotel da reserva": { es: "Nombre del hotel de la reserva" },
  "Link de avaliação pública do hotel da reserva": { es: "Enlace de reseña pública del hotel de la reserva" },
  // Configuração (T6): app/api/v1/hotelaria/configuracao, propriedades e o funil "Hospedagem".
  "Capture uma reserva de exemplo antes de pré-visualizar.": { es: "Capture una reserva de ejemplo antes de previsualizar." },
  "Confira os dados do hotel.": { es: "Revise los datos del hotel." },
  "Escolha o funil e uma etapa para cada status da reserva.": { es: "Elija el embudo y una etapa para cada estado de la reserva." },
  "Escolha o número de WhatsApp do hotel em Dados antes de criar as automações.": {
    es: "Elija el número de WhatsApp del hotel en Datos antes de crear las automatizaciones.",
  },
  "Escolha uma etapa deste funil para cada status da reserva.": { es: "Elija una etapa de este embudo para cada estado de la reserva." },
  "Escolha um funil ativo desta empresa.": { es: "Elija un embudo activo de esta empresa." },
  "O hotel foi cadastrado, mas o funil não. Abra a aba Funil e jornada para criar.": {
    es: "El hotel se registró, pero el embudo no. Abra la pestaña Embudo y recorrido para crearlo.",
  },
  "O módulo de hotelaria não está instalado neste servidor.": { es: "El módulo de hotelería no está instalado en este servidor." },
  "O tradutor não está no formato esperado.": { es: "El traductor no está en el formato esperado." },
  "Escolha um número de WhatsApp desta empresa.": { es: "Elija un número de WhatsApp de esta empresa." },
  "Hotel não encontrado nesta empresa.": { es: "Hotel no encontrado en esta empresa." },
  "Não foi possível concluir agora. Tente de novo em instantes.": { es: "No fue posible completarlo ahora. Inténtelo de nuevo en unos instantes." },
  "Cadastre o link de avaliação em Dados para criar o pedido de avaliação.": {
    es: "Registre el enlace de reseñas en Datos para crear la solicitud de reseña.",
  },
  Hospedagem: { es: "Hospedaje" },
  Hospedado: { es: "Hospedado" },
  Reservado: { es: "Reservado" },
  Finalizado: { es: "Finalizado" },
  "Reservas dos hotéis: cada reserva é um negócio que anda com o status.": {
    es: "Reservas de los hoteles: cada reserva es un negocio que avanza con el estado.",
  },
} as const;

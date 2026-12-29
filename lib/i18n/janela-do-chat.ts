/**
 * A JANELA DO CHAT NO SITE — o que o visitante lê (`lib/channels/webchat/textos-da-janela.ts`).
 *
 * A janela fala o idioma da organização, não o de quem usa o painel. As frases que já existiam no
 * dicionário (Enviar, Mensagem, Continuar, Seu nome, Seu e-mail, Conectando…, enviada) ficam onde
 * estavam. O português europeu vem do catálogo `traducoes/pt-PT.json`, que só leva as diferenças.
 */
export const TEXTOS_JANELA_DO_CHAT = {
  // A tela que configura a janela (Conexões › Chat no site).
  "Fundo e CSS da janela": { es: "Fondo y CSS de la ventana" },
  "Cor de fundo": { es: "Color de fondo" },
  "Escolher cor de fundo": { es: "Elegir color de fondo" },
  "A cor da letra se ajusta sozinha ao fundo, para o texto continuar legível. Em branco, o fundo volta a ser branco.": {
    es: "El color de la letra se ajusta solo al fondo, para que el texto siga legible. Vacío, el fondo vuelve a ser blanco.",
  },
  "CSS personalizado da janela": { es: "CSS personalizado de la ventana" },
  "Classes da janela: {classes}. Aceita só estas propriedades: {propriedades}. Tamanho de letra, espaçamento, posição, sombra, contorno, URL, @regras e !important ficam de fora. Se trocar uma cor aqui, confira a leitura pelo link direto. Em branco, remove.": {
    es: "Clases de la ventana: {classes}. Acepta solo estas propiedades: {propriedades}. Tamaño de letra, espaciado, posición, sombra, contorno, URL, @reglas e !important quedan fuera. Si cambias un color aquí, revisa la lectura con el enlace directo. Vacío, lo quita.",
  },
  "Salvar fundo e CSS": { es: "Guardar fondo y CSS" },
  "Olá! Como posso ajudar?": { es: "¡Hola! ¿Cómo puedo ayudar?" },
  "Quero saber o preço": { es: "Quiero saber el precio" },
  "(obrigatório)": { es: "(obligatorio)", en: "(required)" },
  "A mensagem passou de {limite} caracteres. Encurte o texto para enviar.": {
    es: "El mensaje superó los {limite} caracteres. Acorta el texto para enviarlo.",
    en: "The message is over {limite} characters. Shorten it to send.",
  },
  "Aceitar e continuar": { es: "Aceptar y continuar", en: "Accept and continue" },
  "Ao enviar a primeira mensagem, você concorda com o tratamento dos seus dados por": {
    es: "Al enviar el primer mensaje, aceptas el tratamiento de tus datos por parte de",
    en: "By sending the first message, you agree to the processing of your data by",
  },
  "Chat indisponível": { es: "Chat no disponible", en: "Chat unavailable" },
  "Com DDD. De outro país? Comece com + e o código do país.": {
    es: "Con código de área. ¿De otro país? Empieza con + y el código del país.",
    en: "With area code. From another country? Start with + and the country code.",
  },
  "Confira o telefone: DDD e número, por exemplo (11) 99999-9999.": {
    es: "Revisa el teléfono: código de área y número, por ejemplo (11) 99999-9999.",
    en: "Check the phone number: area code and number, for example (11) 99999-9999.",
  },
  "Confira os dados e tente de novo.": {
    es: "Revisa los datos e inténtalo de nuevo.",
    en: "Check your details and try again.",
  },
  "digitando…": { es: "escribiendo…", en: "typing…" },
  "Digite sua mensagem": { es: "Escribe tu mensaje", en: "Type your message" },
  "Digite uma mensagem para enviar.": {
    es: "Escribe un mensaje para enviar.",
    en: "Type a message to send.",
  },
  "E-mail em formato inválido.": {
    es: "Correo electrónico con formato no válido.",
    en: "Invalid email format.",
  },
  "Estamos fora do horário de atendimento. Deixe sua mensagem que respondemos assim que voltarmos.": {
    es: "Estamos fuera del horario de atención. Deja tu mensaje y te respondemos en cuanto volvamos.",
    en: "We are outside our service hours. Leave your message and we will reply as soon as we are back.",
  },
  "Estamos fora do horário de atendimento. Voltamos às {hora} de {data} (no horário do seu aparelho).": {
    es: "Estamos fuera del horario de atención. Volvemos a las {hora} del {data} (hora de tu dispositivo).",
    en: "We are outside our service hours. We are back at {hora} on {data} (your device's time).",
  },
  "Fechar chat": { es: "Cerrar chat", en: "Close chat" },
  "Informe seu e-mail.": { es: "Indica tu correo electrónico.", en: "Enter your email." },
  "Informe seu nome.": { es: "Indica tu nombre.", en: "Enter your name." },
  "Informe seu telefone.": { es: "Indica tu teléfono.", en: "Enter your phone number." },
  "Teto de mensagens por dia": { es: "Límite de mensajes por día" },
  "Soma todos os visitantes. Protege o seu crédito de IA contra robôs: depois desse número, o chat avisa e só volta a receber no dia seguinte.": {
    es: "Suma a todos los visitantes. Protege tu crédito de IA contra robots: después de ese número, el chat avisa y vuelve a recibir mensajes al día siguiente.",
  },
  "Quantas mensagens por dia": { es: "Cuántos mensajes por día" },
  "Use um número inteiro de 1 a 10000.": { es: "Usa un número entero de 1 a 10000." },
  "Salvar teto diário": { es: "Guardar límite diario" },
  "Este chat atingiu o limite de mensagens de hoje. Volte amanhã.": {
    es: "Este chat alcanzó el límite de mensajes de hoy. Vuelve mañana.",
    en: "This chat has reached today's message limit. Come back tomorrow.",
  },
  "Confirme que você não é um robô para enviar. A verificação é feita pela Cloudflare.": {
    es: "Confirma que no eres un robot para enviar. La verificación la hace Cloudflare.",
    en: "Confirm you are not a robot to send. The check is done by Cloudflare.",
  },
  "Não consegui confirmar a verificação. Tente de novo.": {
    es: "No se pudo confirmar la verificación. Inténtalo de nuevo.",
    en: "Could not confirm the check. Try again.",
  },
  "Muitas mensagens em pouco tempo. Vou tentar de novo em instantes.": {
    es: "Demasiados mensajes en poco tiempo. Lo intentaré de nuevo en unos instantes.",
    en: "Too many messages in a short time. I will try again in a moment.",
  },
  "Nome muito longo: máximo de 120 caracteres.": {
    es: "Nombre demasiado largo: máximo de 120 caracteres.",
    en: "Name too long: 120 characters at most.",
  },
  "Não consegui enviar. Tente de novo.": {
    es: "No se pudo enviar. Inténtalo de nuevo.",
    en: "Could not send. Try again.",
  },
  "Política de privacidade": { es: "Política de privacidad", en: "Privacy policy" },
  "Recebemos sua mensagem. Nossa equipe responde por aqui.": {
    es: "Recibimos tu mensaje. Nuestro equipo responde por aquí.",
    en: "We got your message. Our team will reply here.",
  },
  "Reconectando…": { es: "Reconectando…", en: "Reconnecting…" },
  "Sem conexão. Tente de novo.": { es: "Sin conexión. Inténtalo de nuevo.", en: "No connection. Try again." },
  "Seu telefone": { es: "Tu teléfono", en: "Your phone number" },
  "Use o telefone com + e o código do país, por exemplo +55 11 99999-9999.": {
    es: "Usa el teléfono con + y el código del país, por ejemplo +52 55 1234 5678.",
    en: "Use the phone number with + and the country code, for example +1 555 123 4567.",
  },
  enviando: { es: "enviando", en: "sending" },
  "não enviada — tentar de novo": { es: "no enviado — intentar de nuevo", en: "not sent — try again" },
  "o responsável por este site": { es: "el responsable de este sitio", en: "the owner of this website" },
} as const;

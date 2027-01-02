/**
 * PAGAMENTOS NA CONVERSA — a empresa cobrando o cliente dela (ADR-0009): Receber
 * pagamentos, o diálogo Cobrar, o cartão na conversa, Pagamentos de clientes, as
 * recusas das rotas e os avisos da Central. Módulo próprio, como `recados.ts`.
 *
 * "Cobrança" aqui é sempre a do CLIENTE FINAL. A do dono da instalação (Plano e
 * cobrança) tem os textos dela no dicionário principal.
 */
export const TEXTOS_PAGAMENTOS = {
  "Conta para receber dos clientes": { es: "Cuenta para cobrar a los clientes", en: "Account to get paid by customers" },
  "Com a conta da empresa conectada em Receber pagamentos, a equipe cobra o cliente dentro da conversa.": {
    es: "Con la cuenta de la empresa conectada en Recibir pagos, el equipo le cobra al cliente dentro de la conversación.",
    en: "With the company account connected in Receive payments, the team charges the customer inside the conversation.",
  },
  "Pagamento de um cliente": { es: "Pago de un cliente", en: "Customer payment" },
  "A conta de recebimento da empresa precisa de atenção": {
    es: "La cuenta de cobro de la empresa necesita atención",
    en: "The company's receiving account needs attention",
  },
  "Abrir a cobrança": { es: "Abrir el cobro", en: "Open the charge" },
  "Abra a cobrança, confira o que o cliente pagou e decida o que fazer.": {
    es: "Abre el cobro, revisa lo que pagó el cliente y decide qué hacer.",
    en: "Open the charge, check what the customer paid and decide what to do.",
  },
  "Abra Receber pagamentos e confira a conta conectada. Só quem administra a empresa vê essa tela.": {
    es: "Abre Recibir pagos y revisa la cuenta conectada. Solo quien administra la empresa ve esa pantalla.",
    en: "Open Receive payments and check the connected account. Only company admins see this screen.",
  },
  "Abrir Receber pagamentos": { es: "Abrir Recibir pagos", en: "Open Receive payments" },
  "Este contato pediu para não receber mensagens.": {
    es: "Este contacto pidió no recibir mensajes.",
    en: "This contact asked not to receive messages.",
  },
  "Não dá para cobrar em conversa de grupo.": {
    es: "No se puede cobrar en una conversación de grupo.",
    en: "You can't charge in a group conversation.",
  },
  "O cliente não escreve há mais de 24 horas, e este canal só aceita modelo aprovado.": {
    es: "El cliente no escribe hace más de 24 horas, y este canal solo acepta plantillas aprobadas.",
    en: "The customer hasn't written in over 24 hours, and this channel only accepts approved templates.",
  },
  "O canal desta conversa está desconectado.": {
    es: "El canal de esta conversación está desconectado.",
    en: "This conversation's channel is disconnected.",
  },
  "Esta conversa está no número de outra pessoa da equipe.": {
    es: "Esta conversación está en el número de otra persona del equipo.",
    en: "This conversation is on another team member's number.",
  },
  "Conecte uma conta em Receber pagamentos para cobrar.": {
    es: "Conecta una cuenta en Recibir pagos para cobrar.",
    en: "Connect an account in Receive payments to charge.",
  },
  "A conta de recebimento precisa ser conectada de novo em Receber pagamentos.": {
    es: "Hay que volver a conectar la cuenta de cobro en Recibir pagos.",
    en: "The receiving account must be connected again in Receive payments.",
  },
  "Informe um valor válido.": {
    es: "Indica un valor válido.",
    en: "Enter a valid amount.",
  },
  "O valor está abaixo do mínimo aceito pelo meio de pagamento.": {
    es: "El valor está por debajo del mínimo que acepta el medio de pago.",
    en: "The amount is below the payment provider's minimum.",
  },
  "Escolha um prazo entre hoje e um ano.": {
    es: "Elige un plazo entre hoy y un año.",
    en: "Choose a due date between today and one year.",
  },
  "Este contato não está mais disponível para cobrança.": {
    es: "Este contacto ya no está disponible para cobrarle.",
    en: "This contact is no longer available to charge.",
  },
  "O negócio escolhido não está mais aberto.": {
    es: "El negocio elegido ya no está abierto.",
    en: "The selected deal is no longer open.",
  },
  "Este contato já tem cobranças abertas demais. Cancele uma antes de criar outra.": {
    es: "Este contacto ya tiene demasiados cobros abiertos. Cancela uno antes de crear otro.",
    en: "This contact already has too many open charges. Cancel one before creating another.",
  },
  "Informe o CPF ou CNPJ de quem vai pagar.": {
    es: "Indica el CPF o CNPJ de quien va a pagar.",
    en: "Enter the payer's CPF or CNPJ.",
  },
  "O CPF ou CNPJ não é válido.": {
    es: "El CPF o CNPJ no es válido.",
    en: "The CPF or CNPJ is not valid.",
  },
  "O meio de pagamento recusou a chave da empresa. Peça a quem administra para trocá-la em Receber pagamentos.": {
    es: "El medio de pago rechazó la clave de la empresa. Pide a quien administra que la cambie en Recibir pagos.",
    en: "The payment provider rejected the company's key. Ask an admin to replace it in Receive payments.",
  },
  "O meio de pagamento não respondeu. Nada foi criado. Tente de novo em alguns minutos.": {
    es: "El medio de pago no respondió. No se creó nada. Inténtalo de nuevo en unos minutos.",
    en: "The payment provider didn't respond. Nothing was created. Try again in a few minutes.",
  },
  "O meio de pagamento recusou a cobrança.": {
    es: "El medio de pago rechazó el cobro.",
    en: "The payment provider rejected the charge.",
  },
  "Mensagem de cobrança não pode ser editada. Cancele a cobrança e crie outra.": {
    es: "Un mensaje de cobro no se puede editar. Cancela el cobro y crea otro.",
    en: "A charge message can't be edited. Cancel the charge and create another.",
  },
  "Não foi possível concluir agora. Confira se já foi feito antes de tentar de novo.": {
    es: "No se pudo completar ahora. Revisa si ya se hizo antes de intentarlo de nuevo.",
    en: "Couldn't finish right now. Check whether it was already done before trying again.",
  },
  "Esta cobrança não está mais aberta. Confira a situação dela.": {
    es: "Este cobro ya no está abierto. Revisa su situación.",
    en: "This charge is no longer open. Check its status.",
  },
  "A conta que criou esta cobrança não abre mais. Conecte-a de novo em Receber pagamentos.": {
    es: "La cuenta que creó este cobro ya no abre. Conéctala de nuevo en Recibir pagos.",
    en: "The account that created this charge no longer opens. Connect it again in Receive payments.",
  },
  "O meio de pagamento não respondeu. A cobrança continua valendo. Tente de novo em alguns minutos.": {
    es: "El medio de pago no respondió. El cobro sigue vigente. Inténtalo de nuevo en unos minutos.",
    en: "The payment provider didn't respond. The charge is still valid. Try again in a few minutes.",
  },
  "O meio de pagamento não deixou cancelar. A cobrança continua valendo.": {
    es: "El medio de pago no permitió cancelar. El cobro sigue vigente.",
    en: "The payment provider didn't allow the cancellation. The charge is still valid.",
  },
  "O Pagar.me não aceitou esta chave. Confira se copiou a chave secreta inteira (começa com sk_) e se a conta não limita os endereços IP que podem usá-la.": {
    es: "Pagar.me no aceptó esta clave. Revisa si copiaste la clave secreta completa (empieza con sk_) y si la cuenta no limita las direcciones IP que pueden usarla.",
    en: "Pagar.me didn't accept this key. Check that you copied the whole secret key (it starts with sk_) and that the account doesn't restrict which IP addresses can use it.",
  },
  "Meio de pagamento": { es: "Medio de pago", en: "Payment provider" },
  "Chave secreta do Pagar.me": { es: "Clave secreta de Pagar.me", en: "Pagar.me secret key" },
  "No Pagar.me, abra Desenvolvimento › Chaves, copie a chave secreta e cole aqui. Ela fica guardada cifrada.": {
    es: "En Pagar.me, abre Desenvolvimento › Chaves, copia la clave secreta y pégala aquí. Se guarda cifrada.",
    en: "In Pagar.me, open Desenvolvimento › Chaves, copy the secret key and paste it here. It is stored encrypted.",
  },
  "O Pagar.me só aceita o cadastro do aviso pelo painel. Lá, abra Webhooks, crie um com autenticação por usuário e senha e copie os valores abaixo. Eles só aparecem agora.": {
    es: "Pagar.me solo acepta registrar el aviso desde su panel. Allí, abre Webhooks, crea uno con autenticación por usuario y contraseña y copia los valores de abajo. Solo aparecen ahora.",
    en: "Pagar.me only accepts registering the notice in its dashboard. There, open Webhooks, create one with username and password authentication and copy the values below. They are only shown now.",
  },
  "O Asaas não aceitou esta chave. Confira se copiou a chave de API inteira (começa com $aact_).": {
    es: "Asaas no aceptó esta clave. Revisa si copiaste la clave de API completa (empieza con $aact_).",
    en: "Asaas didn't accept this key. Check that you copied the whole API key (it starts with $aact_).",
  },
  "Esta chave do {meio} não tem permissão para cobrar. Gere uma chave nova no {meio}.": {
    es: "Esta clave de {meio} no tiene permiso para cobrar. Genera una clave nueva en {meio}.",
    en: "This {meio} key isn't allowed to charge. Create a new key in {meio}.",
  },
  "O {meio} não respondeu. Tente de novo em alguns minutos.": {
    es: "{meio} no respondió. Inténtalo de nuevo en unos minutos.",
    en: "{meio} didn't respond. Try again in a few minutes.",
  },
  "Informe o meio de pagamento e a chave de API.": {
    es: "Indica el medio de pago y la clave de API.",
    en: "Enter the payment provider and the API key.",
  },
  "O servidor ainda não tem a chave de cifra (AI_CRED_AES_KEY), e sem ela a credencial não pode ser guardada. Peça a quem administra o servidor.": {
    es: "El servidor todavía no tiene la clave de cifrado (AI_CRED_AES_KEY), y sin ella la credencial no se puede guardar. Pídela a quien administra el servidor.",
    en: "The server doesn't have the encryption key (AI_CRED_AES_KEY) yet, and without it the credential can't be stored. Ask whoever runs the server.",
  },
  "Esta chave é de outra conta. Para receber nela, digite o nome da conta nova.": {
    es: "Esta clave es de otra cuenta. Para cobrar en ella, escribe el nombre de la cuenta nueva.",
    en: "This key belongs to another account. To receive money there, type the new account's name.",
  },
  "A conta de recebimento mudou para {conta}": {
    es: "La cuenta de cobro cambió a {conta}",
    en: "The receiving account changed to {conta}",
  },
  "As próximas cobranças caem na conta {conta}. As que já foram enviadas continuam na conta {anterior}. Se não foi alguém da sua equipe, desconecte a conta e troque as senhas de quem administra.": {
    es: "Los próximos cobros entran en la cuenta {conta}. Los ya enviados siguen en la cuenta {anterior}. Si no fue alguien de tu equipo, desconecta la cuenta y cambia las contraseñas de quienes administran.",
    en: "The next charges go to the {conta} account. Those already sent stay in the {anterior} account. If it wasn't someone on your team, disconnect the account and change the admins' passwords.",
  },
  "Ver todas as cobranças": {
    es: "Ver todos los cobros",
    en: "See all charges",
  },
  "Não consegui ler as cobranças.": {
    es: "No pude leer los cobros.",
    en: "Couldn't load the charges.",
  },
  "Cobrança não encontrada.": {
    es: "Cobro no encontrado.",
    en: "Charge not found.",
  },
  "Nenhuma cobrança nesta situação.": {
    es: "Ningún cobro en esta situación.",
    en: "No charges with this status.",
  },
  "Nenhuma cobrança ainda. Abra uma conversa, toque no + ao lado da mensagem e escolha Cobrar.": {
    es: "Todavía no hay cobros. Abre una conversación, toca el + junto al mensaje y elige Cobrar.",
    en: "No charges yet. Open a conversation, tap the + next to the message and choose Charge.",
  },
  "Contato apagado": {
    es: "Contacto borrado",
    en: "Deleted contact",
  },
  "Paga em {quando}": {
    es: "Pagado el {quando}",
    en: "Paid on {quando}",
  },
  "Criada em {quando}": {
    es: "Creado el {quando}",
    en: "Created on {quando}",
  },
  "Chave trocada.": {
    es: "Clave cambiada.",
    en: "Key replaced.",
  },
  "Conta conectada.": {
    es: "Cuenta conectada.",
    en: "Account connected.",
  },
  "O nome digitado não é o da conta nova.": {
    es: "El nombre escrito no es el de la cuenta nueva.",
    en: "The name you typed isn't the new account's name.",
  },
  "Conferido agora.": {
    es: "Verificado ahora.",
    en: "Checked just now.",
  },
  "O meio de pagamento não respondeu. Tente de novo em alguns minutos.": {
    es: "El medio de pago no respondió. Inténtalo de nuevo en unos minutos.",
    en: "The payment provider didn't respond. Try again in a few minutes.",
  },
  "Conta desconectada. Ninguém cobra pela conversa até você conectar outra.": {
    es: "Cuenta desconectada. Nadie cobra por la conversación hasta que conectes otra.",
    en: "Account disconnected. No one can charge in a conversation until you connect another.",
  },
  "Não consegui ler a conta de recebimento.": {
    es: "No pude leer la cuenta de cobro.",
    en: "Couldn't load the receiving account.",
  },
  "Conferir agora": {
    es: "Verificar ahora",
    en: "Check now",
  },
  "Conta conectada: {conta}": {
    es: "Cuenta conectada: {conta}",
    en: "Account connected: {conta}",
  },
  "Conectar a conta": {
    es: "Conectar la cuenta",
    en: "Connect the account",
  },
  "O meio de pagamento recusou a chave guardada. Troque a chave. O que já foi cobrado volta a ser conferido assim que a nova entrar.": {
    es: "El medio de pago rechazó la clave guardada. Cambia la clave. Lo ya cobrado se vuelve a verificar en cuanto entre la nueva.",
    en: "The payment provider rejected the saved key. Replace it. Existing charges are checked again as soon as the new one is in.",
  },
  "Trocar a chave": {
    es: "Cambiar la clave",
    en: "Replace the key",
  },
  "Conta aprovada para receber": {
    es: "Cuenta aprobada para cobrar",
    en: "Account approved to receive money",
  },
  "O Asaas ainda analisa seus dados. Veja no painel dele o que está pendente.": {
    es: "Asaas todavía está revisando tus datos. Mira en su panel qué está pendiente.",
    en: "Asaas is still reviewing your details. Check its dashboard for what's pending.",
  },
  "Pix pronto": {
    es: "Pix listo",
    en: "Pix ready",
  },
  "Cadastre uma chave Pix no painel do Asaas, em Pix, e confira de novo aqui.": {
    es: "Registra una clave Pix en el panel de Asaas, en Pix, y verifica de nuevo aquí.",
    en: "Register a Pix key in the Asaas dashboard, under Pix, then check again here.",
  },
  "Limite de cobranças do dia": {
    es: "Límite de cobros del día",
    en: "Daily charge limit",
  },
  "A conta atingiu o limite de hoje no Asaas. Amanhã volta sozinho.": {
    es: "La cuenta alcanzó el límite de hoy en Asaas. Mañana vuelve solo.",
    en: "The account hit today's limit in Asaas. It resets tomorrow.",
  },
  "Endereço do sistema com https": {
    es: "Dirección del sistema con https",
    en: "System address with https",
  },
  "Sem https o aviso de pagamento não chega. As cobranças continuam sendo conferidas de tempos em tempos, com atraso. Peça a quem cuida do servidor.": {
    es: "Sin https el aviso de pago no llega. Los cobros se siguen verificando cada cierto tiempo, con retraso. Pídelo a quien cuida el servidor.",
    en: "Without https the payment notice doesn't arrive. Charges are still checked from time to time, with a delay. Ask whoever runs the server.",
  },
  "Aviso de pagamento": {
    es: "Aviso de pago",
    en: "Payment notice",
  },
  "Último aviso recebido em {quando}": {
    es: "Último aviso recibido el {quando}",
    en: "Last notice received on {quando}",
  },
  "Cadastrado. Nenhum aviso recebido ainda.": {
    es: "Registrado. Todavía no se recibió ningún aviso.",
    en: "Registered. No notice received yet.",
  },
  "Falta cadastrar o aviso no painel do {meio}. Se você já cadastrou, espere o primeiro pagamento: conferir de novo gera valores novos, e os antigos param de valer.": {
    es: "Falta registrar el aviso en el panel de {meio}. Si ya lo registraste, espera el primer pago: verificar de nuevo genera valores nuevos, y los anteriores dejan de valer.",
    en: "The notice still has to be registered in the {meio} dashboard. If you already did it, wait for the first payment: checking again creates new values, and the old ones stop working.",
  },
  "O {meio} ainda não está avisando este sistema. Enquanto isso, os pagamentos aparecem com atraso.": {
    es: "{meio} todavía no está avisando a este sistema. Mientras tanto, los pagos aparecen con retraso.",
    en: "{meio} isn't notifying this system yet. Until then, payments show up with a delay.",
  },
  "Conta de teste: nenhum pagamento é real. Para cobrar de verdade, cole a chave da sua conta de produção.": {
    es: "Cuenta de prueba: ningún pago es real. Para cobrar de verdad, pega la clave de tu cuenta de producción.",
    en: "Test account: no payment is real. To charge for real, paste your production account's key.",
  },
  "Este sistema ainda não tem um endereço com https. Dá para conectar, mas o aviso de pagamento não chega: os pagos só aparecem na conferência periódica.": {
    es: "Este sistema todavía no tiene una dirección con https. Se puede conectar, pero el aviso de pago no llega: los pagados solo aparecen en la verificación periódica.",
    en: "This system doesn't have an https address yet. You can connect, but the payment notice won't arrive: paid charges only show up in the periodic check.",
  },
  "Esta é a mesma conta que cobra a assinatura do sistema. Funciona, mas os avisos de clientes chegam misturados. Prefira uma conta só para os clientes.": {
    es: "Esta es la misma cuenta que cobra la suscripción del sistema. Funciona, pero los avisos de clientes llegan mezclados. Es mejor una cuenta solo para los clientes.",
    en: "This is the same account that bills the system subscription. It works, but customer notices arrive mixed in. A separate account for customers is better.",
  },
  "O que falta para cobrar": {
    es: "Lo que falta para cobrar",
    en: "What's left before you can charge",
  },
  "pronto": {
    es: "listo",
    en: "ready",
  },
  "não conferido": {
    es: "sin verificar",
    en: "not checked",
  },
  "Não consegui conferir.": {
    es: "No pude verificarlo.",
    en: "Couldn't check.",
  },
  "Tudo pronto. Abra uma conversa, toque no + ao lado da mensagem e escolha Cobrar.": {
    es: "Todo listo. Abre una conversación, toca el + junto al mensaje y elige Cobrar.",
    en: "All set. Open a conversation, tap the + next to the message and choose Charge.",
  },
  "Ir para as conversas": {
    es: "Ir a las conversaciones",
    en: "Go to conversations",
  },
  "Trocar a chave ou a conta": {
    es: "Cambiar la clave o la cuenta",
    en: "Replace the key or the account",
  },
  "Conectar o {meio}": {
    es: "Conectar {meio}",
    en: "Connect {meio}",
  },
  "Em uso: {conta}, chave terminada em {final}.": {
    es: "En uso: {conta}, clave terminada en {final}.",
    en: "In use: {conta}, key ending in {final}.",
  },
  "No Asaas, abra Integrações › Chaves de API, crie uma chave e cole aqui. Ela fica guardada cifrada.": {
    es: "En Asaas, abre Integrações › Chaves de API, crea una clave y pégala aquí. Se guarda cifrada.",
    en: "In Asaas, open Integrações › Chaves de API, create a key and paste it here. It is stored encrypted.",
  },
  "Abrir o {meio}": {
    es: "Abrir {meio}",
    en: "Open {meio}",
  },
  "Desconectar a conta": {
    es: "Desconectar la cuenta",
    en: "Disconnect the account",
  },
  "O dinheiro vai mudar de conta": {
    es: "El dinero va a cambiar de cuenta",
    en: "The money will go to a different account",
  },
  "Hoje você recebe em {atual}. Com esta chave, as próximas cobranças caem em {nova}. As já enviadas continuam na conta atual.": {
    es: "Hoy cobras en {atual}. Con esta clave, los próximos cobros entran en {nova}. Los ya enviados siguen en la cuenta actual.",
    en: "Today you receive money in {atual}. With this key, the next charges go to {nova}. Those already sent stay in the current account.",
  },
  "Digite o nome da conta nova: {nova}": {
    es: "Escribe el nombre de la cuenta nueva: {nova}",
    en: "Type the new account's name: {nova}",
  },
  "Desconectar a conta?": {
    es: "¿Desconectar la cuenta?",
    en: "Disconnect the account?",
  },
  "Ninguém consegue criar cobrança nova. As já enviadas continuam valendo e sendo conferidas.": {
    es: "Nadie podrá crear cobros nuevos. Los ya enviados siguen vigentes y se siguen verificando.",
    en: "No one will be able to create new charges. Those already sent stay valid and keep being checked.",
  },
  "Eventos": {
    es: "Eventos",
    en: "Events",
  },
  "Falta um passo no {meio}": {
    es: "Falta un paso en {meio}",
    en: "One step left in {meio}",
  },
  "O Asaas não deixou cadastrar o aviso sozinho. Lá, abra Integrações › Webhooks, crie um aviso e copie os três valores abaixo. Eles só aparecem agora.": {
    es: "Asaas no permitió registrar el aviso automáticamente. Allí, abre Integrações › Webhooks, crea un aviso y copia los tres valores de abajo. Solo aparecen ahora.",
    en: "Asaas didn't allow the notice to be registered automatically. There, open Integrações › Webhooks, create one and copy the three values below. They are only shown now.",
  },
  "Conecte a conta da sua empresa e cobre os clientes dentro da conversa. O dinheiro cai direto na sua conta.": {
    es: "Conecta la cuenta de tu empresa y cobra a los clientes dentro de la conversación. El dinero entra directo en tu cuenta.",
    en: "Connect your company's account and charge customers inside the conversation. The money goes straight to your account.",
  },
  "Copiar código Pix": {
    es: "Copiar código Pix",
    en: "Copy Pix code",
  },
  "Cancelar cobrança": {
    es: "Cancelar cobro",
    en: "Cancel charge",
  },
  "Cancelar esta cobrança?": {
    es: "¿Cancelar este cobro?",
    en: "Cancel this charge?",
  },
  "O link deixa de valer. Se o cliente já copiou o código Pix, ele ainda pode conseguir pagar: nesse caso a equipe recebe um aviso para conferir.": {
    es: "El enlace deja de valer. Si el cliente ya copió el código Pix, todavía podría pagar: en ese caso el equipo recibe un aviso para verificar.",
    en: "The link stops working. If the customer already copied the Pix code, they may still be able to pay: in that case the team gets a notice to check it.",
  },
  "Para pagar até {dia}": {
    es: "Para pagar hasta el {dia}",
    en: "Due by {dia}",
  },
  "Entrou {valor}": {
    es: "Entró {valor}",
    en: "Received {valor}",
  },
  "Cobrar": {
    es: "Cobrar",
    en: "Charge",
  },
  "Não consegui abrir a cobrança.": {
    es: "No pude abrir el cobro.",
    en: "Couldn't open the charge.",
  },
  "A empresa ainda não conectou uma conta para receber. Quem administra conecta em Configurações, em Receber pagamentos.": {
    es: "La empresa todavía no conectó una cuenta para cobrar. Quien administra la conecta en Configuración, en Recibir pagos.",
    en: "The company hasn't connected a receiving account yet. An admin connects it in Settings, under Receive payments.",
  },
  "Não dá para cobrar nesta conversa.": {
    es: "No se puede cobrar en esta conversación.",
    en: "You can't charge in this conversation.",
  },
  "Cobrança enviada.": {
    es: "Cobro enviado.",
    en: "Charge sent.",
  },
  "Cobrança criada. Copie o link em Pagamentos de clientes.": {
    es: "Cobro creado. Copia el enlace en Pagos de clientes.",
    en: "Charge created. Copy the link in Customer payments.",
  },
  "A cobrança foi criada, mas a mensagem não saiu. Copie o link em Pagamentos de clientes.": {
    es: "El cobro se creó, pero el mensaje no salió. Copia el enlace en Pagos de clientes.",
    en: "The charge was created, but the message wasn't sent. Copy the link in Customer payments.",
  },
  "O meio de pagamento ainda está criando a cobrança. Não crie outra.": {
    es: "El medio de pago todavía está creando el cobro. No crees otro.",
    en: "The payment provider is still creating the charge. Don't create another.",
  },
  "Ela já está em Pagamentos de clientes. Quando ficar pronta, a Central avisa e você copia o link para o cliente.": {
    es: "Ya está en Pagos de clientes. Cuando esté listo, la Central avisa y copias el enlace para el cliente.",
    en: "It is already in Customer payments. When it's ready, the Central will let you know and you copy the link for the customer.",
  },
  "Conta de teste: nenhum pagamento é real, e a mensagem avisa o cliente.": {
    es: "Cuenta de prueba: ningún pago es real, y el mensaje se lo avisa al cliente.",
    en: "Test account: no payment is real, and the message tells the customer so.",
  },
  "Dá para criar a cobrança sem enviar e copiar o link depois.": {
    es: "Se puede crear el cobro sin enviarlo y copiar el enlace después.",
    en: "You can create the charge without sending it and copy the link later.",
  },
  "O mínimo é {valor}.": {
    es: "El mínimo es {valor}.",
    en: "The minimum is {valor}.",
  },
  "Pagar até": {
    es: "Pagar hasta",
    en: "Due date",
  },
  "O cliente lê esta frase.": {
    es: "El cliente lee esta frase.",
    en: "The customer reads this.",
  },
  "CPF ou CNPJ de quem vai pagar": {
    es: "CPF o CNPJ de quien va a pagar",
    en: "Payer's CPF or CNPJ",
  },
  "O meio de pagamento exige. Não fica guardado aqui.": {
    es: "El medio de pago lo exige. No se guarda aquí.",
    en: "The payment provider requires it. It isn't stored here.",
  },
  "Quando pagar": {
    es: "Cuando pague",
    en: "When paid",
  },
  "Fechar o negócio como ganho": {
    es: "Cerrar el negocio como ganado",
    en: "Close the deal as won",
  },
  "Só registrar o pagamento": {
    es: "Solo registrar el pago",
    en: "Only record the payment",
  },
  "Criar sem enviar": {
    es: "Crear sin enviar",
    en: "Create without sending",
  },
  "Criar e enviar": {
    es: "Crear y enviar",
    en: "Create and send",
  },
  "Criando": {
    es: "Creando",
    en: "Creating",
  },
  "Aguardando o pagamento": {
    es: "Esperando el pago",
    en: "Awaiting payment",
  },
  "Paga": {
    es: "Pagado",
    en: "Paid",
  },
  "A conferir": {
    es: "Por verificar",
    en: "To check",
  },
  "Devolvida": {
    es: "Devuelto",
    en: "Refunded",
  },
  "O cliente pagou menos que o cobrado.": {
    es: "El cliente pagó menos de lo cobrado.",
    en: "The customer paid less than charged.",
  },
  "O cliente pagou mais que o cobrado.": {
    es: "El cliente pagó más de lo cobrado.",
    en: "The customer paid more than charged.",
  },
  "Um pagamento recebido não entrou nas vendas": { es: "Un pago recibido no entró en las ventas", en: "A received payment was not added to sales" },
  "O pagamento está certo, mas a venda não foi registrada. Registre a venda à mão para ela contar no painel e nas metas.": {
    es: "El pago está correcto, pero la venta no se registró. Registra la venta manualmente para que cuente en el panel y en las metas.",
    en: "The payment is fine, but the sale was not recorded. Record the sale manually so it counts in the dashboard and goals.",
  },
  "Um pagamento devolvido continua nas vendas": { es: "Un pago devuelto sigue en las ventas", en: "A refunded payment is still in sales" },
  "O dinheiro voltou para o cliente, mas a venda não foi desfeita. Apague a venda à mão para ela sair do painel e das metas.": {
    es: "El dinero volvió al cliente, pero la venta no se deshizo. Borra la venta manualmente para que salga del panel y de las metas.",
    en: "The money went back to the customer, but the sale was not undone. Delete the sale manually to remove it from the dashboard and goals.",
  },
  "Esta cobrança só é confirmada à mão, então o fluxo não começou: ele poderia insistir com quem já pagou.": {
    es: "Este cobro solo se confirma manualmente, así que el flujo no empezó: podría insistir con quien ya pagó.",
    en: "This charge is only confirmed manually, so the flow did not start: it could keep chasing someone who already paid.",
  },
  "O pagamento chegou depois de a cobrança ter sido encerrada.": {
    es: "El pago llegó después de cerrarse el cobro.",
    en: "The payment arrived after the charge was closed.",
  },
  "O cliente pagou mais de uma vez.": {
    es: "El cliente pagó más de una vez.",
    en: "The customer paid more than once.",
  },
  "Pagamento recebido: {pago}": {
    es: "Pago recibido: {pago}",
    en: "Payment received: {pago}",
  },
  "Um cliente pagou uma cobrança enviada pela conversa. O valor confere.": {
    es: "Un cliente pagó un cobro enviado por la conversación. El valor coincide.",
    en: "A customer paid a charge sent in a conversation. The amount matches.",
  },
  "Recebido a mais: {pago} de {valor}": {
    es: "Recibido de más: {pago} de {valor}",
    en: "Overpaid: {pago} of {valor}",
  },
  "A cobrança foi marcada como paga. Combine com o cliente o que fazer com a diferença.": {
    es: "El cobro se marcó como pagado. Acuerda con el cliente qué hacer con la diferencia.",
    en: "The charge was marked as paid. Agree with the customer on what to do with the difference.",
  },
  "Recebido a menos: {pago} de {valor}": {
    es: "Recibido de menos: {pago} de {valor}",
    en: "Underpaid: {pago} of {valor}",
  },
  "O dinheiro chegou, mas não cobre a cobrança. Ela não foi dada como paga: confira e combine com o cliente.": {
    es: "El dinero llegó, pero no cubre el cobro. No se dio por pagado: revisa y acuerda con el cliente.",
    en: "The money arrived but doesn't cover the charge. It wasn't marked as paid: check it and talk to the customer.",
  },
  "Pago depois de cancelada: {pago}": {
    es: "Pagado después de cancelado: {pago}",
    en: "Paid after cancellation: {pago}",
  },
  "O cliente pagou com o código que já tinha recebido. O dinheiro está na conta da empresa: decida se vale a venda ou se devolve.": {
    es: "El cliente pagó con el código que ya tenía. El dinero está en la cuenta de la empresa: decide si vale la venta o si se devuelve.",
    en: "The customer paid with the code they already had. The money is in the company's account: decide whether to honor the sale or refund it.",
  },
  "Pagamento em dobro: {pago} de {valor}": {
    es: "Pago duplicado: {pago} de {valor}",
    en: "Duplicate payment: {pago} of {valor}",
  },
  "A mesma cobrança recebeu mais de um pagamento. Confira na conta e devolva o que sobrou.": {
    es: "El mismo cobro recibió más de un pago. Revisa la cuenta y devuelve lo que sobró.",
    en: "The same charge received more than one payment. Check the account and refund the excess.",
  },
  "Cobrança de {valor} cancelada fora do CRM": {
    es: "Cobro de {valor} cancelado fuera del CRM",
    en: "Charge of {valor} canceled outside the CRM",
  },
  "Ela foi apagada no painel do meio de pagamento. O link e o código que o cliente recebeu não valem mais.": {
    es: "Se borró en el panel del medio de pago. El enlace y el código que recibió el cliente ya no valen.",
    en: "It was deleted in the payment provider's dashboard. The link and code the customer received no longer work.",
  },
  "Dinheiro devolvido: cobrança de {valor}": {
    es: "Dinero devuelto: cobro de {valor}",
    en: "Money refunded: charge of {valor}",
  },
  "Pagamento contestado: cobrança de {valor}": {
    es: "Pago disputado: cobro de {valor}",
    en: "Payment disputed: charge of {valor}",
  },
  "O cliente contestou o pagamento. Responda pelo painel do meio de pagamento, dentro do prazo dele.": {
    es: "El cliente disputó el pago. Responde desde el panel del medio de pago, dentro de su plazo.",
    en: "The customer disputed the payment. Respond in the payment provider's dashboard, within its deadline.",
  },
  "Confira a cobrança de {valor} no meio de pagamento": {
    es: "Revisa el cobro de {valor} en el medio de pago",
    en: "Check the charge of {valor} with the payment provider",
  },
  "O meio de pagamento informou uma situação que o CRM não conhece. Nada foi mudado aqui.": {
    es: "El medio de pago informó una situación que el CRM no conoce. No se cambió nada aquí.",
    en: "The payment provider reported a status the CRM doesn't know. Nothing was changed here.",
  },
  "Uma cobrança não foi criada": {
    es: "Un cobro no se creó",
    en: "A charge was not created",
  },
  "O meio de pagamento não respondeu, e a cobrança não existe lá. Nada foi enviado ao cliente. Antes de criar de novo, veja na conversa se já saiu outra.": {
    es: "El medio de pago no respondió, y el cobro no existe allí. No se envió nada al cliente. Antes de crearlo de nuevo, mira en la conversación si ya salió otro.",
    en: "The payment provider didn't respond, and the charge doesn't exist there. Nothing was sent to the customer. Before creating it again, check the conversation for another charge.",
  },
  "Uma cobrança ficou pronta e não foi enviada": {
    es: "Un cobro quedó listo y no se envió",
    en: "A charge is ready and wasn't sent",
  },
  "O meio de pagamento demorou a responder. Ela já existe: copie o link ou o código e mande ao cliente.": {
    es: "El medio de pago tardó en responder. Ya existe: copia el enlace o el código y envíalo al cliente.",
    en: "The payment provider took a while to respond. It exists now: copy the link or the code and send it to the customer.",
  },
  "Cobrança de teste, não pague.": {
    es: "Cobro de prueba, no pagues.",
    en: "Test charge, do not pay.",
  },
  "{descricao}: {valor}, para pagar até {dia}.": {
    es: "{descricao}: {valor}, para pagar hasta el {dia}.",
    en: "{descricao}: {valor}, due by {dia}.",
  },
  "{descricao}: {valor}.": {
    es: "{descricao}: {valor}.",
    en: "{descricao}: {valor}.",
  },
  "Pague por aqui: {link}": {
    es: "Paga por aquí: {link}",
    en: "Pay here: {link}",
  },
  "Se preferir, copie o código Pix da próxima mensagem e cole no aplicativo do seu banco.": {
    es: "Si prefieres, copia el código Pix del próximo mensaje y pégalo en la aplicación de tu banco.",
    en: "If you prefer, copy the Pix code from the next message and paste it in your banking app.",
  },
  "A chave da conta {conta} parou de valer": {
    es: "La clave de la cuenta {conta} dejó de valer",
    en: "The key for the {conta} account stopped working",
  },
  "Não dá para criar cobranças, e os pagamentos não estão sendo conferidos. Abra Receber pagamentos e troque a chave: o que já foi cobrado volta a ser conferido sozinho.": {
    es: "No se pueden crear cobros, y los pagos no se están verificando. Abre Recibir pagos y cambia la clave: lo ya cobrado se vuelve a verificar solo.",
    en: "Charges can't be created, and payments aren't being checked. Open Receive payments and replace the key: existing charges are checked again automatically.",
  },
  "A conta {conta} parou de avisar os pagamentos": {
    es: "La cuenta {conta} dejó de avisar los pagos",
    en: "The {conta} account stopped sending payment notices",
  },
  "Os pagamentos continuam sendo marcados, com alguns minutos de atraso. Abra Receber pagamentos e clique em Conferir agora para refazer o aviso.": {
    es: "Los pagos se siguen marcando, con algunos minutos de retraso. Abre Recibir pagos y haz clic en Verificar ahora para rehacer el aviso.",
    en: "Payments are still being marked, a few minutes late. Open Receive payments and click Check now to set the notice up again.",
  },
  "Cobrança cancelada.": {
    es: "Cobro cancelado.",
    en: "Charge canceled.",
  },
  "Pagamentos de clientes": {
    es: "Pagos de clientes",
    en: "Customer payments",
  },
  "As cobranças enviadas aos clientes: o que foi pago, o que está aberto e o que precisa de conferência.": {
    es: "Los cobros enviados a los clientes: lo pagado, lo abierto y lo que hay que verificar.",
    en: "Charges sent to customers: what was paid, what is open and what needs checking.",
  },
  "Receber pagamentos": {
    es: "Recibir pagos",
    en: "Receive payments",
  },
  "A conta em que sua empresa recebe dos clientes pela conversa.": {
    es: "La cuenta en la que tu empresa cobra a los clientes por la conversación.",
    en: "The account where your company receives customer payments from conversations.",
  },
  "Cobrança criada": {
    es: "Cobro creado",
    en: "Charge created",
  },
  "Pagamento a conferir": {
    es: "Pago por verificar",
    en: "Payment to check",
  },
  "Cobrança cancelada": {
    es: "Cobro cancelado",
    en: "Charge canceled",
  },
  "Mudar de conta": { es: "Cambiar de cuenta", en: "Change account" },
  "Nenhum negócio": { es: "Ningún negocio", en: "No deal" },
  "Devolução em andamento: cobrança de {valor}": { es: "Devolución en curso: cobro de {valor}", en: "Refund in progress: charge of {valor}" },
  "O meio de pagamento informou que o dinheiro está sendo devolvido ao cliente. A cobrança muda quando a devolução terminar.": { es: "El medio de pago informó que el dinero se está devolviendo al cliente. El cobro cambia cuando termine la devolución.", en: "The payment provider reported that the money is being returned to the customer. The charge changes once the refund is done." },
  "O pagamento voltou para o cliente. O negócio não foi mexido: se a venda acabou, mude-o você.": { es: "El pago volvió al cliente. El negocio no se tocó: si la venta terminó, cámbialo tú.", en: "The payment went back to the customer. The deal was not touched: if the sale is over, change it yourself." },
  "Devolvido em parte: {devolvido} de {pago}": { es: "Devuelto en parte: {devolvido} de {pago}", en: "Partly refunded: {devolvido} of {pago}" },
  "O meio de pagamento informou a devolução de uma parte. A cobrança continua paga.": { es: "El medio de pago informó la devolución de una parte. El cobro sigue pagado.", en: "The payment provider reported a partial refund. The charge is still paid." },
  "Cobrança de {valor} venceu sem pagamento": { es: "El cobro de {valor} venció sin pago", en: "Charge of {valor} expired unpaid" },
  "Ela foi encerrada no meio de pagamento no prazo combinado. Se o cliente ainda quiser pagar, crie outra.": { es: "Se cerró en el medio de pago en el plazo acordado. Si el cliente todavía quiere pagar, crea otro.", en: "It was closed at the payment provider on the agreed date. If the customer still wants to pay, create another one." },
  "Este contato já recebeu cobranças demais nas últimas 24 horas.": { es: "Este contacto ya recibió demasiados cobros en las últimas 24 horas.", en: "This contact already received too many charges in the last 24 hours." },
  "O cliente pagou por outro meio": { es: "El cliente pagó por otro medio", en: "The customer paid another way" },
  "Conferi o dinheiro na conta": { es: "Verifiqué el dinero en la cuenta", en: "I checked the money in the account" },
  "Combinei a diferença com o cliente": { es: "Acordé la diferencia con el cliente", en: "I settled the difference with the customer" },
  "Dar como paga": { es: "Dar por pagado", en: "Accept as paid" },
  "Marcar como paga": { es: "Marcar como pagado", en: "Mark as paid" },
  "Cobrança enviada de novo.": { es: "Cobro enviado de nuevo.", en: "Charge sent again." },
  "Cobrança marcada como paga.": { es: "Cobro marcado como pagado.", en: "Charge marked as paid." },
  "O dinheiro que chegou passa a valer como pagamento desta cobrança.": { es: "El dinero que llegó pasa a valer como pago de este cobro.", en: "The money that arrived now counts as payment of this charge." },
  "Use quando o cliente pagou de outro jeito. O link desta cobrança deixa de valer.": { es: "Úsalo cuando el cliente pagó de otra forma. El enlace de este cobro deja de valer.", en: "Use this when the customer paid another way. This charge's link stops working." },
  "O negócio é marcado como ganho.": { es: "El negocio se marca como ganado.", en: "The deal is marked as won." },
  "Por quê": { es: "Por qué", en: "Why" },
  "Encerrar sozinha se não for paga até esse dia": { es: "Cerrar solo si no se paga hasta ese día", en: "Close automatically if not paid by that day" },
  "A mensagem não saiu. Copie o link e mande ao cliente.": { es: "El mensaje no salió. Copia el enlace y envíalo al cliente.", en: "The message was not sent. Copy the link and send it to the customer." },
  "Para pagar até {dia}. Depois encerra sozinha.": { es: "Para pagar hasta el {dia}. Después se cierra solo.", en: "Pay by {dia}. It closes automatically after that." },
  "Marcada como paga pela equipe": { es: "Marcado como pagado por el equipo", en: "Marked as paid by the team" },
  "Devolvido {valor}": { es: "Devuelto {valor}", en: "Refunded {valor}" },
  "Pagamento devolvido": { es: "Pago devuelto", en: "Payment refunded" },
  "Sugerida pela IA": { es: "Sugerido por la IA", en: "Suggested by AI" },
  "Revisar e cobrar": { es: "Revisar y cobrar", en: "Review and charge" },
  "Sugestão descartada.": { es: "Sugerencia descartada.", en: "Suggestion discarded." },
  "Cobrar o cliente nesta conversa": { es: "Cobrar al cliente en esta conversación", en: "Charge the customer in this conversation" },
  "Esta proposta já tem outra cobrança aberta. Envie de novo a que existe ou cancele antes de criar outra.": { es: "Esta propuesta ya tiene otro cobro abierto. Envía de nuevo el que existe o cancélalo antes de crear otro.", en: "This proposal already has another open charge. Resend the existing one or cancel it before creating another." },
  "Esta sugestão já foi cobrada ou descartada.": { es: "Esta sugerencia ya fue cobrada o descartada.", en: "This suggestion was already charged or discarded." },
  "Cobrar {valor}? A IA sugeriu": { es: "¿Cobrar {valor}? La IA lo sugirió", en: "Charge {valor}? Suggested by AI" },
  "O cliente espera a forma de pagar. Revise o valor e a descrição e cobre, ou descarte. Sem resposta, a sugestão some em 24 horas.": { es: "El cliente espera cómo pagar. Revisa el valor y la descripción y cobra, o descarta. Sin respuesta, la sugerencia desaparece en 24 horas.", en: "The customer is waiting to pay. Review the amount and description and charge, or discard it. With no answer, the suggestion disappears in 24 hours." },
  "A IA criou a cobrança, mas a mensagem não saiu. Abra a cobrança e envie de novo, ou copie o link e mande ao cliente.": { es: "La IA creó el cobro, pero el mensaje no salió. Abre el cobro y envíalo de nuevo, o copia el enlace y mándalo al cliente.", en: "The AI created the charge, but the message was not sent. Open the charge and send it again, or copy the link and send it to the customer." },
  "{agente} parou de cobrar sozinho": { es: "{agente} dejó de cobrar solo", en: "{agente} stopped charging on its own" },
  "A equipe cancelou {quantas} cobranças dele em 7 dias. Agora ele só sugere, e uma pessoa confirma. Quem administra pode deixar que ele volte a cobrar em Receber pagamentos.": { es: "El equipo canceló {quantas} cobros suyos en 7 días. Ahora solo sugiere, y una persona confirma. Quien administra puede dejar que vuelva a cobrar en Recibir pagos.", en: "The team canceled {quantas} of its charges in 7 days. Now it only suggests, and a person confirms. An admin can let it charge again in Receive payments." },
  "Recebemos seu pagamento de {valor}. Obrigado!": { es: "Recibimos tu pago de {valor}. ¡Gracias!", en: "We received your payment of {valor}. Thank you!" },
  "Este agente não está mais no ar.": { es: "Este agente ya no está activo.", en: "This agent is no longer live." },
  "Este agente já usa o máximo de {maximo} capacidades. Desligue uma na tela dele e volte aqui.": { es: "Este agente ya usa el máximo de {maximo} capacidades. Desactiva una en su pantalla y vuelve aquí.", en: "This agent already uses the maximum of {maximo} capabilities. Turn one off on its screen and come back here." },
  "Não consegui publicar o agente com essa mudança. Abra a tela dele, confira o que está pendente e publique por lá.": { es: "No pude publicar el agente con ese cambio. Abre su pantalla, revisa lo pendiente y publícalo allí.", en: "I couldn't publish the agent with this change. Open its screen, check what is pending and publish there." },
  "Não consegui ler como a IA cobra.": { es: "No pude leer cómo cobra la IA.", en: "I couldn't read how the AI charges." },
  "Este agente não cobra mais.": { es: "Este agente ya no cobra.", en: "This agent no longer charges." },
  "Pronto. Vale a partir da próxima mensagem.": { es: "Listo. Vale desde el próximo mensaje.", en: "Done. It applies from the next message." },
  "Quais agentes podem cobrar?": { es: "¿Qué agentes pueden cobrar?", en: "Which agents can charge?" },
  "O agente cobra sozinho só o que tem preço no catálogo ou uma proposta que o cliente aceitou. Valor combinado na conversa vira sugestão, e alguém da equipe confirma.": { es: "El agente cobra solo lo que tiene precio en el catálogo o una propuesta que el cliente aceptó. Un valor acordado en la conversación queda como sugerencia, y alguien del equipo confirma.", en: "The agent charges on its own only what has a catalog price or a proposal the customer accepted. An amount agreed in the conversation becomes a suggestion, and someone on the team confirms." },
  "Nenhum agente no ar ainda.": { es: "Todavía no hay agentes activos.", en: "No live agents yet." },
  "Não cobra": { es: "No cobra", en: "Doesn't charge" },
  "Só sugere: a equipe cancelou várias cobranças dele.": { es: "Solo sugiere: el equipo canceló varios cobros suyos.", en: "Only suggests: the team canceled several of its charges." },
  "Cobra pela conversa": { es: "Cobra por la conversación", en: "Charges in the conversation" },
  "Deixar cobrar de novo": { es: "Dejar que cobre de nuevo", en: "Let it charge again" },
  "Tirar a cobrança de {agente}": { es: "Quitar el cobro de {agente}", en: "Stop {agente} from charging" },
  "Permitir que {agente} cobre": { es: "Permitir que {agente} cobre", en: "Allow {agente} to charge" },
  "Permitir": { es: "Permitir", en: "Allow" },
  "Tirar": { es: "Quitar", en: "Remove" },
  "Permitir ou tirar publica o agente na hora, igual ao que está no ar. Um rascunho aberto não muda: ajuste a capacidade nele também.": { es: "Permitir o quitar publica el agente al instante, igual al que está activo. Un borrador abierto no cambia: ajusta la capacidad también en él.", en: "Allowing or removing publishes the agent right away, same as the live one. An open draft doesn't change: adjust the capability there too." },
  "Ajustes salvos.": { es: "Ajustes guardados.", en: "Settings saved." },
  "Prazo e mensagens ao cliente": { es: "Plazo y mensajes al cliente", en: "Due date and customer messages" },
  "Lembrar o cliente na véspera e no dia do vencimento": { es: "Recordar al cliente la víspera y el día del vencimiento", en: "Remind the customer the day before and on the due date" },
  "Texto do lembrete": { es: "Texto del recordatorio", en: "Reminder text" },
  "Vazio usa o texto do sistema. {valor}, {descricao} e {dia} são trocados pelos da cobrança. O link e o código Pix entram sozinhos. Sai a partir das 9h, só se a cobrança continua sem pagar.": { es: "Vacío usa el texto del sistema. {valor}, {descricao} y {dia} se reemplazan por los del cobro. El enlace y el código Pix se agregan solos. Sale desde las 9 h, solo si el cobro sigue sin pagar.", en: "Empty uses the system text. {valor}, {descricao} and {dia} are replaced with the charge's. The link and Pix code are added automatically. Sent from 9 a.m., only if the charge is still unpaid." },
  "Nos últimos 90 dias: {enviados} lembretes enviados, {cruzaram} cruzaram com o pagamento.": { es: "En los últimos 90 días: {enviados} recordatorios enviados, {cruzaram} se cruzaron con el pago.", en: "In the last 90 days: {enviados} reminders sent, {cruzaram} crossed with the payment." },
  "Passando para lembrar: {descricao}, {valor}, vence em {dia}.": { es: "Un recordatorio: {descricao}, {valor}, vence el {dia}.", en: "Just a reminder: {descricao}, {valor}, due on {dia}." },
  "Cobrança enviada": { es: "Cobro enviado", en: "Charge sent" },
  "O fluxo começa quando uma cobrança chega ao cliente pela conversa, e termina sozinho quando ela é paga, cancelada ou vence.": { es: "El flujo empieza cuando un cobro llega al cliente por la conversación, y termina solo cuando se paga, se cancela o vence.", en: "The flow starts when a charge reaches the customer in the conversation, and ends on its own when it is paid, canceled or expires." },
  "Um cliente só fica em um fluxo por vez: se ele já estiver em outro, este não começa. Encerrar a conversa também encerra o fluxo.": { es: "Un cliente solo está en un flujo a la vez: si ya está en otro, este no empieza. Cerrar la conversación también cierra el flujo.", en: "A customer is only in one flow at a time: if they are already in another, this one doesn't start. Closing the conversation also ends the flow." },
  "As mensagens daqui não levam o link. Para um lembrete garantido, com o link, ligue o lembrete em Configurações › Receber pagamentos.": { es: "Los mensajes de aquí no llevan el enlace. Para un recordatorio garantizado, con el enlace, activa el recordatorio en Configuración › Recibir pagos.", en: "Messages here don't include the link. For a guaranteed reminder with the link, turn on the reminder in Settings › Receive payments." },
  "Quando um cliente pagar uma cobrança": { es: "Cuando un cliente pague un cobro", en: "When a customer pays a charge" },
  "Quando um pagamento precisar ser conferido": { es: "Cuando un pago deba revisarse", en: "When a payment needs review" },
  "Quando uma cobrança for enviada ao cliente": { es: "Cuando se envíe un cobro al cliente", en: "When a charge is sent to the customer" },
  "Quando uma cobrança for cancelada": { es: "Cuando se cancele un cobro", en: "When a charge is canceled" },
  "Quando uma cobrança vencer sem pagamento": { es: "Cuando un cobro venza sin pago", en: "When a charge expires unpaid" },
  "Quando um pagamento for devolvido": { es: "Cuando se devuelva un pago", en: "When a payment is refunded" },
  "Começou porque uma cobrança foi enviada": { es: "Empezó porque se envió un cobro", en: "Started because a charge was sent" },
  "o cliente recebeu o link de pagamento": { es: "el cliente recibió el enlace de pago", en: "the customer received the payment link" },
  "Encerrado porque o cliente pagou": { es: "Cerrado porque el cliente pagó", en: "Ended because the customer paid" },
  "Encerrado porque a cobrança não está mais aberta": { es: "Cerrado porque el cobro ya no está abierto", en: "Ended because the charge is no longer open" },
  "o follow-up existia para essa cobrança e parou junto com ela": { es: "el seguimiento existía para ese cobro y se detuvo con él", en: "the follow-up existed for that charge and stopped with it" },
  "Valor da cobrança": { es: "Valor del cobro", en: "Charge amount" },
  "Vencimento da cobrança (use {{pagamento.vencimento|data}} para o formato do idioma)": { es: "Vencimiento del cobro (usa {{pagamento.vencimento|data}} para el formato del idioma)", en: "Charge due date (use {{pagamento.vencimento|data}} for the language's format)" },
  "Descrição da cobrança": { es: "Descripción del cobro", en: "Charge description" },
  "Dias para pagar o que a IA cobrou": { es: "Días para pagar lo que cobró la IA", en: "Days to pay what the AI charged" },
  "Use de 0 a 30 dias.": { es: "Usa de 0 a 30 días.", en: "Use 0 to 30 days." },
  "0 é no mesmo dia. Passou do prazo, a cobrança encerra sozinha. A do Pix com a chave da empresa fica aberta até alguém marcar.": { es: "0 es el mismo día. Pasado el plazo, el cobro se cierra solo. El del Pix con la clave de la empresa queda abierto hasta que alguien lo marque.", en: "0 means the same day. Past the due date, the charge closes automatically. A charge using the company Pix key stays open until someone marks it." },
  "O agente que pode cobrar usa esta chave quando não há conta conectada ou quando o meio de pagamento recusa a cobrança.": { es: "El agente que puede cobrar usa esta clave cuando no hay cuenta conectada o cuando el medio de pago rechaza el cobro.", en: "An agent allowed to charge uses this key when no account is connected or when the payment provider declines the charge." },
  "A IA cobrou {valor} pela chave Pix da empresa": { es: "La IA cobró {valor} con la clave Pix de la empresa", en: "The AI charged {valor} using the company Pix key" },
  "O sistema não fica sabendo quando este Pix cai. Confira o extrato e marque a cobrança como paga.": { es: "El sistema no se entera cuando entra este Pix. Revisa el extracto y marca el cobro como pagado.", en: "The system isn't told when this Pix arrives. Check the bank statement and mark the charge as paid." },
  "O meio de pagamento recusou uma cobrança da IA": { es: "El medio de pago rechazó un cobro de la IA", en: "The payment provider declined a charge from the AI" },
  "Motivo informado: {codigo}. Abra Receber pagamentos e confira a conta.": { es: "Motivo informado: {codigo}. Abre Recibir pagos y revisa la cuenta.", en: "Reason given: {codigo}. Open Receive payments and check the account." },
  "Avisar o cliente quando o pagamento for conferido": { es: "Avisar al cliente cuando se confirme el pago", en: "Tell the customer when the payment is confirmed" },
  "O que ele recebe": { es: "Lo que recibe", en: "What they receive" },
  "Vazio usa o texto do sistema. {valor} e {descricao} são trocados pelos da cobrança.": { es: "Vacío usa el texto del sistema. {valor} y {descricao} se reemplazan por los del cobro.", en: "Empty uses the system text. {valor} and {descricao} are replaced with the charge's." },
  "Cobrar o cliente na conversa": { es: "Cobrar al cliente en la conversación", en: "Charge the customer in the conversation" },
  "Cria a cobrança do que tem preço cadastrado, ou do total da proposta aceita, e o sistema envia o link e o código Pix nesta conversa. Valor combinado na hora vira sugestão para a equipe confirmar.": { es: "Crea el cobro de lo que tiene precio registrado, o del total de la propuesta aceptada, y el sistema envía el enlace y el código Pix en esta conversación. Un valor acordado en el momento queda como sugerencia para que el equipo confirme.", en: "Creates the charge for what has a listed price, or for the accepted proposal's total, and the system sends the link and Pix code in this conversation. An amount agreed on the spot becomes a suggestion for the team to confirm." },
  "Cadastre a chave Pix da empresa em Receber pagamentos para cobrar assim.": { es: "Registra la clave Pix de la empresa en Recibir pagos para cobrar así.", en: "Add the company Pix key in Receive payments to charge this way." },
  "Pagas, últimos {dias} dias": { es: "Pagados, últimos {dias} días", en: "Paid, last {dias} days" },
  "Enviadas, últimos {dias} dias": { es: "Enviados, últimos {dias} días", en: "Sent, last {dias} days" },
  "Ver todas": { es: "Ver todos", en: "See all" },
  "Confirmação manual": { es: "Confirmación manual", en: "Manual confirmation" },
  "Ligar a um negócio": { es: "Vincular a un negocio", en: "Link to a deal" },
  "Ela sai da lista das abertas, mas o código Pix que o cliente recebeu continua funcionando. Avise que ele não deve mais pagar.": { es: "Sale de la lista de abiertos, pero el código Pix que recibió el cliente sigue funcionando. Avísale que ya no debe pagar.", en: "It leaves the open list, but the Pix code the customer received still works. Let them know they shouldn't pay it anymore." },
  "Confira antes no extrato da empresa se o dinheiro caiu.": { es: "Revisa antes en el extracto de la empresa si entró el dinero.", en: "Check the company's bank statement first to see that the money arrived." },
  "Quando o dinheiro cair na conta, quem gerencia marca como paga.": { es: "Cuando el dinero entre en la cuenta, quien gestiona lo marca como pagado.", en: "When the money arrives, a manager marks it as paid." },
  "O cliente recebe nesta conversa o que precisa para pagar.": { es: "El cliente recibe en esta conversación lo que necesita para pagar.", en: "The customer gets what they need to pay in this conversation." },
  "Como receber": { es: "Cómo cobrar", en: "How to get paid" },
  "Link e Pix da conta conectada": { es: "Enlace y Pix de la cuenta conectada", en: "Link and Pix from the connected account" },
  "Pix com a chave da empresa": { es: "Pix con la clave de la empresa", en: "Pix with the company key" },
  "Confirmação manual: o sistema não fica sabendo do pagamento. Quem gerencia confere o extrato e marca como paga.": { es: "Confirmación manual: el sistema no se entera del pago. Quien gestiona revisa el extracto y lo marca como pagado.", en: "Manual confirmation: the system won't know about the payment. A manager checks the statement and marks it as paid." },
  "O valor pago vira uma venda registrada, e o valor do negócio passa a ser a soma das vendas dele.": { es: "El importe pagado se convierte en una venta registrada, y el valor del negocio pasa a ser la suma de sus ventas.", en: "The amount paid becomes a recorded sale, and the deal value becomes the sum of its sales." },
  "Depois de pagar, mande o comprovante por aqui.": { es: "Después de pagar, envía el comprobante por aquí.", en: "After paying, send the receipt here." },
  "Copie o código Pix da próxima mensagem e cole no aplicativo do seu banco.": { es: "Copia el código Pix del próximo mensaje y pégalo en la aplicación de tu banco.", en: "Copy the Pix code from the next message and paste it in your bank app." },
  "Esta cobrança já tem um negócio.": { es: "Este cobro ya tiene un negocio.", en: "This charge already has a deal." },
  "Esta cobrança mudou agora. Confira a situação dela.": { es: "Este cobro acaba de cambiar. Revisa su estado.", en: "This charge just changed. Check its status." },
  "Agente apagado": { es: "Agente eliminado", en: "Deleted agent" },
  "Use uma chave aleatória ou o CNPJ da empresa.": { es: "Usa una clave aleatoria o el CNPJ de la empresa.", en: "Use a random key or the company's CNPJ." },
  "Confira o nome e a cidade de quem recebe.": { es: "Revisa el nombre y la ciudad de quien recibe.", en: "Check the recipient's name and city." },
  "Não consegui ler os números.": { es: "No pude leer los números.", en: "Couldn't load the numbers." },
  "Pagas": { es: "Pagados", en: "Paid" },
  "Das enviadas, foram pagas": { es: "De los enviados, se pagaron", en: "Of those sent, paid" },
  "Recebido": { es: "Recibido", en: "Received" },
  "de {valor} cobrados": { es: "de {valor} cobrados", en: "of {valor} charged" },
  "Tempo até pagar": { es: "Tiempo hasta pagar", en: "Time to pay" },
  "Metade paga antes disso.": { es: "La mitad paga antes de eso.", en: "Half pay sooner than this." },
  "Por pessoa": { es: "Por persona", en: "By person" },
  "Pela IA": { es: "Por la IA", en: "By AI" },
  "Cobranças criadas": { es: "Cobros creados", en: "Charges created" },
  "Últimos {dias} dias": { es: "Últimos {dias} días", en: "Last {dias} days" },
  "Há cobranças demais neste período: os números contam só as mais recentes.": { es: "Hay demasiados cobros en este período: los números cuentan solo los más recientes.", en: "Too many charges in this period: the numbers only count the most recent ones." },
  "De {pedidas} pedidas: {canceladas} canceladas, {devolvidas} devolvidas, {vencidas} vencidas e {recusadas} sugestões descartadas.": { es: "De {pedidas} pedidos: {canceladas} cancelados, {devolvidas} devueltos, {vencidas} vencidos y {recusadas} sugerencias descartadas.", en: "Of {pedidas} requested: {canceladas} canceled, {devolvidas} refunded, {vencidas} expired and {recusadas} suggestions dismissed." },
  "{quantas} enviadas": { es: "{quantas} enviados", en: "{quantas} sent" },
  "{quantas} pagas": { es: "{quantas} pagados", en: "{quantas} paid" },
  "{recebido} de {cobrado}": { es: "{recebido} de {cobrado}", en: "{recebido} of {cobrado}" },
  "Não consegui ler a chave Pix da empresa.": { es: "No pude leer la clave Pix de la empresa.", en: "Couldn't load the company Pix key." },
  "Chave Pix salva.": { es: "Clave Pix guardada.", en: "Pix key saved." },
  "Chave Pix removida.": { es: "Clave Pix quitada.", en: "Pix key removed." },
  "O cliente paga direto na conta da empresa, sem taxa. Ninguém avisa o sistema: quem gerencia olha o extrato e marca como paga.": { es: "El cliente paga directo en la cuenta de la empresa, sin comisión. Nadie le avisa al sistema: quien gestiona mira el extracto y lo marca como pagado.", en: "The customer pays straight into the company account, with no fee. Nobody notifies the system: a manager checks the statement and marks it as paid." },
  "Chave Pix": { es: "Clave Pix", en: "Pix key" },
  "Chave aleatória ou CNPJ. O cliente vê a chave ao pagar.": { es: "Clave aleatoria o CNPJ. El cliente ve la clave al pagar.", en: "Random key or CNPJ. The customer sees the key when paying." },
  "Nome de quem recebe": { es: "Nombre de quien recibe", en: "Recipient's name" },
  "Como está no banco.": { es: "Como figura en el banco.", en: "As it appears at the bank." },
  "Cidade": { es: "Ciudad", en: "City" },
  "Parar de usar esta chave": { es: "Dejar de usar esta clave", en: "Stop using this key" },
  "Cobranças": { es: "Cobros", en: "Charges" },
  "Cobrança ligada ao negócio.": { es: "Cobro vinculado al negocio.", en: "Charge linked to the deal." },
  "O valor pago passa a contar no negócio escolhido. Ele continua aberto.": { es: "El importe pagado pasa a contar en el negocio elegido. Sigue abierto.", en: "The amount paid now counts toward the chosen deal. It stays open." },
  "O pagamento passa a aparecer na história do negócio escolhido.": { es: "El pago pasa a aparecer en la historia del negocio elegido.", en: "The payment will show up in the chosen deal's history." },
  "Não consegui ler os negócios deste contato.": { es: "No pude leer los negocios de este contacto.", en: "Couldn't load this contact's deals." },
  "Este contato não tem negócio aberto.": { es: "Este contacto no tiene negocio abierto.", en: "This contact has no open deal." },
  "Ligar ao negócio": { es: "Vincular al negocio", en: "Link to the deal" },
} as const;

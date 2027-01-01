/**
 * O CANAL DE RECADOS — as frases de tudo o que quem administra a instalação vê:
 * a faixa do topo, o ícone do cabeçalho, a gaveta e Configurações › Recados.
 *
 * Módulo próprio, como `pareamento-de-voz.ts`: são ~150 frases de uma peça só, e
 * no dicionário de 26 mil linhas elas se perderiam. O pt-BR (a chave) é o texto
 * aprovado em `docs/design/canal-de-recados/arquitetura-visual.md`, seção 8 —
 * mude lá primeiro. As frases dizem o que o canal cumpre e nada além: nenhuma
 * promete "uma vez por dia" nem "nenhum dado seu sai".
 *
 * Em espanhol o nome fica "recados" (a palavra existe e quer dizer o mesmo),
 * o que mantém "avisos" livre para o tipo "avisos sobre el sistema". Em inglês,
 * "notices" e "system notices".
 */
export const TEXTOS_RECADOS = {
  "Aviso de segurança. Abrir recados.": {
    es: "Aviso de seguridad. Abrir recados.",
    en: "Security notice. Open notices.",
  },
  "Um arquivo de recados foi recusado. Abrir recados.": {
    es: "Se rechazó un archivo de recados. Abrir recados.",
    en: "A notices file was rejected. Open notices.",
  },
  "1 recado novo. Abrir recados.": {
    es: "1 recado nuevo. Abrir recados.",
    en: "1 new notice. Open notices.",
  },
  "{n} recados novos. Abrir recados.": {
    es: "{n} recados nuevos. Abrir recados.",
    en: "{n} new notices. Open notices.",
  },
  "Recados da equipe que mantém este sistema": {
    es: "Recados del equipo que mantiene este sistema",
    en: "Notices from the team that maintains this system",
  },
  "Recados da equipe que mantém este sistema. Quem atende não vê.": {
    es: "Recados del equipo que mantiene este sistema. Quien atiende no los ve.",
    en: "Notices from the team that maintains this system. Agents do not see them.",
  },
  "Oportunidade": {
    es: "Oportunidad",
    en: "Opportunity",
  },
  "Recados buscados.": {
    es: "Recados descargados.",
    en: "Notices fetched.",
  },
  "A busca falhou. Seu sistema tenta de novo mais tarde, quando você abrir o sistema.": {
    es: "La descarga falló. Tu sistema lo intenta de nuevo más tarde, cuando abras el sistema.",
    en: "The fetch failed. Your system tries again later, when you open the system.",
  },
  "Pedido registrado. A busca ainda não aconteceu.": {
    es: "Pedido registrado. La descarga todavía no ocurrió.",
    en: "Request recorded. The fetch has not happened yet.",
  },
  "Recados": {
    es: "Recados",
    en: "Notices",
  },
  "O que são os recados": {
    es: "Qué son los recados",
    en: "What notices are",
  },
  "Da equipe que mantém este sistema, para quem o administra. Quem atende não vê.": {
    es: "Del equipo que mantiene este sistema, para quien lo administra. Quien atiende no los ve.",
    en: "From the team that maintains this system, for whoever administers it. Agents do not see them.",
  },
  "Não foi possível carregar os recados agora.": {
    es: "No se pudieron cargar los recados ahora.",
    en: "The notices could not be loaded right now.",
  },
  "Este recado não está mais na lista.": {
    es: "Este recado ya no está en la lista.",
    en: "This notice is no longer in the list.",
  },
  "Escolher o que receber": {
    es: "Elegir qué recibir",
    en: "Choose what to receive",
  },
  "Você recebe: avisos sobre o sistema e oportunidades.": {
    es: "Recibes: avisos sobre el sistema y oportunidades.",
    en: "You receive: system notices and opportunities.",
  },
  "Você recebe: só avisos sobre o sistema.": {
    es: "Recibes: solo avisos sobre el sistema.",
    en: "You receive: system notices only.",
  },
  "Você recebe: só oportunidades.": {
    es: "Recibes: solo oportunidades.",
    en: "You receive: opportunities only.",
  },
  "Você não recebe recados.": {
    es: "No recibes recados.",
    en: "You receive no notices.",
  },
  "Não foi possível confirmar os recados nos últimos 3 dias.": {
    es: "No se pudieron confirmar los recados en los últimos 3 días.",
    en: "The notices could not be confirmed in the last 3 days.",
  },
  "Nada é mostrado até a próxima busca dar certo.": {
    es: "No se muestra nada hasta que la próxima descarga salga bien.",
    en: "Nothing is shown until the next fetch succeeds.",
  },
  "A última busca falhou. Seu sistema tenta de novo mais tarde, quando você abrir o sistema.": {
    es: "La última descarga falló. Tu sistema lo intenta de nuevo más tarde, cuando abras el sistema.",
    en: "The last fetch failed. Your system tries again later, when you open the system.",
  },
  "A última busca falhou. Seu sistema tenta de novo mais tarde, quando você abrir o sistema. O que está abaixo veio da última busca que deu certo.": {
    es: "La última descarga falló. Tu sistema lo intenta de nuevo más tarde, cuando abras el sistema. Lo que aparece abajo viene de la última descarga que salió bien.",
    en: "The last fetch failed. Your system tries again later, when you open the system. What is below came from the last fetch that succeeded.",
  },
  "Um arquivo de recados foi recusado porque não pôde ser confirmado.": {
    es: "Se rechazó un archivo de recados porque no se pudo confirmar.",
    en: "A notices file was rejected because it could not be verified.",
  },
  "Nada dele foi mostrado. O que está abaixo veio da última busca confirmada. Você não precisa fazer nada.": {
    es: "No se mostró nada de él. Lo que aparece abajo viene de la última descarga confirmada. No necesitas hacer nada.",
    en: "Nothing from it was shown. What is below came from the last verified fetch. You do not need to do anything.",
  },
  "Atualize o sistema para voltar a receber recados.": {
    es: "Actualiza el sistema para volver a recibir recados.",
    en: "Update the system to receive notices again.",
  },
  "Esta versão não consegue ler o arquivo mais novo. O que está abaixo veio da última busca que deu certo.": {
    es: "Esta versión no puede leer el archivo más nuevo. Lo que aparece abajo viene de la última descarga que salió bien.",
    en: "This version cannot read the newest file. What is below came from the last fetch that succeeded.",
  },
  "Abrir a atualização": {
    es: "Abrir la actualización",
    en: "Open the update screen",
  },
  "Recados desligados.": {
    es: "Recados desactivados.",
    en: "Notices turned off.",
  },
  "Este sistema não busca mais o arquivo de recados.": {
    es: "Este sistema ya no descarga el archivo de recados.",
    en: "This system no longer fetches the notices file.",
  },
  "Nada foi buscado ainda.": {
    es: "Todavía no se descargó nada.",
    en: "Nothing has been fetched yet.",
  },
  "Seu sistema só começa a buscar recados amanhã, ou antes, se você pedir para ver.": {
    es: "Tu sistema empieza a descargar recados mañana, o antes, si pides verlos.",
    en: "Your system only starts fetching notices tomorrow, or sooner, if you ask to see them.",
  },
  "Ver os recados": {
    es: "Ver los recados",
    en: "See the notices",
  },
  "Nenhum recado por enquanto.": {
    es: "Ningún recado por ahora.",
    en: "No notices for now.",
  },
  "Seu sistema ainda não buscou desde que você religou.": {
    es: "Tu sistema todavía no descargó nada desde que lo reactivaste.",
    en: "Your system has not fetched since you turned it back on.",
  },
  "Quando a equipe que mantém este sistema publicar um, ele aparece aqui.": {
    es: "Cuando el equipo que mantiene este sistema publique uno, aparecerá aquí.",
    en: "When the team that maintains this system publishes one, it appears here.",
  },
  "Rever a apresentação": {
    es: "Volver a ver la presentación",
    en: "See the introduction again",
  },
  "Aviso de segurança.": {
    es: "Aviso de seguridad.",
    en: "Security notice.",
  },
  "Ele só leva a telas deste sistema. Desconfie de qualquer recado que peça senha ou mande colar um comando: o caminho de correção está sempre em Configurações › Atualização do sistema.": {
    es: "Solo lleva a pantallas de este sistema. Desconfía de cualquier recado que pida una contraseña o mande pegar un comando: el camino de corrección está siempre en Configuración › Actualización del sistema.",
    en: "It only leads to screens of this system. Be wary of any notice that asks for a password or tells you to paste a command: the fix is always under Settings › System update.",
  },
  "Abre {tela}, aqui mesmo.": {
    es: "Abre {tela}, aquí mismo.",
    en: "Opens {tela}, right here.",
  },
  "Configurações › Atualização do sistema": {
    es: "Configuración › Actualización del sistema",
    en: "Settings › System update",
  },
  "Abre {dominio} em outra aba.": {
    es: "Abre {dominio} en otra pestaña.",
    en: "Opens {dominio} in another tab.",
  },
  "Fica nesta lista até {data}.": {
    es: "Permanece en esta lista hasta el {data}.",
    en: "Stays in this list until {data}.",
  },
  "Oportunidades desligadas.": {
    es: "Oportunidades desactivadas.",
    en: "Opportunities turned off.",
  },
  "Nenhuma oportunidade aparece mais. Este recado sai da lista quando você fechar.": {
    es: "Ya no aparece ninguna oportunidad. Este recado sale de la lista cuando cierres.",
    en: "No opportunity appears anymore. This notice leaves the list when you close it.",
  },
  "Os avisos sobre o sistema continuam ligados.": {
    es: "Los avisos sobre el sistema siguen activados.",
    en: "System notices stay on.",
  },
  "Como os avisos sobre o sistema já estavam desligados, este sistema não busca mais o arquivo de recados.": {
    es: "Como los avisos sobre el sistema ya estaban desactivados, este sistema ya no descarga el archivo de recados.",
    en: "Since system notices were already off, this system no longer fetches the notices file.",
  },
  "Desfeito. Oportunidades ligadas.": {
    es: "Deshecho. Oportunidades activadas.",
    en: "Undone. Opportunities turned on.",
  },
  "Desfazer": {
    es: "Deshacer",
    en: "Undo",
  },
  "Este recado é uma oportunidade: conteúdo comercial de parceiro.": {
    es: "Este recado es una oportunidad: contenido comercial de un socio.",
    en: "This notice is an opportunity: commercial content from a partner.",
  },
  "Não receber mais oportunidades": {
    es: "No recibir más oportunidades",
    en: "Stop receiving opportunities",
  },
  "Este recado é sobre o sistema.": {
    es: "Este recado es sobre el sistema.",
    en: "This notice is about the system.",
  },
  "Recado dispensado.": {
    es: "Recado descartado.",
    en: "Notice dismissed.",
  },
  "Dispensar tira este recado da lista. Não muda o que você recebe.": {
    es: "Descartar quita este recado de la lista. No cambia lo que recibes.",
    en: "Dismissing removes this notice from the list. It does not change what you receive.",
  },
  "Assistir no YouTube, em outra aba. Cerca de 1 minuto.": {
    es: "Ver en YouTube, en otra pestaña. Cerca de 1 minuto.",
    en: "Watch on YouTube, in another tab. About 1 minute.",
  },
  "Como funcionam os recados": {
    es: "Cómo funcionan los recados",
    en: "How notices work",
  },
  "≈ 1 min": {
    es: "≈ 1 min",
    en: "≈ 1 min",
  },
  "Abre no YouTube": {
    es: "Se abre en YouTube",
    en: "Opens on YouTube",
  },
  "Abre no YouTube, em outra aba. Nada toca sozinho: seu navegador só fala com o YouTube se você clicar.": {
    es: "Se abre en YouTube, en otra pestaña. Nada se reproduce solo: tu navegador solo se comunica con YouTube si haces clic.",
    en: "Opens on YouTube, in another tab. Nothing plays by itself: your browser only talks to YouTube if you click.",
  },
  "Prefere ler? É isto que o vídeo diz:": {
    es: "¿Prefieres leer? Esto es lo que dice el video:",
    en: "Prefer to read? This is what the video says:",
  },
  "Seu sistema busca. Ninguém envia.": {
    es: "Tu sistema descarga. Nadie envía.",
    en: "Your system fetches. Nobody sends.",
  },
  "Só quando você abre o sistema, ele baixa um arquivo de recados, igual para todo mundo.": {
    es: "Solo cuando abres el sistema, descarga un archivo de recados, igual para todos.",
    en: "Only when you open the system, it downloads a notices file, the same for everyone.",
  },
  "O normal é no máximo uma busca a cada 6 horas. Ele busca antes disso 1 hora depois de uma busca que falhou, quando o servidor reinicia e quando você desliga e religa os recados.": {
    es: "Lo normal es como máximo una descarga cada 6 horas. Descarga antes de eso 1 hora después de una descarga que falló, cuando el servidor se reinicia y cuando desactivas y reactivas los recados.",
    en: "Normally it fetches at most once every 6 hours. It fetches sooner 1 hour after a fetch that failed, when the server restarts, and when you turn notices off and back on.",
  },
  "Nada entra no seu servidor por iniciativa de outra pessoa.": {
    es: "Nada entra en tu servidor por iniciativa de otra persona.",
    en: "Nothing enters your server on someone else's initiative.",
  },
  "São dois tipos, e um deles é comercial.": {
    es: "Son dos tipos, y uno de ellos es comercial.",
    en: "There are two kinds, and one of them is commercial.",
  },
  "São avisos sobre o sistema.": {
    es: "Son avisos sobre el sistema.",
    en: "They are system notices.",
  },
  "Avisos sobre o sistema: correções, falhas de segurança e versões novas. Oportunidades: ofertas de parceiros, cursos e eventos. Se você deixar ligado, é lá que o conteúdo comercial aparece.": {
    es: "Avisos sobre el sistema: correcciones, fallas de seguridad y versiones nuevas. Oportunidades: ofertas de socios, cursos y eventos. Si lo dejas activado, ahí es donde aparece el contenido comercial.",
    en: "System notices: fixes, security flaws and new versions. Opportunities: partner offers, courses and events. If you leave it on, that is where commercial content appears.",
  },
  "Por este canal, nenhuma conversa, cliente ou cadastro seu é enviado.": {
    es: "Por este canal no se envía ninguna conversación, cliente ni registro tuyo.",
    en: "Through this channel, none of your conversations, customers or records is sent.",
  },
  "Seu sistema só baixa um arquivo de recados. O que o lugar onde o arquivo fica consegue ver está em Configurações › Recados, em Como funciona.": {
    es: "Tu sistema solo descarga un archivo de recados. Lo que puede ver el lugar donde está el archivo se explica en Configuración › Recados, en Cómo funciona.",
    en: "Your system only downloads a notices file. What the place hosting the file can see is described under Settings › Notices, in How it works.",
  },
  "Quem atende não vê, e você desliga.": {
    es: "Quien atiende no los ve, y tú los desactivas.",
    en: "Agents do not see them, and you can turn them off.",
  },
  "Só quem administra este sistema vê os recados. São duas chaves, uma para cada tipo.": {
    es: "Solo quien administra este sistema ve los recados. Son dos interruptores, uno para cada tipo.",
    en: "Only whoever administers this system sees the notices. There are two switches, one for each kind.",
  },
  "Só quem administra este sistema vê os recados. A chave fica em Configurações › Recados.": {
    es: "Solo quien administra este sistema ve los recados. El interruptor está en Configuración › Recados.",
    en: "Only whoever administers this system sees the notices. The switch is in Settings › Notices.",
  },
  "Seu sistema só começa a buscar recados amanhã, ou antes, se você pedir para ver. Até lá, nada é buscado.": {
    es: "Tu sistema empieza a descargar recados mañana, o antes, si pides verlos. Hasta entonces no se descarga nada.",
    en: "Your system only starts fetching notices tomorrow, or sooner, if you ask to see them. Until then, nothing is fetched.",
  },
  "Já tem um primeiro recado.": {
    es: "Ya hay un primer recado.",
    en: "There is already a first notice.",
  },
  "É uma oportunidade: conteúdo comercial de parceiro.": {
    es: "Es una oportunidad: contenido comercial de un socio.",
    en: "It is an opportunity: commercial content from a partner.",
  },
  "Ler o primeiro recado": {
    es: "Leer el primer recado",
    en: "Read the first notice",
  },
  "Desligado no servidor": {
    es: "Desactivado en el servidor",
    en: "Off on the server",
  },
  "Só avisos": {
    es: "Solo avisos",
    en: "Notices only",
  },
  "Só oportunidades": {
    es: "Solo oportunidades",
    en: "Opportunities only",
  },
  "O que a equipe que mantém este sistema pode avisar a você, e como desligar.": {
    es: "Lo que el equipo que mantiene este sistema puede avisarte, y cómo desactivarlo.",
    en: "What the team that maintains this system can tell you, and how to turn it off.",
  },
  "Fechado. Para religar: Configurações, Recados.": {
    es: "Cerrado. Para reactivar: Configuración, Recados.",
    en: "Closed. To turn back on: Settings, Notices.",
  },
  "Fechado. Os recados continuam no cabeçalho.": {
    es: "Cerrado. Los recados siguen en el encabezado.",
    en: "Closed. Notices remain in the header.",
  },
  "Fechado. O recado continua em Recados, no cabeçalho.": {
    es: "Cerrado. El recado sigue en Recados, en el encabezado.",
    en: "Closed. The notice remains under Notices, in the header.",
  },
  "Aviso fechado nesta sessão. Ele continua em Recados.": {
    es: "Aviso cerrado en esta sesión. Sigue en Recados.",
    en: "Notice closed for this session. It remains under Notices.",
  },
  "Ver o aviso": {
    es: "Ver el aviso",
    en: "See the notice",
  },
  "Novo nesta versão: recados.": {
    es: "Nuevo en esta versión: recados.",
    en: "New in this version: notices.",
  },
  "Quem mantém este sistema agora pode deixar avisos sobre ele e oportunidades comerciais de parceiros. Nada é buscado até amanhã. Você escolhe o que recebe.": {
    es: "Quien mantiene este sistema ahora puede dejar avisos sobre él y oportunidades comerciales de socios. No se descarga nada hasta mañana. Tú eliges qué recibes.",
    en: "Whoever maintains this system can now leave notices about it and commercial opportunities from partners. Nothing is fetched until tomorrow. You choose what you receive.",
  },
  "Quem mantém este sistema agora pode deixar avisos sobre ele. Nada é buscado até amanhã. Você escolhe se recebe.": {
    es: "Quien mantiene este sistema ahora puede dejar avisos sobre él. No se descarga nada hasta mañana. Tú eliges si los recibes.",
    en: "Whoever maintains this system can now leave notices about it. Nothing is fetched until tomorrow. You choose whether you receive them.",
  },
  "Seu sistema não busca mais nada.": {
    es: "Tu sistema ya no descarga nada.",
    en: "Your system no longer fetches anything.",
  },
  "Seu sistema não chegou a buscar nada.": {
    es: "Tu sistema no llegó a descargar nada.",
    en: "Your system never fetched anything.",
  },
  "Isso inclui os avisos de falha de segurança.": {
    es: "Eso incluye los avisos de fallas de seguridad.",
    en: "That includes security flaw notices.",
  },
  "Avisos sobre o sistema ligados.": {
    es: "Avisos sobre el sistema activados.",
    en: "System notices turned on.",
  },
  "A partir de amanhã você recebe correções, falhas de segurança e versões novas. Oportunidades ficam desligadas. Para mudar: Configurações › Recados.": {
    es: "A partir de mañana recibes correcciones, fallas de seguridad y versiones nuevas. Las oportunidades quedan desactivadas. Para cambiarlo: Configuración › Recados.",
    en: "Starting tomorrow you receive fixes, security flaws and new versions. Opportunities stay off. To change it: Settings › Notices.",
  },
  "Vídeo de 1 min": {
    es: "Video de 1 min",
    en: "1 min video",
  },
  "Ver como funciona": {
    es: "Ver cómo funciona",
    en: "See how it works",
  },
  "Avisos sobre o sistema ligados. Oportunidades ficam desligadas.": {
    es: "Avisos sobre el sistema activados. Las oportunidades quedan desactivadas.",
    en: "System notices turned on. Opportunities stay off.",
  },
  "Manter só os avisos sobre o sistema": {
    es: "Mantener solo los avisos sobre el sistema",
    en: "Keep only system notices",
  },
  "Desfeito. Os recados continuam ligados.": {
    es: "Deshecho. Los recados siguen activados.",
    en: "Undone. Notices stay on.",
  },
  "Desfeito. Os recados continuam desligados.": {
    es: "Deshecho. Los recados siguen desactivados.",
    en: "Undone. Notices stay off.",
  },
  "Recado novo": {
    es: "Recado nuevo",
    en: "New notice",
  },
  "Aviso sobre o sistema.": {
    es: "Aviso sobre el sistema.",
    en: "System notice.",
  },
  "Conteúdo comercial de parceiro.": {
    es: "Contenido comercial de un socio.",
    en: "Commercial content from a partner.",
  },
  "{n} avisos novos sobre o sistema.": {
    es: "{n} avisos nuevos sobre el sistema.",
    en: "{n} new system notices.",
  },
  "Oportunidades": {
    es: "Oportunidades",
    en: "Opportunities",
  },
  "{n} oportunidades novas.": {
    es: "{n} oportunidades nuevas.",
    en: "{n} new opportunities.",
  },
  "Conteúdo comercial de parceiros.": {
    es: "Contenido comercial de socios.",
    en: "Commercial content from partners.",
  },
  "{n} recados novos:": {
    es: "{n} recados nuevos:",
    en: "{n} new notices:",
  },
  "1 sobre o sistema e 1 oportunidade comercial.": {
    es: "1 sobre el sistema y 1 oportunidad comercial.",
    en: "1 about the system and 1 commercial opportunity.",
  },
  "{a} sobre o sistema e 1 oportunidade comercial.": {
    es: "{a} sobre el sistema y 1 oportunidad comercial.",
    en: "{a} about the system and 1 commercial opportunity.",
  },
  "{a} sobre o sistema e {o} oportunidades comerciais.": {
    es: "{a} sobre el sistema y {o} oportunidades comerciales.",
    en: "{a} about the system and {o} commercial opportunities.",
  },
  "Abrir recados": {
    es: "Abrir recados",
    en: "Open notices",
  },
  "Desligada na configuração do servidor.": {
    es: "Desactivada en la configuración del servidor.",
    en: "Turned off in the server configuration.",
  },
  "Desligada. Seu sistema não busca mais nada.": {
    es: "Desactivada. Tu sistema ya no descarga nada.",
    en: "Off. Your system no longer fetches anything.",
  },
  "Desligada. Seu sistema não chegou a buscar nada.": {
    es: "Desactivada. Tu sistema no llegó a descargar nada.",
    en: "Off. Your system never fetched anything.",
  },
  "Ainda não buscou.": {
    es: "Todavía no descargó nada.",
    en: "Has not fetched yet.",
  },
  "Ainda não buscou. Começa amanhã, ou antes, se você pedir para ver.": {
    es: "Todavía no descargó nada. Empieza mañana, o antes, si pides verlos.",
    en: "Has not fetched yet. It starts tomorrow, or sooner, if you ask to see them.",
  },
  "Ainda não buscou desde que você religou.": {
    es: "Todavía no descargó nada desde que lo reactivaste.",
    en: "Has not fetched since you turned it back on.",
  },
  "A última que deu certo foi há 3 dias. Nada é mostrado até a próxima busca dar certo.": {
    es: "La última que salió bien fue hace 3 días. No se muestra nada hasta que la próxima descarga salga bien.",
    en: "The last one that succeeded was 3 days ago. Nothing is shown until the next fetch succeeds.",
  },
  "O arquivo foi recusado porque não pôde ser confirmado.": {
    es: "El archivo fue rechazado porque no se pudo confirmar.",
    en: "The file was rejected because it could not be verified.",
  },
  "Esta versão não conseguiu ler o arquivo.": {
    es: "Esta versión no pudo leer el archivo.",
    en: "This version could not read the file.",
  },
  "Falhou. Seu sistema tenta de novo mais tarde, quando você abrir o sistema.": {
    es: "Falló. Tu sistema lo intenta de nuevo más tarde, cuando abras el sistema.",
    en: "It failed. Your system tries again later, when you open the system.",
  },
  "Falhou hoje, às {hora}. Seu sistema tenta de novo mais tarde, quando você abrir o sistema.": {
    es: "Falló hoy, a las {hora}. Tu sistema lo intenta de nuevo más tarde, cuando abras el sistema.",
    en: "It failed today at {hora}. Your system tries again later, when you open the system.",
  },
  "Deu certo.": {
    es: "Salió bien.",
    en: "It succeeded.",
  },
  "Hoje, às {hora}.": {
    es: "Hoy, a las {hora}.",
    en: "Today at {hora}.",
  },
  "Em {data}, às {hora}.": {
    es: "El {data}, a las {hora}.",
    en: "On {data} at {hora}.",
  },
  "Desligado na configuração do servidor.": {
    es: "Desactivado en la configuración del servidor.",
    en: "Turned off in the server configuration.",
  },
  "As duas chaves foram desligadas no arquivo de configuração do servidor, que vale acima desta tela. Este sistema não busca o arquivo de recados.": {
    es: "Los dos interruptores fueron desactivados en el archivo de configuración del servidor, que prevalece sobre esta pantalla. Este sistema no descarga el archivo de recados.",
    en: "Both switches were turned off in the server configuration file, which overrides this screen. This system does not fetch the notices file.",
  },
  "A chave foi desligada no arquivo de configuração do servidor, que vale acima desta tela. Este sistema não busca o arquivo de recados.": {
    es: "El interruptor fue desactivado en el archivo de configuración del servidor, que prevalece sobre esta pantalla. Este sistema no descarga el archivo de recados.",
    en: "The switch was turned off in the server configuration file, which overrides this screen. This system does not fetch the notices file.",
  },
  "Correções e falhas de segurança não serão avisadas aqui.": {
    es: "Las correcciones y fallas de seguridad no se avisarán aquí.",
    en: "Fixes and security flaws will not be announced here.",
  },
  "Só quando você abre o sistema, ele baixa o arquivo de recados.": {
    es: "Solo cuando abres el sistema, descarga el archivo de recados.",
    en: "Only when you open the system, it downloads the notices file.",
  },
  "Oportunidades desligadas. Nenhuma oportunidade aparece mais, nem as que já tinham chegado.": {
    es: "Oportunidades desactivadas. Ya no aparece ninguna oportunidad, ni las que ya habían llegado.",
    en: "Opportunities turned off. No opportunity appears anymore, not even those that had already arrived.",
  },
  "A busca continua: o arquivo é um só, e este sistema mostra dele apenas os avisos sobre o sistema.": {
    es: "La descarga continúa: el archivo es uno solo, y este sistema muestra de él únicamente los avisos sobre el sistema.",
    en: "Fetching continues: there is a single file, and this system shows only the system notices from it.",
  },
  "Avisos sobre o sistema desligados. Correções e falhas de segurança não serão avisadas aqui.": {
    es: "Avisos sobre el sistema desactivados. Las correcciones y fallas de seguridad no se avisarán aquí.",
    en: "System notices turned off. Fixes and security flaws will not be announced here.",
  },
  "A busca continua: o arquivo é um só, e este sistema mostra dele apenas as oportunidades.": {
    es: "La descarga continúa: el archivo es uno solo, y este sistema muestra de él únicamente las oportunidades.",
    en: "Fetching continues: there is a single file, and this system shows only the opportunities from it.",
  },
  "Vale também para tipos de recado que surgirem depois. Para voltar a receber, ligue uma das chaves acima. Nada religa sozinho, nem depois de uma atualização.": {
    es: "Vale también para los tipos de recado que surjan después. Para volver a recibir, activa uno de los interruptores de arriba. Nada se reactiva solo, ni después de una actualización.",
    en: "It also applies to notice kinds that appear later. To receive again, turn on one of the switches above. Nothing turns back on by itself, not even after an update.",
  },
  "Esta chave está desligada na configuração do servidor, que vale acima desta tela.": {
    es: "Este interruptor está desactivado en la configuración del servidor, que prevalece sobre esta pantalla.",
    en: "This switch is turned off in the server configuration, which overrides this screen.",
  },
  "Sobre o sistema": {
    es: "Sobre el sistema",
    en: "About the system",
  },
  "Correções, falhas de segurança e versões novas.": {
    es: "Correcciones, fallas de seguridad y versiones nuevas.",
    en: "Fixes, security flaws and new versions.",
  },
  "Ofertas de parceiros, cursos e eventos. É aqui que entra conteúdo comercial.": {
    es: "Ofertas de socios, cursos y eventos. Aquí es donde entra el contenido comercial.",
    en: "Partner offers, courses and events. This is where commercial content comes in.",
  },
  "O que este sistema recebe": {
    es: "Qué recibe este sistema",
    en: "What this system receives",
  },
  "São dois tipos. Neste servidor, os dois estão desligados.": {
    es: "Son dos tipos. En este servidor, los dos están desactivados.",
    en: "There are two kinds. On this server, both are off.",
  },
  "São dois tipos, e você liga ou desliga cada um.": {
    es: "Son dos tipos, y tú activas o desactivas cada uno.",
    en: "There are two kinds, and you turn each one on or off.",
  },
  "Desligar tudo": {
    es: "Desactivar todo",
    en: "Turn everything off",
  },
  "O que este sistema faz": {
    es: "Qué hace este sistema",
    en: "What this system does",
  },
  "Só quando você abre o sistema, ele baixa um arquivo de recados. É o mesmo arquivo para todo mundo.": {
    es: "Solo cuando abres el sistema, descarga un archivo de recados. Es el mismo archivo para todos.",
    en: "Only when you open the system, it downloads a notices file. It is the same file for everyone.",
  },
  "Quando começa": {
    es: "Cuándo empieza",
    en: "When it starts",
  },
  "A primeira busca só acontece 24 horas depois de o aviso de estreia aparecer, ou antes, se você pedir para ver os recados ou ligar uma chave nesta tela. Até lá, nada é buscado.": {
    es: "La primera descarga solo ocurre 24 horas después de que aparezca el aviso de estreno, o antes, si pides ver los recados o activas un interruptor en esta pantalla. Hasta entonces no se descarga nada.",
    en: "The first fetch only happens 24 hours after the launch banner appears, or sooner, if you ask to see the notices or turn on a switch on this screen. Until then, nothing is fetched.",
  },
  "O que sai do seu servidor": {
    es: "Qué sale de tu servidor",
    en: "What leaves your server",
  },
  "Para baixar o arquivo, seu sistema se conecta ao GitHub, onde o arquivo fica. O GitHub vê o endereço do seu servidor e a hora do pedido — que é a hora em que você abriu o sistema. A equipe que publica os recados não recebe nem isso. O pedido não leva nome, conversa, cliente nem a versão do seu sistema.": {
    es: "Para descargar el archivo, tu sistema se conecta a GitHub, donde está el archivo. GitHub ve la dirección de tu servidor y la hora de la solicitud, que es la hora en que abriste el sistema. El equipo que publica los recados no recibe ni eso. La solicitud no lleva nombre, conversación, cliente ni la versión de tu sistema.",
    en: "To download the file, your system connects to GitHub, where the file is hosted. GitHub sees your server's address and the time of the request, which is the time you opened the system. The team that publishes the notices does not receive even that. The request carries no name, conversation, customer or version of your system.",
  },
  "Só quem administra este sistema. Quem atende não vê os recados nem esta tela.": {
    es: "Solo quien administra este sistema. Quien atiende no ve los recados ni esta pantalla.",
    en: "Only whoever administers this system. Agents see neither the notices nor this screen.",
  },
  "De onde vem": {
    es: "De dónde viene",
    en: "Where it comes from",
  },
  "O arquivo é público: qualquer pessoa pode abrir e ler o mesmo arquivo.": {
    es: "El archivo es público: cualquier persona puede abrir y leer el mismo archivo.",
    en: "The file is public: anyone can open and read the same file.",
  },
  "Limites": {
    es: "Límites",
    en: "Limits",
  },
  "Este sistema mostra no máximo 3 oportunidades e 10 avisos. No topo aparece uma faixa de recado por vez. A que não é de segurança sai sozinha 24 horas depois de aparecer, e oportunidade só ganha faixa 1 vez a cada 7 dias. Todo recado tem data para sair, no máximo 90 dias depois de publicado.": {
    es: "Este sistema muestra como máximo 3 oportunidades y 10 avisos. Arriba aparece una franja de recado a la vez. La que no es de seguridad sale sola 24 horas después de aparecer, y una oportunidad solo recibe franja 1 vez cada 7 días. Todo recado tiene fecha de salida, como máximo 90 días después de publicado.",
    en: "This system shows at most 3 opportunities and 10 notices. At the top, one notice banner appears at a time. A banner that is not a security one leaves by itself 24 hours after appearing, and an opportunity only gets a banner once every 7 days. Every notice has an end date, at most 90 days after being published.",
  },
  "Este sistema mostra no máximo 10 avisos. No topo aparece uma faixa de recado por vez. A que não é de segurança sai sozinha 24 horas depois de aparecer. Todo recado tem data para sair, no máximo 90 dias depois de publicado.": {
    es: "Este sistema muestra como máximo 10 avisos. Arriba aparece una franja de recado a la vez. La que no es de seguridad sale sola 24 horas después de aparecer. Todo recado tiene fecha de salida, como máximo 90 días después de publicado.",
    en: "This system shows at most 10 notices. At the top, one notice banner appears at a time. A banner that is not a security one leaves by itself 24 hours after appearing. Every notice has an end date, at most 90 days after being published.",
  },
  "Se a busca parar": {
    es: "Si la descarga se detiene",
    en: "If fetching stops",
  },
  "Depois de 72 horas sem uma busca que deu certo, a lista se esvazia sozinha.": {
    es: "Después de 72 horas sin una descarga que haya salido bien, la lista se vacía sola.",
    en: "After 72 hours without a successful fetch, the list empties by itself.",
  },
  "Última busca": {
    es: "Última descarga",
    en: "Last fetch",
  },
  "Backup": {
    es: "Copia de seguridad",
    en: "Backup",
  },
  "Se você restaurar um backup antigo, volta a valer o que estava escolhido naquele dia.": {
    es: "Si restauras una copia de seguridad antigua, vuelve a valer lo que estaba elegido ese día.",
    en: "If you restore an old backup, what was chosen on that day applies again.",
  },
  "O que não depende disto": {
    es: "Qué no depende de esto",
    en: "What does not depend on this",
  },
  "O aviso de versão nova, no rodapé do menu, é outra peça e continua como sempre foi.": {
    es: "El aviso de versión nueva, al pie del menú, es otra pieza y sigue como siempre.",
    en: "The new version notice, at the bottom of the menu, is a separate piece and stays as it always was.",
  },
  "Da equipe que mantém este sistema, para quem o administra. Quem atende não vê esta tela.": {
    es: "Del equipo que mantiene este sistema, para quien lo administra. Quien atiende no ve esta pantalla.",
    en: "From the team that maintains this system, for whoever administers it. Agents do not see this screen.",
  },
};

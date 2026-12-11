/**
 * O PAREAMENTO DA CHAMADA DE VOZ QUE NÃO SUBIU — os motivos na tela.
 *
 * Cada frase corresponde a um motivo de `lib/wacalls/motivo-do-pareamento.ts` e
 * é usada só por `components/connections/CanalVozClient.tsx`. Módulo próprio em
 * vez de mais vinte linhas no `dicionario.ts` porque essa é a tela que ganhou as
 * frases — e o dicionário tem 25 mil linhas, onde uma string nova some.
 *
 * Regra que vale para todas: o texto DIZ o que se sabe e não promete o que não
 * foi medido. `client_outdated` e `sem_codigo` não mandam parear de novo —
 * tentar outra vez não conserta versão recusada nem pareamento que morreu antes
 * do primeiro código.
 */
export const TEXTOS_PAREAMENTO_DE_VOZ = {
  "O pareamento da chamada de voz não subiu.": {
    es: "El emparejamiento de la llamada de voz no se completó.",
  },
  "O WhatsApp recusou a versão do cliente que o serviço de voz usa (client outdated). Parear de novo pelo mesmo serviço não resolve: atualize o serviço de voz desta instalação e tente outra vez.":
    {
      es: "WhatsApp rechazó la versión del cliente que usa el servicio de voz (client outdated). Volver a emparejar con el mismo servicio no lo resuelve: actualiza el servicio de voz de esta instalación y vuelve a intentarlo.",
    },
  "O serviço de voz reportou um erro durante o pareamento. O detalhe está no log do serviço de voz.":
    {
      es: "El servicio de voz informó un error durante el emparejamiento. El detalle está en el log del servicio de voz.",
    },
  "O código de pareamento venceu antes de ser lido. Gere outro.": {
    es: "El código de emparejamiento caducó antes de ser leído. Genera otro.",
  },
  "O serviço de voz encerrou o pareamento antes de gerar o código, e não informou o motivo. Se a causa for a versão do cliente do WhatsApp, o log do serviço de voz mostra «Client outdated (405)».":
    {
      es: "El servicio de voz terminó el emparejamiento antes de generar el código y no informó el motivo. Si la causa es la versión del cliente de WhatsApp, el log del servicio de voz muestra «Client outdated (405)».",
    },
};

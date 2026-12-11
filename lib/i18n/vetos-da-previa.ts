/**
 * Os textos dos VETOS da prévia do modo assistido (issue #2975).
 *
 * O painel de revisão da Inbox mostra `motivoDoVeto(draft.error_code)`: um
 * "tipo" (a família) e uma frase. Os códigos são contrato do motor
 * (`agent-engine/guardrails/before-send.ts`, `pacing/`, `spinning/`,
 * `promise/`, `agent/preview.ts`, `agent/inbound-turn.ts`) e mudam com ele; as
 * frases são do produto e moram aqui.
 *
 * Num arquivo próprio pelo mesmo motivo de `prospeccao-arquivo-da-abordagem.ts`:
 * não disputar linha com o resto do dicionário. São 50+ chaves de uma vez (as
 * famílias, as frases e as causas curtas que o aviso de "versão anterior
 * barrada" usa), e a chance de conflito num arquivo de 21 mil linhas é o que
 * decide onde o texto mora.
 *
 * `es` obrigatório: o espanhol é o único idioma cobrado (`lib/i18n/registro.ts`,
 * nível "completo"), e o teste de `sugestao-de-resposta` reprova qualquer frase
 * daqui sem tradução antes de a tela chegar a quem usa o produto em espanhol.
 * Os demais idiomas degradam para o português, como manda o dicionário.
 */
export const TEXTOS_VETOS_DA_PREVIA = {
  // ── As famílias (o "tipo" que o painel mostra acima da frase) ────────────
  Destinatário: { es: "Destinatario" },
  "Conteúdo da resposta": { es: "Contenido de la respuesta" },
  "Janela e limites do número": { es: "Ventana y límites del número" },
  "Restrição comercial": { es: "Restricción comercial" },
  "Anexo da resposta": { es: "Adjunto de la respuesta" },
  "Capacidades do agente": { es: "Capacidades del agente" },
  "Geração da sugestão": { es: "Generación de la sugerencia" },

  // Dois textos de #2991 que nunca entraram no dicionário: o painel os mostrava
  // em português para quem usa o produto em espanhol. Entram aqui porque são da
  // mesma família e o teste desta onda cobra `es` de TODO texto do mapa.
  "A conversa está com a equipe: o atendimento automático está pausado. Use “Devolver ao automático” para a IA voltar a responder.":
    {
      es: "La conversación está con el equipo: la atención automática está en pausa. Usa “Devolver al automático” para que la IA vuelva a responder.",
    },
  "A resposta dizia que o interesse do cliente foi registrado, mas a ferramenta de registro não gravou nada neste turno. Nada foi enviado — ligue a criação de negócio no agente ou gere de novo com o registro de fato.":
    {
      es: "La respuesta decía que el interés del cliente quedó registrado, pero la herramienta de registro no guardó nada en este turno. No se envió nada: activa la creación de negocio en el agente o genera de nuevo con el registro de verdad.",
    },

  // ── Contato / destinatário ───────────────────────────────────────────────
  "Este contato é interno (tem etiqueta da lista de contatos internos): a IA não responde a ele, como numa conversa assumida pela equipe. Nada a enviar.":
    {
      es: "Este contacto es interno (tiene etiqueta de la lista de contactos internos): la IA no le responde, como en una conversación asumida por el equipo. Nada que enviar.",
    },
  "o contato é interno, marcado por etiqueta da equipe": {
    es: "el contacto es interno, marcado con etiqueta del equipo",
  },

  // ── Conteúdo da resposta ────────────────────────────────────────────────
  "A resposta oferecia um desconto ou uma condição que só aparece do lado do cliente — não há lastro na tabela de valores. Nada foi enviado: registre o combinado ou gere de novo sem a concessão.":
    {
      es: "La respuesta ofrecía un descuento o una condición que solo aparece del lado del cliente: no hay respaldo en la tabla de valores. No se envió nada: registra lo acordado o genera de nuevo sin la concesión.",
    },
  "oferecia um desconto ou condição sem lastro na tabela de valores": {
    es: "ofrecía un descuento o condición sin respaldo en la tabla de valores",
  },
  "A resposta prometeu passar a conversa para a equipe, mas a passagem não foi acionada neste turno. Gere de novo com a passagem ou sem a promessa.":
    {
      es: "La respuesta prometió pasar la conversación al equipo, pero el traspaso no se activó en este turno. Genera de nuevo con el traspaso o sin la promesa.",
    },
  "prometia passar a conversa para a equipe sem ter acionado a passagem": {
    es: "prometía pasar la conversación al equipo sin haber activado el traspaso",
  },

  // ── Restrição comercial ─────────────────────────────────────────────────
  "Esta empresa deixa valores e negociação só com a equipe, e a resposta falava disso. Nada foi enviado: quem responde é uma pessoa — a passagem para a equipe já está entre as ações propostas.":
    {
      es: "Esta empresa deja los valores y la negociación solo al equipo, y la respuesta hablaba de eso. No se envió nada: responde una persona; el traspaso al equipo ya está entre las acciones propuestas.",
    },
  "falava de valores ou negociação, que nesta empresa só a equipe trata": {
    es: "hablaba de valores o negociación, que en esta empresa solo trata el equipo",
  },

  // ── Janela e limites do número ──────────────────────────────────────────
  "O número está fora da janela de envio agora (ou já bateu o limite do dia). Nada foi enviado: gere de novo quando a janela reabrir.":
    {
      es: "El número está fuera de la ventana de envío ahora (o ya alcanzó el límite del día). No se envió nada: genera de nuevo cuando la ventana vuelva a abrir.",
    },
  "o número estava fora da janela de envio": {
    es: "el número estaba fuera de la ventana de envío",
  },
  "Este número ainda está em aquecimento e o limite diário de envios dele foi atingido — é proteção contra bloqueio do WhatsApp. Nada foi enviado: a sugestão volta a sair amanhã.":
    {
      es: "Este número todavía está en calentamiento y alcanzó el límite diario de envíos: es protección contra el bloqueo de WhatsApp. No se envió nada: la sugerencia vuelve a salir mañana.",
    },
  "o número está em aquecimento e o limite do dia foi atingido": {
    es: "el número está en calentamiento y alcanzó el límite del día",
  },
  "O limite diário de envios deste número foi atingido — é proteção contra bloqueio do WhatsApp. Nada foi enviado: libera de novo amanhã.":
    {
      es: "Se alcanzó el límite diario de envíos de este número: es protección contra el bloqueo de WhatsApp. No se envió nada: se libera de nuevo mañana.",
    },
  "o limite diário de envios do número foi atingido": {
    es: "se alcanzó el límite diario de envíos del número",
  },
  "O limite diário de follow-ups deste número foi atingido — proteção contra bloqueio do WhatsApp. Nada foi enviado: a mensagem volta amanhã.":
    {
      es: "Se alcanzó el límite diario de seguimientos de este número: protección contra el bloqueo de WhatsApp. No se envió nada: el mensaje vuelve mañana.",
    },
  "o limite diário de follow-ups do número foi atingido": {
    es: "se alcanzó el límite diario de seguimientos del número",
  },
  "A mesma mensagem já saía em massa por este número, e o envio foi segurado para ele não parecer robô para o WhatsApp. Nada foi enviado: personalize o texto com o contexto do contato e gere de novo.":
    {
      es: "El mismo mensaje ya salía en masa por este número y el envío se retuvo para que no pareciera un robot para WhatsApp. No se envió nada: personaliza el texto con el contexto del contacto y genera de nuevo.",
    },
  "a mesma mensagem estava se repetindo em massa pelo número": {
    es: "el mismo mensaje se repetía en masa por el número",
  },

  // ── Anexo da resposta ───────────────────────────────────────────────────
  "A resposta pedia foto do catálogo e imagem por link na mesma mensagem, e só um dos dois pode ir. Gere de novo escolhendo um deles.":
    {
      es: "La respuesta pedía foto del catálogo e imagen por enlace en el mismo mensaje, y solo puede ir uno de los dos. Genera de nuevo eligiendo uno.",
    },
  "pedia foto do catálogo e imagem por link na mesma mensagem": {
    es: "pedía foto del catálogo e imagen por enlace en el mismo mensaje",
  },
  "A resposta pedia um documento da empresa e fotos do catálogo na mesma mensagem, e só um anexo pode ir. Gere de novo escolhendo um deles.":
    {
      es: "La respuesta pedía un documento de la empresa y fotos del catálogo en el mismo mensaje, y solo puede ir un adjunto. Genera de nuevo eligiendo uno.",
    },
  "pedia material da empresa e fotos do catálogo na mesma mensagem": {
    es: "pedía material de la empresa y fotos del catálogo en el mismo mensaje",
  },
  "O material que a resposta ia anexar não está ativo na lista deste agente — material de outro agente, inativo ou inexistente não é enviado. Ligue o material no agente e gere de novo.":
    {
      es: "El material que la respuesta iba a adjuntar no está activo en la lista de este agente: el material de otro agente, inactivo o inexistente no se envía. Vincula el material al agente y genera de nuevo.",
    },
  "ia anexar um material que não está ativo na lista do agente": {
    es: "iba a adjuntar un material que no está activo en la lista del agente",
  },
  "O arquivo deste material não está na pasta desta empresa, então ele não é enviado. Cadastre o material de novo no acervo antes de usá-lo numa resposta.":
    {
      es: "El archivo de este material no está en la carpeta de esta empresa, así que no se envía. Vuelve a registrar el material en el acervo antes de usarlo en una respuesta.",
    },
  "o arquivo do material não está na pasta desta empresa": {
    es: "el archivo del material no está en la carpeta de esta empresa",
  },
  "O material não é aceito por este canal: o tipo ou o formato do arquivo não vai pelo WhatsApp. Troque o arquivo ou gere de novo sem o anexo.":
    {
      es: "El material no es aceptado por este canal: el tipo o el formato del archivo no se envía por WhatsApp. Cambia el archivo o genera de nuevo sin el adjunto.",
    },
  "o material não é aceito por este canal": { es: "el material no es aceptado por este canal" },
  "O tipo deste material não é enviável: material da empresa sai como documento, imagem ou vídeo MP4, e áudio tem o caminho da nota de voz. Converta o arquivo antes de cadastrá-lo.":
    {
      es: "El tipo de este material no se puede enviar: el material de la empresa sale como documento, imagen o video MP4, y el audio tiene el camino de la nota de voz. Convierte el archivo antes de registrarlo.",
    },
  "o material não tem tipo reconhecido, ou é áudio": {
    es: "el material no tiene tipo reconocido, o es audio",
  },
  "O arquivo deste material está vazio ou sem tamanho registrado, então ele não é enviado. Suba o arquivo de novo no acervo.":
    {
      es: "El archivo de este material está vacío o sin tamaño registrado, así que no se envía. Vuelve a subir el archivo al acervo.",
    },
  "o arquivo do material está vazio ou sem tamanho registrado": {
    es: "el archivo del material está vacío o sin tamaño registrado",
  },
  "O arquivo deste material passa do limite de tamanho aceito para o tipo dele (o vídeo tem o limite do WhatsApp). Reduza o arquivo ou gere de novo sem o anexo.":
    {
      es: "El archivo de este material supera el límite de tamaño aceptado para su tipo (el video tiene el límite de WhatsApp). Reduce el archivo o genera de nuevo sin el adjunto.",
    },
  "o arquivo do material passa do limite de tamanho do canal": {
    es: "el archivo del material supera el límite de tamaño del canal",
  },
  "Este material já foi enviado três vezes nesta conversa nas últimas 24 horas — o limite é 3. Se o cliente pedir de novo, responda em texto dizendo que o arquivo já está acima na conversa.":
    {
      es: "Este material ya se envió tres veces en esta conversación en las últimas 24 horas: el límite es 3. Si el cliente lo pide otra vez, responde en texto diciendo que el archivo ya está más arriba en la conversación.",
    },
  "o material já foi enviado 3 vezes nesta conversa nas últimas 24 horas": {
    es: "el material ya se envió 3 veces en esta conversación en las últimas 24 horas",
  },
  "Este material já foi enviado nesta conversa nos últimos 7 dias e o cliente não pediu de novo. Gere de novo sem o anexo, ou reenvie quando o cliente pedir explicitamente.":
    {
      es: "Este material ya se envió en esta conversación en los últimos 7 días y el cliente no lo pidió de nuevo. Genera de nuevo sin el adjunto, o reenvíalo cuando el cliente lo pida explícitamente.",
    },
  "o material já foi enviado nesta conversa nos últimos 7 dias": {
    es: "el material ya se envió en esta conversación en los últimos 7 días",
  },
  "Não foi possível preparar o arquivo deste material agora, e ele não foi enviado. Tente de novo em instantes; se repetir, a equipe envia o arquivo pela conversa.":
    {
      es: "No se pudo preparar el archivo de este material ahora y no se envió. Inténtalo de nuevo en unos instantes; si se repite, el equipo envía el archivo por la conversación.",
    },
  "não foi possível preparar o arquivo do material agora": {
    es: "no se pudo preparar el archivo del material ahora",
  },
  "A prévia não conseguiu preparar o anexo desta resposta, então não há como afirmar que ele sairia no envio real. Corrija a preparação do arquivo e gere de novo.":
    {
      es: "La vista previa no pudo preparar el adjunto de esta respuesta, así que no hay cómo afirmar que saldría en el envío real. Corrige la preparación del archivo y genera de nuevo.",
    },
  "a prévia não conseguiu preparar o anexo da resposta": {
    es: "la vista previa no pudo preparar el adjunto de la respuesta",
  },

  // ── Capacidades do agente ───────────────────────────────────────────────
  "As capacidades configuradas no agente não puderam ser carregadas neste turno, e a resposta sairia sem elas. Gere de novo; se repetir, revise as ferramentas ligadas no agente.":
    {
      es: "Las capacidades configuradas en el agente no se pudieron cargar en este turno, y la respuesta saldría sin ellas. Genera de nuevo; si se repite, revisa las herramientas vinculadas al agente.",
    },
};

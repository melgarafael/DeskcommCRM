/*
 * Janela do chat no site: o comportamento da conversa que roda DENTRO do iframe
 * `/chat/<chave>` (spec 36, F2).
 *
 * O HTML vem de lib/channels/webchat/janela-html.ts: a estrutura e a configuração em
 * `#webchat-config`. Daqui saem o que a estrutura não traz (aceite, coleta, botão de fechar,
 * linha de estado), a conversa com as rotas públicas de sessão, mensagens e eventos, e a
 * ponte com a página de fora: manda `pronto` e `fechar`, recebe `contexto`.
 *
 * JavaScript simples, sem módulo e sem build, servido como arquivo estático de public/.
 * Todo texto que vem do servidor, da configuração ou do visitante entra na tela como texto
 * puro, por nó de DOM. Há dois recortes de EXIBIÇÃO sobre o texto recebido, ambos por função
 * pura e sem HTML montado: endereço http(s) vira link (`partesComLinks`) e linhas `[[Rótulo]]`
 * no fim da mensagem viram botões de opção (`separarOpcoes`).
 *
 * Tema por canal: a configuração só traz `tema` quando a conexão configurou algum campo de
 * tema. Sem ele, os balões, os botões e o avatar saem como saíam antes de o tema existir.
 * Os textos com acento estão escritos como escapes Unicode no código-fonte, então o
 * arquivo não depende da codificação com que o servidor o entrega.
 */
(function () {
  "use strict";

  var CHAVE = /^wck_[A-Za-z0-9_-]{1,64}$/;
  var CAMPOS = ["nome", "telefone", "email"];
  var NOMES_UTM = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"];
  var LIMITE_TEXTO = 2000;
  var LIMITE_CONTEXTO = 200;
  var LIMITES_COLETA = { nome: 120, telefone: 30, email: 200 };
  var ESPERA_INICIAL_MS = 1000;
  var ESPERA_TETO_MS = 30000;
  var ESPERA_ENTRE_FLUXOS_MS = 1000;
  var ESPERA_PADRAO_MS = 60000;
  var PREFIXO_TOKEN = "webchat:";
  var ROTA_SESSAO = "/api/v1/webchat/sessao";
  var ROTA_MENSAGENS = "/api/v1/webchat/mensagens";
  var ROTA_ABERTURA = "/api/v1/webchat/abertura";
  var ROTA_EVENTOS = "/api/v1/webchat/eventos";
  var ROTA_HISTORICO = "/api/v1/webchat/historico";
  // Quantas mensagens do histórico a janela redesenha, no máximo (o servidor já corta em 50).
  var LIMITE_DO_HISTORICO = 50;
  // Quanto a janela espera pelo histórico antes de abrir a conversa sem ele.
  var PRAZO_DO_HISTORICO_MS = 4000;
  var TELEFONE_INTERNACIONAL = /^\+[0-9]{8,15}$/;
  var SEPARADORES_DO_TELEFONE = /[\s().-]/g;
  var EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  var POLITICA_HTTP = /^https?:\/\/\S+$/i;
  var ROTULOS = { nome: "Seu nome", telefone: "Seu telefone", email: "Seu e-mail" };
  var TIPOS = { nome: "text", telefone: "tel", email: "email" };
  var AUTOCOMPLETE = { nome: "name", telefone: "tel", email: "email" };
  var ESTADOS_DO_ATENDIMENTO = ["sem_agente", "aberto", "fechado"];
  var AVISO_SEM_AGENTE = "Recebemos sua mensagem. Nossa equipe responde por aqui.";
  var AVISO_FORA_SEM_VOLTA =
    "Estamos fora do horário de atendimento. Deixe sua mensagem que respondemos assim que voltarmos.";

  var ESTILO_VISITANTE = {
    alignSelf: "flex-end",
    maxWidth: "80%",
    background: "var(--cor)",
    color: "var(--cor-texto)",
    padding: ".5rem .7rem",
    borderRadius: "10px",
  };
  var ESTILO_ATENDENTE = {
    alignSelf: "flex-start",
    maxWidth: "80%",
    background: "#f3f4f6",
    color: "#1f2937",
    padding: ".5rem .7rem",
    borderRadius: "10px",
  };
  var ESTILO_BOTAO = {
    padding: ".55rem .9rem",
    border: "0",
    borderRadius: "8px",
    background: "var(--cor)",
    color: "var(--cor-texto)",
    font: "inherit",
    cursor: "pointer",
    alignSelf: "flex-start",
  };

  // Tema por canal. Só vale quando a configuração traz `tema` (ver `temaDaJanela` em
  // janela-html.ts). Com tema, o desenho mora na folha (`ESTILO_DO_TEMA`): este script cria os
  // elementos com as classes certas e tira deles o estilo embutido. Sem tema, valem os estilos
  // acima, sem tirar nem pôr.

  // Os ícones que um atalho pode levar. Lista FECHADA, a mesma de `ICONES_DE_ATALHO` em
  // lib/channels/webchat/config.ts: da configuração vem só o NOME, e o desenho é daqui. Cada
  // forma é ["path", d] ou ["circle", cx, cy, r], numa caixa de 24 por 24, e vira nó de SVG
  // (`criarIcone`), nunca HTML montado.
  var ICONES_DE_ATALHO = {
    obra: [["path", "M3 21h18M5 21V8l7-5 7 5v13M9 21v-6h6v6"]],
    loja: [["path", "M4 9l1-5h14l1 5M4 9v11h16V9M4 9h16M9 20v-6h6v6"]],
    duvida: [
      ["circle", 12, 12, 9],
      ["path", "M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 1-1 1.7M12 17h.01"],
    ],
    local: [
      ["path", "M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11z"],
      ["circle", 12, 10, 2.5],
    ],
    documento: [
      ["path", "M7 3h7l5 5v13H7z"],
      ["path", "M14 3v5h5M10 13h6M10 17h6"],
    ],
    casa: [["path", "M3 11l9-7 9 7M5 10v10h14V10"]],
    telefone: [
      ["path", "M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"],
    ],
    chat: [["path", "M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"]],
    carrinho: [
      ["path", "M3 4h2l2.4 11h10.2L20 7H6.2"],
      ["circle", 9, 19, 1.5],
      ["circle", 17, 19, 1.5],
    ],
    ferramenta: [["path", "M14.7 6.3a4 4 0 0 0 5 5L11 20a2.1 2.1 0 0 1-3-3l8.7-8.7a4 4 0 0 0-2-2z"]],
    pessoa: [
      ["circle", 12, 8, 4],
      ["path", "M4 21a8 8 0 0 1 16 0"],
    ],
    estrela: [["path", "M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"]],
  };
  var ICONE_RECOMECAR = [
    ["path", "M3 12a9 9 0 1 0 3-6.7"],
    ["path", "M3 4v5h5"],
  ];
  var ICONE_MINIMIZAR = [["path", "M6 9l6 6 6-6"]];
  var SVG_NS = "http://www.w3.org/2000/svg";
  var ROTULO_DO_GRUPO_DE_ATALHOS = "Atalhos";
  var TEXTO_RECOMECAR = "Recomeçar a conversa";
  var TEXTO_MINIMIZAR = "Minimizar o chat";
  var PERGUNTA_RECOMECAR = "Recomeçar a conversa? O que foi escrito aqui some desta tela.";
  // Cartão de link (tema): quanto do caminho do endereço cabe na segunda linha.
  var LIMITE_DO_CAMINHO_NO_CARTAO = 40;
  var HOSTS_DO_WHATSAPP = ["wa.me", "api.whatsapp.com"];
  var TEXTO_ABRIR_LINK = "Abrir";
  var TEXTO_CHAMAR_NO_WHATSAPP = "Chamar no WhatsApp";

  /** URL de anexo aceita: https, ou http só no loopback (Storage local de desenvolvimento). */
  var URL_DE_ANEXO = /^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)(:[0-9]{1,5})?\/)\S+$/i;
  var LIMITE_NOME_ANEXO = 255;
  var TEXTO_ANEXO_INDISPONIVEL = "Arquivo indisponível.";
  var TEXTO_IMAGEM_SEM_NOME = "Imagem enviada";
  var TEXTO_DOCUMENTO_SEM_NOME = "Documento";
  var TEXTO_ABRIR = "Abrir / baixar: ";

  // Endereço dentro do texto de uma resposta: só o que começa em http:// ou https://.
  var URL_NO_TEXTO = /https?:\/\/[^\s<>"'`]+/gi;
  // Pontuação da FRASE que pode estar colada no fim de um endereço. O `_` não entra: faz parte
  // de endereço de verdade (`/a_b_`). O `*` entra: é o negrito de quem escreve em markdown.
  var PONTUACAO_NO_FIM = ".,;:!?*~\u2026\u00bb\u201d\u2019";
  // Marcas que invertem a direção do texto: num endereço, servem para disfarçar o destino.
  var MARCA_DE_DIRECAO = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
  var LIMITE_DA_URL_NO_TEXTO = 2000;
  // Botões de opção: linhas `[[Rótulo]]` no FIM de uma mensagem recebida.
  var LINHA_DE_OPCAO = /^\[\[([\s\S]*)\]\]$/;
  var LIMITE_DE_OPCOES = 8;
  var LIMITE_DO_ROTULO_DA_OPCAO = 60;
  // Caractere de controle ou marca de direção (bidi) num rótulo: o botão mostraria uma coisa e
  // enviaria outra. Rótulo assim não vira botão. O U+200D fica de fora: é a liga dos emojis.
  var CONTROLE_OU_DIRECAO = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
  var ROTULO_DO_GRUPO_DE_OPCOES = "Opções de resposta";
  // Indicador de digitação: quanto tempo os três pontos esperam por uma resposta. Limitado de
  // propósito: a janela não sabe se a IA vai mesmo responder (ver `mostrarDigitando`). Mas tem
  // de cobrir o tempo de um turno do agente: medido em produção, a resposta leva de 14 a 25 s, e
  // com 20 s o indicador sumia pouco antes de ela chegar, como se o atendimento tivesse desistido.
  var TEMPO_MAXIMO_DIGITANDO_MS = 45000;
  var TEXTO_DIGITANDO = "Digitando…";

  /* ---------- funções puras (testadas) ---------- */

  /**
   * Tira do fim do endereço o que é pontuação da FRASE, e não do endereço: ponto, vírgula,
   * interrogação e afins, e o fecho de parêntese, colchete ou chave que não foi aberto dentro
   * do próprio endereço. "(veja https://a.example/x)." vira "https://a.example/x"; já
   * "https://a.example/wiki/Foo_(bar)" fica inteiro, porque o parêntese abre e fecha nele.
   *
   * Em tempo LINEAR: uma passada conta quantos fechos sobram sem par, e o corte anda com um
   * índice, sem recontar nem recortar o texto a cada caractere. Contando de novo a cada passo,
   * um endereço seguido de vinte mil parênteses travava a janela por mais de um segundo.
   */
  function apararFimDoEndereco(endereco) {
    var sobrando = { ")": 0, "]": 0, "}": 0 };
    for (var i = 0; i < endereco.length; i++) {
      var c = endereco.charAt(i);
      if (c === "(") sobrando[")"] -= 1;
      else if (c === "[") sobrando["]"] -= 1;
      else if (c === "{") sobrando["}"] -= 1;
      else if (c === ")" || c === "]" || c === "}") sobrando[c] += 1;
    }
    var fim = endereco.length;
    while (fim > 0) {
      var ultimo = endereco.charAt(fim - 1);
      if (PONTUACAO_NO_FIM.indexOf(ultimo) !== -1) {
        fim -= 1;
      } else if (Object.prototype.hasOwnProperty.call(sobrando, ultimo) && sobrando[ultimo] > 0) {
        sobrando[ultimo] -= 1;
        fim -= 1;
      } else {
        break;
      }
    }
    return endereco.slice(0, fim);
  }

  /**
   * O endereço pode virar link? Só http e https, com host, sem usuário nem senha (o truque de
   * "https://banco.example@outro.example" mostra um site e leva a outro) e sem marca de direção.
   */
  function enderecoSeguro(endereco) {
    if (endereco.length > LIMITE_DA_URL_NO_TEXTO || MARCA_DE_DIRECAO.test(endereco)) return false;
    try {
      var url = new URL(endereco);
      if (url.protocol !== "http:" && url.protocol !== "https:") return false;
      return url.hostname !== "" && url.username === "" && url.password === "";
    } catch (erro) {
      return false;
    }
  }

  /**
   * Separa, de uma mensagem RECEBIDA, o texto e os botões de opção que ela pede.
   *
   * A mensagem pede botões quando TERMINA com uma ou mais linhas no formato `[[Rótulo]]`, uma
   * por linha (linha em branco entre elas, ou depois delas, não atrapalha). Devolve o texto sem
   * essas linhas e os rótulos, na ordem. É recorte só de EXIBIÇÃO: o que está gravado na
   * conversa continua sendo o texto com os marcadores.
   *
   * Marcador no meio do texto não é botão. E o bloco do fim só vale inteiro: rótulo vazio,
   * rótulo acima de 60 caracteres, rótulo com caractere de controle ou marca de direção, mais
   * de 8 botões ou dois marcadores na mesma linha fazem a mensagem ser mostrada como veio, sem
   * botão nenhum. Mostrar o texto cru é o erro visível;
   * adivinhar qual metade era botão seria o erro escondido.
   */
  function separarOpcoes(texto) {
    var bruto = typeof texto === "string" ? texto : "";
    var comoVeio = { texto: bruto, opcoes: [] };
    var linhas = bruto.replace(/\r\n?/g, "\n").split("\n");
    var opcoes = [];
    var i = linhas.length - 1;
    for (; i >= 0; i--) {
      var linha = linhas[i].trim();
      if (linha === "") continue;
      var casou = LINHA_DE_OPCAO.exec(linha);
      if (!casou) break;
      var rotulo = casou[1].trim();
      if (
        rotulo === "" ||
        rotulo.length > LIMITE_DO_ROTULO_DA_OPCAO ||
        CONTROLE_OU_DIRECAO.test(rotulo) ||
        rotulo.indexOf("[[") !== -1 ||
        rotulo.indexOf("]]") !== -1
      ) {
        return comoVeio;
      }
      opcoes.unshift(rotulo);
    }
    if (opcoes.length === 0 || opcoes.length > LIMITE_DE_OPCOES) return comoVeio;
    return {
      texto: linhas
        .slice(0, i + 1)
        .join("\n")
        .replace(/\s+$/, ""),
      opcoes: opcoes,
    };
  }

  /**
   * Divide o texto de uma resposta em pedaços de texto e de link, na ordem. Vira link só o
   * endereço http(s) escrito por extenso; `javascript:`, `data:`, `www.` sem esquema, e-mail e
   * qualquer marcação (`<a>`, `<script>`) continuam texto. A soma dos pedaços é o texto
   * original, caractere por caractere: nada é cortado, trocado nem acrescentado.
   */
  function partesComLinks(texto) {
    var bruto = typeof texto === "string" ? texto : "";
    var partes = [];
    var cursor = 0;
    var busca = new RegExp(URL_NO_TEXTO.source, "gi");
    var casou = busca.exec(bruto);
    while (casou !== null) {
      var endereco = apararFimDoEndereco(casou[0]);
      if (enderecoSeguro(endereco)) {
        if (casou.index > cursor) partes.push({ tipo: "texto", valor: bruto.slice(cursor, casou.index) });
        partes.push({ tipo: "link", valor: endereco });
        cursor = casou.index + endereco.length;
        busca.lastIndex = cursor;
      }
      casou = busca.exec(bruto);
    }
    if (cursor < bruto.length) partes.push({ tipo: "texto", valor: bruto.slice(cursor) });
    return partes;
  }

  /**
   * Separa o texto de uma mensagem RECEBIDA em trechos de texto e CARTÕES de link, na ordem.
   *
   * Vira cartão a LINHA que é só um endereço http(s) (pontuação da frase colada no fim não
   * conta), e só se o endereço passar pela mesma régua dos links (`enderecoSeguro`). Endereço
   * no meio de uma frase não é cartão: continua link comum dentro do balão.
   *
   * O cartão leva o endereço como veio, o título (o host, sem "www."), o caminho encurtado e se
   * é do WhatsApp. Devolve sempre ao menos um trecho; sem cartão nenhum, o texto volta inteiro,
   * como veio.
   */
  function separarCartoes(texto) {
    var bruto = typeof texto === "string" ? texto : "";
    var trechos = [];
    var pendentes = [];
    var algumCartao = false;

    function despejarTexto() {
      // Linhas em branco nas pontas do trecho saem: elas só separavam o texto do endereço.
      var valor = pendentes.join("\n").replace(/^\s*\n/, "").replace(/\s+$/, "");
      pendentes = [];
      if (valor.trim() !== "") trechos.push({ tipo: "texto", valor: valor });
    }

    bruto
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .forEach(function (linha) {
        var cartao = cartaoDaLinha(linha);
        if (!cartao) {
          pendentes.push(linha);
          return;
        }
        algumCartao = true;
        despejarTexto();
        trechos.push(cartao);
      });
    if (!algumCartao) return [{ tipo: "texto", valor: bruto }];
    despejarTexto();
    return trechos;
  }

  /** O cartão de uma linha que é só um endereço seguro, ou null. */
  function cartaoDaLinha(linha) {
    var aparada = typeof linha === "string" ? linha.trim() : "";
    if (!/^https?:\/\/\S+$/i.test(aparada)) return null;
    var endereco = apararFimDoEndereco(aparada);
    if (!enderecoSeguro(endereco)) return null;
    var url = new URL(endereco);
    var host = url.hostname.toLowerCase();
    var doWhatsApp = HOSTS_DO_WHATSAPP.indexOf(host) !== -1;
    var caminho = url.pathname === "/" ? "" : url.pathname;
    if (url.search !== "") caminho += url.search;
    if (caminho.length > LIMITE_DO_CAMINHO_NO_CARTAO) {
      caminho = caminho.slice(0, LIMITE_DO_CAMINHO_NO_CARTAO - 1) + "…";
    }
    return {
      tipo: "cartao",
      endereco: endereco,
      titulo: doWhatsApp ? "WhatsApp" : host.replace(/^www\./, ""),
      caminho: doWhatsApp ? "" : caminho,
      whatsapp: doWhatsApp,
    };
  }

  /**
   * O anexo de uma resposta, validado: `{ tipo, url, nome }` ou null. Só `imagem` e `documento`,
   * só URL https (o Storage assina com a origem pública). O nome é rótulo: vai para a tela como
   * texto e é cortado em 255 caracteres.
   */
  function lerAnexo(bruto) {
    if (!bruto || typeof bruto !== "object") return null;
    if (bruto.tipo !== "imagem" && bruto.tipo !== "documento") return null;
    if (typeof bruto.url !== "string" || !URL_DE_ANEXO.test(bruto.url)) return null;
    var nome = typeof bruto.nome === "string" ? bruto.nome.trim().slice(0, LIMITE_NOME_ANEXO) : "";
    return { tipo: bruto.tipo, url: bruto.url, nome: nome };
  }

  /** Só o que a página de fora manda, aparado e cortado em 200 caracteres por valor. */
  function normalizarContexto(dados) {
    var entrada = dados && typeof dados === "object" ? dados : {};
    var utmEntrada = entrada.utm && typeof entrada.utm === "object" ? entrada.utm : {};
    var utm = {};
    NOMES_UTM.forEach(function (nome) {
      var valor = textoCortado(utmEntrada[nome]).trim();
      if (valor) utm[nome] = valor;
    });
    return {
      href: textoCortado(entrada.href),
      referrer: textoCortado(entrada.referrer),
      utm: utm,
    };
  }

  function textoCortado(valor) {
    return typeof valor === "string" ? valor.slice(0, LIMITE_CONTEXTO) : "";
  }

  /**
   * O que vai no corpo da PRIMEIRA mensagem: só os campos com valor. `href` e `referrer` entram
   * só se forem texto não vazio; `utm` só se tiver alguma chave. Sem nenhum valor, nulo, e o
   * corpo não leva o campo `contexto`.
   */
  function contextoParaEnvio(contexto) {
    if (!contexto || typeof contexto !== "object") return null;
    var saida = {};
    if (typeof contexto.href === "string" && contexto.href !== "") saida.href = contexto.href;
    if (typeof contexto.referrer === "string" && contexto.referrer !== "") {
      saida.referrer = contexto.referrer;
    }
    if (contexto.utm && typeof contexto.utm === "object" && Object.keys(contexto.utm).length > 0) {
      saida.utm = contexto.utm;
    }
    return Object.keys(saida).length > 0 ? saida : null;
  }

  /** Só aceita a mensagem da página que embute a janela, com tipo `contexto`. */
  function aceitarMensagemDoPai(evento, pai) {
    var referencia = pai || window.parent;
    if (!evento || !referencia || evento.source !== referencia) return false;
    var dados = evento.data;
    return !!dados && typeof dados === "object" && dados.tipo === "contexto";
  }

  /**
   * Lê o `atendimento` da resposta de sessão. Fora do formato (estado desconhecido, `abre_em`
   * que não é data, `aviso` que não é texto não vazio), o campo inteiro é ignorado: nulo.
   */
  function lerAtendimento(bruto) {
    if (!bruto || typeof bruto !== "object") return null;
    if (ESTADOS_DO_ATENDIMENTO.indexOf(bruto.estado) === -1) return null;
    var abreEm = bruto.abre_em;
    if (abreEm !== null && (typeof abreEm !== "string" || isNaN(new Date(abreEm).getTime()))) {
      return null;
    }
    var aviso = bruto.aviso;
    if (aviso !== null && (typeof aviso !== "string" || aviso.trim() === "")) return null;
    return { estado: bruto.estado, abreEm: abreEm, aviso: aviso };
  }

  function doisDigitos(numero) {
    return numero < 10 ? "0" + numero : String(numero);
  }

  /** Quando o atendimento volta, no relógio do aparelho. Sem data válida, o texto sem hora. */
  function textoDaVolta(abreEm) {
    var data = abreEm ? new Date(abreEm) : null;
    if (!data || isNaN(data.getTime())) return AVISO_FORA_SEM_VOLTA;
    return (
      "Estamos fora do horário de atendimento. Voltamos às " +
      doisDigitos(data.getHours()) +
      ":" +
      doisDigitos(data.getMinutes()) +
      " de " +
      doisDigitos(data.getDate()) +
      "/" +
      doisDigitos(data.getMonth() + 1) +
      " (no horário do seu aparelho)."
    );
  }

  /**
   * Monta a mensagem do visitante. Texto vazio e texto acima do limite são recusados. Se
   * `anterior` tem o mesmo texto (reenvio da mesma mensagem), reaproveita o mensagem_id.
   */
  function montarMensagem(texto, anterior) {
    var limpo = typeof texto === "string" ? texto.trim() : "";
    if (limpo === "") return { ok: false, motivo: "vazio" };
    if (limpo.length > LIMITE_TEXTO) return { ok: false, motivo: "longo" };
    var id = anterior && anterior.id && anterior.texto === limpo ? anterior.id : gerarUuid();
    return { ok: true, id: id, texto: limpo };
  }

  function gerarUuid() {
    if (typeof crypto !== "undefined" && crypto && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    var bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    var hex = "";
    for (var i = 0; i < 16; i++) {
      hex += (bytes[i] + 0x100).toString(16).slice(1);
      if (i === 3 || i === 5 || i === 7 || i === 9) hex += "-";
    }
    return hex;
  }

  function modoDaColeta(coleta, campo) {
    var modo = coleta && coleta[campo];
    return modo === "oculto" || modo === "obrigatorio" ? modo : "opcional";
  }

  /**
   * Confere o formulário de coleta. Campo oculto não entra. Obrigatório vazio recusa.
   * Telefone só em formato internacional, depois de tirar separadores. E-mail com formato.
   * `contato` leva só o que foi preenchido, ou fica nulo.
   */
  function validarColeta(valores, coleta) {
    var erros = {};
    var contato = {};
    CAMPOS.forEach(function (campo) {
      var modo = modoDaColeta(coleta, campo);
      if (modo === "oculto") return;
      var bruto = String(valores[campo] == null ? "" : valores[campo]).trim();
      var obrigatorio = modo === "obrigatorio";
      if (campo === "telefone") {
        var limpo = bruto.replace(SEPARADORES_DO_TELEFONE, "");
        if (limpo === "") {
          if (obrigatorio) erros[campo] = "Informe seu telefone.";
        } else if (!TELEFONE_INTERNACIONAL.test(limpo)) {
          erros[campo] =
            "Use o telefone com + e o código do país, por exemplo +55 11 99999-9999.";
        } else {
          contato.telefone = limpo;
        }
      } else if (campo === "email") {
        if (bruto === "") {
          if (obrigatorio) erros[campo] = "Informe seu e-mail.";
        } else if (!EMAIL.test(bruto) || bruto.length > LIMITES_COLETA.email) {
          erros[campo] = "E-mail em formato inválido.";
        } else {
          contato.email = bruto;
        }
      } else {
        if (bruto === "") {
          if (obrigatorio) erros[campo] = "Informe seu nome.";
        } else if (bruto.length > LIMITES_COLETA.nome) {
          erros[campo] = "Nome muito longo: máximo de 120 caracteres.";
        } else {
          contato.nome = bruto;
        }
      }
    });
    return {
      ok: Object.keys(erros).length === 0,
      erros: erros,
      contato: Object.keys(contato).length > 0 ? contato : null,
    };
  }

  /**
   * Lê o corpo de um `text/event-stream`. Junta pedaços partidos, separa eventos por linha em
   * branco, entrega cada evento uma vez e ignora comentários (linhas que começam com `:`).
   * Resolve quando o fluxo acaba; rejeita se a leitura falhar.
   */
  function lerEventos(leitor, aoEvento) {
    var decodificador = new TextDecoder();
    var pendente = "";

    function despachar(bloco) {
      var nome = "message";
      var dados = [];
      var temDados = false;
      bloco.split("\n").forEach(function (linha) {
        if (linha === "" || linha.charAt(0) === ":") return;
        var dois = linha.indexOf(":");
        var campo = dois === -1 ? linha : linha.slice(0, dois);
        var valor = dois === -1 ? "" : linha.slice(dois + 1);
        if (valor.charAt(0) === " ") valor = valor.slice(1);
        if (campo === "event") nome = valor;
        else if (campo === "data") {
          dados.push(valor);
          temDados = true;
        }
      });
      if (temDados) aoEvento({ evento: nome, dados: dados.join("\n") });
    }

    function passo() {
      return leitor.read().then(function (lido) {
        if (lido.done) return undefined;
        var pedaco =
          typeof lido.value === "string"
            ? lido.value
            : decodificador.decode(lido.value, { stream: true });
        pendente = (pendente + pedaco).replace(/\r\n/g, "\n");
        var fim = pendente.indexOf("\n\n");
        while (fim !== -1) {
          var bloco = pendente.slice(0, fim);
          pendente = pendente.slice(fim + 2);
          despachar(bloco);
          fim = pendente.indexOf("\n\n");
        }
        return passo();
      });
    }

    return passo();
  }

  /* ---------- armazenamento do token (sempre dentro de try) ---------- */

  function armazenamentoDoNavegador() {
    try {
      return window.localStorage || null;
    } catch (erro) {
      return null;
    }
  }

  function lerTokenGuardado(arm, chave) {
    if (!arm) return null;
    try {
      var valor = arm.getItem(PREFIXO_TOKEN + chave);
      return typeof valor === "string" && valor !== "" ? valor : null;
    } catch (erro) {
      return null;
    }
  }

  function guardarTokenNo(arm, chave, token) {
    if (!arm) return;
    try {
      arm.setItem(PREFIXO_TOKEN + chave, token);
    } catch (erro) {
      // Sem armazenamento: a janela segue, só perde a continuidade.
    }
  }

  /** Apaga o token e a flag juntos: um token novo nunca herda a flag do anterior. */
  function apagarTokenNo(arm, chave) {
    if (!arm) return;
    try {
      arm.removeItem(PREFIXO_TOKEN + chave);
      arm.removeItem(chaveDaFlag(chave));
    } catch (erro) {
      // Sem armazenamento: nada a apagar.
    }
  }

  function apagarFlagIniciada(arm, chave) {
    if (!arm) return;
    try {
      arm.removeItem(chaveDaFlag(chave));
    } catch (erro) {
      // Sem armazenamento: nada a apagar.
    }
  }

  /** Marca de que o visitante já teve a primeira mensagem aceita pelo servidor. */
  function chaveDaFlag(chave) {
    return PREFIXO_TOKEN + chave + ":iniciada";
  }

  function lerFlagIniciada(arm, chave) {
    if (!arm) return false;
    try {
      return arm.getItem(chaveDaFlag(chave)) === "1";
    } catch (erro) {
      return false;
    }
  }

  function gravarFlagIniciada(arm, chave) {
    if (!arm) return;
    try {
      arm.setItem(chaveDaFlag(chave), "1");
    } catch (erro) {
      // Sem armazenamento: o aviso volta na próxima abertura, e só isso.
    }
  }

  /* ---------- DOM ---------- */

  function estilo(elemento, regras) {
    Object.keys(regras).forEach(function (nome) {
      elemento.style[nome] = regras[nome];
    });
  }

  function criar(doc, tag, classe, texto) {
    var elemento = doc.createElement(tag);
    if (classe) elemento.className = classe;
    if (texto !== undefined && texto !== null) elemento.textContent = texto;
    return elemento;
  }

  /** Um ícone de linha, 24 por 24, feito de nós de SVG. Decorativo: quem tem nome é o botão. */
  function criarIcone(doc, formas) {
    var svg = doc.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    formas.forEach(function (forma) {
      var no = doc.createElementNS(SVG_NS, forma[0] === "circle" ? "circle" : "path");
      if (forma[0] === "circle") {
        no.setAttribute("cx", String(forma[1]));
        no.setAttribute("cy", String(forma[2]));
        no.setAttribute("r", String(forma[3]));
      } else {
        no.setAttribute("d", forma[1]);
      }
      svg.appendChild(no);
    });
    return svg;
  }

  function botaoPrimario(doc, texto) {
    var botao = criar(doc, "button", null, texto);
    botao.type = "button";
    estilo(botao, ESTILO_BOTAO);
    return botao;
  }

  /** Contorno de foco posto à mão: o botão tem cor de fundo, e o contorno padrão some nela. */
  function focoVisivel(botao) {
    botao.addEventListener("focus", function () {
      botao.style.outline = "3px solid #93c5fd";
      botao.style.outlineOffset = "2px";
    });
    botao.addEventListener("blur", function () {
      botao.style.outline = "";
      botao.style.outlineOffset = "";
    });
  }

  /** O visitante pediu menos movimento? Sem `matchMedia`, não. */
  function movimentoReduzido(janela) {
    try {
      return !!(
        janela &&
        typeof janela.matchMedia === "function" &&
        janela.matchMedia("(prefers-reduced-motion: reduce)").matches
      );
    } catch (erro) {
      return false;
    }
  }

  function horaLocal(em) {
    var data = em ? new Date(em) : new Date();
    if (isNaN(data.getTime())) return "";
    return data.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  }

  /**
   * Põe o texto de uma mensagem RECEBIDA no parágrafo, com os endereços http(s) clicáveis. Tudo
   * por nó de DOM: o texto entra como nó de texto e o link como `<a>` com `href` posto por
   * atributo, então nada do que o servidor mandou é lido como HTML. Sem endereço no texto, o
   * parágrafo fica com um nó de texto só, como sempre foi.
   */
  function preencherComLinks(doc, paragrafo, texto) {
    var partes = partesComLinks(texto);
    var temLink = partes.some(function (parte) {
      return parte.tipo === "link";
    });
    if (!temLink) {
      paragrafo.textContent = texto;
      return;
    }
    paragrafo.textContent = "";
    partes.forEach(function (parte) {
      if (parte.tipo !== "link") {
        paragrafo.appendChild(doc.createTextNode(parte.valor));
        return;
      }
      var link = criar(doc, "a", "msg-link", parte.valor);
      link.setAttribute("href", parte.valor);
      link.setAttribute("target", "_blank");
      // noopener e noreferrer: a página aberta não alcança a janela nem sabe de onde veio.
      // nofollow: o endereço veio de uma conversa, não é recomendação do site.
      link.setAttribute("rel", "noopener noreferrer nofollow");
      estilo(link, { color: "inherit", textDecoration: "underline", wordBreak: "break-all" });
      paragrafo.appendChild(link);
    });
  }

  function criarLinha(doc, tipo, texto, hora) {
    var linha = criar(doc, "div", "msg msg-" + tipo, null);
    estilo(linha, tipo === "visitante" ? ESTILO_VISITANTE : ESTILO_ATENDENTE);
    linha.style.whiteSpace = "pre-wrap";
    var p = criar(doc, "p", "msg-texto", null);
    // Link só no que a janela RECEBE (resposta, saudação, avisos). O que o visitante digita
    // segue como texto puro.
    if (tipo === "atendente") preencherComLinks(doc, p, texto);
    else p.textContent = texto;
    estilo(p, { margin: "0", whiteSpace: "pre-wrap", wordBreak: "break-word" });
    linha.appendChild(p);
    if (hora) {
      var span = criar(doc, "span", "msg-hora", hora);
      estilo(span, { fontSize: ".7rem", color: "#6b7280" });
      linha.appendChild(span);
    }
    return linha;
  }

  /**
   * O anexo dentro da linha da resposta. Imagem: `img` com alt e tamanho máximo, dentro de um
   * link que abre o arquivo em outra aba. Documento: link "Abrir / baixar" com o nome. Tudo por
   * propriedade do DOM (src, href, textContent), nunca por HTML montado.
   */
  function criarAnexo(doc, anexo) {
    var link = criar(doc, "a", "msg-anexo", null);
    link.href = anexo.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    if (anexo.tipo === "imagem") {
      var img = criar(doc, "img", "msg-imagem", null);
      img.src = anexo.url;
      img.alt = anexo.nome || TEXTO_IMAGEM_SEM_NOME;
      img.loading = "lazy";
      estilo(img, { display: "block", maxWidth: "100%", maxHeight: "240px", borderRadius: "8px" });
      link.appendChild(img);
      return link;
    }
    link.textContent = TEXTO_ABRIR + (anexo.nome || TEXTO_DOCUMENTO_SEM_NOME);
    estilo(link, { display: "inline-block", color: "inherit", fontWeight: "600", wordBreak: "break-word" });
    return link;
  }

  function montarInterface(doc) {
    var app = doc.getElementById("webchat-app");
    var main = doc.getElementById("webchat-mensagens");
    var form = doc.getElementById("webchat-form");
    var texto = doc.getElementById("webchat-texto");
    var enviar = doc.getElementById("webchat-enviar");
    var configNo = doc.getElementById("webchat-config");
    if (!app || !main || !form || !texto || !enviar || !configNo) return null;
    var rodape = form.parentNode;
    var aviso = rodape ? rodape.querySelector(".aviso") : null;
    var cabecalho = app.querySelector(".cabecalho");
    if (!rodape || !aviso || !cabecalho) return null;

    var passo = criar(doc, "div", "passo", null);
    app.insertBefore(passo, rodape);
    // Fora do rodapé: o status (reconexão, erro de envio) precisa aparecer também no aviso e na coleta.
    var status = criar(doc, "p", null, "");
    status.setAttribute("role", "status");
    estilo(status, { margin: "0 .8rem", fontSize: ".75rem", color: "#4b5563", minHeight: "0" });
    app.insertBefore(status, passo);

    return {
      app: app,
      main: main,
      rodape: rodape,
      form: form,
      texto: texto,
      enviar: enviar,
      configNo: configNo,
      cabecalho: cabecalho,
      aviso: aviso,
      passo: passo,
      status: status,
      marca: cabecalho.querySelector(".marca strong"),
    };
  }

  /** `/chat/<chave>` com ou sem barra final. Chave fora do formato: null. */
  function chaveDoCaminho(caminho) {
    var texto = String(caminho || "");
    if (texto.length > 1 && texto.charAt(texto.length - 1) === "/") texto = texto.slice(0, -1);
    var partes = texto.split("/");
    if (partes.length !== 3 || partes[0] !== "" || partes[1] !== "chat") return null;
    return CHAVE.test(partes[2]) ? partes[2] : null;
  }

  function lerConfig(no) {
    try {
      var valor = JSON.parse(no.textContent || "null");
      return valor && typeof valor === "object" ? valor : null;
    } catch (erro) {
      return null;
    }
  }

  /** Segundos do `Retry-After`, em milissegundos. Sem cabeçalho válido, um minuto. */
  function esperaDoRetryAfter(resp) {
    var valor =
      resp && resp.headers && typeof resp.headers.get === "function"
        ? parseInt(resp.headers.get("Retry-After"), 10)
        : NaN;
    return isFinite(valor) && valor >= 0 ? valor * 1000 : ESPERA_PADRAO_MS;
  }

  /* ---------- a janela ---------- */

  function iniciar(opcoes) {
    var o = opcoes || {};
    var doc = o.documento || document;
    var janela = o.janela || window;
    var pai = o.pai || window.parent;
    var fazerRequisicao =
      o.fetch ||
      function () {
        return window.fetch.apply(window, arguments);
      };
    var agendarDepois =
      o.agendar ||
      function (funcao, ms) {
        window.setTimeout(funcao, ms);
      };
    var armazenamento = "armazenamento" in o ? o.armazenamento : armazenamentoDoNavegador();
    // Recarregar a janela (o "recomeçar" do tema). Injetável: no teste não há navegação.
    var recarregar =
      o.recarregar ||
      function () {
        janela.location.reload();
      };
    var caminho = o.caminho !== undefined ? o.caminho : janela.location.pathname;

    var ui = montarInterface(doc);
    if (!ui) return null;

    var estado = {
      token: null,
      encerrado: false,
      conversa: false,
      primeiraEnviada: false,
      contato: null,
      enviando: false,
      ultimaFalha: null,
      tentativas: 0,
      contexto: null,
      fluxoIniciado: false,
      valoresColeta: null,
      // Nenhum envio deu 2xx nesta carga da janela: um 422 agora é o da primeira mensagem.
      cargaComEnvioOk: false,
      // Atendimento devolvido pela sessão (ou nulo). Cada aviso de horário sai uma vez por carga.
      atendimento: null,
      avisoForaMostrado: false,
      avisoSemAgenteMostrado: false,
    };
    var configLida = lerConfig(ui.configNo);
    var config = configLida || {};
    var chave = chaveDoCaminho(caminho);
    // Tema por canal: nulo quando a conexão não configurou nenhum. Nulo = a janela de sempre.
    var tema = config.tema && typeof config.tema === "object" ? config.tema : null;
    // Avatar: uma URL https em `config.avatar`. Com tema, ele aparece também ao lado dos balões.
    var temAvatar = typeof config.avatar === "string" && config.avatar.indexOf("https://") === 0;
    var avatarGrande = !!tema && tema.avatarGrande === true && temAvatar;
    // Atalhos da boas-vindas (tema): só os de ícone conhecido e rótulo de texto.
    var atalhos =
      tema && Array.isArray(tema.atalhos)
        ? tema.atalhos.filter(function (a) {
            return (
              a &&
              typeof a.rotulo === "string" &&
              a.rotulo.trim() !== "" &&
              Object.prototype.hasOwnProperty.call(ICONES_DE_ATALHO, a.icone)
            );
          })
        : [];
    var grupoDeAtalhos = null;
    var blocoDeBoasVindas = null;

    /**
     * Com tema, o desenho é da folha (`ESTILO_DO_TEMA`, em janela-html.ts): o elemento perde o
     * estilo embutido que este script pôs e ganha a classe. É o que deixa a folha mandar em
     * hover, foco e pseudo-elemento, que estilo embutido não alcança. Sem tema, nada muda.
     */
    function vestir(elemento, classe) {
      if (!tema) return elemento;
      elemento.removeAttribute("style");
      if (classe) elemento.className = elemento.className ? elemento.className + " " + classe : classe;
      return elemento;
    }

    /** A imagem do avatar, decorativa e pedida sem dizer de que página veio. */
    function imagemDoAvatar() {
      var imagem = criar(doc, "img", null, null);
      imagem.setAttribute("src", config.avatar);
      imagem.setAttribute("alt", "");
      imagem.setAttribute("referrerpolicy", "no-referrer");
      return imagem;
    }

    /** O avatar pequeno ao lado do balão do atendimento (tema, com avatar). */
    function criarMini() {
      var mini = criar(doc, "span", avatarGrande ? "mini mini-grande" : "mini", null);
      mini.setAttribute("aria-hidden", "true");
      mini.appendChild(imagemDoAvatar());
      return mini;
    }

    /** Põe um nó no fim da conversa, mantendo o indicador de digitação e as opções por último. */
    function adicionarNo(no) {
      ui.main.appendChild(no);
      if (digitando) ui.main.appendChild(digitando);
      if (grupoDeOpcoes) ui.main.appendChild(grupoDeOpcoes);
      ui.main.scrollTop = ui.main.scrollHeight;
    }
    var recebidos = {};
    var respostasRapidasMostradas = false;
    var containerRespostasRapidas = null;
    // Aberturas pelo botão: cada botão escolhe o agente que ABRE a conversa. Com elas, cada carga
    // da janela é um visitante novo (token e flag guardados não são reaproveitados).
    var aberturas = Array.isArray(config.aberturas)
      ? config.aberturas.filter(function (b) {
          return typeof b === "string" && b.trim() !== "";
        })
      : [];
    var comAberturas = aberturas.length > 0;
    var containerAberturas = null;
    // Botões de opção da última mensagem recebida (`separarOpcoes`). Um grupo por vez.
    var grupoDeOpcoes = null;
    var opcoesDaSaudacao = [];
    // A saudação ainda é a última coisa da conversa? Deixa de ser no primeiro envio ou resposta.
    var saudacaoEhAUltima = true;

    // Indicador de digitação (`metadata.webchat.mostrar_digitando`). Um por vez.
    var digitando = null;
    var geracaoDoDigitando = 0;

    function removerDigitando() {
      // Toda remoção vira a geração: o prazo de um indicador antigo não tira um mais novo.
      geracaoDoDigitando += 1;
      if (!digitando) return;
      digitando.remove();
      digitando = null;
    }

    /**
     * Três pontos no lugar onde a resposta vai aparecer, depois que o visitante envia. É da
     * janela, e não do servidor: ela não sabe se alguém está digitando. Só aparece com o
     * atendimento `aberto` (fora do horário ou sem agente, prometeria uma resposta que não vem).
     *
     * `aberto` quer dizer só isto: a conexão tem um agente publicado, não pausado, dentro do
     * horário dele (e a leitura que falha também vira `aberto`). NÃO diz se a IA vai responder
     * a ESTA conversa: ela pode estar pausada nesta conversa, com uma pessoa atendendo, com o
     * teto de respostas do visitante anônimo estourado ou sem crédito. A janela não tem como
     * saber de nenhum desses casos. Por isso o prazo é limitado (45 s) e o indicador some em
     * qualquer evento NOVO que chegue pelo fluxo, e não só numa resposta: melhor sumir cedo do
     * que prometer por muito tempo uma resposta que não vem. Só a mensagem que a janela já
     * desenhou não conta (ver `tratarEvento`).
     *
     * O texto "Digitando…" fica para o leitor de tela, anunciado sem interromper (`aria-live`
     * educado). A animação é do script, e não entra para quem pediu menos movimento.
     */
    function mostrarDigitando() {
      if (config.digitando !== true || estado.encerrado) return;
      var at = estado.atendimento;
      if (!at || at.estado !== "aberto") return;
      removerDigitando();
      var linha = criar(doc, "div", "msg msg-digitando", null);
      estilo(linha, ESTILO_ATENDENTE);
      estilo(linha, { position: "relative", display: "flex", alignItems: "center", gap: "4px" });
      vestir(linha, null);
      linha.setAttribute("aria-live", "polite");
      var falado = criar(doc, "span", "msg-digitando-texto", TEXTO_DIGITANDO);
      estilo(falado, {
        position: "absolute",
        width: "1px",
        height: "1px",
        overflow: "hidden",
        clip: "rect(0 0 0 0)",
        whiteSpace: "nowrap",
      });
      vestir(falado, null);
      linha.appendChild(falado);
      var parado = movimentoReduzido(janela);
      for (var i = 0; i < 3; i++) {
        var ponto = criar(doc, "span", "msg-digitando-ponto", null);
        ponto.setAttribute("aria-hidden", "true");
        estilo(ponto, {
          width: "6px",
          height: "6px",
          margin: "4px 0",
          borderRadius: "50%",
          background: "currentColor",
          opacity: ".5",
        });
        vestir(ponto, null);
        if (!parado && typeof ponto.animate === "function") {
          ponto.animate(
            tema
              ? [{ transform: "translateY(0)" }, { transform: "translateY(-4px)", offset: 0.3 }, { transform: "translateY(0)" }]
              : [{ opacity: 0.25 }, { opacity: 1 }, { opacity: 0.25 }],
            { duration: tema ? 1000 : 1200, iterations: Infinity, delay: i * (tema ? 150 : 200) },
          );
        }
        linha.appendChild(ponto);
      }
      // Com tema, o indicador vem na mesma fila dos balões, com o avatar pequeno ao lado.
      digitando = tema ? enfileirar(linha) : linha;
      ui.main.appendChild(digitando);
      if (grupoDeOpcoes) ui.main.appendChild(grupoDeOpcoes);
      ui.main.scrollTop = ui.main.scrollHeight;
      var minhaGeracao = geracaoDoDigitando;
      agendar(function () {
        if (geracaoDoDigitando === minhaGeracao) removerDigitando();
      }, TEMPO_MAXIMO_DIGITANDO_MS);
    }

    function removerOpcoes() {
      if (!grupoDeOpcoes) return;
      grupoDeOpcoes.remove();
      grupoDeOpcoes = null;
    }

    /**
     * Desenha os botões de opção logo abaixo do último balão. Botões de verdade, num grupo com
     * nome; o rótulo entra como texto. Sai o grupo anterior, se houver: só a ÚLTIMA mensagem
     * recebida tem botões.
     */
    function mostrarOpcoes(opcoes) {
      removerOpcoes();
      if (!opcoes || opcoes.length === 0) return;
      var grupo = criar(doc, "div", "opcoes", null);
      grupo.setAttribute("role", "group");
      grupo.setAttribute("aria-label", ROTULO_DO_GRUPO_DE_OPCOES);
      estilo(grupo, {
        display: "flex",
        flexWrap: "wrap",
        gap: ".4rem",
        alignSelf: "flex-start",
        maxWidth: "100%",
      });
      // Com tema, as pílulas ficam alinhadas ao balão (depois do avatar pequeno, quando há).
      vestir(grupo, temAvatar ? "com-mini" : null);
      opcoes.forEach(function (rotulo) {
        var btn = criar(doc, "button", "opcao", rotulo);
        btn.type = "button";
        estilo(btn, ESTILO_BOTAO);
        estilo(btn, { alignSelf: "auto", maxWidth: "100%", textAlign: "left", wordBreak: "break-word" });
        // Com tema o foco visível é da folha (`:focus-visible`); sem tema, é posto à mão.
        if (tema) vestir(btn, null);
        else focoVisivel(btn);
        btn.addEventListener("click", function () {
          escolherOpcao(rotulo);
        });
        grupo.appendChild(btn);
      });
      grupoDeOpcoes = grupo;
      // Chegou com um envio em voo: os botões nascem travados e soltam quando o envio termina.
      travarOpcoesDuranteOEnvio();
      ui.main.appendChild(grupo);
      ui.main.scrollTop = ui.main.scrollHeight;
    }

    /**
     * Com um envio em voo os botões ficam desabilitados, como o botão de enviar: a janela manda
     * uma mensagem por vez, e um clique que não pudesse virar envio sumiria sem efeito. Travado
     * à vista é melhor do que clique perdido.
     */
    function travarOpcoesDuranteOEnvio() {
      var travado = estado.enviando === true;
      [grupoDeOpcoes, grupoDeAtalhos].forEach(function (grupo) {
        if (!grupo) return;
        Array.prototype.forEach.call(grupo.querySelectorAll("button"), function (btn) {
          btn.disabled = travado;
          // Com tema, o desenho do botão travado é da folha (`:disabled`).
          if (!tema) estilo(btn, { opacity: travado ? ".6" : "", cursor: travado ? "default" : "pointer" });
        });
      });
    }

    function removerAtalhos() {
      if (!grupoDeAtalhos) return;
      grupoDeAtalhos.remove();
      grupoDeAtalhos = null;
    }

    /**
     * Os atalhos da boas-vindas (tema): cartões com ícone, em duas colunas, logo abaixo do bloco
     * de boas-vindas. O clique envia o rótulo como mensagem do visitante, pelo mesmo caminho dos
     * botões de opção. O ícone é desenhado por nó de SVG a partir do NOME que veio da
     * configuração; o rótulo entra como texto.
     *
     * `descricao` (opcional) é a segunda linha do cartão, só visual. `comResposta` marca o atalho
     * que tem resposta pronta no servidor: o clique manda também o ÍNDICE dele, e a resposta
     * volta no próprio envio (o texto dela nunca está na página).
     */
    // O índice do atalho com resposta pronta que está sendo enviado agora (só durante o clique).
    var atalhoEscolhido = null;

    function mostrarAtalhos() {
      if (grupoDeAtalhos || atalhos.length === 0) return;
      var grupo = criar(doc, "div", "atalhos", null);
      grupo.setAttribute("role", "group");
      grupo.setAttribute("aria-label", ROTULO_DO_GRUPO_DE_ATALHOS);
      atalhos.forEach(function (atalho) {
        var rotulo = atalho.rotulo.trim();
        var btn = criar(doc, "button", atalho.secundario === true ? "atalho atalho-secundario" : "atalho", null);
        btn.type = "button";
        if (atalho.secundario !== true) {
          var quadro = criar(doc, "span", "atalho-icone", null);
          quadro.appendChild(criarIcone(doc, ICONES_DE_ATALHO[atalho.icone]));
          btn.appendChild(quadro);
        }
        var descricao = typeof atalho.descricao === "string" ? atalho.descricao.trim() : "";
        if (descricao !== "") {
          var textos = criar(doc, "span", "atalho-textos", null);
          textos.appendChild(criar(doc, "span", "atalho-rotulo", rotulo));
          textos.appendChild(criar(doc, "span", "atalho-descricao", descricao));
          btn.appendChild(textos);
        } else {
          btn.appendChild(criar(doc, "span", "atalho-rotulo", rotulo));
        }
        // O índice é o da lista da configuração (a mesma que o servidor lê), não o da tela.
        var indice = atalho.comResposta === true ? tema.atalhos.indexOf(atalho) : -1;
        btn.addEventListener("click", function () {
          escolherOpcao(rotulo, indice);
        });
        grupo.appendChild(btn);
      });
      grupoDeAtalhos = grupo;
      travarOpcoesDuranteOEnvio();
      // Logo depois do bloco de boas-vindas, antes de qualquer mensagem.
      if (blocoDeBoasVindas && blocoDeBoasVindas.parentNode === ui.main) {
        ui.main.insertBefore(grupo, blocoDeBoasVindas.nextSibling);
      } else {
        ui.main.insertBefore(grupo, ui.main.firstChild);
      }
    }

    /**
     * Clique num botão de opção: o rótulo vai como mensagem do visitante, pelo MESMO caminho do
     * texto digitado e das respostas rápidas (`enviarDoCampo`), que também tira os botões. O que
     * o visitante já tinha digitado no campo é guardado e devolvido.
     *
     * `atalho` (só nos atalhos com resposta pronta) é o índice que acompanha a mensagem.
     */
    function escolherOpcao(rotulo, atalho) {
      // Sem como enviar agora, o clique não faz nada E os botões ficam onde estão.
      if (estado.enviando || estado.encerrado || !estado.conversa) return;
      var rascunho = ui.texto.value;
      ui.texto.value = rotulo;
      atalhoEscolhido = typeof atalho === "number" && atalho >= 0 ? atalho : null;
      enviarDoCampo();
      atalhoEscolhido = null;
      ui.texto.value = rascunho;
      // O botão clicado saiu da tela: o foco vai para o campo, e não se perde no documento.
      ui.texto.focus();
    }

    /** Os botões das aberturas. O texto digitado fica escondido até a conversa ser aberta. */
    function mostrarAberturas() {
      if (containerAberturas || estado.aberturaFeita) return;
      estilo(ui.form, { display: "none" });
      var container = criar(doc, "div", "aberturas", null);
      estilo(container, { display: "flex", flexDirection: "column", gap: ".4rem", margin: ".8rem 0" });
      var botoes = [];
      aberturas.forEach(function (rotulo, indice) {
        var btn = criar(doc, "button", null, rotulo);
        btn.type = "button";
        estilo(btn, ESTILO_BOTAO);
        vestir(btn, "opcao");
        btn.addEventListener("click", function () {
          abrirPeloBotao(indice, botoes);
        });
        botoes.push(btn);
        container.appendChild(btn);
      });
      vestir(container, "opcoes");
      containerAberturas = container;
      ui.rodape.insertBefore(container, ui.form);
    }

    function abrirPeloBotao(indice, botoes) {
      if (estado.encerrado || estado.aberturaFeita || estado.abrindo) return;
      estado.abrindo = true;
      botoes.forEach(function (b) {
        b.disabled = true;
      });
      mostrarStatus("Abrindo a conversa…");
      var corpo = { indice: indice, aceite: { versao: config.versaoDoAviso } };
      pedirJson(ROTA_ABERTURA, "POST", corpo, estado.token).then(
        function (r) {
          estado.abrindo = false;
          if (r.ok) {
            estado.aberturaFeita = true;
            if (containerAberturas) containerAberturas.remove();
            containerAberturas = null;
            // O campo só aparece quando a abertura do agente chega pelo fluxo: assim a
            // primeira fala do visitante fica DEPOIS dela na tela. Se o fluxo atrasar,
            // libera em 15 s para ninguém ficar sem campo.
            estado.aguardandoAbertura = true;
            // A rota devolve a abertura gravada: mostra já, sem esperar o fluxo (que a
            // traz depois e é ignorada pelo id). Sem ela, o fluxo ou o prazo liberam.
            var aberta = r.corpo && r.corpo.data ? r.corpo.data.mensagem : null;
            if (aberta && typeof aberta.id === "string" && typeof aberta.texto === "string") {
              if (recebidos[aberta.id] !== true) {
                recebidos[aberta.id] = true;
                mostrarResposta(aberta);
              }
              liberarCampoDaAbertura();
              return;
            }
            agendar(liberarCampoDaAbertura, 15000);
            return;
          }
          if (r.status === 401) {
            apagarToken();
            indisponivel();
            return;
          }
          if (r.status === 404) {
            indisponivel();
            return;
          }
          botoes.forEach(function (b) {
            b.disabled = false;
          });
          mostrarStatus(
            r.status === 429
              ? "Muitas tentativas em pouco tempo. Tente de novo em instantes."
              : "Não consegui abrir a conversa. Tente de novo.",
          );
        },
        function () {
          estado.abrindo = false;
          botoes.forEach(function (b) {
            b.disabled = false;
          });
          mostrarStatus("Sem conexão. Tente de novo.");
        },
      );
    }

    /** Mostra o campo de digitar depois que a abertura do agente aparece (ou no prazo). */
    function liberarCampoDaAbertura() {
      if (!estado.aguardandoAbertura) return;
      estado.aguardandoAbertura = false;
      mostrarStatus("");
      estilo(ui.form, { display: "flex" });
      ui.texto.focus();
    }

    /** Mostra os botões de respostas rápidas antes da primeira mensagem. */
    function mostrarRespostasRapidas() {
      if (respostasRapidasMostradas) return;
      if (estado.primeiraEnviada) return;
      var lista = config.respostasRapidas;
      if (!Array.isArray(lista) || lista.length === 0) return;
      respostasRapidasMostradas = true;
      var container = criar(doc, "div", null, null);
      estilo(container, { display: "flex", flexDirection: "column", gap: ".4rem", margin: ".8rem 0" });
      lista.forEach(function (texto) {
        var btn = criar(doc, "button", null, texto);
        btn.type = "button";
        estilo(btn, ESTILO_BOTAO);
        vestir(btn, "opcao");
        btn.addEventListener("click", function () {
          ui.texto.value = texto;
          enviarDoCampo();
          container.remove();
          respostasRapidasMostradas = false;
          containerRespostasRapidas = null;
        });
        container.appendChild(btn);
      });
      vestir(container, "opcoes");
      containerRespostasRapidas = container;
      ui.rodape.insertBefore(container, ui.form);
    }

    /** Remove a fileira de respostas rápidas após o primeiro envio. */
    function removerRespostasRapidas() {
      if (!containerRespostasRapidas) return;
      containerRespostasRapidas.remove();
      containerRespostasRapidas = null;
      respostasRapidasMostradas = false;
    }

    function agendar(funcao, ms) {
      if (!estado.encerrado) agendarDepois(funcao, ms);
    }

    function proximaEspera() {
      var espera = Math.min(ESPERA_INICIAL_MS * Math.pow(2, estado.tentativas), ESPERA_TETO_MS);
      estado.tentativas += 1;
      return espera;
    }

    function mostrarStatus(texto) {
      ui.status.textContent = texto || "";
    }

    function setReconectando(ligado) {
      mostrarStatus(ligado ? "Reconectando…" : "");
    }

    function atualizarControles() {
      ui.enviar.disabled = estado.enviando;
      travarOpcoesDuranteOEnvio();
    }

    function trocarToken(novo) {
      estado.token = novo;
      guardarTokenNo(armazenamento, chave, novo);
    }

    function apagarToken() {
      estado.token = null;
      apagarTokenNo(armazenamento, chave);
    }

    function requisitar(url, metodo, corpo, token) {
      var cabecalhos = {};
      if (corpo !== null) cabecalhos["Content-Type"] = "application/json";
      if (token) cabecalhos.Authorization = "Bearer " + token;
      return fazerRequisicao(url, {
        method: metodo,
        headers: cabecalhos,
        body: corpo !== null ? JSON.stringify(corpo) : undefined,
        credentials: "omit",
        cache: "no-store",
      });
    }

    /** Resposta lida como JSON, com o status e a espera do `Retry-After`. */
    function pedirJson(url, metodo, corpo, token) {
      return requisitar(url, metodo, corpo, token).then(function (resp) {
        var lido = typeof resp.json === "function" ? resp.json() : Promise.resolve(null);
        return Promise.resolve(lido)
          .catch(function () {
            return null;
          })
          .then(function (json) {
            return {
              status: resp.status,
              ok: resp.ok === true,
              corpo: json,
              esperaMs: esperaDoRetryAfter(resp),
            };
          });
      });
    }

    function mostrarPasso(comAviso) {
      ui.passo.textContent = "";
      estilo(ui.passo, { display: "block", padding: ".8rem", borderTop: "1px solid #e5e7eb" });
      if (comAviso) ui.passo.appendChild(ui.aviso);
    }

    function indisponivel() {
      if (estado.encerrado) return;
      estado.encerrado = true;
      removerDigitando();
      // Chat indisponível: nada mais pode ser enviado, então não sobra botão que prometa enviar.
      removerOpcoes();
      removerAtalhos();
      mostrarPasso(false);
      var aviso = criar(doc, "p", null, "Chat indisponível");
      aviso.setAttribute("role", "status");
      estilo(aviso, { margin: "0", color: "#4b5563" });
      ui.passo.appendChild(aviso);
      estilo(ui.rodape, { display: "none" });
    }

    /**
     * Com tema, cada balão vai numa "fila": o avatar pequeno (quando há avatar) e o balão, lado a
     * lado. O balão e o que este script pôs dentro dele perdem o estilo embutido: o desenho é da
     * folha. O estado do envio (`msg-estado`) fica como está, porque muda a cada tentativa.
     */
    function enfileirar(linha) {
      var doVisitante = linha.className.indexOf("msg-visitante") !== -1;
      linha.removeAttribute("style");
      Array.prototype.forEach.call(
        linha.querySelectorAll(".msg-texto, .msg-hora, .msg-anexo-indisponivel, .msg-imagem, .msg-link"),
        function (no) {
          no.removeAttribute("style");
        },
      );
      var fila = criar(doc, "div", "fila fila-" + (doVisitante ? "visitante" : "atendente"), null);
      if (!doVisitante && temAvatar) fila.appendChild(criarMini());
      fila.appendChild(linha);
      return fila;
    }

    function adicionarLinha(linha) {
      adicionarNo(tema ? enfileirar(linha) : linha);
    }

    function montarAviso() {
      var aviso = ui.aviso;
      aviso.textContent = "";
      var controlador = config.controlador && typeof config.controlador === "object" ? config.controlador : {};
      // Com tema o cabeçalho mostra o título do chat, e não a marca: o nome vem na configuração.
      var nomeDoTema = tema && typeof tema.nomeDoControlador === "string" ? tema.nomeDoControlador : "";
      var nome =
        typeof controlador.razaoSocial === "string" && controlador.razaoSocial !== ""
          ? controlador.razaoSocial
          : nomeDoTema || (ui.marca && ui.marca.textContent) || "o responsável por este site";
      aviso.appendChild(
        doc.createTextNode(
          "Ao enviar a primeira mensagem, você concorda com o tratamento dos seus dados por ",
        ),
      );
      aviso.appendChild(criar(doc, "strong", null, nome));
      aviso.appendChild(doc.createTextNode("."));
      var politica = controlador.politicaUrl;
      if (typeof politica === "string" && POLITICA_HTTP.test(politica)) {
        aviso.appendChild(doc.createTextNode(" "));
        var link = criar(doc, "a", null, "Política de privacidade");
        link.setAttribute("href", politica);
        link.setAttribute("target", "_blank");
        link.setAttribute("rel", "noopener noreferrer");
        aviso.appendChild(link);
      }
    }

    function temCamposDeColeta() {
      return CAMPOS.some(function (campo) {
        return modoDaColeta(config.coleta, campo) !== "oculto";
      });
    }

    /** O tema pediu aceite sem passo próprio, e não há campo de coleta a preencher antes? */
    function aceiteAoEnviar() {
      // Com aberturas pelo botão quem abre a conversa é o clique num agente, e o campo de texto
      // fica escondido até lá: sem o passo de aceite a primeira tela ficaria sem ação nenhuma.
      return !!tema && tema.aceiteAoEnviar === true && !temCamposDeColeta() && !comAberturas;
    }

    /* Passo 1: aviso e aceite. */
    function telaAceite() {
      estilo(ui.rodape, { display: "none" });
      mostrarPasso(true);
      var botao = botaoPrimario(doc, "Aceitar e continuar");
      botao.addEventListener("click", function () {
        if (temCamposDeColeta()) telaColeta();
        else telaConversa();
      });
      ui.passo.appendChild(botao);
      botao.focus();
    }

    /* Passo 2: coleta, só com os campos que não estão ocultos. */
    function telaColeta() {
      mostrarPasso(true);
      estilo(ui.rodape, { display: "none" });
      var anteriores = estado.valoresColeta || {};
      var campos = CAMPOS.filter(function (campo) {
        return modoDaColeta(config.coleta, campo) !== "oculto";
      });
      var formulario = criar(doc, "form", "coleta", null);
      formulario.setAttribute("novalidate", "");
      estilo(formulario, { display: "flex", flexDirection: "column", gap: ".5rem" });
      var entradas = {};
      var erros = {};

      campos.forEach(function (campo) {
        var modo = modoDaColeta(config.coleta, campo);
        var id = "webchat-coleta-" + campo;
        var rotulo = criar(
          doc,
          "label",
          null,
          ROTULOS[campo] + (modo === "obrigatorio" ? " (obrigatório)" : ""),
        );
        rotulo.setAttribute("for", id);
        var entrada = criar(doc, "input", null, null);
        entrada.id = id;
        entrada.name = campo;
        entrada.type = TIPOS[campo];
        entrada.setAttribute("autocomplete", AUTOCOMPLETE[campo]);
        entrada.maxLength = LIMITES_COLETA[campo];
        entrada.value = typeof anteriores[campo] === "string" ? anteriores[campo] : "";
        if (modo === "obrigatorio") entrada.setAttribute("aria-required", "true");
        var erro = criar(doc, "span", null, "");
        erro.id = id + "-erro";
        erro.setAttribute("role", "alert");
        entrada.setAttribute("aria-describedby", erro.id);
        estilo(erro, { color: "#b91c1c", fontSize: ".75rem" });
        entradas[campo] = entrada;
        erros[campo] = erro;
        var bloco = criar(doc, "div", null, null);
        bloco.appendChild(rotulo);
        bloco.appendChild(entrada);
        bloco.appendChild(erro);
        formulario.appendChild(bloco);
      });

      var continuar = botaoPrimario(doc, "Continuar");
      continuar.type = "submit";
      formulario.appendChild(continuar);

      formulario.addEventListener("submit", function (evento) {
        evento.preventDefault();
        var valores = {};
        campos.forEach(function (campo) {
          valores[campo] = entradas[campo].value;
        });
        estado.valoresColeta = valores;
        var resultado = validarColeta(valores, config.coleta);
        var primeiroComErro = null;
        campos.forEach(function (campo) {
          erros[campo].textContent = resultado.erros[campo] || "";
          if (resultado.erros[campo]) entradas[campo].setAttribute("aria-invalid", "true");
          else entradas[campo].removeAttribute("aria-invalid");
          if (resultado.erros[campo] && primeiroComErro === null) primeiroComErro = entradas[campo];
        });
        if (!resultado.ok) {
          if (primeiroComErro) primeiroComErro.focus();
          return;
        }
        estado.contato = resultado.contato;
        telaConversa();
      });

      ui.passo.appendChild(formulario);
      entradas[campos[0]].focus();
    }

    /* Passo 3: a conversa. Abre o fluxo de respostas. */
    function telaConversa() {
      estado.conversa = true;
      ui.passo.textContent = "";
      estilo(ui.passo, { display: "none" });
      // Com tema, o aviso de privacidade é a linha pequena DEBAIXO do campo; sem tema, fica acima.
      if (tema) ui.rodape.appendChild(ui.aviso);
      else ui.rodape.insertBefore(ui.aviso, ui.form);
      estilo(ui.rodape, { display: "block" });
      estilo(ui.form, { display: "flex" });
      mostrarStatus("");
      ui.texto.focus();
      // Quem ainda não começou a conversa e tem atalhos no tema vê os atalhos: eles tomam o lugar
      // das respostas rápidas e dos botões da saudação na primeira tela.
      // "Ainda não começou" inclui quem volta e não tem histórico para ver (conversa parada há
      // mais de um dia): a janela abre limpa, com boas-vindas e atalhos, e não vazia.
      var semConversaNaTela = !estado.primeiraEnviada || estado.semHistorico === true;
      var comAtalhos = atalhos.length > 0 && !comAberturas && saudacaoEhAUltima && semConversaNaTela;
      // Com aberturas, os botões de agente; sem elas, as respostas rápidas antes da primeira mensagem.
      if (comAberturas) mostrarAberturas();
      else if (comAtalhos) mostrarAtalhos();
      else if (atalhos.length === 0) mostrarRespostasRapidas();
      // Voltar à coleta (422 na primeira mensagem) passa de novo por aqui: o fluxo abre uma vez só.
      if (!estado.fluxoIniciado) {
        estado.fluxoIniciado = true;
        assinarRespostas();
      }
      mostrarAvisoDeForaDoHorario();
      // Botões pedidos pela saudação: só aqui, depois do aceite e da coleta, e só enquanto a
      // saudação ainda é a última coisa da conversa. Com aberturas, quem abre é o botão do agente.
      // E só para quem ainda não começou a conversa: quem volta com a marca "iniciada" já passou
      // por essa escolha, e não a vê de novo a cada recarga da página.
      if (saudacaoEhAUltima && !comAberturas && !grupoDeOpcoes && semConversaNaTela && atalhos.length === 0) {
        mostrarOpcoes(opcoesDaSaudacao);
      }
    }

    /** Fora do horário: uma linha de atendente por carga, com o aviso do agente ou o texto padrão. */
    function mostrarAvisoDeForaDoHorario() {
      var at = estado.atendimento;
      if (!at || at.estado !== "fechado" || estado.avisoForaMostrado) return;
      estado.avisoForaMostrado = true;
      var texto = at.aviso !== null ? at.aviso : textoDaVolta(at.abreEm);
      adicionarLinha(criarLinha(doc, "atendente", texto, ""));
    }

    /** Sem agente: depois da primeira mensagem aceita, uma linha de atendente por carga. */
    function mostrarAvisoSemAgente() {
      var at = estado.atendimento;
      if (!at || at.estado !== "sem_agente" || estado.avisoSemAgenteMostrado) return;
      estado.avisoSemAgenteMostrado = true;
      adicionarLinha(criarLinha(doc, "atendente", AVISO_SEM_AGENTE, ""));
    }

    /** 422 na primeira mensagem: volta à coleta com o que foi digitado, ou ao aviso se não há campos. */
    function voltarParaPreenchimento() {
      if (temCamposDeColeta()) telaColeta();
      else telaAceite();
    }

    function criarLinhaDoVisitante(m) {
      var linha = criarLinha(doc, "visitante", m.texto, horaLocal(null));
      var estadoEl = criar(doc, "span", "msg-estado", null);
      estilo(estadoEl, { display: "block", fontSize: ".7rem", textAlign: "right", marginTop: ".2rem" });
      estadoEl.addEventListener("click", function () {
        if (m.estado === "falhou") enviarMensagem(m);
      });
      estadoEl.addEventListener("keydown", function (evento) {
        if ((evento.key === "Enter" || evento.key === " ") && m.estado === "falhou") {
          evento.preventDefault();
          enviarMensagem(m);
        }
      });
      linha.appendChild(estadoEl);
      m.estadoEl = estadoEl;
      atualizarEstado(m);
      return linha;
    }

    function atualizarEstado(m) {
      var falhou = m.estado === "falhou";
      m.estadoEl.textContent =
        m.estado === "enviada"
          ? "enviada"
          : falhou
            ? "não enviada — tentar de novo"
            : "enviando";
      m.estadoEl.tabIndex = falhou ? 0 : -1;
      if (falhou) m.estadoEl.setAttribute("role", "button");
      else m.estadoEl.removeAttribute("role");
      estilo(m.estadoEl, {
        // Com tema o balão do visitante é colorido: o estado herda a cor dele, e o "enviada" some
        // (fica só o que pede atenção: enviando, ou não enviada).
        color: tema ? "inherit" : falhou ? "#b91c1c" : "#6b7280",
        cursor: falhou ? "pointer" : "default",
        textDecoration: falhou ? "underline" : "none",
      });
      if (tema) estilo(m.estadoEl, { display: m.estado === "enviada" ? "none" : "block" });
    }

    function enviarMensagem(m) {
      if (estado.enviando || estado.encerrado) return;
      estado.enviando = true;
      mostrarStatus("");
      m.estado = "enviando";
      atualizarEstado(m);
      atualizarControles();

      var corpo = { mensagem_id: m.id, texto: m.texto };
      if (!estado.primeiraEnviada) {
        corpo.aceite = { versao: config.versaoDoAviso };
        if (estado.contato) corpo.contato = estado.contato;
        var contexto = contextoParaEnvio(estado.contexto);
        if (contexto) corpo.contexto = contexto;
        // Atalho com resposta pronta: só o índice vai; o servidor tira o texto da configuração.
        if (typeof m.atalho === "number") corpo.atalho = m.atalho;
      }

      pedirJson(ROTA_MENSAGENS, "POST", corpo, estado.token).then(
        function (r) {
          estado.enviando = false;
          atualizarControles();
          if (r.ok) {
            m.estado = "enviada";
            atualizarEstado(m);
            estado.primeiraEnviada = true;
            estado.cargaComEnvioOk = true;
            // A resposta pronta do atalho volta no próprio envio: aparece já, sem "digitando" (não
            // há turno a esperar) e sem o aviso de "sem agente" (a resposta está na tela). O fluxo
            // traz a mesma linha depois, e ela é ignorada pelo id.
            var pronta = r.corpo && r.corpo.data ? r.corpo.data.resposta : null;
            var temPronta = !!pronta && typeof pronta.id === "string" && typeof pronta.texto === "string";
            if (!temPronta) {
              mostrarAvisoSemAgente();
              mostrarDigitando();
            }
            gravarFlagIniciada(armazenamento, chave);
            var novo = r.corpo && r.corpo.data && r.corpo.data.token_novo;
            if (typeof novo === "string" && novo !== "") trocarToken(novo);
            if (estado.ultimaFalha === m) estado.ultimaFalha = null;
            if (temPronta && recebidos[pronta.id] !== true) {
              recebidos[pronta.id] = true;
              mostrarResposta(pronta);
            }
            return;
          }
          m.estado = "falhou";
          atualizarEstado(m);
          estado.ultimaFalha = m;
          if (r.status === 401) {
            apagarToken();
            indisponivel();
            return;
          }
          if (r.status === 404) {
            indisponivel();
            return;
          }
          if (r.status === 422 && !estado.cargaComEnvioOk) {
            // Primeira mensagem da carga recusada: a flag (guardada ou não) não vale mais. Pede o
            // aceite de novo; o reenvio usa o mesmo mensagem_id (ultimaFalha).
            apagarFlagIniciada(armazenamento, chave);
            estado.primeiraEnviada = false;
            mostrarStatus("Confira os dados e tente de novo.");
            voltarParaPreenchimento();
            return;
          }
          if (r.status === 429) {
            mostrarStatus("Muitas mensagens em pouco tempo. Vou tentar de novo em instantes.");
            agendar(function () {
              if (m.estado === "falhou") enviarMensagem(m);
            }, r.esperaMs);
            return;
          }
          mostrarStatus(
            r.status === 422
              ? "Confira os dados e tente de novo."
              : "Não consegui enviar. Tente de novo.",
          );
        },
        function () {
          estado.enviando = false;
          atualizarControles();
          m.estado = "falhou";
          atualizarEstado(m);
          estado.ultimaFalha = m;
          mostrarStatus("Sem conexão. Tente de novo.");
        },
      );
    }

    function enviarDoCampo() {
      if (estado.enviando || estado.encerrado) return;
      var resultado = montarMensagem(ui.texto.value, estado.ultimaFalha);
      if (!resultado.ok) {
        mostrarStatus(
          resultado.motivo === "vazio"
            ? "Digite uma mensagem para enviar."
            : "A mensagem passou de " + LIMITE_TEXTO + " caracteres. Encurte o texto para enviar.",
        );
        return;
      }
      var m = estado.ultimaFalha && estado.ultimaFalha.id === resultado.id ? estado.ultimaFalha : null;
      if (!m) {
        m = { id: resultado.id, texto: resultado.texto, estado: "enviando" };
        m.linha = criarLinhaDoVisitante(m);
        adicionarLinha(m.linha);
      }
      if (atalhoEscolhido !== null) m.atalho = atalhoEscolhido;
      ui.texto.value = "";
      removerRespostasRapidas();
      // O visitante respondeu (clicando numa opção ou digitando outra coisa): os botões saem.
      saudacaoEhAUltima = false;
      removerOpcoes();
      removerAtalhos();
      enviarMensagem(m);
    }

    function mostrarResposta(dados) {
      // Chegou outra mensagem: os botões da anterior saem, e só os desta (se pedir) entram.
      saudacaoEhAUltima = false;
      removerOpcoes();
      removerDigitando();
      desenharResposta(dados, true);
      if (pai && typeof pai.postMessage === "function") pai.postMessage({ tipo: "resposta" }, "*");
    }

    /**
     * Desenha uma mensagem do atendimento: balão (ou balões e cartões, com tema), anexo e, se
     * `comOpcoes`, os botões que ela pede. É o mesmo desenho para a resposta que chega pelo fluxo
     * e para a que volta do histórico; no histórico, só a ÚLTIMA mensagem leva botões.
     */
    function desenharResposta(dados, comOpcoes) {
      var separado = separarOpcoes(dados.texto);
      // Com tema, a linha que é só um endereço vira cartão; o texto em volta segue em balões, na
      // ordem. Sem tema há um trecho só, o texto inteiro, e o desenho é o de sempre.
      var trechos = tema ? separarCartoes(separado.texto) : [{ tipo: "texto", valor: separado.texto }];
      var anexo = lerAnexo(dados.anexo);
      var extra = null;
      if (anexo) {
        extra = criarAnexo(doc, anexo);
      } else if (dados.anexo !== undefined || dados.anexo_indisponivel === true) {
        // O arquivo já não existe (retenção) ou não pôde ser assinado: diz, em vez de sumir.
        extra = criar(doc, "p", "msg-anexo-indisponivel", TEXTO_ANEXO_INDISPONIVEL);
        estilo(extra, { margin: "0", fontStyle: "italic", color: "#6b7280" });
      }
      var anexoPosto = false;
      trechos.forEach(function (trecho) {
        if (trecho.tipo === "cartao") {
          adicionarNo(criarCartao(trecho));
          return;
        }
        var linha = criarLinha(doc, "atendente", trecho.valor, horaLocal(dados.em));
        var texto = linha.querySelector(".msg-texto");
        // O anexo acompanha o primeiro trecho de texto.
        var comAnexo = extra !== null && !anexoPosto;
        if (comAnexo) {
          anexoPosto = true;
          linha.insertBefore(extra, texto);
          // Anexo sem legenda: sem parágrafo vazio embaixo.
          if (!trecho.valor && texto) linha.removeChild(texto);
        }
        // Mensagem só com botões (sem texto e sem anexo): sem balão vazio, só os botões.
        if (trecho.valor !== "" || comAnexo || (trechos.length === 1 && separado.opcoes.length === 0)) {
          adicionarLinha(linha);
        }
      });
      if (extra !== null && !anexoPosto) {
        // Só cartões no texto: o anexo vai num balão só dele.
        var soAnexo = criarLinha(doc, "atendente", "", horaLocal(dados.em));
        var vazio = soAnexo.querySelector(".msg-texto");
        soAnexo.insertBefore(extra, vazio);
        if (vazio) soAnexo.removeChild(vazio);
        adicionarLinha(soAnexo);
      }
      if (comOpcoes) mostrarOpcoes(separado.opcoes);
    }

    /**
     * Redesenha a conversa de quem volta (recarregou a página): pede o histórico com o token do
     * visitante e desenha as mensagens na ordem, antes de o fluxo de respostas abrir. Cada id
     * entra em `recebidos`, então a mensagem que o fluxo ainda trouxer não aparece duas vezes.
     *
     * Sem histórico (nenhuma mensagem, conversa parada há mais de um dia, ou a leitura falhou), a
     * janela marca `semHistorico` e abre limpa, com boas-vindas e atalhos. O histórico NÃO avisa a
     * bolha (não é resposta nova: não conta como não lida nem toca som).
     *
     * O passo seguinte (`depois`) roda SEMPRE, e uma vez só: com a resposta, com o erro (inclusive
     * 429) ou quando o prazo estoura. Quem volta nunca fica parado em "Conectando…" por causa do
     * histórico; a resposta que chegar depois do prazo é ignorada, e o que faltou vem pelo fluxo.
     */
    function carregarHistorico(depois) {
      var concluido = false;
      function seguir(lista) {
        if (concluido) return;
        concluido = true;
        try {
          desenharHistorico(lista);
        } catch (erro) {
          // Desenhar o que passou não pode segurar a conversa: segue com o que já está na tela.
        }
        depois();
      }
      agendarDepois(function () {
        seguir([]);
      }, PRAZO_DO_HISTORICO_MS);
      var pedido;
      try {
        pedido = pedirJson(ROTA_HISTORICO, "GET", null, estado.token);
      } catch (erro) {
        seguir([]);
        return;
      }
      pedido.then(
        function (r) {
          var dados = r && r.ok && r.corpo ? r.corpo.data : null;
          seguir(dados && Array.isArray(dados.mensagens) ? dados.mensagens : []);
        },
        function () {
          seguir([]);
        },
      );
    }

    function desenharHistorico(lista) {
      var validas = lista
        .filter(function (m) {
          return (
            m &&
            typeof m === "object" &&
            typeof m.id === "string" &&
            typeof m.texto === "string" &&
            (m.de === "visitante" || m.de === "atendimento")
          );
        })
        .slice(-LIMITE_DO_HISTORICO);
      if (validas.length === 0) {
        estado.semHistorico = true;
        return;
      }
      // Há conversa na tela: a saudação deixa de ser a última coisa, e os atalhos não entram.
      saudacaoEhAUltima = false;
      validas.forEach(function (m, indice) {
        if (recebidos[m.id] === true) return;
        recebidos[m.id] = true;
        if (m.de === "visitante") {
          // O que o visitante escreveu: texto puro, sem link e sem o estado de envio.
          adicionarLinha(criarLinha(doc, "visitante", m.texto, horaLocal(m.em)));
          return;
        }
        desenharResposta(m, indice === validas.length - 1);
      });
    }

    function tratarEvento(ev) {
      estado.tentativas = 0;
      var dados = null;
      if (ev.evento === "mensagem") {
        try {
          dados = JSON.parse(ev.dados);
        } catch (erro) {
          dados = null;
        }
      }
      // A mensagem que esta janela já desenhou não é novidade. O fluxo a repete de propósito a
      // cada reabertura (é assim que a resposta chega a todas as abas do visitante), e ela não
      // pode tirar o indicador de quem acabou de perguntar e ainda espera a resposta.
      var repetida = !!dados && typeof dados.id === "string" && recebidos[dados.id] === true;
      if (repetida) return;
      // Qualquer OUTRO evento do fluxo tira o indicador de digitação: resposta nova, ou um evento
      // de outro tipo que o servidor venha a mandar (mudança de atendimento, por exemplo).
      removerDigitando();
      if (ev.evento !== "mensagem") return;
      if (!dados || typeof dados.id !== "string" || typeof dados.texto !== "string") return;
      recebidos[dados.id] = true;
      mostrarResposta(dados);
      if (estado.aguardandoAbertura) liberarCampoDaAbertura();
    }

    /** Fluxo de respostas. Fechar em ~60 s é normal: reconecta sem alarde. Erro: espera crescente. */
    function assinarRespostas() {
      if (estado.encerrado) return;
      requisitar(ROTA_EVENTOS, "GET", null, estado.token)
        .then(function (resp) {
          if (resp.status === 401) {
            apagarToken();
            indisponivel();
            return undefined;
          }
          if (resp.status === 429) {
            agendar(assinarRespostas, esperaDoRetryAfter(resp));
            return undefined;
          }
          if (resp.status >= 400 && resp.status < 500) {
            indisponivel();
            return undefined;
          }
          if (!resp.ok || !resp.body || typeof resp.body.getReader !== "function") {
            throw new Error("eventos");
          }
          setReconectando(false);
          return lerEventos(resp.body.getReader(), tratarEvento).then(function () {
            estado.tentativas = 0;
            agendar(assinarRespostas, ESPERA_ENTRE_FLUXOS_MS);
          });
        })
        .catch(function () {
          if (estado.encerrado) return;
          setReconectando(true);
          agendar(assinarRespostas, proximaEspera());
        });
    }

    /** Sessão: abre a janela com o token guardado (se houver) e recebe um token novo. */
    function abrirSessao() {
      if (estado.encerrado) return;
      pedirJson(ROTA_SESSAO, "POST", { chave: chave }, estado.token)
        .then(function (r) {
          if (r.status === 429) {
            agendar(abrirSessao, r.esperaMs);
            return;
          }
          if (r.status >= 400 && r.status < 500) {
            if (r.status === 401) apagarToken();
            indisponivel();
            return;
          }
          var dados = r.corpo && r.corpo.data;
          if (!r.ok || !dados || typeof dados.token !== "string") throw new Error("sessao");
          trocarToken(dados.token);
          estado.atendimento = lerAtendimento(dados.atendimento);
          // Fora do horário, o ponto verde e a linha "Online" que o tema pôs sozinho somem: a
          // janela não diz o que não é verdade. O subtítulo escrito por quem configurou fica.
          if (estado.atendimento && estado.atendimento.estado === "fechado") {
            Array.prototype.forEach.call(
              ui.cabecalho.querySelectorAll(".online, .status-automatico"),
              function (no) {
                estilo(no, { display: "none" });
              },
            );
          }
          estado.tentativas = 0;
          setReconectando(false);
          // Visitante que já teve a primeira mensagem aceita (flag e token) vai direto à conversa.
          // Com `aceite_ao_enviar` e sem campo de coleta, também: não há passo de aceite, o aviso
          // fica à vista no rodapé e a PRIMEIRA mensagem leva o aceite (`enviarMensagem`), como
          // levaria depois do botão. Quem exige o aceite é o servidor, nos dois caminhos.
          // Quem volta tem a conversa redesenhada ANTES de a conversa abrir (e de o fluxo começar).
          if (estado.primeiraEnviada) carregarHistorico(telaConversa);
          else if (aceiteAoEnviar()) telaConversa();
          else telaAceite();
        })
        .catch(function () {
          if (estado.encerrado) return;
          setReconectando(true);
          agendar(abrirSessao, proximaEspera());
        });
    }

    /* ----- montagem ----- */

    montarAviso();

    // Avatar: se config.avatar é uma URL https, mostra um círculo no início do cabeçalho.
    if (temAvatar && !tema) {
      var imgAvatar = criar(doc, "img", null, null);
      imgAvatar.setAttribute("src", config.avatar);
      imgAvatar.setAttribute("alt", "");
      estilo(imgAvatar, { width: "28px", height: "28px", borderRadius: "50%", objectFit: "cover" });
      ui.cabecalho.insertBefore(imgAvatar, ui.cabecalho.firstChild);
    }
    if (temAvatar && tema) {
      // Com tema: círculo com anel claro. No tamanho grande a imagem "sai" do círculo por cima
      // (pensado para mascote de fundo transparente); no normal, preenche o círculo (foto).
      var avatarDoTema = criar(doc, "span", avatarGrande ? "avatar avatar-grande" : "avatar", null);
      avatarDoTema.appendChild(imagemDoAvatar());
      if (tema.online === true) {
        var pontoOnline = criar(doc, "i", "online", null);
        pontoOnline.setAttribute("aria-hidden", "true");
        avatarDoTema.appendChild(pontoOnline);
      }
      ui.cabecalho.insertBefore(avatarDoTema, ui.cabecalho.firstChild);
    }

    // Boas-vindas (tema): com avatar grande, com atalhos ou com título próprio.
    var comBoasVindas =
      !!tema &&
      (avatarGrande ||
        atalhos.length > 0 ||
        (typeof tema.boasVindasTitulo === "string" && tema.boasVindasTitulo !== ""));

    /**
     * Bloco de boas-vindas do tema: o avatar grande (quando há), o título e a saudação,
     * centralizados, no topo da conversa. O avatar pode ser um GIF; aqui não entra animação
     * nossa (não há como pausar um GIF, e quem pediu menos movimento não ganha mais um). Tudo
     * por nó de DOM, e o desenho é da folha do tema.
     */
    function criarBoasVindas(textoDaSaudacao) {
      var bloco = criar(doc, "div", "boas-vindas", null);
      if (avatarGrande) {
        var circulo = criar(doc, "span", "grande", null);
        var imagem = imagemDoAvatar();
        imagem.className = "boas-vindas-avatar";
        // Imagem que não carrega sai do bloco, com o círculo: título e saudação continuam.
        imagem.addEventListener("error", function () {
          circulo.remove();
        });
        circulo.appendChild(imagem);
        bloco.appendChild(circulo);
      }
      var tituloDoBloco =
        typeof tema.boasVindasTitulo === "string" && tema.boasVindasTitulo !== ""
          ? tema.boasVindasTitulo
          : typeof config.titulo === "string"
            ? config.titulo
            : "";
      if (tituloDoBloco !== "") bloco.appendChild(criar(doc, "p", "boas-vindas-titulo", tituloDoBloco));
      if (textoDaSaudacao !== "") {
        var texto = criar(doc, "p", "boas-vindas-texto", null);
        preencherComLinks(doc, texto, textoDaSaudacao);
        Array.prototype.forEach.call(texto.querySelectorAll("a"), function (link) {
          link.removeAttribute("style");
        });
        bloco.appendChild(texto);
      }
      return bloco;
    }

    /**
     * O cartão de um endereço que veio sozinho numa linha (tema). Título e caminho entram como
     * texto; o endereço já passou por `enderecoSeguro` e vai no `href` por atributo, com
     * `target` e `rel` como nos links do balão.
     */
    function criarCartao(cartao) {
      var no = criar(doc, "div", temAvatar ? "cartao com-mini" : "cartao", null);
      var texto = criar(doc, "div", "cartao-texto", null);
      texto.appendChild(criar(doc, "b", null, cartao.titulo));
      if (cartao.caminho !== "") texto.appendChild(doc.createTextNode(cartao.caminho));
      no.appendChild(texto);
      var botao = criar(
        doc,
        "a",
        cartao.whatsapp ? "cartao-botao cartao-whatsapp" : "cartao-botao",
        cartao.whatsapp ? TEXTO_CHAMAR_NO_WHATSAPP : TEXTO_ABRIR_LINK,
      );
      botao.setAttribute("href", cartao.endereco);
      botao.setAttribute("target", "_blank");
      botao.setAttribute("rel", "noopener noreferrer nofollow");
      // O nome do botão diz para onde ele leva: "Abrir" sozinho não distingue dois cartões.
      botao.setAttribute(
        "aria-label",
        (cartao.whatsapp ? TEXTO_CHAMAR_NO_WHATSAPP : TEXTO_ABRIR_LINK) + ": " + cartao.titulo,
      );
      no.appendChild(botao);
      return no;
    }

    ui.main.setAttribute("role", "log");
    estilo(ui.form, { display: "none" });
    estilo(ui.rodape, { display: "none" });

    function fecharJanela() {
      if (pai && typeof pai.postMessage === "function") pai.postMessage({ tipo: "fechar" }, "*");
    }

    // Confirmação do "recomeçar" (tema). Uma barra na própria janela, sem diálogo do navegador.
    var confirmacao = null;

    function fecharConfirmacao(devolverFoco) {
      if (!confirmacao) return;
      confirmacao.remove();
      confirmacao = null;
      if (devolverFoco && botaoRecomecar) botaoRecomecar.focus();
    }

    /**
     * Recomeçar: apaga o token e a marca "iniciada" do visitante e recarrega a janela, que volta
     * como a de um visitante novo (boas-vindas e atalhos de novo). É o mesmo que a janela já faz
     * a cada carga quando há aberturas. A conversa anterior continua no CRM; ela só deixa de
     * estar ligada a este navegador.
     */
    function recomecar() {
      apagarTokenNo(armazenamento, chave);
      apagarFlagIniciada(armazenamento, chave);
      estado.token = null;
      // Daqui em diante esta carga da janela não grava mais nada: um envio que ainda esteja em
      // voo, ao voltar, gravaria de novo o token e a marca "iniciada" que acabaram de ser
      // apagados, e a janela recarregada voltaria como o visitante antigo. Encerrada, ela também
      // não agenda reenvio nem reconexão.
      armazenamento = null;
      estado.encerrado = true;
      fecharConfirmacao(false);
      recarregar();
    }

    function pedirConfirmacaoDeRecomecar() {
      if (confirmacao) {
        fecharConfirmacao(true);
        return;
      }
      var barra = criar(doc, "div", "confirmar", null);
      barra.setAttribute("role", "group");
      barra.setAttribute("aria-label", TEXTO_RECOMECAR);
      barra.appendChild(criar(doc, "span", null, PERGUNTA_RECOMECAR));
      var sim = criar(doc, "button", "confirmar-sim", "Recomeçar");
      sim.type = "button";
      sim.addEventListener("click", recomecar);
      var nao = criar(doc, "button", "confirmar-nao", "Cancelar");
      nao.type = "button";
      nao.addEventListener("click", function () {
        fecharConfirmacao(true);
      });
      barra.appendChild(sim);
      barra.appendChild(nao);
      confirmacao = barra;
      // Logo abaixo do cabeçalho: é de lá que a pergunta veio.
      ui.app.insertBefore(barra, ui.cabecalho.nextSibling);
      nao.focus();
    }

    function botaoDeAcao(rotulo, formas, aoClicar) {
      var botao = criar(doc, "button", null, null);
      botao.type = "button";
      botao.setAttribute("aria-label", rotulo);
      botao.setAttribute("title", rotulo);
      botao.appendChild(criarIcone(doc, formas));
      botao.addEventListener("click", aoClicar);
      return botao;
    }

    var botaoRecomecar = null;
    if (tema) {
      // Com tema: dois botões de ícone à direita do cabeçalho. O de minimizar fala com a bolha,
      // então só existe quando há uma página em volta (a janela aberta direto não tem a quem pedir).
      var acoes = criar(doc, "div", "acoes", null);
      botaoRecomecar = botaoDeAcao(TEXTO_RECOMECAR, ICONE_RECOMECAR, pedirConfirmacaoDeRecomecar);
      acoes.appendChild(botaoRecomecar);
      if (pai && pai !== janela && typeof pai.postMessage === "function") {
        acoes.appendChild(botaoDeAcao(TEXTO_MINIMIZAR, ICONE_MINIMIZAR, fecharJanela));
      }
      ui.cabecalho.appendChild(acoes);
    } else {
      var fechar = criar(doc, "button", null, "×");
      fechar.type = "button";
      fechar.setAttribute("aria-label", "Fechar chat");
      estilo(fechar, {
        marginLeft: "auto",
        background: "transparent",
        border: "0",
        color: "inherit",
        font: "inherit",
        fontSize: "1.4rem",
        lineHeight: "1",
        padding: "0 .2rem",
        cursor: "pointer",
      });
      ui.cabecalho.appendChild(fechar);
      fechar.addEventListener("click", fecharJanela);
    }
    doc.addEventListener("keydown", function (evento) {
      if (evento.key !== "Escape" && evento.key !== "Esc") return;
      // Com a pergunta do "recomeçar" aberta, Esc responde a ela; senão, fecha a janela.
      if (confirmacao) fecharConfirmacao(true);
      else fecharJanela();
    });

    ui.form.addEventListener("submit", function (evento) {
      evento.preventDefault();
      enviarDoCampo();
    });
    ui.texto.addEventListener("keydown", function (evento) {
      if (evento.key === "Enter" && !evento.shiftKey && !evento.isComposing) {
        evento.preventDefault();
        enviarDoCampo();
      }
    });

    janela.addEventListener("message", function (evento) {
      if (aceitarMensagemDoPai(evento, pai)) estado.contexto = normalizarContexto(evento.data);
    });

    if (!configLida || !chave) {
      indisponivel();
      return { contexto: function () { return estado.contexto; } };
    }

    var textoDaSaudacao = "";
    if (config.saudacao) {
      // A saudação passa pelo mesmo recorte das respostas: os botões que ela pede só aparecem
      // quando a conversa abre (`telaConversa`), depois do aceite e da coleta.
      var saudacao = separarOpcoes(String(config.saudacao));
      opcoesDaSaudacao = saudacao.opcoes;
      textoDaSaudacao = saudacao.texto;
    }
    if (comBoasVindas) {
      // Com boas-vindas, a saudação vai no bloco, e não num balão.
      blocoDeBoasVindas = criarBoasVindas(textoDaSaudacao);
      ui.main.appendChild(blocoDeBoasVindas);
    } else if (textoDaSaudacao !== "") {
      adicionarLinha(criarLinha(doc, "atendente", textoDaSaudacao, ""));
    }

    mostrarPasso(false);
    ui.passo.appendChild(criar(doc, "p", null, "Conectando…"));

    if (comAberturas) {
      // Chat com aberturas: visitante novo a cada carga, com os botões de novo.
      apagarTokenNo(armazenamento, chave);
      apagarFlagIniciada(armazenamento, chave);
    }
    estado.token = lerTokenGuardado(armazenamento, chave);
    // Pula aviso e coleta só com a flag E com token: sem um dos dois, o aceite é pedido de novo.
    estado.primeiraEnviada = lerFlagIniciada(armazenamento, chave) && estado.token !== null;
    if (pai && typeof pai.postMessage === "function") pai.postMessage({ tipo: "pronto" }, "*");
    // Ajustes: autoAbrirSegundos e som (padrões 0 e false quando ausentes ou de tipo errado).
    var autoAbrir = config.autoAbrirSegundos;
    if (typeof autoAbrir !== "number" || autoAbrir % 1 !== 0 || autoAbrir < 0 || autoAbrir > 120) autoAbrir = 0;
    var som = typeof config.som === "boolean" ? config.som : false;
    if (pai && typeof pai.postMessage === "function") pai.postMessage({ tipo: "ajustes", autoAbrirSegundos: autoAbrir, som: som }, "*");
    // Com tema, avisa a bolha: é ela quem arredonda mais o quadro e suaviza a abertura. A
    // mensagem não leva dado nenhum, só o aviso.
    if (tema && pai && typeof pai.postMessage === "function") pai.postMessage({ tipo: "tema" }, "*");
    abrirSessao();

    return { contexto: function () { return estado.contexto; } };
  }

  /* ---------- exposição para teste, ou início no navegador ---------- */

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      aceitarMensagemDoPai: aceitarMensagemDoPai,
      montarMensagem: montarMensagem,
      lerEventos: lerEventos,
      lerAnexo: lerAnexo,
      validarColeta: validarColeta,
      normalizarContexto: normalizarContexto,
      partesComLinks: partesComLinks,
      separarOpcoes: separarOpcoes,
      separarCartoes: separarCartoes,
      ICONES_DE_ATALHO: Object.keys(ICONES_DE_ATALHO),
      iniciar: iniciar,
    };
  } else if (typeof document !== "undefined") {
    iniciar();
  }
})();

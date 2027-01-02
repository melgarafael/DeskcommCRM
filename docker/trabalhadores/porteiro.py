"""Porteiro: a única saída de rede do contêiner que roda o programa de IA, e o único que fala com o CRM.

8080: proxy CONNECT com lista fechada de domínios.
8081: /mcp (ferramentas do CRM), /codex (conta do ChatGPT), /modelo (chave de API, que fica no CRM) e
      /v1 (conversa com o iniciar.py: estado, próxima execução, sinal e fim).

O segredo da instalação, o token e a posse da execução vivem só na memória deste processo. Fora de uma
execução aberta, ou da janela em que a pessoa entra na conta, nada passa.
"""
import contextlib
import hashlib
import hmac
import http.client
import io
import ipaddress
import json
import os
import re
import select
import signal
import socket
import ssl
import sys
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

PROTOCOLO = "1"
ROTA_DO_APP = "/api/v1/trabalhadores/executor/"
DOMINIOS = {"claude_code": ("api.anthropic.com", "claude.ai", "platform.claude.com"), "codex": ("auth.openai.com",)}
CODEX_HOST = "chatgpt.com"
CODEX_ROTAS = {"/codex/models": ("GET", "/backend-api/codex/models"),
               "/codex/responses": ("POST", "/backend-api/codex/responses")}
MODELO_ROTAS = {"claude_code": ("/modelo/anthropic/v1/messages", "/modelo/anthropic/v1/messages/count_tokens"),
                "codex": ("/modelo/openai/v1/responses",)}
MOTIVOS = ("fornecedor_fora", "executor_caiu", "sem_login", "login_vencido", "conta_trocada", "limite_do_plano",
           "sem_chave", "sem_saldo", "sem_permissao", "erro_do_programa")
# Por que foi `erro_do_programa`. A lista é a mesma do CRM (lib/trabalhadores/contratos.ts), e fora dela nada passa.
CAUSAS = ("programa_nao_abriu", "faltou_memoria", "fechou_sozinho", "maximo_de_voltas", "recurso_bloqueado", "erro_declarado")
# O que a última resposta do fornecedor diz, quando ela passa por aqui.
MOTIVO_DA_SITUACAO = {"conta": {401: "login_vencido", 403: "sem_permissao", 429: "limite_do_plano"},
                      "chave": {401: "sem_chave", 402: "sem_saldo", 403: "sem_permissao", 429: "fornecedor_fora"}}
JANELA_DE_LOGIN = Path("/tmp/login")
LIGACAO = Path("/tmp/ligacao")  # de qual entrada na conta é o login de agora: o código é só dela
LETRAS_DO_CODIGO = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # 32, sem I, O, 0 e 1
SITUACAO = Path("/tmp/situacao.json")

PRAZO_CONEXAO = 10
PRAZO_CLIENTE = 60  # por escrita
PRAZO_ENTRADA = 30  # total, para cabeçalhos e corpo; e de novo para o aperto de mão do túnel
PRAZO_MODELO = 600  # silêncio máximo do modelo entre dois pedaços da resposta
PRAZO_FERRAMENTA = 300  # o mesmo teto da rota de ferramentas do CRM
PRAZO_TUNEL = 3900  # maior que os 60 min da execução mais longa
PRAZO_LOGIN = 1200
PRAZO_MAXIMO = 3900  # nenhuma execução passa disto, diga o CRM o que disser
FOLGA_DO_FIM = 120  # depois do prazo mais isto, o CRM já recolheu a execução sozinho
LIMITE_CONTROLE = 1 << 16
LIMITE_MCP = 1 << 20
LIMITE_CORPO = 8 << 20
LIMITE_OLA = 1 << 16
LIMITE_FERRAMENTAS = 500
LIMITE_PROFUNDIDADE = 4
# Simultâneas no proxy e no 8081. Não garante caber na memória: 16 corpos de 8 MB são 128 MB, e analisar um só,
# hostil, já passou de 200 MB. Se o contêiner estourar o limite, o porteiro cai e a rede fecha.
CONEXOES = (64, 16)

# Ferramenta de outro tipo (web_search, mcp, code_interpreter...) roda no fornecedor, que tem internet.
TIPOS_DE_FERRAMENTA = ("function", "custom", "namespace")
TIPOS_DA_ANTHROPIC = ("custom", "function")  # sem tipo também é do cliente
# O que a versão presa em VERSOES pede. As que ligam recurso no fornecedor (mcp, files, code execution) ficam fora.
BETAS = {"claude-code-20250219", "interleaved-thinking-2025-05-14", "context-management-2025-06-27",
         "per-turn-control-2026-07-01", "mid-conversation-tool-changes-2026-07-01", "thinking-token-count-2026-05-13",
         "effort-2025-11-24", "thinking-display-updates-2026-08-18", "token-counting-2024-11-01"}
# Campos de input com endereço que o fornecedor vai buscar.
CAMPOS_DE_ENDERECO = ("image_url", "file_url", "audio_url", "video_url", "server_url")
# O que pode ir na conversa, e o campo em que o conteúdo vem junto. Lista fechada: o que só cita algo guardado no fornecedor
# não passou por aqui, pode ser de outra conversa, e é cobrado inteiro. A mesma de lib/trabalhadores/executor-repasse-regras.ts;
# as duas passam pelos casos de tests/fixtures/trabalhadores-conteudo-do-modelo.json. Documento fica fora: não dá para saber quanto custa.
# "texto": pode ser vazio. "cheio": não pode. "blocos": texto, ou lista dos blocos de dentro.
ITENS_DA_OPENAI = {"message": {"content": "blocos"}, "reasoning": {"encrypted_content": "cheio"},
                   "function_call": {"name": "cheio", "arguments": "texto"}, "function_call_output": {"output": "blocos"},
                   "custom_tool_call": {"name": "cheio", "input": "texto"}, "custom_tool_call_output": {"output": "blocos"},
                   "additional_tools": {"tools": "lista"}}
BLOCOS_DA_OPENAI = {"input_text": {"text": "texto"}, "output_text": {"text": "texto"}, "refusal": {"refusal": "texto"},
                    "input_image": {"image_url": "imagem"}}
BLOCOS_DO_RESULTADO = {"text": {"text": "texto"}, "image": {"source": "imagem"}}
BLOCOS_DA_ANTHROPIC = {**BLOCOS_DO_RESULTADO, "thinking": {"thinking": "texto", "signature": "cheio"}, "redacted_thinking": {"data": "cheio"},
                       "tool_use": {"name": "cheio", "input": "objeto"}, "tool_result": {"content": "resultado"},
                       "tool_addition": {"tool": "ferramenta"}, "tool_removal": {"tool": "ferramenta"}}
# Random que marca um ServerHello como HelloRetryRequest (RFC 8446, 4.1.3)
PEDE_OUTRO_OLA = bytes.fromhex("cf21ad74e59a6111be1d8c021e65b891c2a211167abb8c5e079e09e2c8a8339c")

# Só estes cabeçalhos atravessam; o resto (Cookie, por exemplo) fica.
CAB_IDA = {"authorization", "chatgpt-account-id", "accept", "user-agent", "originator", "version",
           "openai-beta", "session_id", "session-id", "conversation_id", "thread_id", "thread-id", "x-client-request-id",
           "x-openai-internal-codex-responses-lite"}
CAB_IDA_APP = {"accept", "user-agent", "anthropic-version", "anthropic-beta", "openai-beta", "mcp-protocol-version"}
CAB_VOLTA = {"content-type", "retry-after", "x-request-id", "openai-model", "openai-processing-ms", "etag",
             "x-models-etag", "x-reasoning-included", "x-should-retry"}


class Recusado(Exception):
    """Recusa com motivo escrito por nós: pode ir para o registro e para a resposta."""

    def __init__(self, situacao, motivo, **campos):
        super().__init__(motivo)
        self.situacao, self.motivo, self.campos = situacao, motivo, campos


def resolver_dns(nome):
    return [r[4][0] for r in socket.getaddrinfo(nome, 443, type=socket.SOCK_STREAM)]


def conectar_ip(ip, porta):
    return socket.create_connection((ip, porta), PRAZO_CONEXAO)


def ip_publico(texto):
    ip = ipaddress.ip_address(texto)
    if ip.version == 6:
        # 2000::/3 deixa de fora loopback, link-local, ULA, site-local, multicast, IPv4 mapeado e NAT64
        return ip in ipaddress.ip_network("2000::/3") and ip.is_global and not ip.sixtofour and not ip.teredo
    return ip.is_global and not ip.is_multicast and not ip.is_reserved


class Entrada(io.RawIOBase):
    """Leitura de um soquete com prazo total: pingar um byte por vez não o renova."""

    def __init__(self, soquete, segundos):
        self.soquete, self.prazo = soquete, time.monotonic() + segundos

    def readable(self):
        return True

    def readinto(self, b):
        resta = self.prazo - time.monotonic()
        if resta <= 0:
            raise TimeoutError
        self.soquete.settimeout(resta)
        try:
            return self.soquete.recv_into(b)
        finally:
            self.soquete.settimeout(PRAZO_CLIENTE)


def ler_mensagem_tls(origem, lidos, basta, aceita_ccs=False):
    """Junta registros até `basta(mensagem)`. Tudo o que foi lido vai para `lidos`, mesmo em erro."""
    def exato(n):
        parte = b""
        while len(parte) < n:
            d = origem.read(n - len(parte))
            if not d:
                raise ValueError
            parte += d
            lidos.extend(d)
        return parte

    mensagem = b""
    while not basta(mensagem):
        cab = exato(5)
        tamanho = int.from_bytes(cab[3:5], "big")
        if not tamanho or len(lidos) + tamanho > LIMITE_OLA:
            raise ValueError
        corpo = exato(tamanho)
        if aceita_ccs and cab[0] == 20 and corpo == b"\x01" and not mensagem:
            aceita_ccs = False
            continue
        if cab[0] != 22:
            raise ValueError
        mensagem += corpo
    return mensagem


def nome_no_tls(origem, segundo=False):
    """Lê um ClientHello inteiro. Devolve (bytes lidos, nome pedido); nome None se não der para confiar nele."""
    lidos = bytearray()
    try:
        m = ler_mensagem_tls(origem, lidos, lambda m: len(m) >= 4 and len(m) >= 4 + int.from_bytes(m[1:4], "big"),
                             aceita_ccs=segundo)
        if m[0] != 1 or len(m) != 4 + int.from_bytes(m[1:4], "big"):
            raise ValueError
        pos = 4 + 2 + 32

        def campo(n):
            nonlocal pos
            inicio = pos + n
            fim = inicio + int.from_bytes(m[pos:inicio], "big")
            if fim > len(m) or inicio > len(m):
                raise ValueError
            pos = fim
            return m[inicio:fim]

        campo(1), campo(2), campo(1)  # sessão, cifras, compressão
        comeco = pos + 2
        campo(2)
        if pos != len(m):  # as extensões têm de acabar junto com a mensagem
            raise ValueError
        pos, extensoes = comeco, []
        while pos < len(m):
            pos += 2
            extensoes.append((int.from_bytes(m[pos - 2:pos], "big"), campo(2)))
        nomes = [v for t, v in extensoes if t == 0]
        # 0xFE0D é o ClientHello cifrado: o nome verdadeiro poderia estar escondido nele
        if len(nomes) != 1 or any(t == 0xFE0D for t, _ in extensoes):
            raise ValueError
        lista = nomes[0]
        nome = lista[5:]
        if lista[:5] != (len(nome) + 3).to_bytes(2, "big") + b"\0" + len(nome).to_bytes(2, "big"):
            raise ValueError
        return bytes(lidos), nome.decode("ascii", "backslashreplace")
    except ValueError:
        return bytes(lidos), None


def resposta_do_servidor(origem):
    """Lê o começo do ServerHello, ou o HelloRetryRequest inteiro. Devolve (bytes lidos, se pede outro ClientHello); None se não for um ServerHello."""
    def basta(m):
        # pela metade, o cliente não responderia ao pedido de outro ClientHello
        return len(m) >= 38 and (m[6:38] != PEDE_OUTRO_OLA or len(m) >= 4 + int.from_bytes(m[1:4], "big"))

    lidos = bytearray()
    try:
        m = ler_mensagem_tls(origem, lidos, basta)
        return bytes(lidos), m[6:38] == PEDE_OUTRO_OLA if m[0] == 2 else None
    except ValueError:
        return bytes(lidos), None


def sem_chave_repetida(pares):
    d = dict(pares)
    if len(d) != len(pares):
        raise ValueError
    return d


def ler_json(corpo):
    """JSON de fora. Qualquer defeito vira ValueError, sem o conteúdo na mensagem."""
    try:
        # chave repetida: o destino poderia ler um valor diferente do que registramos
        return json.loads(corpo.decode("utf-8"), object_pairs_hook=sem_chave_repetida)
    except (ValueError, RecursionError):
        raise ValueError("JSON inválido") from None


def nomes_de_ferramentas(itens, nomes, prefixo="", nivel=1):
    """Acrescenta a `nomes` cada ferramenta oferecida. Devolve se alguma roda fora do contêiner ou é ilegível."""
    if itens is None:
        return False
    if not isinstance(itens, list):
        raise ValueError("tools não é uma lista")
    if nivel > LIMITE_PROFUNDIDADE or len(nomes) + len(itens) > LIMITE_FERRAMENTAS:
        raise ValueError("ferramentas demais")
    proibida = False
    for f in itens:
        f = f if isinstance(f, dict) else {}
        tipo = f["type"][:50] if isinstance(f.get("type"), str) else "?"
        funcao = f["function"] if isinstance(f.get("function"), dict) else {}
        nome = "|".join(n[:100] for n in (f.get("name"), funcao.get("name")) if isinstance(n, str)) or "?"
        nomes.append(prefixo + (nome if tipo == "function" else f"{tipo}:{nome}"))
        proibida |= tipo not in TIPOS_DE_FERRAMENTA
        proibida |= nomes_de_ferramentas(f.get("tools"), nomes, f"{prefixo}{nome}/", nivel + 1)
    return proibida


def embutido(x, tipos, dentro=None):
    """Se `x`, um item da conversa ou um bloco, é de um tipo da lista e traz o próprio conteúdo."""
    if not isinstance(x, dict) or x.get("file_id") is not None:
        return False
    tipo = x.get("type", "message")
    campos = tipos.get(tipo) if isinstance(tipo, str) else None
    return campos is not None and all(vem_junto(x.get(c), como, dentro) for c, como in campos.items())


def vem_junto(v, como, dentro):
    if como in ("texto", "cheio"):
        return isinstance(v, str) and (como == "texto" or v != "")
    if como == "imagem":  # a da OpenAI é um endereço `data:`
        return v.get("type") == "base64" and isinstance(v.get("data"), str) if isinstance(v, dict) else \
            isinstance(v, str) and v.startswith("data:")
    if como == "objeto":
        return isinstance(v, dict)
    if como == "lista":
        return isinstance(v, list)
    if como == "ferramenta":  # o Claude Code oferece assim a que chegou atrasada; ela tem de estar em `tools` deste pedido
        return isinstance(v, dict) and v.get("type") == "tool_reference" and isinstance(v.get("name"), str)
    if como == "resultado":  # uma ferramenta pode não ter devolvido nada
        return v is None or vem_junto(v, "blocos", BLOCOS_DO_RESULTADO)
    return isinstance(v, str) or isinstance(v, list) and all(embutido(b, dentro) for b in v)


NAO_VEIO_JUNTO = "conteúdo que não veio no pedido"


def em_json(pedido):
    """Do tamanho que veio: o CRM conta os bytes, e `ç` escrito como `\\u00e7` pesa o triplo."""
    try:
        return json.dumps(pedido, ensure_ascii=False, separators=(",", ":")).encode()
    except UnicodeEncodeError:  # meio caractere, que só existe escapado
        return json.dumps(pedido).encode()


def conferir_pedido(corpo):
    """Devolve os nomes das ferramentas oferecidas ao modelo e o corpo que pode sair. Recusa o que faria o fornecedor sair por nós."""
    try:
        pedido = ler_json(corpo)
        if not isinstance(pedido, dict):
            raise ValueError
        entrada = pedido.get("input")
        nomes = []
        proibida = nomes_de_ferramentas(pedido.get("tools"), nomes)
        # Ferramentas também podem ser oferecidas no meio da conversa, em qualquer posição.
        endereco, executou = None, False
        pilha = [(entrada, "conteudo"), (pedido.get("tools"), "ferramenta")]
        while pilha:
            x, onde = pilha.pop()
            if isinstance(x, dict):
                # o Codex oferece o `exec` mesmo desligado; quem o chamou não segue
                executou |= x.get("type") == "custom_tool_call" and x.get("name") == "exec"
                # "ferramenta": as de dentro já foram contadas. "detalhe" (o que ela descreve): um `tools`
                # que não é lista é nome de parâmetro.
                if "tools" in x and (onde == "conteudo" or onde == "detalhe" and isinstance(x["tools"], list)):
                    proibida |= nomes_de_ferramentas(x["tools"], nomes)
                for campo in CAMPOS_DE_ENDERECO:
                    url = x.get(campo)
                    url = url.get("url") if isinstance(url, dict) else url
                    if isinstance(url, str) and not url.startswith("data:"):
                        endereco = campo
                resto = "conteudo" if onde == "conteudo" else "detalhe"
                pilha += [(v, "ferramenta" if k == "tools" and isinstance(v, list) else resto) for k, v in x.items()]
            elif isinstance(x, list):
                pilha += [(v, onde) for v in reversed(x)]
        escolha = pedido.get("tool_choice")
        if isinstance(escolha, dict):
            escolhidas = []
            if nomes_de_ferramentas(escolha.get("tools") if escolha.get("type") == "allowed_tools" else [escolha], escolhidas):
                proibida, nomes = True, escolhidas
    except ValueError:
        raise Recusado(400, "corpo não é um pedido JSON legível") from None
    if proibida:
        raise Recusado(403, "ferramenta que roda no fornecedor", ferramentas=nomes)
    # guardado na conta: pode trazer ferramentas próprias, e a conversa de lá não passa por aqui
    if any(pedido.get(c) is not None for c in ("prompt", "previous_response_id", "conversation")):
        raise Recusado(403, "pedido guardado no fornecedor", ferramentas=nomes)
    if executou:
        raise Recusado(403, "o modelo tentou executar código", ferramentas=nomes)
    if endereco:
        raise Recusado(403, "endereço para o fornecedor buscar: " + endereco, ferramentas=nomes)
    if not (entrada is None or isinstance(entrada, str)
            or isinstance(entrada, list) and all(embutido(i, ITENS_DA_OPENAI, BLOCOS_DA_OPENAI) for i in entrada)):
        raise Recusado(403, NAO_VEIO_JUNTO, ferramentas=nomes)
    # encurtada lá, a conversa custa menos agora e volta inteira depois
    if pedido.get("truncation") not in (None, "disabled") or pedido.get("context_management") not in (None, []):
        raise Recusado(403, "conversa encurtada pelo fornecedor", ferramentas=nomes)
    if pedido.get("store") is not False:  # sem dizer nada, ele guarda
        corpo = em_json({**pedido, "store": False})
    return nomes, corpo


def conferir_pedido_anthropic(corpo):
    """O mesmo, no formato da Anthropic: só ferramenta do cliente, e nenhum endereço ou arquivo de lá."""
    try:
        pedido = ler_json(corpo)
        ferramentas = pedido.get("tools", []) if isinstance(pedido, dict) else None
        if not isinstance(ferramentas, list) or not all(isinstance(f, dict) for f in ferramentas):
            raise ValueError
    except ValueError:
        raise Recusado(400, "corpo não é um pedido JSON legível") from None
    nomes = [str(f.get("name"))[:100] for f in ferramentas[:LIMITE_FERRAMENTAS]]
    if len(ferramentas) > LIMITE_FERRAMENTAS:
        raise Recusado(400, "ferramentas demais", ferramentas=nomes)
    if "mcp_servers" in pedido or "container" in pedido:
        raise Recusado(403, "recurso que roda no fornecedor", ferramentas=nomes)
    pilha = [pedido]
    while pilha:
        x = pilha.pop()
        if isinstance(x, dict):
            if isinstance(x.get("source"), dict) and x["source"].get("type") in ("url", "file"):
                raise Recusado(403, "endereço para o fornecedor buscar: source", ferramentas=nomes)
            # também podem ser oferecidas no meio da conversa
            if isinstance(x.get("tools"), list) and any(
                    not isinstance(f, dict) or f.get("type", "custom") not in TIPOS_DA_ANTHROPIC for f in x["tools"]):
                raise Recusado(403, "ferramenta que roda no fornecedor", ferramentas=nomes)
            pilha += x.values()
        elif isinstance(x, list):
            pilha += x
    mensagens = pedido.get("messages", [])
    if not vem_junto(pedido.get("system", ""), "blocos", {"text": {"text": "texto"}}) or not isinstance(mensagens, list) \
            or not all(isinstance(m, dict) and vem_junto(m.get("content"), "blocos", BLOCOS_DA_ANTHROPIC) for m in mensagens):
        raise Recusado(403, NAO_VEIO_JUNTO, ferramentas=nomes)
    oferecidas = {b["tool"]["name"] for m in mensagens if isinstance(m["content"], list) for b in m["content"] if b["type"] in ("tool_addition", "tool_removal")}
    if not oferecidas <= {f.get("name") for f in ferramentas if isinstance(f.get("name"), str)}:
        raise Recusado(403, NAO_VEIO_JUNTO, ferramentas=nomes)
    if "context_management" in pedido:  # opcional: o que ele tira da conta agora volta inteiro quando o pedido vem sem ele
        corpo = em_json({k: v for k, v in pedido.items() if k != "context_management"})
    return nomes, corpo


def sem_query(rota):
    return re.split(r"[?#]|%3f|%23", rota, maxsplit=1, flags=re.I)[0].rpartition("@")[2][:200]


def data_iso(texto):
    """Uma data de fora no formato do contrato (UTC, com Z), ou None."""
    try:
        d = datetime.fromisoformat(texto)
        d = d if d.tzinfo else d.replace(tzinfo=timezone.utc)
        return d.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    except (TypeError, ValueError, OverflowError):
        return None


def ler_uso(uso):
    """O consumo que o programa declarou. O custo não vem dele: numa conta, o que ele estima não é o que se paga."""
    if uso is None:
        return None
    campos = ("entrada", "entrada_em_cache", "saida")
    if not isinstance(uso, dict) or set(uso) != set(campos) \
            or any(type(uso[c]) is not int or not 0 <= uso[c] < 1 << 53 for c in campos):
        raise Recusado(400, "consumo fora do formato")
    return {**uso, "custo_microdolares": None}


class CrmFora(Exception):
    pass


class Passe:
    """O direito de sair pela rede: nasce com uma execução, ou com a pessoa entrando na conta. Cortar derruba tudo."""

    def __init__(self, modalidade, segundos, trabalho=None):
        self.modalidade, self.trabalho = modalidade, trabalho or {}
        self.prazo = time.monotonic() + segundos
        self.trava, self.soquetes, self.cortado = threading.Lock(), set(), False
        self.fim = threading.Event()
        self.motivo = self.uso = self.situacao = self.limite_ate = self.causa = self.numero = None

    def vale(self):
        return not self.cortado and time.monotonic() < self.prazo

    @contextlib.contextmanager
    def preso(self, soquete):
        """Enquanto dura, o corte alcança este soquete."""
        with self.trava:
            if not self.vale():
                raise Recusado(403, "sem execução aberta")
            self.soquetes.add(soquete)
        try:
            yield
        finally:
            with self.trava:
                self.soquetes.discard(soquete)

    def cortar(self):
        with self.trava:
            self.cortado = True
            for s in self.soquetes:
                with contextlib.suppress(OSError):
                    socket.socket.shutdown(s, socket.SHUT_RDWR)  # por baixo do TLS: outro fio pode estar lendo


class Porteiro:
    espera_por_trabalho, intervalo_de_busca = 25, 5
    intervalo_do_sinal, intervalo_do_estado = 30, 60
    espera_do_fim = 20

    def __init__(self, programa, app, segredo, versoes=("", ""), resolver=resolver_dns, conectar=conectar_ip,
                 contexto=None, conexoes=CONEXOES, dominios=None, saida=None, pasta=Path("/tmp"),
                 modalidades=("conta", "chave")):
        self.programa, self.segredo, self.modalidades = programa, segredo, modalidades
        self.app = urlsplit(app)
        self.versao_do_programa, self.versao_do_executor = versoes
        self.alvos = {f"{d}:443": d for d in dominios or DOMINIOS[programa]}
        self.codex, self.resolver, self.conectar = programa == "codex", resolver, conectar
        self.contexto = contexto or ssl.create_default_context()
        self.prazo_entrada, self.conexoes, self.saida = PRAZO_ENTRADA, conexoes, saida or sys.stdout
        self.janela, self.arquivo_situacao = pasta / JANELA_DE_LOGIN.name, pasta / SITUACAO.name
        self.arquivo_ligacao = pasta / LIGACAO.name
        self.trava, self.trava_registro, self.trava_analise = threading.Lock(), threading.Lock(), threading.Lock()
        self.trava_informe = threading.Lock()
        self.avisar = threading.Event()
        self.passe = self.passe_login = None
        self.estado = {"saudavel": False, "conta": None, "conta_valida_ate": None, "conta_resumo": None, "conta_sessao": None}
        self.controlador = self.pausa = self.crm = self.informado = None

    def servidores(self, endereco, porta_proxy, porta_http):
        return (Servidor((endereco, porta_proxy), Proxy, self, self.conexoes[0]),
                Servidor((endereco, porta_http), Interno, self, self.conexoes[1]))

    def registrar(self, **campos):
        """Uma linha por evento. Se não der para registrar, levanta: sem registro, nada passa."""
        linha = json.dumps({"quando": datetime.now(timezone.utc).isoformat(timespec="milliseconds"), **campos})
        with self.trava_registro:
            self.saida.write(linha + "\n")
            self.saida.flush()

    def abrir(self, nome):
        """Resolve uma vez, confere todos os IPs e conecta a um dos conferidos."""
        try:
            ips = self.resolver(nome)
        except (OSError, UnicodeError):
            raise Recusado(502, "nome não resolve") from None
        if not ips or not all(ip_publico(ip) for ip in ips):
            raise Recusado(403, "nome aponta para IP não público")
        for ip in sorted(ips, key=lambda i: ":" in i)[:4]:  # IPv4 primeiro: a rede de saída é só IPv4
            try:
                return self.conectar(ip, 443)
            except OSError:
                continue
        raise Recusado(502, "destino não atende")

    # ------------------------------------------------------------ passes
    def passe_para(self, *modalidades):
        with self.trava:
            if self.passe and self.passe.modalidade in modalidades and self.passe.vale():
                return self.passe
            if "login" in modalidades and (aberta := self.janela_aberta()):
                if not self.passe_login or self.passe_login.trabalho != aberta or not self.passe_login.vale():
                    self.passe_login = Passe("login", PRAZO_LOGIN, aberta)
                return self.passe_login
        raise Recusado(403, "sem execução aberta")

    def janela_aberta(self):
        """A janela é um arquivo que só o comando do servidor cria; daqui de dentro da rede ninguém a abre."""
        if "conta" not in self.modalidades:
            return None
        try:
            quando = self.janela.stat().st_mtime
        except FileNotFoundError:
            return None
        return {"quando": quando} if 0 <= time.time() - quando + 5 < PRAZO_LOGIN else None

    # ------------------------------------------------------------ CRM
    def cabecalhos_do_app(self):
        return {"Authorization": f"Bearer {self.segredo}", "X-Trabalhadores-Protocolo": PROTOCOLO,
                "Content-Type": "application/json"}

    def conexao_do_app(self, prazo):
        return http.client.HTTPConnection(self.app.hostname, self.app.port or 80, timeout=prazo)

    def chamar(self, rota, corpo):
        """Uma chamada do contrato. Tudo o que não for a resposta combinada é CRM fora do ar: nunca laço rápido."""
        conexao = self.conexao_do_app(PRAZO_CONEXAO)
        try:
            conexao.request("POST", ROTA_DO_APP + rota, json.dumps(corpo).encode(), self.cabecalhos_do_app())
            r = conexao.getresponse()
            texto = r.read(LIMITE_CORPO)
            dados = ler_json(texto) if r.status == 200 else None
            dados = dados.get("data", dados) if isinstance(dados, dict) else None
            if not isinstance(dados, dict):
                raise CrmFora(f"situação {r.status}")
        except (OSError, http.client.HTTPException, ValueError) as e:
            self.anotar_crm(False, type(e).__name__)
            raise CrmFora(type(e).__name__) from None
        except CrmFora as e:
            self.anotar_crm(False, str(e))
            raise
        finally:
            conexao.close()
        self.anotar_crm(True)
        return dados

    def anotar_crm(self, responde, motivo=None):
        if responde != self.crm:  # só a mudança: fora do ar a noite toda não enche o registro
            self.crm = responde
            self.registrar(evento="crm", situacao=int(responde), **({"motivo": motivo} if motivo else {}))

    def resumo(self, identidade):
        """Diz se é a mesma conta sem guardar qual é. A chave é o segredo da instalação: não dá para adivinhar por tentativa."""
        return hmac.new(self.segredo.encode(), f"{self.programa}:{identidade}".encode(), hashlib.sha256).hexdigest()

    def saudavel(self):
        return self.estado["saudavel"] and self.controlador is not None

    def conta(self):
        """A situação da conta agora. Uma pausa vale até a pessoa entrar de novo, ou até o limite do plano virar."""
        if self.pausa:
            situacao, ate, desde = self.pausa
            entrou = self.janela_aberta()
            if time.time() >= ate or entrou and entrou["quando"] > desde:
                self.pausa = None
            elif self.estado["conta"] == "conectada":
                return situacao
        vence = self.estado["conta_valida_ate"]
        if self.estado["conta"] == "conectada" and vence and datetime.fromisoformat(vence) <= datetime.now(timezone.utc):
            return "vencida"
        return self.estado["conta"]

    def informar(self):
        saudavel = self.saudavel()
        comum = {"programa": self.programa, "versao_do_programa": self.versao_do_programa if saudavel else None,
                 "versao_do_executor": self.versao_do_executor, "saudavel": saudavel}
        if "conta" in self.modalidades:
            with self.trava_informe:  # um aviso atrasado não pode chegar depois do novo
                estado = self.estado
                self.chamar("estado", {**comum, "modalidade": "conta", "conta": self.conta(),
                                       **{c: estado[c] for c in ("conta_valida_ate", "conta_resumo", "conta_sessao")}})
                self.informado = estado
        if "chave" in self.modalidades:
            self.chamar("estado", {**comum, "modalidade": "chave", "conta": None, "conta_valida_ate": None, "conta_resumo": None,
                                   "conta_sessao": None})

    def relogio(self):
        """Informa o estado, fecha a janela de login que acabou e deixa a situação legível para o comando do servidor."""
        proximo = 0
        while True:
            self.avisar.wait(1)
            if self.passe_login and not (self.janela_aberta() and self.passe_login.vale()):
                self.passe_login.cortar()
                self.passe_login = None
            if self.avisar.is_set() or time.monotonic() >= proximo:
                self.avisar.clear()
                proximo = time.monotonic() + self.intervalo_do_estado
                with contextlib.suppress(CrmFora):  # já está no registro, e volta no próximo minuto
                    self.informar()
            provisorio = self.arquivo_situacao.with_suffix(".tmp")
            provisorio.write_text(json.dumps({"crm": self.crm, "saudavel": self.saudavel(), "conta": self.conta(),
                                              "ocupado": self.passe is not None, "versao": self.versao_do_programa}))
            os.replace(provisorio, self.arquivo_situacao)

    # ------------------------------------------------------------ execução
    def reivindicar(self, modalidade):
        """Devolve o passe da execução recebida, ou None."""
        t = self.chamar("reivindicar", {"programa": self.programa, "modalidade": modalidade}).get("trabalho")
        if t is None:
            return None
        if not isinstance(t, dict) or not all(isinstance(t.get(c), str) for c in ("execucao_id", "posse_id")):
            raise CrmFora("trabalho ilegível")
        prazo = data_iso(t.get("prazo_em"))
        resta = datetime.fromisoformat(prazo).timestamp() - time.time() if prazo else 0
        passe = Passe(modalidade, min(resta, PRAZO_MAXIMO), t)
        ferramentas = t.get("ferramentas")
        certo = t.get("protocolo") == 1 and t.get("programa") == self.programa and t.get("modalidade") == modalidade \
            and resta > 0 and all(isinstance(t.get(c), str) and t[c] for c in ("token", "instrucoes", "pedido")) \
            and isinstance(t.get("modelo"), (str, type(None))) and isinstance(t.get("ponto"), (dict, type(None))) \
            and isinstance(t.get("conta_resumo"), (str, type(None))) \
            and isinstance(ferramentas, list) and all(isinstance(f, str) and re.fullmatch(r"[a-z0-9_]{1,64}", f) for f in ferramentas)
        with self.trava:
            self.passe = passe
        if not certo:
            passe.motivo = "erro_do_programa"
            passe.fim.set()
        self.registrar(evento="execucao", situacao=int(certo), execucao=t["execucao_id"], modalidade=modalidade)
        threading.Thread(target=self.vigiar, args=(passe,), daemon=True).start()
        return passe if certo else None

    def vigiar(self, passe):
        """Acompanha a execução até o fim e só devolve a vaga depois de cortar a rede."""
        ids = {c: passe.trabalho[c] for c in ("execucao_id", "posse_id")}
        sinal = time.monotonic() + self.intervalo_do_sinal
        while passe.vale() and not passe.fim.wait(0.2):
            if time.monotonic() >= sinal:
                sinal = time.monotonic() + self.intervalo_do_sinal
                try:
                    if self.chamar("sinal", {**ids, **self.uso_de(passe)}).get("ordem") != "continue":
                        break
                except CrmFora:
                    pass  # as ferramentas já não respondem; o prazo continua valendo
        # Se quem encerra somos nós, o que o programa reclamar depois do corte não é o motivo.
        encerrado_por_nos, motivo = not passe.fim.is_set(), self.motivo_final(passe)
        passe.cortar()
        passe.fim.wait(self.espera_do_fim)  # o programa morre quando o iniciar.py souber
        motivo = motivo if encerrado_por_nos else self.motivo_final(passe)
        volta = {}
        if passe.modalidade == "conta" and motivo in ("login_vencido", "limite_do_plano"):
            agora = time.time()
            conhecida = motivo == "limite_do_plano" and passe.limite_ate and agora < passe.limite_ate < agora + 8 * 86400
            if conhecida:
                volta = {"limite_ate": datetime.fromtimestamp(passe.limite_ate, timezone.utc).isoformat()}
            ate = float("inf") if motivo == "login_vencido" else passe.limite_ate if conhecida else agora + 3600
            self.pausa = ("vencida" if motivo == "login_vencido" else "limite_atingido", ate, agora)
        causa = {}
        if passe.causa and motivo == "erro_do_programa" and not encerrado_por_nos:
            # a última resposta ao pedido feito à IA, do fornecedor ou do CRM, que também recusa pedido
            recusado = passe.causa == "erro_declarado" and (passe.situacao or 0) >= 400
            causa = {"causa": passe.causa, "numero": passe.situacao if recusado else passe.numero}
        novos = {**volta, **causa}
        desiste = passe.prazo + FOLGA_DO_FIM
        situacao = "sem resposta"
        while True:
            try:
                situacao = str(self.chamar("encerrar", {**ids, "motivo": motivo, **novos, **self.uso_de(passe)}).get("situacao"))[:40]
                break
            except CrmFora as e:
                if novos and str(e) == "situação 422":  # um CRM de antes destes campos recusa o aviso inteiro
                    novos = {}
                    continue
                if time.monotonic() > desiste:
                    break
                time.sleep(self.intervalo_de_busca)
        with self.trava:
            self.passe = None
        self.registrar(evento="encerrada", situacao=0, execucao=ids["execucao_id"], motivo=motivo, resposta=situacao, **causa)
        self.avisar.set()

    @staticmethod
    def uso_de(passe):
        return {"uso": passe.uso} if passe.uso else {}

    @staticmethod
    def motivo_final(passe):
        if passe.motivo in (None, "erro_do_programa") and (passe.situacao or 0) >= 400:
            return MOTIVO_DA_SITUACAO[passe.modalidade].get(passe.situacao) \
                or ("fornecedor_fora" if passe.situacao >= 500 else "erro_do_programa")
        return passe.motivo

    def largar(self):
        """O contêiner vai parar: corta a rede e tenta devolver a vaga antes de sair."""
        if passe := self.passe:
            passe.motivo = passe.motivo or "executor_caiu"
            passe.cortar()
            passe.fim.set()
            prazo = time.monotonic() + 8
            while self.passe and time.monotonic() < prazo:
                time.sleep(0.1)


class Servidor(ThreadingHTTPServer):
    def __init__(self, endereco, tratador, porteiro, conexoes):
        self.porteiro, self.vagas = porteiro, threading.BoundedSemaphore(conexoes)
        super().__init__(endereco, tratador)

    def process_request(self, request, client_address):
        if not self.vagas.acquire(blocking=False):
            self.porteiro.registrar(evento="recusa", metodo="", dominio="", rota="", situacao=0, motivo="conexões demais")
            return self.shutdown_request(request)
        try:
            super().process_request(request, client_address)
        except BaseException:  # o fio não nasceu
            self.vagas.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.vagas.release()

    def handle_error(self, request, client_address):
        # o padrão imprime o traceback, e a mensagem de um erro pode trazer cabeçalho
        print("erro:", sys.exc_info()[0].__name__, file=sys.stderr, flush=True)


class Tratador(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = PRAZO_CLIENTE
    respondeu = False
    dominio = "porteiro"
    command = None

    def setup(self):
        super().setup()
        self.rfile.close()
        self.entrada = Entrada(self.connection, self.server.porteiro.prazo_entrada)
        self.rfile = io.BufferedReader(self.entrada) if self.rbufsize else self.entrada

    def __getattr__(self, nome):
        if nome.startswith("do_"):  # todo método, conhecido ou não, passa pela mesma porta
            return self.atender
        raise AttributeError(nome)

    def log_message(self, *args):
        pass

    def log_error(self, *args):  # a biblioteca só chama aqui quando o prazo vence nos cabeçalhos
        self.registrar("recusa", 0, rota="", motivo="prazo esgotado")

    def send_error(self, code, message=None, explain=None):
        self.request_version = "HTTP/1.1"  # em 0.9, o que a biblioteca supõe aqui, a resposta sai sem situação
        self.recusar(int(code), "pedido malformado", rota="")

    @property
    def alvo(self):
        # self.path não serve: a biblioteca troca "//" por "/"
        return self.requestline.split()[1]

    def registrar(self, evento, situacao, **campos):
        if "rota" not in campos:
            campos["rota"] = sem_query(self.alvo)
        self.server.porteiro.registrar(evento=evento, metodo=(self.command or "")[:20], dominio=self.dominio,
                                       situacao=situacao, **campos)

    def responder(self, situacao, corpo=b"", tipo="application/json", **cabecalhos):
        self.respondeu = True
        self.send_response(situacao)
        for k, v in {"Content-Type": tipo, "Content-Length": str(len(corpo)), "Connection": "close", **cabecalhos}.items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(corpo)

    def recusar(self, situacao, motivo, cabecalhos={}, **campos):
        self.registrar("recusa", situacao, motivo=motivo, **campos)
        try:
            self.responder(situacao, json.dumps({"erro": motivo}).encode(), **cabecalhos)
        except OSError:
            return  # já registrado; o cliente não esperou
        self.escoar()

    def escoar(self):
        """Descarta o que o cliente ainda mandou; sem isso ele recebe uma queda no lugar da resposta."""
        try:
            self.connection.shutdown(socket.SHUT_WR)
            self.connection.settimeout(0.5)
            prazo = time.monotonic() + 2
            while time.monotonic() < prazo and self.connection.recv(65536):
                pass
        except OSError:
            pass  # o desfecho já está no registro

    def atender(self):
        self.close_connection = True  # um pedido por conexão
        try:
            if self.request_version == "HTTP/0.9":
                return self.send_error(400)
            self.rotear()
        except Recusado as r:
            self.recusar(r.situacao, r.motivo, **r.campos)
        except TimeoutError:
            self.registrar("fim", 0, motivo="prazo esgotado")
        except ConnectionError:
            self.registrar("fim", 0, motivo="cliente saiu")
        except Exception as e:
            self.registrar("fim", 500, motivo="erro interno: " + type(e).__name__)
            if not self.respondeu:
                self.responder(500, b'{"erro": "erro interno"}')


class Proxy(Tratador):
    rbufsize = 0  # o que vier colado no CONNECT fica no soquete para o túnel

    def registrar(self, evento, situacao, **campos):
        # em CONNECT o alvo é "domínio:porta"; em "GET http://..." a rota não interessa, o domínio sim
        if "rota" not in campos:
            alvo = sem_query(re.sub(r"^\w+://", "", self.alvo))
            self.dominio, campos["rota"] = alvo.split("/")[0], ""
        super().registrar(evento, situacao, **campos)

    def rotear(self):
        porteiro = self.server.porteiro
        nome = porteiro.alvos.get(self.alvo) if self.command == "CONNECT" else None
        if nome is None:
            raise Recusado(403, "fora da lista")
        passe = porteiro.passe_para("conta", "login")
        with porteiro.abrir(nome) as destino, passe.preso(self.connection), passe.preso(destino):
            self.registrar("inicio", 200)
            self.respondeu = True
            self.wfile.write(b"HTTP/1.1 200 Connection established\r\n\r\n")
            # O nome no TLS decide a que site a borda entrega a conexão. Sem conferir, um domínio
            # liberado que mora numa borda compartilhada abre todos os vizinhos, chatgpt.com inclusive.
            # Vale também para o segundo ClientHello, que no TLS 1.3 o servidor pode pedir às claras.
            self.entrada.prazo = time.monotonic() + porteiro.prazo_entrada
            contas = [0, 0]
            for segundo in (False, True):
                ola, pedido = nome_no_tls(self.entrada, segundo)
                if pedido != nome:
                    if pedido is None:
                        self.registrar("recusa", 403, motivo="ClientHello fora do padrão")
                    else:
                        self.registrar("recusa", 403, motivo="nome no TLS diferente do pedido", nome_tls=pedido[:100])
                    return
                destino.sendall(ola)
                contas[0] += len(ola)
                if segundo:
                    break
                resta = self.entrada.prazo - time.monotonic()
                resposta, de_novo = resposta_do_servidor(Entrada(destino, resta))
                self.connection.sendall(resposta)
                contas[1] += len(resposta)
                if de_novo is None:
                    self.registrar("fim", 502, motivo="destino não respondeu com ServerHello",
                                   tamanho=contas[0], tamanho_resposta=contas[1])
                    return self.escoar()
                if not de_novo:
                    break
            for s in (self.connection, destino):
                s.settimeout(PRAZO_TUNEL)
            volta = threading.Thread(target=self.copiar, args=(destino, self.connection, contas, 1), daemon=True)
            volta.start()
            self.copiar(self.connection, destino, contas, 0)
            volta.join()
            self.registrar("fim", 200, tamanho=contas[0], tamanho_resposta=contas[1])

    @staticmethod
    def copiar(origem, destino, contas, i):
        try:
            while dados := origem.recv(65536):
                destino.sendall(dados)
                contas[i] += len(dados)
            destino.shutdown(socket.SHUT_WR)
        except OSError:  # um lado caiu: derruba os dois, para a outra cópia terminar
            for s in (origem, destino):
                try:
                    s.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass


class ConexaoCodex(http.client.HTTPSConnection):
    """Destino fixo, IP conferido, certificado conferido. http.client não segue redirecionamento."""

    def __init__(self, porteiro, destino=CODEX_HOST):
        super().__init__(destino, context=porteiro.contexto)
        self.porteiro = porteiro

    def connect(self):
        cru = self.porteiro.abrir(self.host)
        try:
            self.sock = self.porteiro.contexto.wrap_socket(cru, server_hostname=self.host)
        except BaseException:
            cru.close()
            raise
        self.sock.settimeout(PRAZO_MODELO)


class Interno(Tratador):
    def rotear(self):
        porteiro = self.server.porteiro
        rota, _, query = self.alvo.partition("?")
        if self.alvo == "/mcp":
            return self.mcp()
        if self.alvo in ("/v1/estado", "/v1/proxima", "/v1/sinal", "/v1/fim"):
            return self.controle(self.alvo[4:])
        if porteiro.codex and rota in CODEX_ROTAS and self.command == CODEX_ROTAS[rota][0]:
            if self.alvo == rota or (rota == "/codex/models" and re.fullmatch(r"[A-Za-z0-9._~%&=+-]*", query)):
                return self.pela_conta(CODEX_ROTAS[rota][1] + self.alvo[len(rota):])
        if rota in MODELO_ROTAS[porteiro.programa] and self.command == "POST" and query in ("", "beta=true"):
            return self.pela_chave(ROTA_DO_APP + rota[1:])
        raise Recusado(403, "rota fora da lista")

    def ler_corpo(self, limite):
        if self.headers.get("Transfer-Encoding"):
            raise Recusado(411, "corpo sem Content-Length")
        tamanhos = self.headers.get_all("Content-Length") or ["0"]
        if len(tamanhos) != 1 or not re.fullmatch(r"[0-9]{1,15}", tamanhos[0]):
            raise Recusado(400, "Content-Length inválido")
        n = int(tamanhos[0])
        if n > limite:
            raise Recusado(413, "corpo grande demais")
        corpo = self.rfile.read(n)
        if len(corpo) != n:
            raise ConnectionError
        return corpo

    # ------------------------------------------------------------ iniciar.py
    def controle(self, rota):
        """O outro lado é o contêiner do programa: nada do que ele diz abre porta, e nada de segredo vai para ele.

        Quem controla é uma conexão só, a do processo principal, aberta antes de o programa existir. Um programa
        que escapasse não toma o lugar dela, e quando ela cai o contêiner inteiro caiu junto.
        """
        porteiro = self.server.porteiro
        with porteiro.trava:
            if porteiro.controlador not in (None, self):
                raise Recusado(403, "outra conexão está no controle")
            porteiro.controlador = self
        if self.command != ("GET" if rota == "proxima" else "POST"):
            raise Recusado(405, "método errado")
        corpo = self.ler_corpo(LIMITE_CONTROLE)
        if rota == "proxima":
            self.proxima()
            return self.continuar()
        try:
            dados = ler_json(corpo)
        except ValueError:
            dados = None
        campos = {"estado": {"saudavel", "conta", "conta_valida_ate", "conta_id", "conta_sessao"}, "sinal": {"uso"},
                  "fim": {"motivo", "uso", "limite_ate"}}[rota]
        opcionais = {"causa", "numero"} if rota == "fim" else set()
        if not isinstance(dados, dict) or set(dados) - opcionais != campos:
            raise Recusado(400, "aviso fora do formato")
        if rota == "estado":
            conta_id, sessao = dados["conta_id"], dados["conta_sessao"]
            if type(dados["saudavel"]) is not bool or dados["conta"] not in (None, "conectada", "desconectada") \
                    or not (conta_id is None or isinstance(conta_id, str) and 0 < len(conta_id) <= 300) \
                    or not (sessao is None or isinstance(sessao, str) and re.fullmatch(r"[0-9a-f]{32}", sessao)):
                raise Recusado(400, "aviso fora do formato")
            antes = porteiro.estado
            resumo = porteiro.resumo(conta_id) if conta_id else \
                antes["conta_resumo"] if sessao and sessao == antes["conta_sessao"] else None
            porteiro.estado = {"saudavel": dados["saudavel"], "conta": dados["conta"], "conta_resumo": resumo,
                               "conta_sessao": sessao, "conta_valida_ate": data_iso(dados["conta_valida_ate"])}
            porteiro.arquivo_ligacao.write_text(sessao or "", encoding="ascii")
            porteiro.avisar.set()
            self.responder(200, b"{}", Connection="keep-alive")
            return self.continuar()
        uso = ler_uso(dados["uso"])
        passe = porteiro.passe
        if passe:
            passe.uso = uso or passe.uso
        if rota == "sinal":
            segue = passe is not None and passe.vale() and not passe.fim.is_set()
            self.responder(200, json.dumps({"ordem": "continue" if segue else "pare"}).encode(), Connection="keep-alive")
            return self.continuar()
        if dados["motivo"] is not None and dados["motivo"] not in MOTIVOS:
            raise Recusado(400, "aviso fora do formato")
        if passe and not passe.fim.is_set():
            passe.motivo = passe.motivo or dados["motivo"]
            passe.limite_ate = dados["limite_ate"] if type(dados["limite_ate"]) in (int, float) else None
            causa, n = dados.get("causa"), dados.get("numero")
            passe.causa = causa if causa in CAUSAS else None
            passe.numero = n if type(n) is int and 0 <= n <= 999 else None
            passe.fim.set()
        self.responder(200, b"{}", Connection="keep-alive")
        self.continuar()

    def continuar(self):
        self.close_connection, self.respondeu = False, False
        self.entrada.prazo = time.monotonic() + self.server.porteiro.prazo_entrada

    def finish(self):
        porteiro = self.server.porteiro
        with porteiro.trava:
            caiu = porteiro.controlador is self
            if caiu:
                porteiro.controlador = None
        if caiu:
            if (passe := porteiro.passe) and not passe.fim.is_set():
                passe.motivo = "executor_caiu"
                passe.fim.set()
            porteiro.avisar.set()
        super().finish()

    def proxima(self):
        """Espera uma execução. Só pede ao CRM com alguém do outro lado pronto para rodar."""
        porteiro = self.server.porteiro
        ate = time.monotonic() + porteiro.espera_por_trabalho
        while True:
            if select.select([self.connection], [], [], 0)[0]:
                raise ConnectionError  # foi embora: pedir agora seria pegar trabalho para ninguém
            passe = None
            if porteiro.passe is None and porteiro.estado["saudavel"]:
                with contextlib.suppress(CrmFora):
                    if "conta" in porteiro.modalidades and porteiro.conta() == "conectada":
                        if porteiro.informado is not porteiro.estado:  # o CRM confere o login de agora, não o de antes
                            porteiro.informar()
                        passe = porteiro.reivindicar("conta")
                    if "chave" in porteiro.modalidades and porteiro.passe is None:
                        passe = porteiro.reivindicar("chave")
            if passe:
                t = passe.trabalho
                return self.responder(200, json.dumps({
                    **{c: t[c] for c in ("modalidade", "modelo", "instrucoes", "pedido", "ferramentas", "ponto")},
                    "segundos": max(1, int(passe.prazo - time.monotonic()))}).encode(), Connection="keep-alive")
            if time.monotonic() >= ate:
                return self.responder(204, Connection="keep-alive")
            time.sleep(min(porteiro.intervalo_de_busca, max(0, ate - time.monotonic())))

    # ------------------------------------------------------------ modelo
    def cabecalhos_de_ida(self, nomes, prefixo=None):
        ida = {k: v for k, v in self.headers.items() if k.lower() in nomes or prefixo and k.lower().startswith(prefixo)}
        if any("\n" in v or "\r" in v for v in ida.values()):
            raise Recusado(400, "cabeçalho quebrado em linhas")
        return ida

    def pela_conta(self, caminho):
        porteiro, passe = self.server.porteiro, self.server.porteiro.passe_para("conta")
        corpo = self.ler_corpo(LIMITE_CORPO)
        campos = {}
        if self.command == "POST":
            campos["ferramentas"], corpo = self.conferir(corpo)
        elif corpo:
            raise Recusado(400, "GET com corpo")
        cabecalhos = self.cabecalhos_de_ida(CAB_IDA, "x-codex-")
        if self.command == "POST":
            cabecalhos["Content-Type"] = "application/json"  # o que conferimos foi JSON
        contas = self.headers.get_all("chatgpt-account-id") or []
        if len(contas) > 1:
            raise Recusado(400, "mais de uma conta no mesmo pedido")
        resumo = porteiro.resumo(contas[0]) if contas else None
        if resumo and resumo != porteiro.estado["conta_resumo"]:
            porteiro.estado = {**porteiro.estado, "conta_resumo": resumo}
        esperado = passe.trabalho.get("conta_resumo")
        if esperado and resumo != esperado and (resumo or self.command == "POST"):
            passe.motivo = "conta_trocada"
            passe.cortar()
            raise Recusado(403, "a conta não é a que foi ligada")
        self.dominio = CODEX_HOST
        self.repassar(passe, ConexaoCodex(porteiro), caminho, corpo, cabecalhos, campos)

    def pela_chave(self, caminho):
        """A chave está no CRM, que confere modelo, destino e gasto. Daqui sai só qual execução está pedindo."""
        porteiro, passe = self.server.porteiro, self.server.porteiro.passe_para("chave")
        corpo = self.ler_corpo(LIMITE_CORPO)
        nomes, corpo = self.conferir(corpo)
        campos = {"ferramentas": nomes}
        cabecalhos = {**self.cabecalhos_de_ida(CAB_IDA_APP), **porteiro.cabecalhos_do_app(),
                      "X-Execucao": passe.trabalho["execucao_id"], "X-Posse": passe.trabalho["posse_id"]}
        if beta := next((c for c in cabecalhos if c.lower() == "anthropic-beta"), None):
            cabecalhos[beta] = ",".join(b for b in (v.strip() for v in cabecalhos[beta].split(",")) if b in BETAS)
        self.dominio = "crm"
        self.repassar(passe, porteiro.conexao_do_app(PRAZO_MODELO), caminho, corpo, cabecalhos, campos)

    def repassar(self, passe, conexao, caminho, corpo, cabecalhos, campos):
        self.registrar("inicio", 0, tamanho=len(corpo), **campos)
        try:
            with passe.preso(self.connection):
                try:
                    conexao.connect()
                    with passe.preso(conexao.sock):
                        conexao.request(self.command, caminho, corpo or None, cabecalhos)
                        resposta = conexao.getresponse()
                        passe.situacao = resposta.status
                        if 300 <= resposta.status < 400:
                            raise Recusado(502, "destino redirecionou")
                        self.devolver(resposta, len(corpo))
                except (OSError, http.client.HTTPException) as e:
                    if self.respondeu:
                        raise
                    passe.situacao = 502
                    raise Recusado(502, "destino falhou: " + type(e).__name__) from None
        finally:
            conexao.close()

    def conferir(self, corpo):
        """Os nomes das ferramentas e o corpo que pode sair. Um por vez: analisado, um JSON hostil ocupa dezenas de vezes o próprio tamanho."""
        if self.headers.get("Content-Encoding", "identity").lower() != "identity":
            raise Recusado(415, "corpo comprimido: não dá para conferir as ferramentas")
        with self.server.porteiro.trava_analise:
            try:
                return (conferir_pedido if self.server.porteiro.codex else conferir_pedido_anthropic)(corpo)
            except Recusado as r:
                recusa = Recusado(r.situacao, r.motivo, **r.campos)
        raise recusa  # outra, porque a original segura o JSON inteiro na memória pelo traceback

    def devolver(self, resposta, tamanho):
        em_pedacos = self.request_version == "HTTP/1.1"
        total, motivo = 0, None
        try:
            self.respondeu = True
            self.send_response(resposta.status)
            for k, v in resposta.getheaders():
                if k.lower() in CAB_VOLTA or k.lower().startswith("x-codex-"):
                    self.send_header(k, v)
            if em_pedacos:
                self.send_header("Transfer-Encoding", "chunked")
            self.send_header("Connection", "close")
            self.end_headers()
            while True:
                try:
                    dados = resposta.read1(65536)
                except (OSError, http.client.HTTPException):
                    dados, motivo = b"", "destino caiu"
                if not dados:
                    break
                self.wfile.write(b"%x\r\n%s\r\n" % (len(dados), dados) if em_pedacos else dados)
                total += len(dados)
            if resposta.length:  # faltou parte do Content-Length prometido
                motivo = "destino caiu"
            if em_pedacos and not motivo:  # sem o fim, o cliente sabe que a resposta foi cortada
                self.wfile.write(b"0\r\n\r\n")
        except OSError:
            motivo = "cliente saiu"
        self.registrar("fim", resposta.status, tamanho=tamanho, tamanho_resposta=total,
                       **({"motivo": motivo} if motivo else {}))

    # ------------------------------------------------------------ ferramentas
    def mcp(self):
        porteiro = self.server.porteiro
        if self.command != "POST":
            return self.recusar(405, "use POST", {"Allow": "POST"})
        passe = porteiro.passe_para("conta", "chave")
        corpo = self.ler_corpo(LIMITE_MCP)
        campos = {}
        try:
            pedido = ler_json(corpo)
            if not isinstance(pedido["method"], str):
                raise TypeError
            campos["rpc"] = pedido["method"][:100]
            if pedido["method"] == "tools/call":
                nome = pedido["params"]["name"]
                if not isinstance(nome, str):
                    raise TypeError
                campos["ferramentas"] = [nome[:100]]
                if nome not in passe.trabalho["ferramentas"]:
                    raise Recusado(403, "ferramenta fora desta execução", **campos)
        except (ValueError, KeyError, TypeError):
            raise Recusado(400, "pedido de ferramenta ilegível") from None
        cabecalhos = {**self.cabecalhos_de_ida(CAB_IDA_APP), "Content-Type": "application/json",
                      "Authorization": f"Bearer {passe.trabalho['token']}"}
        self.dominio = "crm"
        self.registrar("mcp", 0, tamanho=len(corpo), **campos)
        with passe.preso(self.connection):
            while True:
                conexao = porteiro.conexao_do_app(PRAZO_FERRAMENTA)
                try:
                    conexao.connect()
                    with passe.preso(conexao.sock):
                        conexao.request("POST", "/api/mcp", corpo, cabecalhos)
                        resposta = conexao.getresponse()
                        # 429 é o único que se repete: o CRM garante que nada foi feito. Queda no meio, não.
                        espera = resposta.getheader("Retry-After") if resposta.status == 429 else None
                        if espera is None or not espera.isdigit() or time.monotonic() + int(espera) >= passe.prazo:
                            return self.devolver(resposta, len(corpo))
                except (OSError, http.client.HTTPException) as e:
                    if self.respondeu:
                        raise
                    raise Recusado(502, "o CRM não respondeu: " + type(e).__name__) from None
                finally:
                    conexao.close()
                fim = time.monotonic() + max(1, int(espera))
                while passe.vale() and time.monotonic() < fim:
                    time.sleep(0.1)


def codigo_de_ligar(segredo, programa, janela, sessao):
    """A mesma conta de lib/trabalhadores/contas-codigo.ts: prova ao CRM que quem o digita viu esta entrada na conta."""
    resumo = hmac.new(segredo.encode(), f"ligar-conta|{programa}|{janela}|{sessao}".encode(), hashlib.sha256).digest()
    return "".join(LETRAS_DO_CODIGO[b % 32] for b in resumo[:10])


def main():
    if sys.argv[1:] == ["codigo"]:
        segredo = os.environ.get("TRABALHADORES_SECRET", "")
        if len(segredo) < 32:
            raise SystemExit("falta o segredo desta instalação: rode o comando de ligar de novo")
        sessao = LIGACAO.read_text(encoding="ascii") if LIGACAO.is_file() else ""
        if not sessao:
            raise SystemExit("nenhuma conta conectada agora neste servidor")
        return print(codigo_de_ligar(segredo, os.environ["PROGRAMA"], int(time.time()) // 1800, sessao))
    programa, segredo = os.environ["PROGRAMA"], os.environ.get("TRABALHADORES_SECRET", "")
    if len(segredo) < 32:
        raise SystemExit("falta o segredo desta instalação: rode o comando de ligar de novo")
    versoes = {l.split()[0]: l.split()[1] for l in Path(__file__).with_name("VERSOES").read_text().splitlines()}
    porteiro = Porteiro(programa, os.environ.get("APP_URL", "http://app:3000"), segredo,
                        (versoes[programa], os.environ.get("APP_VERSION", "dev")[:40]), modalidades=(os.environ["MODALIDADE"],))
    del os.environ["TRABALHADORES_SECRET"]

    def parar(*_):
        # noutro fio: o sinal pode chegar com uma trava na mão deste
        threading.Thread(target=lambda: (porteiro.largar(), os._exit(0))).start()

    signal.signal(signal.SIGTERM, parar)
    proxy, interno = porteiro.servidores("0.0.0.0", 8080, 8081)
    for alvo in (proxy.serve_forever, interno.serve_forever):
        threading.Thread(target=alvo, daemon=True).start()
    try:
        porteiro.relogio()
    finally:
        os._exit(1)  # sem o relógio ninguém fecha a janela de login: o Docker sobe de novo


if __name__ == "__main__":
    main()

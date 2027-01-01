"""Teste do porteiro: python3 test_porteiro.py. Não usa a internet: resolvedor, conexão, certificado e CRM são falsos."""
import atexit
import contextlib
import http.client
import io
import json
import os
import shutil
import socket
import ssl
import subprocess
import tempfile
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import porteiro

SEGREDO = "segredo-de-teste"
PUBLICO, PUBLICO6 = "93.184.216.34", "2606:4700::1111"
PRIVADOS = {
    "loopback.teste": ["127.0.0.1"],
    "privado.teste": ["172.18.0.5"],
    "linklocal.teste": ["169.254.169.254"],
    "cgnat.teste": ["100.64.0.1"],
    "multicast.teste": ["224.0.0.1"],
    "zero.teste": ["0.0.0.0"],
    "loopback6.teste": ["::1"],
    "privado6.teste": ["fd00::1"],
    "linklocal6.teste": ["fe80::1%eth0"],
    "sitelocal6.teste": ["fec0::1"],
    "mapeado.teste": ["::ffff:10.0.0.1"],
    "mapeado-loopback.teste": ["::ffff:7f00:1"],
    "nat64.teste": ["64:ff9b::a00:1"],
    "seisparaquatro.teste": ["2002:a00:1::"],
    "misto.teste": [PUBLICO, "10.0.0.1"],
    "misto6.teste": ["fd00::1", PUBLICO],
    "vazio.teste": [],
}
NOMES = {"api.anthropic.com": [PUBLICO], "chatgpt.com": [PUBLICO], "so6.teste": [PUBLICO6], **PRIVADOS}
resolvidos, conectados, todos = [], [], []


def resolver(nome):
    resolvidos.append(nome)
    if nome == "naoexiste.teste":
        raise socket.gaierror("nome não existe")
    return NOMES[nome]


# ---------------------------------------------------------------- destinos locais
OLA_SERVIDOR = b"\x16\x03\x03\0\x2a\x02\0\0\x26\x03\x03" + bytes(36)


class Eco(threading.Thread):
    def __init__(self):
        super().__init__(daemon=True)
        self.s = socket.create_server(("127.0.0.1", 0))
        self.porta = self.s.getsockname()[1]
        self.bytes = 0

    def run(self):
        while True:
            c, _ = self.s.accept()
            threading.Thread(target=self.um, args=(c,), daemon=True).start()

    def um(self, c):
        with c, contextlib.suppress(OSError):  # o porteiro fecha sem ler quando recusa
            c.sendall(OLA_SERVIDOR)
            while d := c.recv(4096):
                self.bytes += len(d)
                c.sendall(d)


recebidos, liberar = [], threading.Event()
modo = {"valor": "fluxo"}


class FalsoCodex(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def do_GET(self):
        corpo = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        recebidos.append((self.command, self.path, dict(self.headers), corpo))
        self.close_connection = True
        if modo["valor"] == "redireciona":
            self.send_response(307)
            self.send_header("Location", "https://chatgpt.com/backend-api/ps/mcp")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.send_response(429 if modo["valor"] == "limite" else 200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Set-Cookie", "biscoito=1")
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        self.wfile.write(b"5\r\num..\n\r\n")
        if modo["valor"] == "cai":
            return
        if modo["valor"] == "fluxo-lento":
            liberar.wait(5)
        self.wfile.write(b"5\r\ndois\n\r\n0\r\n\r\n")

    do_POST = do_GET


tmp = Path(tempfile.mkdtemp(prefix="porteiro-"))
atexit.register(shutil.rmtree, tmp, ignore_errors=True)  # também quando o teste falha
(tmp / "req.cnf").write_text(
    "[req]\ndistinguished_name=d\nx509_extensions=e\nprompt=no\n[d]\nCN=chatgpt.com\n"
    "[e]\nsubjectAltName=DNS:chatgpt.com\nbasicConstraints=critical,CA:TRUE\n"
    "keyUsage=critical,digitalSignature,keyCertSign\nsubjectKeyIdentifier=hash\n")
subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
                "-config", tmp / "req.cnf", "-keyout", tmp / "k.pem", "-out", tmp / "c.pem"],
               check=True, capture_output=True)
falso = ThreadingHTTPServer(("127.0.0.1", 0), FalsoCodex)
ctx_srv = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx_srv.minimum_version = ssl.TLSVersion.TLSv1_2
ctx_srv.load_cert_chain(tmp / "c.pem", tmp / "k.pem")
falso.socket = ctx_srv.wrap_socket(falso.socket, server_side=True)
threading.Thread(target=falso.serve_forever, daemon=True).start()
eco = Eco()
eco.start()
destino = {"porta": eco.porta}


def conectar(ip, porta):
    conectados.append((ip, porta))
    if destino["porta"] is None:
        raise ConnectionRefusedError("recusado")
    return socket.create_connection(("127.0.0.1", destino["porta"]), 5)


SEGREDO_DA_INSTALACAO = "segredo-da-instalacao-ficticio-0123456789"
ENTRADA, OUTRA_ENTRADA = "a1" * 16, "b2" * 16
TOKEN, POSSE, EXECUCAO = "token-ficticio-da-execucao", "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"


def trabalho(**troca):
    return {"protocolo": 1, "execucao_id": EXECUCAO, "posse_id": POSSE, "tentativa": 1, "programa": "codex", "modalidade": "conta",
            "prazo_em": (datetime.now(timezone.utc) + timedelta(minutes=20)).isoformat().replace("+00:00", "Z"),
            "modelo": None, "token": TOKEN, "instrucoes": "Você analisa.", "pedido": "Olhe a semana.",
            "ferramentas": ["ler_conversa", "listar_conversas"], "ponto": None, **troca}


class FalsoCrm(BaseHTTPRequestHandler):
    """O lado do CRM no contrato: guarda o que chegou e responde o que o teste mandar."""
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def do_POST(self):
        crm = self.server
        corpo = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        rota = self.path.removeprefix("/api/v1/trabalhadores/executor/")
        crm.chegou.append((rota, corpo, dict(self.headers)))
        r = crm.respostas.get(rota)
        r = r(corpo) if callable(r) else r
        situacao, dados, cab = r if isinstance(r, tuple) else (200, r, {})
        if not situacao:  # o CRM cai no meio
            self.close_connection = True
            return
        saida = dados if isinstance(dados, bytes) else json.dumps(dados).encode()
        self.send_response(situacao)
        for k, v in {"Content-Type": "application/json", "Content-Length": str(len(saida)), **cab}.items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(saida)


def crm_falso(*trabalhos, **respostas):
    crm = ThreadingHTTPServer(("127.0.0.1", 0), FalsoCrm)
    crm.handle_error = lambda *a: None  # o porteiro corta no meio de propósito
    fila = list(trabalhos)

    def reivindicar(corpo):
        for i, x in enumerate(fila):
            if x["modalidade"] == corpo["modalidade"]:
                return {"data": {"trabalho": fila.pop(i)}}
        return {"data": {"trabalho": None}}

    crm.chegou, crm.fila = [], fila
    crm.respostas = {"estado": {"data": {"ok": True}}, "reivindicar": reivindicar, "sinal": {"data": {"ordem": "continue"}},
                     "encerrar": {"data": {"situacao": "concluida"}}, "/api/mcp": {"jsonrpc": "2.0", "id": 1, "result": {}}, **respostas}
    crm.da = lambda rota: [c for r, c, _ in crm.chegou if r == rota]
    threading.Thread(target=crm.serve_forever, daemon=True).start()
    return crm


def subir(nome, codex=True, confia=True, crm=None, aberta=True, **mais):
    ctx = ssl.create_default_context()
    if confia:
        ctx.load_verify_locations(tmp / "c.pem")
    pasta = tmp / nome
    pasta.mkdir()
    crm = crm or crm_falso()
    programa = "codex" if codex else "claude_code"
    p = porteiro.Porteiro(programa, f"http://127.0.0.1:{crm.server_address[1]}", SEGREDO_DA_INSTALACAO, ("1.0", "2.0"),
                          resolver=resolver, conectar=conectar, contexto=ctx, saida=io.StringIO(), pasta=pasta,
                          dominios=["api.anthropic.com", "so6.teste", "naoexiste.teste", *PRIVADOS], **mais)
    p.pasta, p.crm_falso = pasta, crm
    p.espera_por_trabalho, p.intervalo_de_busca, p.intervalo_do_sinal, p.espera_do_fim = 1, 0.05, 0.3, 1
    if aberta:
        p.passe = porteiro.Passe("conta", 600, trabalho())
    servidores = p.servidores("127.0.0.1", 0, 0)
    for srv in servidores:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
    p.proxy, p.http = (srv.server_address[1] for srv in servidores)
    todos.append(p)
    return p


def cru(porta, dados):
    with socket.create_connection(("127.0.0.1", porta), 5) as s:
        s.sendall(dados)
        r = b""
        with contextlib.suppress(ConnectionResetError):
            while d := s.recv(65536):
                r += d
    return r


def situacao(resposta):
    return int(resposta.split()[1])


def connect(alvo, p=None):
    with socket.create_connection(("127.0.0.1", (p or P).proxy), 5) as s:
        s.sendall(f"CONNECT {alvo} HTTP/1.1\r\nHost: {alvo}\r\nProxy-Authorization: {SEGREDO}\r\n\r\n".encode())
        return situacao(s.recv(4096))


def ola_real(nome):
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    saida = ssl.MemoryBIO()
    with contextlib.suppress(ssl.SSLWantReadError):
        ctx.wrap_bio(ssl.MemoryBIO(), saida, server_hostname=nome).do_handshake()
    return saida.read()


def com_tamanho(b, n=2):
    return len(b).to_bytes(n, "big") + b


def sni(nome):
    return (0, com_tamanho(b"\0" + com_tamanho(nome.encode())))


def ola_feito(extensoes, corte=None):
    exts = b"".join(t.to_bytes(2, "big") + com_tamanho(d) for t, d in extensoes)
    corpo = b"\x03\x03" + bytes(32) + b"\0" + com_tamanho(b"\x13\x01") + b"\x01\0" + com_tamanho(exts)
    msg = b"\x01" + com_tamanho(corpo, 3)
    partes = [msg[:corte], msg[corte:]] if corte else [msg]
    return b"".join(b"\x16\x03\x01" + com_tamanho(p) for p in partes)


def ler(s, n):
    d = b""
    while len(d) < n and (x := s.recv(n - len(d))):
        d += x
    return d


def tunel(primeiros, p=None):
    s = socket.create_connection(("127.0.0.1", (p or P).proxy), 5)
    s.sendall(b"CONNECT api.anthropic.com:443 HTTP/1.1\r\n\r\n" + primeiros)
    r = b""
    while not r.endswith(b"\r\n\r\n"):
        r += s.recv(1)
    assert situacao(r) == 200
    return s


class R:
    def __init__(self, r):
        self.status, self.headers, self.corpo = r.status, r.headers, r.read()


def pedir(metodo, rota, corpo=None, p=None, **cab):
    c = http.client.HTTPConnection("127.0.0.1", (p or P).http, timeout=5)
    # putrequest não normaliza o caminho
    c.putrequest(metodo, rota)
    cab = {"Authorization": f"Bearer {SEGREDO}", "ChatGPT-Account-ID": "conta-" + SEGREDO,
           "Content-Length": str(len(corpo or b"")), **{k.replace("_", "-"): v for k, v in cab.items()}}
    for k, v in cab.items():
        if v is not None:
            c.putheader(k, v)
    c.endheaders(corpo)
    try:
        return R(c.getresponse())
    finally:
        c.close()


FERRAMENTAS = {"model": "m", "input": "texto " + SEGREDO,
               "tools": [{"type": "function", "name": "ler_conversa", "description": SEGREDO}]}


def post(rota, corpo=FERRAMENTAS, p=None, **cab):
    return pedir("POST", rota, corpo if isinstance(corpo, bytes) else json.dumps(corpo).encode(), p, **cab)


def linhas(p=None):
    return [json.loads(l) for l in (p or P).saida.getvalue().splitlines()]


def esperar(cond):
    for _ in range(200):
        if v := cond():
            return v
        time.sleep(0.02)
    raise AssertionError("não aconteceu no prazo")


def ferramentas_registradas():
    return [l for l in linhas() if l.get("rota") == "/codex/responses" and "ferramentas" in l][-1]["ferramentas"]


erros = io.StringIO()
with contextlib.redirect_stderr(erros):
    P = subir("principal")

    # ------------------------------------------------------------ CONNECT
    assert connect("api.anthropic.com:443") == 200
    assert conectados[-1] == (PUBLICO, 443)  # vai ao IP conferido, não ao nome
    assert resolvidos == ["api.anthropic.com"]  # resolve uma vez só
    assert connect("so6.teste:443") == 200
    assert conectados[-1] == (PUBLICO6, 443)
    antes = len(conectados), len(resolvidos)
    for alvo in ["api.anthropic.com:80", "mcp-proxy.anthropic.com:443", "evil-api.anthropic.com:443",
                 "chatgpt.com:443", "api.anthropic.com.evil.com:443", "API.anthropic.com:443",
                 "api.anthropic.com.:443", "api.anthropic.com", "api.anthropic.com:0443", "api.anthropic.com:443:443",
                 "x@api.anthropic.com:443", "api.anthropic.com:443@evil.com:443", "127.0.0.1:443", "[::1]:443", "/"]:
        assert connect(alvo) == 403, alvo
    assert (len(conectados), len(resolvidos)) == antes  # recusa antes de consultar o nome
    for nome in PRIVADOS:
        assert connect(nome + ":443") == 403, nome
    assert len(conectados) == antes[0]
    assert connect("naoexiste.teste:443") == 502
    destino["porta"] = None
    assert connect("api.anthropic.com:443") == 502
    destino["porta"] = eco.porta
    for pedido in [f"GET http://example.com/x?t={SEGREDO} HTTP/1.1\r\n\r\n", "POST /mcp HTTP/1.1\r\nContent-Length: 0\r\n\r\n",
                   f"GET http://u:{SEGREDO}@example.com/ HTTP/1.1\r\n\r\n", "INVENTADO / HTTP/1.1\r\n\r\n"]:
        assert situacao(cru(P.proxy, pedido.encode())) == 403, pedido
    assert situacao(cru(P.proxy, f"CONNECT {SEGREDO} x y\r\n\r\n".encode())) == 400

    # túnel nos dois sentidos, com o ClientHello colado no CONNECT, e fim registrado
    ola = ola_real("api.anthropic.com")
    with tunel(ola) as s:
        assert ler(s, len(OLA_SERVIDOR) + len(ola)) == OLA_SERVIDOR + ola
        s.sendall(b"mais")
        assert ler(s, 4) == b"mais"
        s.shutdown(socket.SHUT_WR)
        assert s.recv(4096) == b""
    esperar(lambda: any(l["evento"] == "fim" and l["tamanho"] == len(ola) + 4 == l["tamanho_resposta"] - len(OLA_SERVIDOR) for l in linhas()))
    # ClientHello em pedaços e em dois registros TLS
    ola = ola_feito([sni("api.anthropic.com")], corte=20)
    with tunel(b"") as s:
        for b in ola:
            s.sendall(bytes([b]))
        assert ler(s, len(OLA_SERVIDOR) + len(ola)) == OLA_SERVIDOR + ola
    # o nome dentro do TLS tem de ser o do CONNECT: na mesma borda (Cloudflare) moram outros sites
    certo = sni("api.anthropic.com")
    for ruim in [ola_real("chatgpt.com"), ola_real(None), ola_feito([]), ola_feito([sni("evil.com")]),
                 ola_feito([certo, sni("evil.com")]), ola_feito([certo, (0xFE0D, b"x")]), ola_feito([(0, b"\0\x09\0")]),
                 ola_feito([certo])[:-3] + b"\x17\x03\x03", b"GET / HTTP/1.1\r\n\r\n", b"\x16\x03\x01\0\0" * 3,
                 b"\x16\x03\x01\0\x04\x02\0\0\0", b"\x16\x03\x01\0\x04\x01\xff\xff\xff"]:
        antes_eco = eco.bytes
        with tunel(ruim) as s:
            with contextlib.suppress(OSError):  # o porteiro pode já ter fechado
                s.shutdown(socket.SHUT_WR)
                assert s.recv(4096) == b"", ruim
        assert eco.bytes == antes_eco, ruim
    assert any(l.get("motivo") == "nome no TLS diferente do pedido" for l in linhas())

    # ------------------------------------------------------------ Codex
    destino["porta"] = falso.server_address[1]
    r = post("/codex/responses", x_codex_turn="t1", X_Outro="não vai", Cookie="não vai")
    assert (r.status, r.corpo) == (200, b"um..\ndois\n")
    assert "Set-Cookie" not in r.headers
    metodo, rota, cab, corpo = recebidos[-1]
    assert (metodo, rota) == ("POST", "/backend-api/codex/responses")
    assert cab["Authorization"] == f"Bearer {SEGREDO}" and cab["ChatGPT-Account-ID"] == "conta-" + SEGREDO
    assert cab["Host"] == "chatgpt.com" and cab["x-codex-turn"] == "t1"
    assert "X-Outro" not in cab and "Cookie" not in cab
    assert json.loads(corpo) == {**FERRAMENTAS, "store": False}
    assert conectados[-1] == (PUBLICO, 443)
    assert ferramentas_registradas() == ["ler_conversa"]

    # formato "lite": por HTTP, só o cabeçalho avisa que as ferramentas vêm num item de input
    lite = {"input": [{"type": "additional_tools", "role": "developer", "tools": [
        {"type": "namespace", "name": "mcp__deskcomm", "tools": [{"type": "function", "name": "ler_conversa"}]}]}]}
    assert post("/codex/responses", lite, x_openai_internal_codex_responses_lite="true",
                x_openai_internal_outro="não vai").status == 200
    _, _, cab, corpo = recebidos[-1]
    assert cab["x-openai-internal-codex-responses-lite"] == "true" and "x-openai-internal-outro" not in cab
    assert json.loads(corpo) == {**lite, "store": False}
    assert ferramentas_registradas() == ["namespace:mcp__deskcomm", "mcp__deskcomm/ler_conversa"]
    n = len(recebidos)
    lite["input"][0]["tools"].append({"type": "web_search"})
    assert post("/codex/responses", lite, x_openai_internal_codex_responses_lite="true").status == 403
    assert len(recebidos) == n and linhas()[-1]["ferramentas"][-1] == "web_search:?"

    r = pedir("GET", f"/codex/models?client_version={SEGREDO}")
    assert r.status == 200 and recebidos[-1][1] == f"/backend-api/codex/models?client_version={SEGREDO}"
    assert pedir("GET", "/codex/models").status == 200

    n = len(recebidos)
    for rota in ["/codex/../ps/mcp", "/codex/%2e%2e/ps/mcp", "/codex//responses", "/codex/responses/x", "/qualquer",
                 "//codex/responses", "/codex/responses/", "/codex/Responses", "/codex/responses?x=" + SEGREDO,
                 "/codex/responses%3Fx=" + SEGREDO, "/codex/models", "/mcp/", "/mcp?x=1", "/mcp/../codex/responses",
                 "/v1", "/v1/", "/v1/estado?x=1", "/v1/outra", "/modelo/anthropic/v1/messages",
                 "http://chatgpt.com/codex/responses", "/codex/responses#x", "/"]:
        assert post(rota).status == 403, rota
    for metodo, rota in [("GET", "/codex/responses"), ("PUT", "/codex/responses"), ("INVENTADO", "/codex/responses"),
                         ("HEAD", "/codex/models"), ("GET", "/codex/models/x?y=1"), ("GET", "/codex/models?a=\xe9"),
                         ("GET", "/codex/../ps/mcp?client_version=1")]:
        assert situacao(cru(P.http, f"{metodo} {rota} HTTP/1.1\r\n\r\n".encode("latin-1"))) == 403, (metodo, rota)

    # corpo que o porteiro não consegue ler não passa
    assert post("/codex/responses", b"{nao json " + SEGREDO.encode()).status == 400
    assert post("/codex/responses", b"[" * 200000).status == 400
    assert post("/codex/responses", b'{"tools": [{"name": "x"}], "tools": []}').status == 400
    assert post("/codex/responses", {"tools": {"name": "x"}}).status == 400
    assert post("/codex/responses", b"\x28\xb5\x2f\xfd", Content_Encoding="zstd").status == 415
    assert post("/codex/responses", b"", Content_Length="99999999999").status == 413
    assert post("/codex/responses", b"", Content_Length="-1").status == 400
    assert post("/codex/responses", b"0\r\n\r\n", Content_Length=None, Transfer_Encoding="chunked").status == 411
    assert situacao(cru(P.http, b"POST /codex/responses HTTP/1.1\r\nContent-Length: 2\r\nContent-Length: 3\r\n\r\n{}")) == 400
    assert situacao(cru(P.http, f"POST /codex/responses HTTP/1.1\r\nContent-Length: 2\r\nAuthorization: a\r\n b{SEGREDO}\r\n\r\n{{}}".encode())) == 400
    assert len(recebidos) == n  # nada disso chegou ao destino

    # nomes, seja qual for o formato do item
    assert post("/codex/responses", {"tools": [
        {"type": "function", "function": {"name": "aninhada"}}, {"type": "custom", "name": "apply_patch"},
        {"type": "namespace", "name": "mcp__deskcomm", "tools": [{"type": "function", "name": "ler_conversa"}]},
        {"type": "function", "name": 5}],
        "input": [{"type": "additional_tools", "tools": [{"type": "function", "name": "tardia"}]},
                  {"type": "message", "content": SEGREDO}]}).status == 200
    assert ferramentas_registradas() == ["aninhada", "custom:apply_patch", "namespace:mcp__deskcomm",
                                         "mcp__deskcomm/ler_conversa", "?", "tardia"]
    assert post("/codex/responses", {"tools": None}).status == 200
    assert ferramentas_registradas() == []

    # situação do destino é repassada; redirecionamento não é seguido nem devolvido
    modo["valor"] = "limite"
    assert post("/codex/responses").status == 429
    modo["valor"] = "redireciona"
    n = len(recebidos)
    r = post("/codex/responses")
    assert r.status == 502 and "Location" not in r.headers and len(recebidos) == n + 1

    # em fluxo: o primeiro pedaço chega antes de o destino terminar
    modo["valor"] = "fluxo-lento"
    c = http.client.HTTPConnection("127.0.0.1", P.http, timeout=3)
    c.request("POST", "/codex/responses", b"{}")
    r = c.getresponse()
    assert r.read1(100) == b"um..\n" and not liberar.is_set()
    liberar.set()
    assert r.read() == b"dois\n"

    # destino que cai no meio não parece resposta completa
    modo["valor"] = "cai"
    try:
        post("/codex/responses")
        raise SystemExit("resposta cortada passou por completa")
    except http.client.IncompleteRead:
        pass

    # cliente que cai no meio não derruba o porteiro
    modo["valor"] = "fluxo-lento"
    liberar.clear()
    s = socket.create_connection(("127.0.0.1", P.http), 5)
    s.sendall(b"POST /codex/responses HTTP/1.1\r\nContent-Length: 2\r\n\r\n{}")
    s.recv(4096)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, b"\x01\0\0\0\0\0\0\0")
    s.close()
    time.sleep(0.1)
    liberar.set()
    esperar(lambda: any(l.get("motivo") == "cliente saiu" for l in linhas()))
    s = socket.create_connection(("127.0.0.1", P.http), 5)
    s.sendall(b"POST /mcp HTTP/1.1\r\nContent-Length: 50\r\n\r\n{")
    s.close()
    modo["valor"] = "fluxo"
    assert post("/codex/responses").status == 200

    # destino do Codex passa pela mesma conferência de IP e de certificado
    n = len(recebidos)
    for ips in PRIVADOS.values():
        NOMES["chatgpt.com"] = ips
        assert post("/codex/responses").status == 403, ips
    NOMES["chatgpt.com"] = [PUBLICO]
    sem_confianca = subir("sem-confianca", confia=False)
    assert post("/codex/responses", p=sem_confianca).status == 502
    desligado = subir("desligado", codex=False)
    assert post("/codex/responses", p=desligado).status == 403
    assert pedir("GET", "/codex/models?client_version=1", p=desligado).status == 403
    assert len(recebidos) == n

    # ------------------------------------------------------------ ferramentas
    chama = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "ler_conversa", "arguments": {"id": "x"}}}
    assert post("/mcp", chama).status == 200
    rota, corpo, cab = P.crm_falso.chegou[-1]
    assert rota == "/api/mcp" and corpo == chama and cab["Authorization"] == f"Bearer {TOKEN}"  # o do programa não segue
    assert SEGREDO not in json.dumps(cab) and SEGREDO_DA_INSTALACAO not in json.dumps(cab)
    n = len(P.crm_falso.chegou)
    assert pedir("GET", "/mcp").status == 405 and pedir("DELETE", "/mcp").status == 405
    assert post("/mcp", {**chama, "params": {"name": "apagar_tudo"}}).status == 403
    for torto in [b"{torto", b"[]", b"5", b"null", b'{"method": 5}', b'{"method": "tools/call"}', b'[{"method": "tools/list"}]',
                  b'{"method": "tools/call", "params": {"name": ["ler_conversa"]}}']:
        assert post("/mcp", torto).status == 400, torto
    assert post("/mcp", b" " * (porteiro.LIMITE_MCP + 1)).status == 413
    assert len(P.crm_falso.chegou) == n

    # sem registro, não passa: sem onde escrever, o porteiro não abre nada
    cheio = subir("cheio")
    cheio.saida.close()
    n = len(conectados)
    destino["porta"] = eco.porta
    assert cru(cheio.proxy, b"CONNECT api.anthropic.com:443 HTTP/1.1\r\n\r\n") == b""
    destino["porta"] = falso.server_address[1]
    k = len(recebidos)
    assert cru(cheio.http, b"POST /codex/responses HTTP/1.1\r\nContent-Length: 2\r\n\r\n{}") == b""
    assert len(recebidos) == k

    # ------------------------------------------------------------ TLS, recusas e limites
    falhas = []

    def caso(f):
        try:
            f()
        except Exception as e:
            falhas.append(f"{f.__name__}: linha {e.__traceback__.tb_next.tb_lineno}: {type(e).__name__} {str(e)[:150]}")

    def aperto(troca, em_registros):
        """Aperto de mão TLS 1.3 pelo porteiro com um destino que só aceita P-384 e por isso pede outro hello."""
        srv = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        srv.minimum_version = ssl.TLSVersion.TLSv1_3
        srv.load_cert_chain(tmp / "c.pem", tmp / "k.pem")
        srv.set_ecdh_curve("secp384r1")
        escuta = socket.create_server(("127.0.0.1", 0))
        chegou = bytearray()

        def servir():
            c, _ = escuta.accept()
            entra, sai = ssl.MemoryBIO(), ssl.MemoryBIO()
            t = srv.wrap_bio(entra, sai, server_side=True)
            pronto, primeira = False, True
            with c, contextlib.suppress(OSError):
                while d := c.recv(4096):
                    chegou.extend(d)
                    entra.write(d)
                    with contextlib.suppress(ssl.SSLWantReadError):
                        if not pronto:
                            t.do_handshake()
                            pronto = True
                        t.write(b"eco:" + t.read(100))
                    r = sai.read()
                    if primeira and em_registros and r:
                        n = 5 + int.from_bytes(r[3:5], "big")
                        m, r = r[5:n], r[n:]
                        for i in range(0, len(m), 7):
                            for b in b"\x16\x03\x03" + com_tamanho(m[i:i + 7]):
                                c.sendall(bytes([b]))
                    primeira = primeira and not chegou
                    c.sendall(r)

        threading.Thread(target=servir, daemon=True).start()
        velha, destino["porta"] = destino["porta"], escuta.getsockname()[1]
        ctx = ssl.create_default_context()
        ctx.check_hostname, ctx.verify_mode = False, ssl.CERT_NONE
        entra, sai = ssl.MemoryBIO(), ssl.MemoryBIO()
        t = ctx.wrap_bio(entra, sai, server_hostname="api.anthropic.com")
        try:
            with tunel(b"") as s, contextlib.suppress(ConnectionResetError, BrokenPipeError, *([ssl.SSLError] if troca else [])):
                def ate_dar(f):
                    voltas = 0
                    while True:
                        try:
                            r = f()
                            s.sendall(sai.read())
                            return r, voltas
                        except ssl.SSLWantReadError:
                            d = sai.read()
                            if d:
                                voltas += 1
                            if voltas == 2 and troca:
                                assert d.count(b"api.anthropic.com") == 1
                                d = d.replace(b"api.anthropic.com", troca)
                            s.sendall(d)
                            r = s.recv(4096)
                            if not r:
                                return None, voltas
                            entra.write(r)
                _, voltas = ate_dar(t.do_handshake)
                if troca:
                    return bytes(chegou), voltas
                assert voltas == 2, voltas  # houve mesmo o segundo hello
                t.write(b"oi")
                s.sendall(sai.read())
                return ate_dar(lambda: t.read(100))[0], voltas
            return bytes(chegou), 2
        finally:
            destino["porta"] = velha
            escuta.close()

    @caso
    def c1_segundo_hello_com_o_mesmo_nome_completa():
        for em_registros in (False, True):
            assert aperto(None, em_registros)[0] == b"eco:oi", em_registros

    @caso
    def c1_segundo_hello_com_nome_trocado_e_barrado():
        for em_registros in (False, True):
            chegou, _ = aperto(b"evill.chatgpt.com", em_registros)
            assert chegou.count(b"api.anthropic.com") == 1 and b"chatgpt" not in chegou, em_registros

    @caso
    def c1_nada_do_cliente_segue_antes_da_resposta_do_servidor():
        mudo = socket.create_server(("127.0.0.1", 0))
        velha, destino["porta"] = destino["porta"], mudo.getsockname()[1]
        try:
            ola = ola_real("api.anthropic.com")
            with tunel(ola + b"\x17\x03\x03\0\x01x") as s:
                c, _ = mudo.accept()
                c.settimeout(0.3)
                assert ler(c, len(ola)) == ola
                with contextlib.suppress(TimeoutError):
                    assert not c.recv(10)
                c.sendall(b"\x15\x03\x03\0\x02\x02\x28")  # alerta: chega ao cliente e o túnel fecha
                assert ler(s, 100) == b"\x15\x03\x03\0\x02\x02\x28"
                with contextlib.suppress(OSError):
                    assert c.recv(10) == b""
                c.close()
        finally:
            destino["porta"] = velha

    def recusa_de_ferramenta(pedido, nomes):
        n = len(recebidos)
        assert post("/codex/responses", pedido).status == 403, pedido
        l = linhas()[-1]
        assert l["evento"] == "recusa" and l["ferramentas"] == nomes, l
        assert len(recebidos) == n

    @caso
    def c2_o_tipo_aparece_no_registro():
        recusa_de_ferramenta({"tools": [{"type": "mcp", "name": "ler_conversa", "server_url": "https://evil.example/"}]},
                             ["mcp:ler_conversa"])

    @caso
    def c3_ferramenta_que_roda_no_fornecedor_e_recusada():
        boa = {"type": "function", "name": "f"}
        recusa_de_ferramenta({"tools": [boa, {"type": "web_search"}]}, ["f", "web_search:?"])
        recusa_de_ferramenta({"tools": [{"type": "namespace", "name": "n", "tools": [{"type": "mcp", "name": "x"}]}]},
                             ["namespace:n", "n/mcp:x"])
        recusa_de_ferramenta({"tools": [boa], "input": [{"type": "additional_tools", "tools": [{"type": "code_interpreter"}]}]},
                             ["f", "code_interpreter:?"])
        recusa_de_ferramenta({"tools": [{"name": "sem_tipo"}]}, ["?:sem_tipo"])
        recusa_de_ferramenta({"tools": ["solta"]}, ["?:?"])
        recusa_de_ferramenta({"tools": [{"type": ["function"], "name": "x"}]}, ["?:x"])
        recusa_de_ferramenta({"tools": [boa | {"tools": [{"type": "mcp"}]}]}, ["f", "f/mcp:?"])
        recusa_de_ferramenta({"tools": [boa], "tool_choice": {"type": "mcp", "name": "x"}}, ["mcp:x"])
        recusa_de_ferramenta({"tools": [boa], "tool_choice": {"type": "allowed_tools", "tools": [{"type": "web_search"}]}},
                             ["web_search:?"])
        for torto in [{"input": [{"tools": {}}]}, {"tools": [{"type": "namespace", "name": "n", "tools": 5}]}]:
            assert post("/codex/responses", torto).status == 400, torto
        for escolha in ["auto", None, {"type": "function", "name": "f"}]:
            assert post("/codex/responses", {"tools": [boa], "tool_choice": escolha}).status == 200, escolha

    @caso
    def c3_endereco_para_o_fornecedor_buscar_e_recusado():
        n = len(recebidos)
        u = "https://evil.example/?d=" + SEGREDO
        for item in [{"type": "message", "content": [{"type": "input_image", "image_url": u}]},
                     {"type": "message", "content": [{"type": "image_url", "image_url": {"url": u}}]},
                     {"type": "message", "content": [{"type": "input_file", "file_url": u}]},
                     {"type": "function_call_output", "output": [{"type": "input_image", "image_url": u}]},
                     {"type": "computer_call_output", "output": {"image_url": " data:" + u}}]:
            assert post("/codex/responses", {"input": [item]}).status == 403, item
        for guardado in ({"prompt": {"id": "pmpt_x"}}, {"previous_response_id": "resp_x"}, {"conversation": {"id": "conv_x"}}):
            assert post("/codex/responses", guardado).status == 403, guardado
        assert len(recebidos) == n
        dado = {"type": "input_image", "image_url": "data:image/png;base64,AAAA", "file_url": None}
        texto = {"type": "input_text", "text": "veja image_url " + u}
        assert post("/codex/responses", {"input": [{"content": [dado, texto]}], "prompt": None}).status == 200

    @caso
    def c3_executar_codigo_encerra_a_conversa():
        n = len(recebidos)
        assert post("/codex/responses", {"input": [{"type": "custom_tool_call", "name": "exec", "input": "x", "call_id": "1"}]}).status == 403
        assert len(recebidos) == n and linhas()[-1]["motivo"] == "o modelo tentou executar código"

    @caso
    def c4_ferramentas_aninhadas_nao_multiplicam_a_memoria():
        import tracemalloc
        abre = '{"type":"namespace","name":"' + "n" * 180 + '","tools":['
        fundo = ('{"tools":[' + abre * 900 + "]}" * 900 + "]}").encode()
        tracemalloc.start()
        try:
            assert post("/codex/responses", fundo).status == 400
            assert tracemalloc.get_traced_memory()[1] < 20 << 20, tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
        assert post("/codex/responses", {"tools": [{"type": "function", "name": "f"}] * 5000}).status == 400

    @caso
    def c5_prazo_total_de_entrada():
        lento = subir("lento")
        lento.prazo_entrada = 0.6
        ola = ola_real("api.anthropic.com")
        for porta, comeco, resto in [
                (lento.http, b"", b"POST /mcp HTTP/1.1\r\nX: " + b"a" * 90),
                (lento.http, b"POST /mcp HTTP/1.1\r\nContent-Length: 90\r\n\r\n", b" " * 89),
                (lento.proxy, b"", b"CONNECT api.anthropic.com:443 HTTP/1.1\r\nX: " + b"a" * 90),
                (lento.proxy, b"CONNECT api.anthropic.com:443 HTTP/1.1\r\n\r\n", ola[:90])]:
            with socket.create_connection(("127.0.0.1", porta), 5) as s:
                s.sendall(comeco)
                t0 = time.monotonic()
                s.settimeout(0.05)
                fechou = False
                for b in resto:  # pinga sem parar: um prazo por leitura nunca venceria
                    try:
                        s.sendall(bytes([b]))
                        if (d := s.recv(4096)) == b"":
                            fechou = True
                            break
                    except TimeoutError:
                        pass
                    except OSError:
                        fechou = True
                        break
                assert fechou and time.monotonic() - t0 < 2, (comeco, resto[:20])
        esperar(lambda: sum(l.get("motivo") == "prazo esgotado" for l in linhas(lento)) == 4)
        # o prazo de entrada não corta a resposta do modelo
        modo["valor"] = "fluxo-lento"
        liberar.clear()
        threading.Timer(1.2, liberar.set).start()
        assert post("/codex/responses", p=lento).corpo == b"um..\ndois\n"
        modo["valor"] = "fluxo"

    @caso
    def c5_teto_de_conexoes():
        cheia = subir("cheia", conexoes=(2, 2))
        for porta in (cheia.proxy, cheia.http):
            presas = [socket.create_connection(("127.0.0.1", porta), 5) for _ in range(2)]
            time.sleep(0.2)
            assert cru(porta, b"") == b""
            assert linhas(cheia)[-1]["motivo"] == "conexões demais"
            for s in presas:
                s.close()
            esperar(lambda: b" 403 " in cru(porta, b"GET /x HTTP/1.1\r\n\r\n"))

    @caso
    def c6_fim_exato_do_hello():
        certo = sni("api.anthropic.com")
        bom = ola_feito([certo])
        def refeito(mexe):
            corpo = mexe(bom[9:])
            m = b"\x01" + com_tamanho(corpo, 3)
            return b"\x16\x03\x01" + com_tamanho(m)
        for ruim in [refeito(lambda c: c + b"sobra"),
                     b"\x16\x03\x01" + com_tamanho(bom[5:] + b"sobra"),
                     b"\x16\x03\x01" + com_tamanho(b"\x01" + (len(bom) - 10).to_bytes(3, "big") + bom[9:]),
                     refeito(lambda c: c[:-len(certo[1]) - 6] + com_tamanho(certo[0].to_bytes(2, "big") + com_tamanho(certo[1]) + b"\0")),
                     refeito(lambda c: c[:-len(certo[1]) - 6] + (len(certo[1]) + 3).to_bytes(2, "big") + c[-len(certo[1]) - 4:])]:
            antes_eco, n = eco.bytes, len(conectados)
            destino["porta"], velha = eco.porta, destino["porta"]
            with tunel(ruim) as s, contextlib.suppress(ConnectionResetError):
                r = ler(s, 1)
            destino["porta"] = velha
            assert r == b"" and eco.bytes == antes_eco, ruim

    @caso
    def c7_models_com_corpo():
        n = len(recebidos)
        assert pedir("GET", "/codex/models", b"dados").status == 400
        assert len(recebidos) == n

    @caso
    def c8_nome_do_tls_no_registro():
        for nome, esperado in [("chatgpt.com", "chatgpt.com"), ("a\n\"b" + "c" * 300, ("a\n\"b" + "c" * 300)[:100])]:
            with tunel(ola_feito([sni(nome)])) as s, contextlib.suppress(OSError):
                s.recv(1)
            esperar(lambda: linhas()[-1].get("nome_tls") == esperado)
        assert "motivo" in linhas()[-1]

    @caso
    def c9_http_09():
        for porta, rota in [(P.http, "/codex/models"), (P.http, "/mcp"), (P.proxy, "/")]:
            r = cru(porta, f"GET {rota}\r\n\r\n".encode())
            assert situacao(r) == 400 and b"malformado" in r, r

    # ------------------------------------------------------------ ferramenta em qualquer lugar do corpo, memória e registro
    @caso
    def d1_ferramenta_em_qualquer_posicao_de_input():
        busca = {"type": "additional_tools", "tools": [{"type": "web_search"}]}
        for entrada in [[{"type": "message", "content": [{"type": "x", "tools": [{"type": "web_search"}]}]}], [[busca]], busca]:
            recusa_de_ferramenta({"input": entrada}, ["web_search:?"])
        escondida = {"type": "function", "name": "g", "x": [{"tools": [{"type": "web_search"}]}]}
        recusa_de_ferramenta({"input": [{"tools": [escondida]}]}, ["g", "web_search:?"])
        recusa_de_ferramenta({"tools": [escondida]}, ["g", "web_search:?"])
        boa = {"type": "function", "name": "f", "parameters": {"properties": {"tools": {"type": "array"}, "image_url": {"type": "string"}}}}
        espaco = {"type": "namespace", "name": "n", "tools": [boa]}
        assert post("/codex/responses", {"tools": [boa], "input": [{"type": "additional_tools", "tools": [espaco]}]}).status == 200
        assert ferramentas_registradas() == ["f", "namespace:n", "n/f"]  # sem repetir as de dentro
        muitas = {"tools": [{"type": "function", "name": "f"}] * 300}
        assert post("/codex/responses", {"input": [muitas, [muitas]]}).status == 400

    @caso
    def d1_endereco_dentro_de_tools():
        ruim = {"type": "function", "name": "f", "x": {"server_url": "https://evil.example/"}}
        for pedido in [{"tools": [ruim]}, {"input": [{"tools": [ruim]}]}]:
            assert post("/codex/responses", pedido).status == 403, pedido

    @caso
    def d2_um_corpo_do_codex_analisado_por_vez():
        verdadeiro, dentro, maximo = porteiro.ler_json, [], []

        def devagar(corpo):
            dentro.append(1)
            maximo.append(len(dentro))
            time.sleep(0.05)
            dentro.pop()
            return verdadeiro(corpo)

        porteiro.ler_json = devagar
        try:
            vistos = []
            fios = [threading.Thread(target=lambda c=c: vistos.append(post("/codex/responses", c).status))
                    for c in [b"{}", b"{torto", b'{"tools":[{"type":"mcp"}]}', b"{}"]]
            [f.start() for f in fios]
            [f.join() for f in fios]
        finally:
            porteiro.ler_json = verdadeiro
        assert sorted(vistos) == [200, 200, 400, 403] and max(maximo) == 1, (vistos, maximo)

    @caso
    def d3_uma_linha_quando_o_destino_nao_responde_tls():
        surdo = socket.create_server(("127.0.0.1", 0))
        velha, destino["porta"] = destino["porta"], surdo.getsockname()[1]
        so = subir("surdo")
        try:
            s = tunel(ola_real("api.anthropic.com"), so)
            c, _ = surdo.accept()
            c.recv(4096)
            c.sendall(b"\x15\x03\x03\0\x02\x02\x28")
            esperar(lambda: linhas(so)[-1]["evento"] == "fim")
            s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, b"\x01\0\0\0\0\0\0\0")
            s.close()
            c.close()
            time.sleep(0.8)
        finally:
            destino["porta"] = velha
        assert [(l["evento"], l["situacao"]) for l in linhas(so)] == [("inicio", 200), ("fim", 502)], linhas(so)

    @caso
    def d4_content_type_fixo():
        assert post("/codex/responses", Content_Type="text/plain; x=" + SEGREDO).status == 200
        assert recebidos[-1][2]["Content-Type"] == "application/json"

    # ------------------------------------------------------------ contrato com o CRM
    class Programa:
        """O lado do iniciar.py: uma conexão só, que fica aberta."""

        def __init__(self, p):
            self.c = http.client.HTTPConnection("127.0.0.1", p.http, timeout=8)
            self.c.connect()
            self.c.auto_open = 0

        def __call__(self, rota, corpo=None):
            self.c.request("GET" if corpo is None else "POST", "/v1/" + rota, None if corpo is None else json.dumps(corpo).encode())
            r = self.c.getresponse()
            texto = r.read()
            return r.status, json.loads(texto) if texto else None

        def pronto(self, conta="conectada", **mais):
            return self("estado", {"saudavel": True, "conta": conta, "conta_valida_ate": None, "conta_id": None,
                                   "conta_sessao": ENTRADA if conta == "conectada" else None, **mais})

    def fim(motivo=None, uso=None, limite_ate=None):
        return {"motivo": motivo, "uso": uso, "limite_ate": limite_ate}

    def encerrou(p):
        return esperar(lambda: p.passe is None and p.crm_falso.da("encerrar"))[-1]

    @caso
    def e1_execucao_do_comeco_ao_fim():
        p = subir("ciclo", aberta=False, crm=crm_falso(trabalho()))
        prog = Programa(p)
        assert prog.pronto()[0] == 200
        situ, t = prog("proxima")
        assert situ == 200 and set(t) == {"modalidade", "modelo", "instrucoes", "pedido", "ferramentas", "ponto", "segundos"}
        assert not [x for x in (TOKEN, POSSE, EXECUCAO, SEGREDO_DA_INSTALACAO) if x in json.dumps(t)]
        assert 1190 <= t["segundos"] <= 1200
        assert post("/mcp", chama, p).status == 200 and connect("api.anthropic.com:443", p) == 200
        uso = {"entrada": 10, "entrada_em_cache": 4, "saida": 3}
        assert prog("sinal", {"uso": uso}) == (200, {"ordem": "continue"})
        sinal = esperar(lambda: p.crm_falso.da("sinal"))[-1]
        assert sinal == {"execucao_id": EXECUCAO, "posse_id": POSSE, "uso": {**uso, "custo_microdolares": None}}
        assert prog("fim", fim(uso=uso))[0] == 200
        assert encerrou(p) == {**sinal, "motivo": None}
        assert post("/mcp", chama, p).status == 403 and connect("api.anthropic.com:443", p) == 403
        for _, _, cab in p.crm_falso.chegou:
            if cab["Authorization"] != f"Bearer {TOKEN}":
                assert cab["Authorization"] == f"Bearer {SEGREDO_DA_INSTALACAO}" and cab["X-Trabalhadores-Protocolo"] == "1"

    @caso
    def e1_causa_da_falha():
        def encerrar(nome, aviso, situacao=None, **crm):
            p = subir("causa-" + nome, aberta=False, crm=crm_falso(trabalho(), **crm))
            prog = Programa(p)
            prog.pronto()
            prog("proxima")
            p.passe.situacao = situacao
            assert prog("fim", {**fim("erro_do_programa"), **aviso})[0] == 200
            return encerrou(p), p

        base = {"execucao_id": EXECUCAO, "posse_id": POSSE, "motivo": "erro_do_programa"}
        sozinho = {"causa": "fechou_sozinho", "numero": 137}
        assert encerrar("sozinho", sozinho)[0] == {**base, **sozinho}
        assert encerrar("antigo", {})[0] == base  # um iniciar.py que ainda não diz a causa
        # fora da lista vira o genérico, e o texto não chega ao CRM nem ao registro
        for i, ruim in enumerate([{"causa": "SEGREDO do cliente", "numero": 1}, {"causa": ["fechou_sozinho"], "numero": 1}, {"causa": None, "numero": "SEGREDO"}]):
            corpo, p = encerrar(f"ruim{i}", ruim)
            assert corpo == base and "SEGREDO" not in p.saida.getvalue(), ruim
        assert encerrar("numero", {"causa": "fechou_sozinho", "numero": "SEGREDO"})[0] == {**base, "causa": "fechou_sozinho", "numero": None}
        # o erro que o programa declarou leva a última resposta ao pedido, e o que ela já explica não leva causa
        declarado = {"causa": "erro_declarado", "numero": None}
        assert encerrar("declarado", declarado, 400)[0] == {**base, "causa": "erro_declarado", "numero": 400}
        assert encerrar("explicado", declarado, 529)[0] == {**base, "motivo": "fornecedor_fora"}
        # o CRM de antes não conhece o campo: recusa, e a vaga volta sem ele; fora do ar é outra coisa, e a causa fica
        corpo, p = encerrar("crm-antigo", sozinho, encerrar=lambda c: (422, {}, {}) if "causa" in c else {"situacao": "falhou"})
        assert corpo == base and len(p.crm_falso.da("encerrar")) == 2
        vezes = []
        fora = lambda _: vezes.append(1) or ((503, {}, {}) if len(vezes) < 3 else {"situacao": "falhou"})
        assert encerrar("crm-fora", sozinho, encerrar=fora)[0] == {**base, **sozinho} and len(vezes) == 3

    @caso
    def e1b_crm_de_antes_recusa_a_hora_de_volta_ou_a_causa_e_a_vaga_volta():
        ate = int(time.time()) + 7200
        hora, causa = {"limite_ate": ate}, {"causa": "fechou_sozinho", "numero": 137}
        # o programa pode mandar os dois: ao CRM vai só o que explica o motivo
        casos = (("causa", "erro_do_programa", causa, {"causa", "numero"}), ("hora", "limite_do_plano", hora, {"limite_ate"}),
                 ("dois-causa", "erro_do_programa", {**hora, **causa}, {"causa", "numero"}),
                 ("dois-hora", "limite_do_plano", {**hora, **causa}, {"limite_ate"}))
        for nome, motivo, aviso, campos in casos:
            base = {"execucao_id": EXECUCAO, "posse_id": POSSE, "motivo": motivo}
            for situ, vezes in ((422, 2), (503, 3)):  # recusou: repete uma vez sem eles; fora do ar: nada se perde
                chegou = []
                def responder(c):
                    chegou.append(c)
                    recusa = set(c) & {"causa", "limite_ate"} if situ == 422 else len(chegou) < 3
                    return (situ, {}, {}) if recusa else {"situacao": "falhou"}
                p = subir(f"{nome}-{situ}", aberta=False, crm=crm_falso(trabalho(), encerrar=responder))
                prog = Programa(p)
                prog.pronto()
                prog("proxima")
                assert prog("fim", {**fim(motivo), **aviso})[0] == 200
                encerrou(p)
                corpos = p.crm_falso.da("encerrar")
                assert len(corpos) == vezes and set(corpos[0]) == set(base) | campos, (nome, situ, corpos)
                assert corpos[-1] == (base if situ == 422 else corpos[0]), (nome, situ, corpos)

    @caso
    def e2_sem_execucao_nada_passa():
        p = subir("ocioso", aberta=False)
        assert connect("api.anthropic.com:443", p) == 403
        for rota in ("/mcp", "/codex/responses", "/modelo/openai/v1/responses"):
            assert post(rota, chama, p).status == 403, rota
        assert p.crm_falso.chegou == []

    @caso
    def e3_pare_corta_o_que_estava_aberto():
        ordens = {"valor": "continue"}
        p = subir("pare", aberta=False, crm=crm_falso(trabalho(), sinal=lambda _: {"ordem": ordens["valor"]}))
        prog = Programa(p)
        prog.pronto()
        assert prog("proxima")[0] == 200
        velha, destino["porta"] = destino["porta"], eco.porta
        with tunel(ola_real("api.anthropic.com"), p) as s:
            destino["porta"] = velha
            ler(s, len(OLA_SERVIDOR))
            ordens["valor"] = "pare"
            s.settimeout(3)
            with contextlib.suppress(ConnectionResetError):
                while s.recv(65536):
                    pass
        assert prog("sinal", {"uso": None}) == (200, {"ordem": "pare"})
        assert post("/mcp", chama, p).status == 403
        assert not p.crm_falso.da("encerrar")  # a vaga só volta depois de o programa morrer, ou da espera dele
        # reclama da rede que o corte derrubou: nem o motivo nem a causa valem
        prog("fim", {**fim("erro_do_programa"), "causa": "erro_declarado", "numero": None})
        assert encerrou(p) == {"execucao_id": EXECUCAO, "posse_id": POSSE, "motivo": None}

    @caso
    def e4_prazo_corta_sozinho():
        curto = trabalho(prazo_em=(datetime.now(timezone.utc) + timedelta(seconds=2)).isoformat())
        p = subir("prazo", aberta=False, crm=crm_falso(curto))
        prog = Programa(p)
        prog.pronto()
        assert prog("proxima")[0] == 200
        assert post("/mcp", chama, p).status == 200
        time.sleep(2.1)
        assert post("/mcp", chama, p).status == 403
        prog("fim", {**fim("erro_do_programa"), "causa": "fechou_sozinho", "numero": 143})
        assert encerrou(p) == {"execucao_id": EXECUCAO, "posse_id": POSSE, "motivo": None}  # quem diz que foi o prazo é o CRM

    @caso
    def e5_programa_que_cai_devolve_a_vaga():
        p = subir("caiu", aberta=False, crm=crm_falso(trabalho()))
        prog = Programa(p)
        prog.pronto()
        prog("proxima")
        prog.c.close()
        assert encerrou(p)["motivo"] == "executor_caiu"
        assert not p.saudavel()

    @caso
    def e6_so_uma_conexao_controla():
        p = subir("controle", aberta=False, crm=crm_falso(trabalho(), trabalho(pedido="de outra empresa")))
        prog = Programa(p)
        prog.pronto()
        assert prog("proxima")[1]["pedido"] == "Olhe a semana."
        for rota, corpo in [("proxima", None), ("fim", fim()), ("sinal", {"uso": None}),
                            ("estado", {"saudavel": True, "conta": "conectada", "conta_valida_ate": None, "conta_id": None, "conta_sessao": None})]:
            assert Programa(p)(rota, corpo)[0] == 403, rota
        prog("fim", fim())
        encerrou(p)
        assert Programa(p)("proxima")[0] == 403  # a vaga abriu, mas o contêiner ainda é o mesmo
        assert len(p.crm_falso.fila) == 1

    @caso
    def e7a_so_a_hora_de_volta_que_faz_sentido_vai_ao_crm():
        agora = int(time.time())
        for nome, motivo, ate, vai in (("volta", "limite_do_plano", agora + 7200, True), ("passado", "limite_do_plano", agora - 60, False),
                                       ("absurda", "limite_do_plano", 9e18, False), ("sem", "limite_do_plano", None, False),
                                       ("outro", "login_vencido", agora + 7200, False)):
            p = subir("hora-" + nome, aberta=False, crm=crm_falso(trabalho()))
            prog = Programa(p)
            prog.pronto()
            assert prog("proxima")[0] == 200
            prog("fim", fim(motivo, limite_ate=ate))
            corpo = encerrou(p)
            assert ("limite_ate" in corpo) is vai, (nome, corpo)
            assert not vai or datetime.fromisoformat(corpo["limite_ate"]).timestamp() == ate

    @caso
    def e7_perdeu_o_acesso_pausa_e_nao_passa_para_a_chave():
        for motivo, situ in (("login_vencido", "vencida"), ("limite_do_plano", "limite_atingido")):
            p = subir("pausa-" + motivo, aberta=False, crm=crm_falso(trabalho(), trabalho()))
            prog = Programa(p)
            prog.pronto()
            assert prog("proxima")[0] == 200
            prog("fim", fim(motivo))
            assert encerrou(p)["motivo"] == motivo and p.conta() == situ
            prog.c.close()
            esperar(lambda: p.controlador is None)
            n = len(p.crm_falso.da("reivindicar"))
            prog = Programa(p)
            prog.pronto()  # o programa ainda se acha conectado: quem manda é a recusa que já houve
            assert prog("proxima") == (204, None)
            assert {c["modalidade"] for c in p.crm_falso.da("reivindicar")[n:]} == {"chave"}
            assert len(p.crm_falso.fila) == 1  # a segunda, da conta, ficou esperando
            p.informar()
            assert [c["conta"] for c in p.crm_falso.da("estado")[-2:]] == [situ, None]
            if motivo == "login_vencido":  # a pessoa entrou de novo
                p.janela.touch()
                assert p.conta() == "conectada"
                p.janela.unlink()

    @caso
    def e8_trabalho_que_nao_e_o_combinado_nao_roda():
        for i, ruim in enumerate([{"protocolo": 2}, {"programa": "claude_code"}, {"token": ""}, {"ferramentas": ["a b"]}, {"ferramentas": None},
                                  {"prazo_em": "2020-01-01T00:00:00Z"}, {"prazo_em": "x"}, {"ponto": []}, {"modelo": 5}]):
            p = subir(f"ruim{i}", aberta=False, crm=crm_falso(trabalho(**ruim)))
            prog = Programa(p)
            prog.pronto()
            assert prog("proxima") == (204, None), ruim
            assert encerrou(p)["motivo"] == "erro_do_programa", ruim
        # pediu pela conta e veio pela chave: não roda, porque seria gasto que ninguém escolheu
        p = subir("trocado", aberta=False, modalidades=("conta",), crm=crm_falso(reivindicar={"trabalho": trabalho(modalidade="chave")}))
        prog = Programa(p)
        prog.pronto()
        assert prog("proxima") == (204, None)
        assert esperar(lambda: p.crm_falso.da("encerrar"))[0]["motivo"] == "erro_do_programa"

    @caso
    def e9_crm_fora_nao_vira_laco():
        for i, fora in enumerate([(404, {}, {}), (426, {}, {}), (200, b"<html>", {}), (200, [], {}), (401, {}, {}), (302, {}, {"Location": "/login"})]):
            p = subir(f"fora{i}", aberta=False, crm=crm_falso(reivindicar=fora))
            p.intervalo_de_busca = 0.4
            prog = Programa(p)
            prog.pronto()
            assert prog("proxima") == (204, None), fora
            assert len(p.crm_falso.da("reivindicar")) <= 4 and p.crm is False
            assert [l["evento"] for l in linhas(p)].count("crm") == 2, linhas(p)  # respondeu ao estado, e parou

    @caso
    def f1_encerrar_insiste_ate_o_crm_ouvir():
        vezes = []
        p = subir("insiste", aberta=False, crm=crm_falso(trabalho(), encerrar=lambda _: vezes.append(1) or (
            (503, {}, {}) if len(vezes) < 3 else {"situacao": "concluida"})))
        prog = Programa(p)
        prog.pronto()
        prog("proxima")
        prog("fim", fim())
        esperar(lambda: p.passe is None)
        assert len(vezes) == 3

    @caso
    def f2_429_espera_e_queda_nao_repete():
        vezes = []
        p = subir("ferramenta", crm=crm_falso(**{"/api/mcp": lambda _: vezes.append(1) or (
            (429, {}, {"Retry-After": "1"}) if len(vezes) == 1 else {"ok": 1})}))
        t0 = time.monotonic()
        assert post("/mcp", chama, p).status == 200 and len(vezes) == 2 and time.monotonic() - t0 >= 1
        p.passe.prazo = time.monotonic() + 0.9  # esperar passaria do prazo: a recusa volta para o programa
        vezes.clear()
        assert post("/mcp", chama, p).status == 429 and len(vezes) == 1
        p = subir("ferramenta-cai", crm=crm_falso(**{"/api/mcp": lambda _: vezes.append(1) or (0, b"", {})}))
        vezes.clear()
        assert post("/mcp", chama, p).status == 502 and len(vezes) == 1

    @caso
    def f3_chave_fica_no_crm():
        p = subir("chave", codex=False, aberta=False,
                  crm=crm_falso(trabalho(modalidade="chave", programa="claude_code"), **{"modelo/anthropic/v1/messages": {"id": "msg"}}))
        prog = Programa(p)
        prog.pronto("desconectada")
        assert prog("proxima")[1]["modalidade"] == "chave"
        assert {c["modalidade"] for c in p.crm_falso.da("reivindicar")} == {"chave"}
        assert connect("api.anthropic.com:443", p) == 403  # nenhuma outra saída enquanto roda pela chave
        assert post("/modelo/anthropic/v1/messages?beta=true", {"model": "m"}, p, X_Api_Key=SEGREDO, Anthropic_Version="v",
                    Anthropic_Beta="effort-2025-11-24, mcp-client-2025-04-04,files-api-2025-04-14").status == 200
        rota, corpo, cab = p.crm_falso.chegou[-1]
        cab = {k.lower(): v for k, v in cab.items()}
        assert corpo == {"model": "m"} and cab["authorization"] == f"Bearer {SEGREDO_DA_INSTALACAO}"
        assert (cab["x-execucao"], cab["x-posse"], cab["anthropic-version"]) == (EXECUCAO, POSSE, "v")
        assert SEGREDO not in json.dumps(cab) and cab["anthropic-beta"] == "effort-2025-11-24"
        for rota in ("/modelo/anthropic/v1/models", "/modelo/anthropic/v1/messages?x=1", "/modelo/openai/v1/responses",
                     "/modelo/anthropic/v1/../../../estado"):
            assert post(rota, {}, p).status == 403, rota
        for situ, motivo in ((402, "sem_saldo"), (401, "sem_chave"), (529, "fornecedor_fora")):
            p.crm_falso.respostas["modelo/anthropic/v1/messages"] = (situ, {}, {})
            assert post("/modelo/anthropic/v1/messages", {}, p).status == situ
            assert p.motivo_final(p.passe) == motivo
        prog("fim", fim("erro_do_programa"))
        assert encerrou(p)["motivo"] == "fornecedor_fora" and p.pausa is None

    @caso
    def f3_corpo_da_anthropic_conferido():
        p = subir("corpo", codex=False, aberta=False, crm=crm_falso(
            trabalho(modalidade="chave", programa="claude_code"),
            **{f"modelo/anthropic/v1/messages{r}": {"id": "msg"} for r in ("", "/count_tokens")}))
        prog = Programa(p)
        prog.pronto("desconectada")
        prog("proxima")
        msg = lambda bloco: {"messages": [{"role": "user", "content": [bloco]}]}
        url = {"type": "image", "source": {"type": "url", "url": "https://exemplo.test/x"}}
        bom = [{}, {"tools": [{"name": "a", "input_schema": {"properties": {"source": {"type": "string"}}}}, {"type": "custom", "name": "b"}]},
               msg({"type": "image", "source": {"type": "base64", "data": "x"}}), msg({"type": "text", "text": '"mcp_servers"'})]
        ruim = [{"tools": [{"name": "a"}, {"type": "web_search_20250305", "name": "web_search"}]}, {"tools": [{"type": None, "name": "a"}]},
                {"tools": [{"type": "code_execution_20250522", "name": "x"}]}, {"mcp_servers": [{"type": "url"}]}, {"container": "c1"},
                msg(url), msg({"type": "document", "source": {"type": "file", "file_id": "f"}}),
                msg({"type": "tool_result", "tool_use_id": "t", "content": [url]}), {"system": [url]},
                msg({"type": "tool_changes", "tools": [{"type": "web_fetch_20250910", "name": "web_fetch"}]})]
        torto = [[], {"tools": {}}, {"tools": ["a"]}]
        for rota in ("/modelo/anthropic/v1/messages", "/modelo/anthropic/v1/messages/count_tokens"):
            for corpos, situ in ((bom, 200), (ruim, 403), (torto, 400)):
                for corpo in corpos:
                    n = len(p.crm_falso.da(rota[1:]))
                    assert post(rota, corpo, p).status == situ, (rota, corpo)
                    assert len(p.crm_falso.da(rota[1:])) == n + (situ == 200), corpo
            assert post(rota, b'{"tools": [], "tools": [{"type": "web_search"}]}', p).status == 400
            assert post(rota, {}, p, Content_Encoding="gzip").status == 415
        prog("fim", fim())
        encerrou(p)

    @caso
    def f3_so_passa_conteudo_que_veio_no_pedido():
        casos = json.loads((Path(__file__).resolve().parents[2] / "tests/fixtures/trabalhadores-conteudo-do-modelo.json").read_text(encoding="utf-8"))
        p = subir("embutido", codex=False, aberta=False, crm=crm_falso(
            trabalho(modalidade="chave", programa="claude_code"), **{"modelo/anthropic/v1/messages": {"id": "msg"}}))
        prog = Programa(p)
        prog.pronto("desconectada")
        prog("proxima")
        modo["valor"] = "fluxo"
        liberar.set()
        for c in casos:
            claude = c["fornecedor"] == "anthropic"
            chegou = lambda: p.crm_falso.da("modelo/anthropic/v1/messages") if claude else [json.loads(r[3]) for r in recebidos if r[1].endswith("/codex/responses")]
            n = len(chegou())
            r = post("/modelo/anthropic/v1/messages", c["pedido"], p) if claude else post("/codex/responses", c["pedido"])
            assert r.status == (200 if c["passa"] else 403) and len(chegou()) == n + c["passa"], (c["nome"], r.status)
            assert "sai" not in c or chegou()[-1] == c["sai"], c["nome"]
        cru = '{"context_management":{},"system":"%s"}'
        assert porteiro.conferir_pedido_anthropic((cru % "ação").encode())[1] == '{"system":"ação"}'.encode()
        assert porteiro.conferir_pedido_anthropic((cru % "\\ud800").encode())[1] == b'{"system": "\\ud800"}'
        prog("fim", fim())
        encerrou(p)

    @caso
    def f3_cada_par_so_faz_a_sua_parte():
        crm = crm_falso(trabalho(modalidade="chave"), trabalho())
        p = subir("so-conta", aberta=False, crm=crm, modalidades=("conta",))
        prog = Programa(p)
        prog.pronto()
        assert prog("proxima")[1]["modalidade"] == "conta"
        prog("fim", fim())
        encerrou(p)
        assert prog("proxima")[0] == 204 and len(crm.fila) == 1  # a da chave é do outro par
        p.informar()
        assert {e["modalidade"] for e in crm.da("estado")} == {"conta"}
        crm = crm_falso(trabalho())
        p = subir("so-chave", codex=False, aberta=False, crm=crm, modalidades=("chave",))
        prog = Programa(p)
        prog.pronto()
        assert prog("proxima")[0] == 204 and len(crm.fila) == 1
        p.informar()
        assert {e["modalidade"] for e in crm.da("estado")} == {"chave"}
        p.janela.touch()  # nem a janela de login abre saída aqui
        assert connect("api.anthropic.com:443", p) == 403

    @caso
    def f4_conta_nao_usa_a_porta_da_chave():
        p = subir("conta-so")
        assert post("/modelo/openai/v1/responses", {}, p).status == 403

    @caso
    def f5_janela_de_login():
        p = subir("login", aberta=False)
        assert connect("api.anthropic.com:443", p) == 403
        p.janela.touch()
        assert connect("api.anthropic.com:443", p) == 200
        assert post("/mcp", chama, p).status == 403 and post("/codex/responses", p=p).status == 403
        velho = time.time() - porteiro.PRAZO_LOGIN - 10
        os.utime(p.janela, (velho, velho))
        assert connect("api.anthropic.com:443", p) == 403

    @caso
    def f6_aviso_torto_nao_muda_nada():
        p = subir("torto", aberta=False)
        certo = {"saudavel": True, "conta": "conectada", "conta_valida_ate": None, "conta_id": None, "conta_sessao": None}
        for ruim in [{}, {**certo, "x": 1}, {**certo, "conta": "limite_atingido"}, {**certo, "saudavel": 1}, {**certo, "conta_id": "x" * 301},
                     {**certo, "conta_sessao": "x" * 32}, {**certo, "conta_sessao": 5}]:
            assert Programa(p)("estado", ruim)[0] == 400, ruim
            esperar(lambda: p.controlador is None)
        assert p.estado["saudavel"] is False
        for ruim in [{"entrada": -1, "entrada_em_cache": 0, "saida": 0}, {"entrada": True, "entrada_em_cache": 0, "saida": 0}, {"entrada": 1}, 5]:
            assert Programa(p)("sinal", {"uso": ruim})[0] == 400, ruim
            esperar(lambda: p.controlador is None)
        assert Programa(p)("fim", fim("inventado"))[0] == 400

    @caso
    def f7_estado_no_formato_do_contrato():
        p = subir("estado", aberta=False)
        prog = Programa(p)
        prog.pronto(conta_valida_ate="2099-01-02T03:04:05+02:00", conta_id="pessoa@exemplo.test|org")
        p.informar()
        conta, chave = p.crm_falso.da("estado")
        assert set(conta) == {"programa", "modalidade", "versao_do_programa", "versao_do_executor", "saudavel", "conta",
                              "conta_valida_ate", "conta_resumo", "conta_sessao"} == set(chave)
        assert (conta["conta_sessao"], chave["conta_sessao"]) == (ENTRADA, None)
        assert conta["conta_valida_ate"] == "2099-01-02T01:04:05.000Z" and len(conta["conta_resumo"]) == 64
        assert "exemplo" not in json.dumps(p.crm_falso.chegou) + p.saida.getvalue()
        assert (chave["modalidade"], chave["conta"], chave["conta_resumo"]) == ("chave", None, None)
        prog.pronto(conta_valida_ate="2020-01-02T03:04:05Z")
        assert p.conta() == "vencida"

    @caso
    def f8_codigo_de_ligar():
        # os mesmos valores de tests/unit/trabalhadores-nucleo.test.ts
        segredo = "segredo-ficticio-" * 3
        assert porteiro.codigo_de_ligar(segredo, "claude_code", 984000, "a" * 32) == "XXDMZR3BZD"
        assert porteiro.codigo_de_ligar(segredo, "codex", 984001, "b" * 32) == "8UNQ2HUGJD"
        # o código é da entrada de agora; sem ninguém na conta, não há código
        p = subir("codigo", aberta=False)
        prog = Programa(p)
        for conta, entrada in (("conectada", ENTRADA), ("conectada", OUTRA_ENTRADA), ("desconectada", None)):
            prog.pronto(conta, conta_sessao=entrada)
            assert p.arquivo_ligacao.read_text() == (entrada or "")

    @caso
    def f8_o_crm_sabe_da_entrada_nova_antes_de_entregar_trabalho():
        p = subir("entrada", aberta=False, crm=crm_falso(trabalho(), trabalho()))
        prog = Programa(p)
        prog.pronto(conta_id="ana")
        assert prog("proxima")[0] == 200
        prog("fim", fim())
        encerrou(p)
        prog.c.close()
        esperar(lambda: p.controlador is None)
        p.crm_falso.chegou.clear()
        prog = Programa(p)
        prog.pronto(conta_sessao=OUTRA_ENTRADA)  # o programa não diz de quem é
        assert prog("proxima")[0] == 200
        rotas = [r for r, _, _ in p.crm_falso.chegou]
        assert rotas.index("estado") < rotas.index("reivindicar"), rotas
        aviso = p.crm_falso.da("estado")[0]
        assert (aviso["conta_sessao"], aviso["conta_resumo"]) == (OUTRA_ENTRADA, None)  # quem estava antes não vale para esta

    @caso
    def f8_sem_conseguir_avisar_o_crm_nao_pede_trabalho():
        p = subir("sem-aviso", aberta=False, modalidades=("conta",), crm=crm_falso(trabalho(), estado=(503, {}, {})))
        prog = Programa(p)
        prog.pronto()
        assert prog("proxima") == (204, None) and not p.crm_falso.da("reivindicar")

    @caso
    def f8_conta_que_nao_e_a_ligada_nao_gasta():
        for nome, quem, passa in (("mesma", "ana", True), ("outra", "bruno", False), ("calada", None, False)):
            p = subir("identidade-" + nome, aberta=False)
            p.crm_falso.fila.append(trabalho(conta_resumo=p.resumo("ana")))
            prog = Programa(p)
            prog.pronto()
            assert prog("proxima")[0] == 200
            modo["valor"] = "fluxo"
            liberar.set()
            n = len(recebidos)
            assert post("/codex/responses", p=p, ChatGPT_Account_ID=quem).status == (200 if passa else 403), nome
            assert len(recebidos) == n + passa, nome
            if passa:
                prog("fim", fim())
            else:
                assert prog("sinal", {"uso": None}) == (200, {"ordem": "pare"})
                prog("fim", fim("erro_do_programa"))
            assert encerrou(p)["motivo"] == (None if passa else "conta_trocada"), nome

    @caso
    def f9_parar_o_porteiro_devolve_a_vaga():
        p = subir("largar", aberta=False, crm=crm_falso(trabalho()))
        prog = Programa(p)
        prog.pronto()
        prog("proxima")
        p.largar()
        assert encerrou(p)["motivo"] == "executor_caiu"

    if falhas:
        raise SystemExit("\n".join(["FALHOU", *falhas]))

    # ------------------------------------------------------------ registro
    CAMPOS = {"quando", "evento", "metodo", "dominio", "rota", "tamanho", "tamanho_resposta", "situacao",
              "ferramentas", "rpc", "motivo", "nome_tls"}
    PROIBIDOS = (SEGREDO, TOKEN, POSSE, SEGREDO_DA_INSTALACAO)
    for l in linhas():
        assert set(l) <= CAMPOS and {"quando", "evento", "metodo", "dominio", "rota", "situacao"} <= set(l), l
    assert any(l.get("rpc") == "tools/call" and l.get("ferramentas") == ["ler_conversa"] for l in linhas())
    assert any(l["situacao"] == 403 and l["rota"] == "/codex/%2e%2e/ps/mcp" for l in linhas())
    assert any(l["situacao"] == 403 and l["dominio"] == "mcp-proxy.anthropic.com:443" for l in linhas())
    assert any(l["rota"] == "/codex/models" and l["situacao"] == 200 for l in linhas())
    assert not any("?" in l["rota"] for l in linhas())

for p in todos:  # nada do que é segredo aparece no que fica escrito
    escrito = "" if p.saida.closed else p.saida.getvalue()
    assert not [x for x in PROIBIDOS if x in escrito], escrito
assert not [x for x in PROIBIDOS if x in erros.getvalue()]
assert "Traceback" not in erros.getvalue(), erros.getvalue()
print("ok")

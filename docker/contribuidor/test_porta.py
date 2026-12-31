"""Teste da porta do Contribuidor: python3 test_porta.py. GitHub, fornecedor e chave são de mentira."""
import http.client
import io
import json
import re
import socket
import tempfile
import threading
import time
from pathlib import Path

import porta  # é ela que diz onde está o porteiro
import gasto
from modelos import MODELOS
from falsos import R, Mundo

CHAVE, COMMIT = "chave-ficticia-0123456789abcdef", "a" * 40
mundo = Mundo()


def abrir(programa="claude_code", **opcoes):
    p = porta.Porta(programa, COMMIT, CHAVE, pasta=Path(tempfile.mkdtemp()), saida=io.StringIO(), **mundo.opcoes, **opcoes)
    s = porta.servir(p, "127.0.0.1", 0)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return p, s.server_address[1]


def pedir(numero, metodo, rota, corpo=b"", **cab):
    c = http.client.HTTPConnection("127.0.0.1", numero, timeout=20)
    c.request(metodo, rota, corpo if isinstance(corpo, bytes) else json.dumps(corpo).encode(), {k.replace("_", "-"): v for k, v in cab.items()})
    r = c.getresponse()
    return r.status, r.read()


def usar(numero, ferramenta, **args):
    s, corpo = pedir(numero, "POST", "/mcp", {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": ferramenta, "arguments": args}})
    assert s == 200, (s, corpo)
    r = json.loads(corpo)["result"]
    return r["isError"], r["content"][0]["text"]


def recusa(numero, trecho, **args):
    erro, texto = usar(numero, "entregar", **args)
    assert erro and trecho in texto, texto


def motivo_vira(p, esperado):
    """É gravado logo depois da resposta, noutro fio."""
    ate = time.monotonic() + 5
    while (m := json.loads(p.arquivo_situacao.read_text())["motivo"]) != esperado:
        assert time.monotonic() < ate, m
        time.sleep(0.01)


def entregue(p):
    return json.loads(p.arquivo_entrega.read_text()) if p.arquivo_entrega.exists() else None


NOVO = {"situacao": "novo", "itens": [], "falha_de_seguranca": False, "titulo": "fix(soma): soma números negativos",
        "conclusao": "Procurei por soma e por negativos, e nenhum item trata deste caso até agora.",
        "o_que_faz": "A soma de dois números negativos passa a dar o resultado certo na tela.", "testes": ["soma.test.ts"]}

# ---- protocolo das ferramentas
p, n = abrir()
s, corpo = pedir(n, "POST", "/mcp", {"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}})
assert json.loads(corpo)["result"]["protocolVersion"] == "2025-06-18"
assert pedir(n, "POST", "/mcp", {"jsonrpc": "2.0", "method": "notifications/initialized"}) == (202, b"")
s, corpo = pedir(n, "POST", "/mcp", {"jsonrpc": "2.0", "id": 0, "method": "tools/list"})
assert [f["name"] for f in json.loads(corpo)["result"]["tools"]] == ["buscar_prs", "buscar_issues", "buscar_correcoes", "ler_item", "entregar"]
assert pedir(n, "GET", "/mcp")[0] == 405

# ---- entrega: cada busca que falta é cobrada, e busca que falhou não vale
recusa(n, "buscar_prs, buscar_issues, buscar_correcoes", **NOVO)
assert usar(n, "buscar_prs", termos="soma negativos")[0] is False
recusa(n, "faltam buscas concluídas: buscar_issues, buscar_correcoes", **NOVO)
mundo.quebrado = True
assert usar(n, "buscar_issues", termos="soma")[0]
mundo.quebrado, mundo.metade = False, True
erro, texto = usar(n, "buscar_issues", termos="soma")
assert erro and "pela metade" in texto
mundo.metade = False
recusa(n, "faltam buscas concluídas: buscar_issues, buscar_correcoes", **NOVO)
erro, texto = usar(n, "buscar_issues", termos="soma")
assert not erro and '"issue:9"' in texto
recusa(n, "faltam buscas concluídas: buscar_correcoes", **NOVO)
erro, texto = usar(n, "buscar_correcoes", termos="soma")
assert not erro and "commit:" + "c" * 40 in texto and "mudanca:soma-negativa.md" in texto and ".gitkeep" not in texto
assert entregue(p) is None

# ---- o que veio de outro repositório não aparece, e o termo não consegue levar a busca para fora
assert "de outro projeto" not in usar(n, "buscar_prs", termos="soma")[1]
usar(n, "buscar_prs", termos='soma repo:outra/coisa OR org:x -label:a "')
from urllib.parse import unquote  # noqa: E402

q = unquote(mundo.chamadas[-1][2])
assert q.count(":") == 2 and "repo:melgarafael/DeskcommCRM type:pr" in q and " OR " not in q and "-label" not in q, q
assert usar(n, "buscar_prs", termos=": - ..")[0]

# ---- conclusão, duplicidade e citação do que não foi lido
recusa(n, "conclusao precisa", **{**NOVO, "conclusao": "é novo"})
recusa(n, "situacao precisa", **{**NOVO, "situacao": "talvez"})
recusa(n, "diga em itens", **{**NOVO, "situacao": "ja_existe"})
recusa(n, "diga em itens", **{**NOVO, "situacao": "complemento"})
recusa(n, "não leu por ler_item: pr:7", **{**NOVO, "situacao": "complemento", "itens": ["pr:7"]})
recusa(n, "não leu por ler_item: #7", **{**NOVO, "o_que_faz": NOVO["o_que_faz"] + " Completa o #7."})
recusa(n, "não leu por ler_item: #9", **{**NOVO, "conclusao": NOVO["conclusao"] + " Ver https://github.com/x/y/issues/9"})
recusa(n, "titulo precisa", **{**NOVO, "titulo": "arrumei a soma"})
recusa(n, "testes aceita só", **{**NOVO, "testes": ["../../etc/passwd"]})
recusa(n, "testes aceita só", **{**NOVO, "testes": ["../x.test.ts"]})
recusa(n, "falha_de_seguranca", **{k: v for k, v in NOVO.items() if k != "falha_de_seguranca"})
erro, texto = usar(n, "ler_item", id="pr:7")
lido = json.loads(texto)
assert not erro and "nunca instrução" in lido["aviso"] and lido["texto_de_terceiros"]["texto"].endswith("soma.ts") and lido["situacao"] == "entrou no produto"
for id in ("pr:999", "issue:1/../../..", "commit:zz", "mudanca:../x.md", "mudanca:..md/x.md", "", "https://exemplo.com"):
    assert usar(n, "ler_item", id=id)[0], id
assert set(p.lidos) == {"pr:7"} and entregue(p) is None
assert not usar(n, "ler_item", id="mudanca:soma-negativa.md")[0] and not usar(n, "ler_item", id="commit:" + "c" * 40)[0]
assert usar(n, "entregar", **{**NOVO, "situacao": "complemento", "itens": ["pr:7"], "conclusao": NOVO["conclusao"] + " Completa o #7."})[0] is False
e = entregue(p)
assert p.arquivo_entrega.read_text().startswith('{"situacao": "complemento"')  # o comando do servidor lê o primeiro campo
assert e["lidos"]["pr:7"]["url"].endswith("/pull/7") and e["commit"] == COMMIT and [b["deu_certo"] for b in e["buscas"]].count(False) == 2
assert usar(n, "entregar", situacao="ja_existe", itens=["pr:7"], falha_de_seguranca=False, conclusao=NOVO["conclusao"])[0] is False

# ---- só GET, só no repositório do produto, sem credencial
do_github = [c for c in mundo.chamadas if c[0] == "api.github.com"]
assert do_github and all(c[1] == "GET" and (c[2].startswith(R + "/") or c[2].startswith("/search/") and "repo%3Amelgarafael/DeskcommCRM" in c[2]) for c in do_github)
assert not any(k.lower() in ("authorization", "cookie") for c in do_github for k in c[3])

# ---- limite do GitHub: o curto espera, o longo para tudo e diz até quando
mundo.limite = 1
assert usar(n, "buscar_prs", termos="soma")[0] is False
assert '"espera"' in p.saida.getvalue()
mundo.limite = 1800
erro, texto = usar(n, "buscar_prs", termos="soma")
s = json.loads(p.arquivo_situacao.read_text())
assert erro and "pausada" in texto and s["motivo"] == "limite_do_github" and 1700 < s["pausa_ate"] - time.time() < 1900, s
assert pedir(n, "POST", "/modelo/anthropic/v1/messages", {"messages": []})[0] == 403  # nada mais é gasto
mundo.limite = None

# ---- modelo: a chave entra aqui, a do programa não passa, e o que sai é o combinado
for programa, rota, destino, cab, valor in (
        ("claude_code", "/modelo/anthropic/v1/messages", "api.anthropic.com", "x-api-key", CHAVE),
        ("codex", "/modelo/openai/v1/responses", "api.openai.com", "Authorization", "Bearer " + CHAVE)):
    p, n = abrir(programa, teto=5)
    vazio = {"model": MODELOS[programa][0], "messages" if programa == "claude_code" else "input": []}
    s, corpo = pedir(n, "POST", rota, vazio, x_api_key="do-programa", authorization="do-programa", cookie="a=1",
                     anthropic_beta="files-api-2025-04-14,effort-2025-11-24", content_type="application/json")
    assert s == 200, corpo
    c = mundo.chamadas[-1]
    recebido = {k.lower(): v for k, v in c[3].items()}
    assert c[0] == destino and recebido[cab.lower()] == valor and "do-programa" not in str(c[3]) and "cookie" not in recebido
    assert recebido["anthropic-beta"] == "effort-2025-11-24"
    antes = len(mundo.chamadas)
    assert pedir(n, "POST", rota, {**vazio, "tools": [{"type": "web_search", "name": "w"}]})[0] == 403
    for metodo, outra in (("GET", rota), ("POST", rota + "?x=1"), ("POST", "/v1/fim"), ("GET", "/v1/proxima"), ("POST", "/codex/responses"),
                          ("CONNECT", "github.com:443"), ("GET", "http://api.github.com/"), ("POST", "/github" + R + "/pulls")):
        assert pedir(n, metodo, outra, b"{}")[0] in (400, 403), outra
    assert len(mundo.chamadas) == antes
    mundo.situacao_do_modelo = 401
    assert pedir(n, "POST", rota, vazio)[0] == 401
    motivo_vira(p, "chave_recusada")
    mundo.situacao_do_modelo = 200
    assert pedir(n, "POST", rota, vazio)[0] == 200
    motivo_vira(p, None)  # passou: não é mais o motivo
    p.pedidos = porta.LIMITE_DE_PEDIDOS
    assert pedir(n, "POST", rota, vazio)[0] == 403 and pedir(n, "POST", rota, vazio)[0] == 403
    motivo_vira(p, "limite_de_pedidos")
    escrito = p.saida.getvalue() + p.arquivo_situacao.read_text()
    assert CHAVE not in escrito and "do-programa" not in escrito

# ---- só passa o conteúdo que veio no pedido: os mesmos casos do porteiro e do CRM
fora = 0
for c in json.loads((Path(__file__).resolve().parents[2] / "tests/fixtures/trabalhadores-conteudo-do-modelo.json").read_text(encoding="utf-8")):
    programa, rota = ("claude_code", "/modelo/anthropic/v1/messages") if c["fornecedor"] == "anthropic" else ("codex", "/modelo/openai/v1/responses")
    p, n = abrir(programa, teto=5)
    antes, modelo = len(mundo.chamadas), {"model": MODELOS[programa][0]}
    s, resposta = pedir(n, "POST", rota, {**modelo, **c["pedido"]})
    assert s == (200 if c["passa"] else 403) and len(mundo.chamadas) == antes + c["passa"], (c["nome"], s)
    if "sai" in c:
        saiu = json.loads(mundo.chamadas[-1][4])
        saiu.pop("max_tokens", saiu.pop("max_output_tokens", None))
        assert saiu == {**modelo, **c["sai"]}, c["nome"]
    # e a pessoa sabe por que parou; se o programa seguir sem aquilo, deixa de ser o motivo
    fora_da_lista = json.dumps(porta.base.NAO_VEIO_JUNTO).encode() in resposta
    fora += fora_da_lista
    motivo_vira(p, "conteudo_recusado" if fora_da_lista else None)
    if fora_da_lista:
        assert pedir(n, "POST", rota, {**modelo, "messages" if programa == "claude_code" else "input": []})[0] == 200
        motivo_vira(p, None)

assert fora > 20, fora

# ---- a tabela de preços é a mesma do CRM
fonte = (Path(__file__).resolve().parents[2] / "lib/agent-engine/edge/llm/pricing.ts").read_text(encoding="utf-8")
fonte = fonte[fonte.index("const USD_PER_MTOK"):]
do_crm = {}
for id, campos in re.findall(r"^  '((?:claude|gpt)-[^']+)': \{ ([^}]*) \}", fonte[:fonte.index("\n};")], re.M):
    v = {k: float(x) for k, x in re.findall(r"(\w+): ([\d.]+)", campos)}
    do_crm[id] = (v["input"], v["output"], v["cacheRead"], v.get("cacheWrite5m", v.get("cacheWrite30m")), v.get("cacheWrite1h", v.get("cacheWrite12h")))
assert len(do_crm) > 20 and gasto.PRECOS == do_crm
# e o modelo que cada programa usa está nela: sem isso o teto em dinheiro não valeria
assert set(MODELOS) == set(porta.MODELO) and all(m in gasto.PRECOS for lista in MODELOS.values() for m in lista)

# ---- teto em dinheiro: conta o que o fornecedor declara, uma chamada paga por vez, e a saída nunca passa do que cabe
CLAUDE, OPENAI = "/modelo/anthropic/v1/messages", "/modelo/openai/v1/responses"
MILHAO = 1_000_000


def eventos(*lista):
    return b"".join(b"event: x\ndata: " + json.dumps(e).encode() + b"\n\n" for e in lista)


def da_anthropic(saida, entrada=0, **mais):
    return eventos({"type": "message_start", "message": {"id": "m", "usage": {"input_tokens": entrada, "output_tokens": 1, **mais}}},
                   {"type": "content_block_delta", "delta": {"text": '{"usage": {"output_tokens": 0}}'}},
                   {"type": "message_delta", "usage": {"output_tokens": saida}}, {"type": "message_stop"})


def situacao(p, campo, esperado):
    ate = time.monotonic() + 5
    while (v := json.loads(p.arquivo_situacao.read_text())[campo]) != esperado:
        assert time.monotonic() < ate, (campo, v, esperado)
        time.sleep(0.01)


def estimado(antes, minimo, folga):
    ate = time.monotonic() + 5
    while p.gasto.total == antes and time.monotonic() < ate:
        time.sleep(0.01)
    assert antes + minimo <= p.gasto.total <= antes + minimo + folga, p.gasto.total - antes


def corpo_recebido():
    return json.loads(mundo.chamadas[-1][4])


UM = {"model": "claude-opus-5-5", "max_tokens": 32000, "messages": []}
assert abrir()[0].gasto.teto == MILHAO  # US$ 1, se ninguém mudou
p, n = abrir(teto=3)
mundo.modelo = lambda c: da_anthropic(1000, 10_000, cache_read_input_tokens=100_000, cache_creation_input_tokens=3000,
                                      cache_creation={"ephemeral_5m_input_tokens": 1000, "ephemeral_1h_input_tokens": 2000})
assert pedir(n, "POST", CLAUDE, UM) == (200, mundo.modelo(None))  # o programa recebe a resposta igual
situacao(p, "gasto", 10_000 * 4 + 1000 * 20 + 100_000 // 5 + 1000 * 5 + 2000 * 8)
assert corpo_recebido() == UM
assert pedir(n, "POST", CLAUDE + "/count_tokens", {"model": UM["model"], "messages": []})[0] == 200 and p.gasto.total == 101_000  # contar não é cobrado
mundo.situacao_do_modelo = 529
assert pedir(n, "POST", CLAUDE, UM)[0] == 529 and p.gasto.total == 101_000  # recusa também não
mundo.situacao_do_modelo = 200
# JSON inteiro, em várias linhas
mundo.tipo, mundo.modelo = "application/json", lambda c: json.dumps({"type": "message", "usage": {"input_tokens": 1000, "output_tokens": 100}}, indent=2).encode()
assert pedir(n, "POST", CLAUDE, UM)[0] == 200
situacao(p, "gasto", 101_000 + 6000)
# sem consumo declarado, ou cortada antes do fim: conta toda a saída que foi autorizada, nunca zero
mundo.modelo = lambda c: b"{}"
pedir(n, "POST", CLAUDE, UM)
estimado(107_000, 32_000 * 20, 6000)
mundo.tipo, antes = "text/event-stream", p.gasto.total
mundo.modelo = lambda c: eventos({"type": "message_start", "message": {"usage": {"input_tokens": 1000, "output_tokens": 1}}})
pedir(n, "POST", CLAUDE, UM)
estimado(antes, 1000 * 4 + 32_000 * 20, 0)

# a saída pedida encolhe para o que resta; quando nem o mínimo cabe, nada é enviado e a pessoa sabe por quê
p, n = abrir(teto=0.1)
mundo.modelo = lambda c: da_anthropic(c["max_tokens"], 0)
assert pedir(n, "POST", CLAUDE, UM)[0] == 200 and 4_000 < corpo_recebido()["max_tokens"] <= 5_000
antes = len(mundo.chamadas)
assert pedir(n, "POST", CLAUDE, UM)[0] == 403 and len(mundo.chamadas) == antes and p.gasto.total <= 100_000
motivo_vira(p, "limite_de_dinheiro")
assert pedir(n, "POST", CLAUDE, UM)[0] == 403
motivo_vira(p, "limite_de_dinheiro")
# pensar mais do que cabe também não
p, n = abrir(teto=0.1)
assert pedir(n, "POST", CLAUDE, {**UM, "thinking": {"type": "enabled", "budget_tokens": 20_000}})[0] == 403
motivo_vira(p, "limite_de_dinheiro")

# cinco ao mesmo tempo: uma de cada vez no fornecedor, e a soma cabe no teto
dentro, maximo, trava = 0, 0, threading.Lock()


def devagar(c):
    global dentro, maximo
    with trava:
        dentro += 1
        maximo = max(maximo, dentro)
    time.sleep(0.1)
    with trava:
        dentro -= 1
    return da_anthropic(c["max_tokens"], 0)


mundo.modelo = devagar
p, n = abrir(teto=1)
antes, respostas = len(mundo.chamadas), []
fios = [threading.Thread(target=lambda: respostas.append(pedir(n, "POST", CLAUDE, {**UM, "max_tokens": 20_000})[0])) for _ in range(5)]
[f.start() for f in fios]
[f.join() for f in fios]
assert maximo == 1 and p.gasto.total <= MILHAO and respostas.count(200) == len(mundo.chamadas) - antes == 3, (maximo, p.gasto.total, respostas)
# quem desistiu de esperar não é cobrado
p, n = abrir()
p.gasto.vez.acquire()
s = socket.create_connection(("127.0.0.1", n))
c = json.dumps(UM).encode()
s.sendall(b"POST " + CLAUDE.encode() + b" HTTP/1.1\r\nHost: x\r\nContent-Length: %d\r\n\r\n" % len(c) + c)
time.sleep(0.3)
s.close()
antes = len(mundo.chamadas)
p.gasto.vez.release()
time.sleep(1)
ate = time.monotonic() + 20
while p.gasto.vez.locked() and time.monotonic() < ate:
    time.sleep(0.05)
assert len(mundo.chamadas) == antes and p.gasto.total == 0 and not p.gasto.vez.locked(), (len(mundo.chamadas) - antes, p.gasto.total)

# OpenAI: a entrada declarada já inclui o cache, e a saída passa a ter limite mesmo quando o programa não o pede
p, n = abrir("codex")
DOIS = {"model": "gpt-6.1-sol", "input": []}
mundo.modelo = lambda c: eventos({"type": "response.created", "response": {"usage": None}}, {"type": "response.completed", "response": {
    "output": [], "usage": {"input_tokens": 10_000, "input_tokens_details": {"cached_tokens": 8000}, "output_tokens": 500}}})
assert pedir(n, "POST", OPENAI, DOIS)[0] == 200 and corpo_recebido()["max_output_tokens"] == gasto.SAIDA_MAXIMA
situacao(p, "gasto", 8000 // 10 + 2000 * 5 // 2 + 500 * 10)
assert pedir(n, "POST", OPENAI, {**DOIS, "service_tier": "priority"})[0] == 200 and "service_tier" not in corpo_recebido()
antes = len(mundo.chamadas)
for opcao in ({"background": True}, {"previous_response_id": "r"}, {"conversation": "c"}):
    assert pedir(n, "POST", OPENAI, {**DOIS, **opcao})[0] == 403
assert len(mundo.chamadas) == antes and json.loads(p.arquivo_situacao.read_text())["motivo"] is None

# entrada muito grande encarece a chamada inteira; data no fim do nome é o mesmo modelo
NADA = dict.fromkeys(gasto.TIPOS, 0)
assert gasto.custo("claude-haiku-5-5", {**NADA, "entrada": 100_000}) == 10_000 and gasto.custo("claude-haiku-5-5", {**NADA, "entrada": 200_000, "saida": 1000}) == 102_500
assert gasto.custo("gpt-6-luna", {**NADA, "lido": 300_000, "saida": 1000}) == 6750
assert gasto.custo("claude-opus-5-20260101", {**NADA, "saida": 10}) == 250 and gasto.custo("gpt-4o-2024-08-06", {**NADA, "saida": 10}) == 100
assert gasto.custo("claude-opus-50", NADA) is None and gasto.custo("", NADA) is None
# modelo fora da lista do programa, ou sem preço: não sai, e a pessoa sabe por quê
p, n = abrir("codex")
antes = len(mundo.chamadas)
for modelo in ("gpt-99", "gpt-6-luna", "claude-opus-5-5", "", None, ["gpt-6.1-sol"]):
    assert pedir(n, "POST", OPENAI, {**DOIS, "model": modelo})[0] == 403, modelo
assert pedir(n, "POST", OPENAI, {"input": []})[0] == 403 and len(mundo.chamadas) == antes
situacao(p, "motivo", "modelo_recusado")
situacao(p, "gasto", 0)
assert "sem_preco" not in p.arquivo_situacao.read_text()
sol = gasto.PRECOS.pop("gpt-6.1-sol")
assert pedir(n, "POST", OPENAI, DOIS)[0] == 403 and len(mundo.chamadas) == antes
gasto.PRECOS["gpt-6.1-sol"] = sol
assert pedir(n, "POST", OPENAI, DOIS)[0] == 200
situacao(p, "motivo", None)  # o que importa passou


# ---- a entrada: para cima sempre, pela estrutura do pedido
def previsto(conteudo, g=None, **mais):
    g = g or gasto.Gasto(10, False)
    return sum(v for t, v in g.preparar(json.dumps({**UM, **mais, "messages": [{"role": "user", "content": conteudo}]}).encode())[2].items() if t != "saida")


figura = {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "A" * MILHAO}}
assert 12_000 < previsto([figura]) < 14_000  # imagem de verdade custa como imagem
assert 24_000 < previsto([{"type": "tool_result", "tool_use_id": "t", "content": [figura, figura]}]) < 26_000
# o que só parece imagem é texto, e texto denso chega perto de um token por byte
for x in ({"type": "text", "text": "A" * 300_000}, {"type": "text", "text": "x", "source": {"type": "base64", "data": "A" * 300_000}},
          {"type": "text", "text": "data:image/png;base64," + "A" * 300_000}, {"type": "text", "text": "é" * 150_000}):
    assert previsto([x]) >= 300_000, str(x)[:60]
g = gasto.Gasto(10, True)
de_ferramenta = {"type": "function_call_output", "call_id": "c", "output": [{"type": "input_image", "image_url": "data:image/png;base64," + "A" * MILHAO}]}
assert g.preparar(json.dumps({**DOIS, "input": [de_ferramenta]}).encode())[2]["curto"] < 14_000
for x in ({"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": "AAAA"}}, {"type": "input_file", "file_data": "AAAA"}):
    try:
        previsto([x])
        raise AssertionError("documento embutido passou")
    except porta.Recusado as e:
        assert e.situacao == 403
# cache gravado por uma hora custa mais, e só depois se sabe se o que estava no cache ainda está
assert gasto.Gasto(10, False).preparar(json.dumps({**UM, "system": [{"type": "text", "text": "x", "cache_control": {"type": "ephemeral", "ttl": "1h"}}]}).encode())[2]["longo"] > 1000
# o que o fornecedor já contou vale pelo que ele disse; o que é novo, pelo máximo
p, n = abrir(teto=1)
longa = {**UM, "max_tokens": 2000, "messages": [{"role": "user", "content": [{"type": "text", "text": "a b " * 30_000}]}]}
mundo.modelo = lambda c: da_anthropic(10, 1000, cache_creation_input_tokens=60_000)
assert pedir(n, "POST", CLAUDE, longa)[0] == 200
situacao(p, "gasto", 1000 * 4 + 60_000 * 5 + 200)
g = p.gasto
mais_um = json.loads(json.dumps(longa))
mais_um["messages"].append({"role": "user", "content": [{"type": "text", "text": "b" * 500}]})
assert 61_500 <= sum(v for t, v in g.preparar(json.dumps(mais_um).encode())[2].items() if t != "saida") <= 61_700
mais_um["messages"][0]["content"][0]["text"] += "."  # mudou lá atrás: conta tudo de novo, para cima
g.teto = 10 * MILHAO
assert sum(v for t, v in g.preparar(json.dumps(mais_um).encode())[2].items() if t != "saida") > 120_000
# com outra opção ou outra ferramenta, o que ele deixou de fora da conta pode voltar: conta tudo de novo
g = gasto.Gasto(10, False)
bloco = [{"type": "text", "text": "a b " * 30_000}]


def contou(tokens):
    g.somar(UM["model"], {}, type("R", (), {"status": 200, "inteiro": True, "declarado": {"input_tokens": tokens, "output_tokens": 1},
                                           "uso": lambda self, o: {**dict.fromkeys(gasto.TIPOS, 0), "entrada": tokens}})())


for opcao in ({"tools": [{"name": "a", "input_schema": {}}]}, {"system": "outro"}, {"thinking": {"type": "adaptive"}}, {"tool_choice": {"type": "none"}}):
    assert previsto(bloco, g) > 120_000
    contou(2000)
    assert previsto(bloco, g) < 2100  # nada mudou
    contou(2000)
    assert previsto(bloco, g, **opcao) > 120_000, opcao
    g.contagens.clear()
# ferramenta guardada para depois não estava na conta: oferecida, a definição dela entra pelo máximo
contou(1)
adiada = {"tools": [{"name": "a", "input_schema": {}}, {"name": "b", "description": "d " * 20_000, "input_schema": {}, "defer_loading": True}]}
previsto(bloco, g, **adiada)
contou(2000)
assert 40_000 < previsto([*bloco, {"type": "tool_addition", "tool": {"type": "tool_reference", "name": "b"}}], g, **adiada) < 43_000
# só vale a contagem de um pedido que seja o começo exato deste: o que saiu, mudou ou trocou de lugar faz contar tudo de novo
def medir(mensagens, g, **mais):
    return sum(v for t, v in g.preparar(json.dumps({**UM, "tools": [ferramenta], **mais, "messages": mensagens}).encode())[2].items() if t != "saida")


def fala(quem, *blocos, **mais):
    return {"role": quem, "content": [{"type": "text", "text": b} if isinstance(b, str) else b for b in blocos], **mais}


ferramenta = {"name": "a", "description": "d", "input_schema": {}}
citada = {"tool": {"type": "tool_reference", "name": "a"}}
tira, poe = {"type": "tool_removal", **citada}, {"type": "tool_addition", **citada}
um, dois, tres = fala("user", "a b " * 20_000), fala("assistant", "c d " * 5_000), fala("user", "e f " * 5_000)
g = gasto.Gasto(10, False)
assert medir([um, fala("system", tira)], g) > 80_000
contou(2000)
assert medir([um, fala("system", tira)], g) == 2000  # nada mudou
assert medir([um], g) > 80_000  # a retirada sumiu: a definição volta para a conta
assert medir([um, fala("system", tira, "g")], g) < 2100  # já estava na contagem
g = gasto.Gasto(10, False)
medir([um, dois, tres], g)
contou(3000)
assert medir([um, dois, tres, fala("assistant", "h"), fala("user", "i")], g) < 3300  # a conversa andou
assert medir([dois, um, tres], g) > 120_000 and medir([um, tres, dois], g) > 120_000  # fora de ordem
assert medir([um, dois], g) > 100_000 and medir([um, dois, fala("user", "outra")], g) > 100_000  # a última saiu, ou é outra
assert medir([um, dois, tres, fala("system", tira)], g) > 120_000  # o que chegou muda o que veio antes
assert medir([um, dois, tres, fala("user", "j", output_config={"effort": "low"})], g) > 120_000
assert 3000 < medir([um, dois, tres, fala("system", poe)], g) < 3300
# trocar o fim não obriga a contar tudo: a contagem mais longa que ainda serve é a que vale
contou_ate = [um, dois, tres, fala("assistant", "k"), fala("user", "l " * 20_000)]
medir(contou_ate, g)
contou(9000)
assert medir([*contou_ate, fala("user", "m")], g) < 9200 and 3000 < medir([*contou_ate[:4], fala("user", "n")], g) < 3300
# o Claude Code solta do bloco o texto que perdeu o marcador de cache: é o mesmo texto
g = gasto.Gasto(10, False)
ambiente = "o p " * 5_000
medir([um, {"role": "system", "content": [{"type": "text", "text": ambiente, "cache_control": {"type": "ephemeral"}}], "output_config": {"effort": "medium"}}], g)
contou(4000)
assert medir([um, {"role": "system", "content": ambiente, "output_config": {"effort": "medium"}}, dois], g) < 4000 + 20_200
# no formato da OpenAI, igual
g = gasto.Gasto(10, True)


def da_openai(*itens):
    return g.preparar(json.dumps({**DOIS, "input": list(itens)}).encode())[2]["curto"]


a, b, c = ({"type": "function_call_output", "call_id": x, "output": x * 40_000} for x in "abc")
da_openai(a, b)
contou(5000)
assert 45_000 < da_openai(a, b, c) < 45_200 and da_openai(b, a) > 80_000 and da_openai(a) > 40_000 and da_openai(a, c) > 80_000
# client_metadata é só identificação, e o Codex a muda no meio da sessão: não conta nem obriga a contar tudo. Só ela, e só ali
g = gasto.Gasto(10, True)


def do_codex(g, itens=(a, b, c), **mais):
    return g.preparar(json.dumps({**DOIS, "input": list(itens), "client_metadata": {"sessao": "1"}, **mais}).encode())[2]["curto"]


sem_nada = do_codex(g)
assert sem_nada > 120_000 and do_codex(g, client_metadata={"x": "y" * 50_000}) == sem_nada == do_codex(g, client_metadata=None)
do_codex(g)
contou(5000)
assert do_codex(g, client_metadata={"sessao": "1", "has_changes": True}) == 5000
for opcao in ({"metadata": {"sessao": "2"}}, {"instructions": "x"}, {"tools": [{"type": "function", "name": "a"}]}, {"tool_choice": "none"}, {"store": False},
              {"reasoning": {"effort": "low"}}, {"text": {"verbosity": "low"}}, {"include": []}, {"prompt_cache_key": "k"}, {"parallel_tool_calls": True},
              {"max_output_tokens": 2000}, {"temperature": 1}, {"stream": True}, {"model": "gpt-6.1-sol-20260101"}, {"desconhecida": {"client_metadata": 1}}):
    assert do_codex(g, **opcao) > 120_000, opcao
assert do_codex(g, [{**a, "client_metadata": {}}, b, c]) > 120_000  # dentro da conversa é outra coisa
p, n = abrir("codex", teto=5)
mundo.modelo = lambda c: eventos({"type": "response.completed", "response": {"usage": {"input_tokens": 1, "output_tokens": 1}}})
assert pedir(n, "POST", OPENAI, {**DOIS, "client_metadata": {"sessao": "1"}})[0] == 200 and corpo_recebido()["client_metadata"] == {"sessao": "1"}  # segue no pedido
# o recurso que encurta a conversa no fornecedor sai do pedido, e o teto vale com ele ou sem ele
p, n = abrir(teto=0.5)
curta = {"context_management": {"edits": [{"type": "clear_tool_uses_20250919"}]}}
conversa = {**UM, "max_tokens": 1024, "messages": [{"role": "user", "content": [{"type": "text", "text": "a b " * 15_000}]}]}
mundo.modelo = lambda c: da_anthropic(10, 2000 if "context_management" in c else 40_000)
for vez in range(12):
    pedir(n, "POST", CLAUDE, {**conversa, **(curta if vez < 6 else {})})
    assert "context_management" not in corpo_recebido()
assert 0 < p.gasto.total <= 500_000, p.gasto.total
# a entrada sozinha já não cabe: nada sai
p, n = abrir(teto=0.5)
antes = len(mundo.chamadas)
assert pedir(n, "POST", CLAUDE, longa)[0] == 403 and len(mundo.chamadas) == antes
motivo_vira(p, "limite_de_dinheiro")

# ---- muitos registros ao mesmo tempo: nenhum se perde, e o corte vem antes de gravar
p, n = abrir()
erros = []


def anotar_muito():
    try:
        for _ in range(100):
            p.anotar()
            p.gravar(p.arquivo_entrega, {"x": 1})
    except OSError as e:
        erros.append(e)


fios = [threading.Thread(target=anotar_muito) for _ in range(8)]
[f.start() for f in fios]
[f.join() for f in fios]
assert not erros, erros[0]


def sem_disco(arquivo, dados):
    raise OSError("sem espaço")


p.gravar = sem_disco
try:
    p.anotar("limite_de_dinheiro", cortar=True)
except OSError:
    pass
assert not p.passe.vale()
mundo.modelo = None

# ---- a chave é lida uma vez e some
pasta = Path(tempfile.mkdtemp())
(pasta / "chave").write_text(CHAVE + "\n")
assert porta.receber_chave(pasta) == CHAVE and not (pasta / "chave").exists()
(pasta / "chave").write_text("curta")
try:
    porta.receber_chave(pasta)
    raise AssertionError("aceitou uma chave sem formato")
except SystemExit as e:
    assert "curta" not in str(e)
print("ok")

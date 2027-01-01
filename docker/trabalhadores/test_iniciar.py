"""Teste dos adaptadores e do iniciar.py: python3 test_iniciar.py. O programa de IA é falso; nenhum login existe."""
import contextlib
import hashlib
import io
import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import adaptadores
import iniciar

tmp = Path(tempfile.mkdtemp(prefix="iniciar-"))
adaptadores.PROGRAMAS, adaptadores.LOGIN = tmp / "programas", tmp / "login"
adaptadores.LOGIN.mkdir()
adaptadores.ESPERA_TERMO = 1
iniciar.INTERVALO_DO_SINAL = 0.1

# O programa falso obedece ao pedido: imprime as linhas, espera, sai com o código. Guarda como foi chamado.
FALSO = f"""#!{sys.executable}
import json, os, subprocess, sys, time
meu = {str(tmp / 'chamada.')!r} + str(os.getpid())  # inteiro ou nada: o teste do prazo mata este processo a qualquer momento
with open(meu, "w") as f: json.dump([sys.argv[1:], dict(os.environ)], f)
os.replace(meu, {str(tmp / 'chamada.json')!r})
if sys.argv[1:] == ["--version"]: sys.exit(0)
if "status" in sys.argv:
    print(open({str(tmp / 'status')!r}).read()); sys.exit(0)
if sys.argv[-1] in ("logout", "--claudeai", "--device-auth"): sys.exit(0)
p = json.loads(sys.stdin.read().split("\\n\\nEsta tarefa")[0])
for l in p["linhas"]: print(l if isinstance(l, str) else json.dumps(l), flush=True)
if p.get("neto"): print(json.dumps({{"neto": subprocess.Popen(["sleep", "60"]).pid}}), flush=True)
for _ in range(p.get("reclama_mb", 0)): sys.stderr.write(p["reclama"] * (2**20 // len(p["reclama"])))
time.sleep(p.get("dorme", 0))
if p.get("morre"): os.kill(os.getpid(), p["morre"])
sys.exit(p.get("codigo", 0))
"""
SOMA = hashlib.sha256(FALSO.encode()).hexdigest()
adaptadores.lista = lambda: {p: ("9.9", "x", "x", SOMA, "x") for p in adaptadores.ADAPTADORES}


def adaptador(programa):
    casa = Path(tempfile.mkdtemp(dir=tmp))
    a = adaptadores.ADAPTADORES[programa]("porteiro-x", casa)
    a.binario.parent.mkdir(parents=True, exist_ok=True)
    if not a.binario.exists():
        a.binario.write_text(FALSO)
        a.binario.chmod(0o755)
    return a


class Controle:
    def __init__(self, ordens=()):
        self.ordens, self.pedidos = list(ordens), []

    def pedir(self, rota, corpo=None):
        self.pedidos.append((rota, corpo))
        return {"ordem": self.ordens.pop(0) if self.ordens else "continue"}


def trabalho(modalidade="conta", ponto=None, segundos=20, ferramentas=("ler_conversa",), **pedido):
    return {"modalidade": modalidade, "modelo": "m-1", "instrucoes": 'Você "analisa" @/login/x.\n', "ponto": ponto, "segundos": segundos,
            "pedido": json.dumps({"linhas": [], **pedido}), "ferramentas": list(ferramentas)}


def rodar(programa, ordens=(), **t):
    a, c = adaptador(programa), Controle(ordens)
    t0 = time.monotonic()
    iniciar.executar(a, c, trabalho(**t))
    rota, fim = c.pedidos[-1]
    assert rota == "fim" and a.filho.poll() is not None
    argumentos, ambiente = json.loads((tmp / "chamada.json").read_text())
    return fim, argumentos, ambiente, time.monotonic() - t0


CONTRATO = ("check_health", "authenticate", "get_capabilities", "start_run", "stream_events", "resume_run", "cancel_run", "get_usage", "disconnect")
for classe in adaptadores.ADAPTADORES.values():
    assert not [m for m in CONTRATO if not callable(getattr(classe, m, None))], classe

# ---------------------------------------------------------------- Claude Code
INIT = {"type": "system", "subtype": "init", "tools": ["mcp__deskcomm__ler_conversa"]}
MSG = {"type": "assistant", "message": {"id": "a", "usage": {"input_tokens": 5, "cache_read_input_tokens": 3, "output_tokens": 2}}}
FIM = {"type": "result", "is_error": False, "total_cost_usd": 9, "usage": {
    "input_tokens": 10, "cache_creation_input_tokens": 20, "cache_read_input_tokens": 30, "output_tokens": 7}}
fim, arg, amb, _ = rodar("claude_code", linhas=[INIT, "não é json", "[" * 5000, 5, MSG, MSG, FIM])
assert fim == {"motivo": None, "uso": {"entrada": 60, "entrada_em_cache": 30, "saida": 7}, "limite_ate": None}, fim
assert arg[arg.index("--tools") + 1] == "" and arg[arg.index("--allowedTools") + 1] == "mcp__deskcomm__ler_conversa"
assert Path(arg[arg.index("--system-prompt-file") + 1]).read_text() == 'Você "analisa" ＠/login/x.\n'
assert "--strict-mcp-config" in arg and arg[arg.index("--model") + 1] == "m-1"
assert amb["CLAUDE_CONFIG_DIR"] == str(adaptadores.LOGIN) and amb["HTTPS_PROXY"] == "http://porteiro-x:8080"
assert "ANTHROPIC_API_KEY" not in amb and "PROGRAMA" not in amb and "SHELL" not in amb
# a mesma mensagem repetida conta uma vez, e o que se sabe até a queda é informado
fim, *_ = rodar("claude_code", linhas=[MSG, MSG], codigo=1)
assert fim["uso"] == {"entrada": 8, "entrada_em_cache": 3, "saida": 2} and fim["motivo"] == "erro_do_programa"

# pela chave, o programa não vê a conta nem tem outra saída
fim, _, amb, _ = rodar("claude_code", modalidade="chave", linhas=[FIM])
assert "HTTPS_PROXY" not in amb and amb["CLAUDE_CONFIG_DIR"] != str(adaptadores.LOGIN)
assert amb["ANTHROPIC_BASE_URL"] == "http://porteiro-x:8081/modelo/anthropic" and amb["ANTHROPIC_API_KEY"] == "fica-no-crm"

for modalidade, erro, motivo in [("conta", "authentication_failed", "login_vencido"), ("conta", "rate_limit", "limite_do_plano"),
                                 ("conta", "overloaded", "fornecedor_fora"), ("conta", "invalid_request", "erro_do_programa"),
                                 ("chave", "authentication_failed", "sem_chave"), ("chave", "billing_error", "sem_saldo"),
                                 ("chave", "rate_limit", "fornecedor_fora")]:
    fim, *_ = rodar("claude_code", modalidade=modalidade, linhas=[{"type": "assistant", "error": erro}, {**FIM, "is_error": True}], codigo=1)
    assert fim["motivo"] == motivo, (modalidade, erro, fim)

# a causa da falha: um código da lista e um número, e nada do que o programa escreveu
VOLTAS = {"type": "result", "subtype": "error_max_turns", "is_error": False}
CAIU = {"type": "turn.failed", "error": {"message": "SEGREDO-NO-ERRO"}}
mortes = tmp / "memory.events"
iniciar.MORTES_POR_MEMORIA = mortes


def causa(programa, **t):
    fim, *_ = rodar(programa, **t)
    assert "SEGREDO" not in json.dumps(fim), fim
    return fim["motivo"], fim.get("causa"), fim.get("numero")


assert causa("claude_code", linhas=[], codigo=7) == ("erro_do_programa", "fechou_sozinho", 7)
assert causa("codex", linhas=[], morre=9) == ("erro_do_programa", "fechou_sozinho", 137)  # sem como saber que foi a memória
assert causa("claude_code", linhas=[VOLTAS]) == ("erro_do_programa", "maximo_de_voltas", None)
assert causa("claude_code", linhas=[{**VOLTAS, "is_error": True}], codigo=1) == ("erro_do_programa", "maximo_de_voltas", None)
assert causa("claude_code", linhas=[{"type": "assistant", "error": "SEGREDO"}, {**FIM, "is_error": True}], codigo=1) == ("erro_do_programa", "erro_declarado", None)
assert causa("codex", linhas=[CAIU], codigo=1) == ("erro_do_programa", "erro_declarado", None)
assert causa("codex", linhas=[{"type": "item.started", "item": {"type": "web_search"}}], dorme=30) == ("erro_do_programa", "recurso_bloqueado", None)
# o que já tem motivo próprio, e o que terminou sem reclamar, não ganha causa
assert causa("codex", linhas=[{"type": "error", "message": "usage limit"}], codigo=1) == ("limite_do_plano", None, None)
assert causa("claude_code", linhas=[FIM]) == (None, None, None)


# a contagem de mortes por memória do contêiner sobe durante a execução
class Enche(Controle):
    def pedir(self, rota, corpo=None):
        mortes.write_text("low 0\noom 3\noom_kill 3\noom_group_kill 0\n")
        return super().pedir(rota, corpo)


def com_memoria(**pedido):
    mortes.write_text("low 0\noom 2\noom_kill 2\noom_group_kill 0\n")
    a, c = adaptador("claude_code"), Enche()
    iniciar.executar(a, c, trabalho(linhas=[], dorme=0.5, **pedido))
    return c.pedidos[-1][1].get("causa")


assert com_memoria(morre=9) == "faltou_memoria"
assert com_memoria(codigo=1) == "fechou_sozinho"  # morreu outro processo, não o programa
mortes.write_text("oom_kill 3\n")
assert causa("claude_code", linhas=[], morre=9)[1] == "fechou_sozinho"  # a morte por memória foi antes desta execução

# a saída de erro não trava o programa nem sai daqui
for programa in adaptadores.ADAPTADORES:
    fim, _, _, durou = rodar(programa, linhas=[], reclama="SEGREDO-NO-ERRO ", reclama_mb=20, codigo=3)
    assert (fim["causa"], fim["numero"]) == ("fechou_sozinho", 3) and durou < 15 and "SEGREDO" not in json.dumps(fim), fim

# o programa sumiu ou não pode abrir entre a conferência e a execução
a, c = adaptador("codex"), Controle()
a.binario.chmod(0o644)
iniciar.executar(a, c, trabalho())
a.binario.chmod(0o755)
assert c.pedidos == [("fim", {"motivo": "erro_do_programa", "uso": None, "limite_ate": None, "causa": "programa_nao_abriu", "numero": None})]

# limite do plano, e o uso pago à parte que viria depois dele: encerra na hora, com a data de volta
for info in ({"status": "rejected", "resetsAt": 123}, {"status": "allowed", "isUsingOverage": True, "resetsAt": 123}):
    fim, _, _, durou = rodar("claude_code", linhas=[{"type": "rate_limit_event", "rate_limit_info": info}], dorme=30)
    assert (fim["motivo"], fim["limite_ate"]) == ("limite_do_plano", 123) and durou < 5, (info, fim, durou)
fim, *_ = rodar("claude_code", linhas=[{"type": "rate_limit_event", "rate_limit_info": {"status": "allowed", "isUsingOverage": False}}, FIM])
assert fim["motivo"] is None
fim, _, _, durou = rodar("claude_code", linhas=[{**INIT, "tools": ["mcp__deskcomm__ler_conversa", "Bash"]}], dorme=30)
assert fim["motivo"] == "erro_do_programa" and durou < 5

# ordem de parar, prazo e SIGTERM: ninguém sobra vivo
fim, _, _, durou = rodar("claude_code", ordens=["continue", "pare"], linhas=[], dorme=30)
assert fim["motivo"] is None and durou < 5
fim, _, _, durou = rodar("claude_code", segundos=1, linhas=[], dorme=30)
assert fim["motivo"] is None and 1 <= durou < 5
a = adaptador("claude_code")
a.start_run(trabalho(linhas=[], neto=True, dorme=30))
neto = json.loads(a.filho.stdout.readline())["neto"]
a.cancel_run()
t0 = time.monotonic()
a.filho.stdout.read()  # o neto herdou a saída: enquanto ele viver, isto não volta
assert time.monotonic() - t0 < 10, neto
signal.signal(signal.SIGTERM, iniciar.ao_termo)
threading.Timer(0.5, os.kill, (os.getpid(), signal.SIGTERM)).start()
fim, _, _, durou = rodar("claude_code", linhas=[], dorme=30)
assert fim["motivo"] == "executor_caiu" and durou < 5


# o porteiro cai no meio: o programa morre junto
class Caiu(Controle):
    def pedir(self, rota, corpo=None):
        raise ConnectionError


a = adaptador("claude_code")
try:
    iniciar.executar(a, Caiu(), trabalho(linhas=[], dorme=30))
    raise SystemExit("seguiu sem o porteiro")
except ConnectionError:
    assert a.filho.poll() is not None

# retomar leva o ponto guardado
a = adaptador("claude_code")
a.resume_run(trabalho(ponto={"lidas": 3}, linhas=[]))
a.filho.wait()
assert '{"lidas": 3}' in (a.casa / "pedido").read_text()

# "@caminho" seria lido pelo programa: some do pedido e do ponto, e e-mail continua e-mail
for programa in adaptadores.ADAPTADORES:
    a = adaptador(programa)
    a.resume_run({**trabalho(ponto={"nota": "veja @/login/.credentials.json"}), "pedido": '@/login/x @"/proc/1/environ" (@~/y) a@/z @arquivo fale com ana@exemplo.test'})
    a.filho.wait()
    texto = (a.casa / "pedido").read_text()
    assert texto.count("@") == 1 and "ana@exemplo.test" in texto and texto.count("\uff20") == 6, texto

# ---------------------------------------------------------------- Codex
FEITO = {"type": "turn.completed", "usage": {"input_tokens": 100, "cached_input_tokens": 90, "output_tokens": 4}}
fim, arg, amb, _ = rodar("codex", linhas=[FEITO])
assert fim == {"motivo": None, "uso": {"entrada": 100, "entrada_em_cache": 90, "saida": 4}, "limite_ate": None}
assert arg[:2] == ["exec", "--json"] and arg[-1] == "-" and amb["CODEX_HOME"] == str(adaptadores.LOGIN)
import tomllib  # noqa: E402
c = tomllib.loads((adaptadores.LOGIN / "config.toml").read_text())
assert c["developer_instructions"] == 'Você "analisa" ＠/login/x.\n' and c["mcp_servers"]["deskcomm"]["enabled_tools"] == ["ler_conversa"]
assert c["model_providers"]["porteiro"] == {"name": "porteiro", "base_url": "http://porteiro-x:8081/codex", "wire_api": "responses",
                                            "requires_openai_auth": True, "supports_websockets": False, "stream_max_retries": 10}
fim, _, amb, _ = rodar("codex", modalidade="chave", linhas=[FEITO])
c = tomllib.loads((Path(amb["CODEX_HOME"]) / "config.toml").read_text())
assert "HTTPS_PROXY" not in amb and amb["CODEX_HOME"] != str(adaptadores.LOGIN)
assert c["model_providers"]["porteiro"]["base_url"].endswith("/modelo/openai/v1") and not c["model_providers"]["porteiro"]["requires_openai_auth"]
fim, _, _, durou = rodar("codex", linhas=[{"type": "item.started", "item": {"type": "command_execution"}}], dorme=30)
assert fim["motivo"] == "erro_do_programa" and durou < 5
fim, *_ = rodar("codex", linhas=[{"type": "turn.failed", "error": {"message": "You've hit your usage limit."}}], codigo=1)
assert fim["motivo"] == "limite_do_plano"
fim, *_ = rodar("codex", linhas=[{"type": "error", "message": "tentando de novo"}, FEITO])
assert fim["motivo"] is None
(adaptador("codex").binario.parent / "codex-code-mode-host").touch()
try:
    adaptador("codex").check_health()
    raise SystemExit("aceitou o executor de código")
except adaptadores.Indisponivel:
    pass

# ---------------------------------------------------------------- saúde e conta
a = adaptador("claude_code")
assert a.check_health() == "9.9"
a.binario.write_text(FALSO + "\n# trocado")
try:
    a.check_health()
    raise SystemExit("rodou um programa que não é o conferido")
except adaptadores.Indisponivel:
    a.binario.write_text(FALSO)


def conta(programa, texto):
    (tmp / "status").write_text(texto)
    return adaptador(programa).situacao_da_conta()


assert conta("claude_code", '{"loggedIn": false}')["conta"] == "desconectada"
assert conta("claude_code", "quebrou")["conta"] is None
r = conta("claude_code", json.dumps({"loggedIn": True, "authMethod": "claude.ai", "email": "p@exemplo.test", "orgId": "o", "loginExpiresAt": 4e12}))
assert r["conta"] == "conectada" and r["conta_id"] == "p@exemplo.test|o" and r["conta_valida_ate"].startswith("2096")
assert conta("claude_code", '{"loggedIn": true, "authMethod": "console"}')["conta"] == "desconectada"
assert conta("codex", "Logged in using ChatGPT")["conta"] == "conectada"
assert conta("codex", "Not logged in")["conta"] == "desconectada"
assert conta("codex", "Logged in using an API key - x")["conta"] == "desconectada"

# ---------------------------------------------------------------- pasta de login
L = adaptadores.LOGIN


def pasta(**arquivos):
    for f in L.iterdir():
        f.unlink()
    for n, texto in arquivos.items():
        (L / n.replace("__", ".")).write_text(texto)


a = adaptador("claude_code")
pasta(__credentials__json="x", settings__json="mau", __claude__json="y")
a.limpar_login()
assert [f.name for f in L.iterdir()] == [".credentials.json"]
pasta(__credentials__json__tmp="x", outro="y")
a.limpar_login()
assert [f.name for f in L.iterdir()] == [".credentials.json.tmp"]
pasta()
(L / ".credentials.json").symlink_to("/etc/passwd")
a.limpar_login()
assert not list(L.iterdir())
pasta(__credentials__json__tmp="x")
assert a.disconnect() and not list(L.iterdir())

# ---------------------------------------------------------------- cada entrada na conta tem a sua marca
LIGADO = {"claude_code": '{"loggedIn": true, "authMethod": "claude.ai"}', "codex": "Logged in using ChatGPT"}  # nenhum diz quem é
for programa, texto in LIGADO.items():
    a = adaptador(programa)
    pasta(**{a.arquivo_de_login.replace(".", "__"): "x"})
    (tmp / "status").write_text(texto)
    a.limpar_login()
    antiga = a.estado_da_conta()["conta_sessao"]  # quem entrou antes de existir a marca ganha uma
    a.limpar_login()
    assert len(antiga) == 32 and adaptador(programa).estado_da_conta()["conta_sessao"] == antiga  # e ela atravessa o reinício
    assert a.authenticate(5) and not (L / a.arquivo_de_login).exists()  # o login de antes não sobra com a marca nova
    nova = a.estado_da_conta()["conta_sessao"]
    assert len(nova) == 32 and nova != antiga, programa
    (tmp / "status").write_text("quebrou")
    assert a.estado_da_conta()["conta_sessao"] is None
    assert a.disconnect() and not (L / adaptadores.LIGACAO).exists()


class Porta(Controle):
    vistos = []

    def __init__(self, porteiro):
        super().__init__()
        self.conexao = type("C", (), {"close": lambda _: None})()

    def pedir(self, rota, corpo=None):
        Porta.vistos.append((rota, corpo))


iniciar.Controle = Porta
a = adaptador("codex")
(tmp / "status").write_text(LIGADO["codex"])
assert iniciar.entrar(a, "porteiro-x") == 0 and Porta.vistos[-1][1]["conta_sessao"] == a.ligacao()
Porta.pedir = Caiu.pedir
for programa in LIGADO:  # sem o porteiro saber, o código seria o da entrada de antes; a pessoa lê o comando inteiro
    (tmp / "status").write_text(LIGADO[programa])
    lido = io.StringIO()
    with contextlib.redirect_stdout(lido):
        assert iniciar.entrar(adaptador(programa), "porteiro-x") == 1
    assert lido.getvalue().endswith(f"\n  bash hostgator-setup-kit/trabalhadores.sh codigo {'codex' if programa == 'codex' else 'claude'}\n")
(tmp / "status").write_text("Not logged in")
assert iniciar.entrar(a, "porteiro-x") == 1
print("ok")

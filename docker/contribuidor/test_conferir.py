"""Teste do que acontece fora do programa: baixar, conferir a mudança, aplicar, escolher testes e escrever. python3 test_conferir.py"""
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unicodedata
from pathlib import Path

import arvore
import conferir
import ocultos
import preparar

assert hasattr(tarfile, "data_filter"), "este teste pede Python 3.12 ou mais novo"
tmp = Path(tempfile.mkdtemp(prefix="conferir-"))


def pacote(arquivos, raiz="projeto-abc/"):
    b = io.BytesIO()
    with tarfile.open(fileobj=b, mode="w:gz") as t:
        for nome, conteudo in arquivos.items():
            i = tarfile.TarInfo(raiz + nome)
            if conteudo is None:
                i.type, i.linkname = tarfile.SYMTYPE, "/etc/passwd"
                t.addfile(i)
            else:
                i.size, i.mode = len(conteudo), 0o755 if nome.endswith(".sh") else 0o644
                t.addfile(i, io.BytesIO(conteudo))
    return b.getvalue()


class Resposta(io.BytesIO):
    def __init__(self, dados, url):
        super().__init__(dados)
        self.url = url

    def geturl(self):
        return self.url


MODELO = b"<!-- oi -->\n# O que este PR faz\n\n## Checklist (Definition of Done)\n\n<!-- dica -->\n\n- [ ] `pnpm lint` zerado\n- [ ] Testes relevantes existem e passam (`pnpm test:unit`)\n"
PROJETO = {"soma.ts": b"export const soma = (a: number, b: number) => a - b;\n", "soma.test.ts": b"antes\n", "sair.sh": b"exit 0\n",
           ".gitignore": b"coverage\n*.log\n", ".github/PULL_REQUEST_TEMPLATE.md": MODELO, "foto.bin": b"\0\1", "antigo.ts": "a\u200bb = 1;\nconst k = \"sk-ant-".encode() + b"f" * 30 + b'";\n', "tests/invariants/x.test.ts": b"x\n"}


def baixar_de(dados):
    def abrir(pedido, timeout):
        u = pedido.full_url
        assert not pedido.has_header("Authorization")
        return Resposta(b"d" * 40 if u.endswith("/commits/main") else dados, u)
    return abrir


# ---- o código vem num commit fixo, e um pacote que tenta sair da pasta é recusado
preparar.BASE = tmp / "base"
preparar.BASE.mkdir()
preparar.main(baixar_de(pacote(PROJETO)))
base = tmp / "base" / "repo"
assert (base / "soma.ts").read_bytes() == PROJETO["soma.ts"] and (tmp / "base" / "commit").read_text() == "d" * 40
for ruim in ({"../fora.txt": b"x"}, {"atalho": None}):
    preparar.BASE = Path(tempfile.mkdtemp(dir=tmp))
    try:
        preparar.main(baixar_de(pacote(ruim, "p/")))
        raise AssertionError(ruim)
    except SystemExit as e:
        assert "não deu para baixar" in str(e)
assert not (tmp / "fora.txt").exists()


def mudar(**arquivos):
    """Uma pasta de trabalho nova, com as mudanças pedidas. None apaga."""
    onde = Path(tempfile.mkdtemp(dir=tmp)) / "repo"
    arvore.montar(onde, base)
    for nome, conteudo in arquivos.items():
        p = onde / nome
        p.parent.mkdir(parents=True, exist_ok=True)
        p.unlink() if conteudo is None else p.write_bytes(conteudo)
    return onde


def recusa(trecho, onde):
    try:
        conferir.extrair_patch(base, onde)
    except conferir.Recusado as e:
        assert trecho in str(e), e
        return
    raise AssertionError("passou: " + trecho)


# ---- a mudança boa vira um patch que se aplica ao original e dá o mesmo resultado
BOA = {"soma.ts": b"export const soma = (a: number, b: number) => a + b;\n", "soma.test.ts": b"depois\n", "novo/com acento é.md": b"sem fim de linha",
       "sair.sh": None, "roda.sh": b"echo\n", "coverage/lixo.json": b"{}", "erro.log": b"x"}
onde = mudar(**BOA)
(onde / "roda.sh").chmod(0o755)
arvore.git(onde, "commit", "-aqm", "o programa mexeu no histórico dele")
patch, mudou, existem, avisar = conferir.extrair_patch(base, onde)
assert mudou == sorted(["soma.ts", "soma.test.ts", "novo/com acento é.md", "sair.sh", "roda.sh"]) and "sair.sh" not in existem, mudou
assert avisar == mudou, avisar  # nada disso está num lugar comum
conferir.PROVA = tmp / "prova"
sys.stdin = io.TextIOWrapper(io.BytesIO(patch))
conferir.montar = lambda destino: arvore.montar(destino, base)
conferir.aplicar()
iguais = {k: v for k, v in arvore.andar(onde).items() if not k.startswith("coverage") and not k.endswith(".log")}
assert arvore.andar(conferir.PROVA) == iguais and all((conferir.PROVA / k).read_bytes() == (onde / k).read_bytes() for k in iguais)

# ---- o que não pode sair daqui
recusa("nenhum arquivo", mudar())
recusa("nenhum arquivo", mudar(**{"coverage/so-lixo": b"x"}))
for proibido in (".github/workflows/x.yml", ".GitHub/x.yml", ".github/PULL_REQUEST_TEMPLATE.md", ".claude/settings.json", ".vscode/tasks.json", "a/.husky/pre-commit",
                 ".devcontainer/devcontainer.json", ".idea/x.xml", "loop/hooks/pre-commit", "Loop/Hooks/x"):
    recusa("pasta que contribuição não pode mexer", mudar(**{proibido: b"x"}))
recusa("pasta que contribuição não pode mexer", mudar(**{".github/PULL_REQUEST_TEMPLATE.md": None}))
for proibido in (".env", "a/.env.local", ".npmrc", "x/chave.pem", "id_rsa", ".gitattributes", ".gitmodules", ".envrc", ".mcp.json",
                 "a/.mcp.json", ".pnpmfile.cjs", ".pnpmfile.mjs"):
    recusa("guarda senha ou configuração", mudar(**{proibido: b"x"}))
conferir.extrair_patch(base, mudar(**{".env.example": b"X=\n"}))
recusa("não é texto", mudar(**{"a.png": b"\x89PNG\0"}))
recusa("não é texto", mudar(**{"a.txt": b"\xff\xfe"}))
recusa("fora do comum", mudar(**{"a\nb.ts": b"x"}))
recusa("cara de senha", mudar(**{"a.ts": b'const k = "sk-' + b"ant-" + b"a" * 30 + b'";\n'}))
# o arquivo inteiro é lido: nada que pareça fim de linha esconde o que vem depois
for separador in ("\x0c", "\x85", "\u2028", "\r", "\n"):
    recusa("cara de senha", mudar(**{"a.ts": f"x{separador}k = 'ghp_{'a' * 36}'\n".encode()}))

# ---- caractere que não aparece na tela: recusado quando a mudança o põe, em qualquer arquivo
VELHO = PROJETO["antigo.ts"].decode()
for c in "\x00\x07\x0c\x1b\x7f\x85\xad\u034f\u061c\u180e\u200b\u200c\u200d\u200e\u202a\u202e\u2028\u2029\u2060\u2066\u2069\u206a\u2800\u3164\ufe00\ufe0f\ufeff\ue000\U000e0041\U000e0100":
    recusa("não é texto" if c == "\0" else "não aparece na tela", mudar(**{"a.ts": f"a{c}b\n".encode()}))
    recusa("não é texto" if c == "\0" else f"(U+{ord(c):04X}) em antigo.ts", mudar(**{"antigo.ts": (VELHO + f"x{c}y\n").encode()}))
recusa("não aparece na tela", mudar(**{"a.ts": b"um\rdois\n"}))
recusa("não aparece na tela", mudar(**{"antigo.ts": (VELHO + "a\u200bb").encode()}))  # mais um, igual ao que já havia
# o que já estava lá continua valendo, e acento, emoji composto, bandeira e fim de linha do Windows são texto comum
conferir.extrair_patch(base, mudar(**{"antigo.ts": VELHO.replace("= 1;", "= 2;").encode()}))
conferir.extrair_patch(base, mudar(**{"antigo.ts": VELHO.replace("\u200b", "").encode()}))
BONITO = "ação e\u0301 ñ 你好 👩\u200d💻 🧑🏽\u200d🚀 ❤\ufe0f\u200d🔥 🏳\ufe0f\u200d🌈 1\ufe0f\u20e3 ↔\ufe0f 🇧🇷 \U0001f3f4\U000e0067\U000e0062\U000e0073\U000e0063\U000e0074\U000e007f\r\n\tfim\xa0\n"
conferir.extrair_patch(base, mudar(**{"a.ts": BONITO.encode()}))

# ---- a lista é uma só: tem tudo o que o Unicode marca como oculto, e o comando do servidor tira exatamente os mesmos
todos = [chr(c) for c in range(1, 0x110000) if not 0xd800 <= c < 0xe000]
assert not {c for c in todos if unicodedata.category(c) in ("Cc", "Cf", "Zl", "Zp", "Co")} - ocultos.OCULTOS - {"\t", "\n"}
assert all(chr(c) in ocultos.OCULTOS for c in (0x2065, 0xfff0, 0xfff8, 0xe0000, 0xe0080, 0xe0fff)) and not {"\t", "\n", " ", "é", "👩"} & ocultos.OCULTOS
kit = (Path(__file__).resolve().parents[2] / "hostgator-setup-kit/contribuidor.sh").read_text(encoding="utf-8")
funcao = kit[kit.index("normalizar() {"):]
(tmp / "todos").write_text("".join(c + ("\n" if i % 64 == 0 else "") for i, c in enumerate(todos)), encoding="utf-8", newline="")
saiu = subprocess.run(["bash", "-c", funcao[:funcao.index("\n}\n") + 3] + 'normalizar "$1"', "_", tmp / "todos"], check=True, capture_output=True).stdout.decode()
esperado = ocultos.sem_ocultos((tmp / "todos").read_bytes().decode()).replace("\xa0", " ")
assert saiu == esperado, sorted({hex(ord(c)) for c in set(saiu) ^ set(esperado)})[:20]

# ---- um arquivo vira pasta, e uma pasta vira arquivo: a mudança é a mesma do outro lado
for antes_, depois_ in (({"soma.ts": None}, {"soma.ts/index.ts": b"x\n"}), ({"tests/invariants/x.test.ts": None}, {"tests": b"x\n"})):
    trocado = mudar(**antes_)
    for vazia in ("tests/invariants", "tests") if "tests" in depois_ else ():
        (trocado / vazia).rmdir()
    for nome, conteudo in depois_.items():
        (trocado / nome).parent.mkdir(parents=True, exist_ok=True)
        (trocado / nome).write_bytes(conteudo)
    patch = conferir.extrair_patch(base, trocado)[0]
    conferir.PROVA = Path(tempfile.mkdtemp(dir=tmp)) / "prova"
    sys.stdin = io.TextIOWrapper(io.BytesIO(patch))
    conferir.aplicar()
    assert arvore.andar(conferir.PROVA) == arvore.andar(trocado), depois_

# ---- quem merece aviso: o que sai dos lugares comuns, ou que alguma ferramenta lê ou executa sozinha
fica = (True, 1, False)
for p in ("app/a/page.tsx", "components/x.css", "lib/i18n/es.json", "hooks/a/b.ts", "tests/unit/x.test.ts", "docs/a/b.md", ".changes/1-x.md", "README.md",
          "public/robots.txt", "evidence/x/README.md", "workers/a.ts"):
    assert not conferir.merece_aviso(p, {}, {p: fica}), p
    assert conferir.merece_aviso(p, {p: fica}, {p: (True, 1, True)}), p
for p in ("package.json", "lib/a/package.json", "vitest.config.ts", "tests/journeys/playwright.config.ts", "scripts/x.ts", "lib/x.sh", "proxy.ts", "docker/a.py",
          "supabase/baseline.sql", "hostgator-setup-kit/x.md", "public/x.js", "CLAUDE.md", "lib/AGENTS.md", ".agents/skills/x.md", "lib/.eslintrc.json",
          "tsconfig.json", "Lib/a.ts", "loop/x.ts"):
    assert conferir.merece_aviso(p, {}, {p: fica}), p
recusa("o máximo é 40", mudar(**{f"n{i}.ts": b"x\n" for i in range(41)}))
recusa("mil caracteres", mudar(**{"grande.ts": b"linha\n" * 40000}))
atalho = mudar()
(atalho / "passwd").symlink_to("/etc/passwd")
recusa("cria um atalho", atalho)
atalho = mudar(**{"soma.ts": None})
(atalho / "soma.ts").symlink_to("/etc/passwd")
recusa("cria um atalho", atalho)
fifo = mudar()
os.mkfifo(fifo / "cano")
recusa("arquivo especial", fifo)
trocada = tmp / "trocada"
trocada.symlink_to(base)
recusa("sumiu", trocada)
for p in ("/etc/passwd", "a/../../x", "a\\b"):
    try:
        conferir.conferir_caminho(p)
        raise AssertionError(p)
    except conferir.Recusado:
        pass

# ---- quem escolhe o comando somos nós
lista, de_banco = conferir.comandos({"testes": ["soma.test.ts", "tests/invariants/x.test.ts", "nao-existe.test.ts"]}, existem, onde)
assert lista == [["vitest", "run", "soma.test.ts"], ["eslint", "soma.test.ts", "soma.ts"]] and de_banco == ["tests/invariants/x.test.ts"], lista
assert conferir.comandos({"testes": []}, ["-rf.test.ts", "a b.test.ts", "x.test.sh"], onde) == ([["bash", "x.test.sh"]], [])

# ---- os textos
TITULO = "fix(soma): 'aspas' ’curvas’ \"duplas\" $(touch /tmp/x) `id` ; fim"
ENTREGA = {"situacao": "complemento", "conclusao": "Falta uma parte.", "itens": ["pr:7"], "falha_de_seguranca": False, "titulo": TITULO,
           "o_que_faz": "Soma certo.", "testes": ["soma.test.ts"], "falta": "", "commit": "d" * 40, "repositorio": "melgarafael/DeskcommCRM", "quando": "q",
           "buscas": [{"tipo": "pr", "termos": "soma", "quando": "q", "deu_certo": True, "achados": [{"id": "pr:7", "titulo": "![x](http://e)", "situacao": "aberto"}]},
                      {"tipo": "issue", "termos": "soma", "quando": "q", "deu_certo": False, "achados": []}],
           "lidos": {"pr:7": {"titulo": "<b>x</b>", "situacao": "aberto", "url": "https://github.com/melgarafael/DeskcommCRM/pull/7", "lido_em": "q"}}}


def rodar(entrega, trabalho, codigos=(0, 1)):
    conferir.SAIDA, conferir.BASE, conferir.TRABALHO = Path(tempfile.mkdtemp(dir=tmp)), base, trabalho
    sys.stdin = io.TextIOWrapper(io.BytesIO(json.dumps(entrega).encode()))
    try:
        conferir.extrair()
    except SystemExit as e:
        assert e.code == 3
    b = io.BytesIO()
    with tarfile.open(fileobj=b, mode="w") as t:
        for i, c in enumerate(codigos, 1):
            for nome, v in (("codigo", str(c)), ("comando", ("vitest run a" if i == 1 else "eslint b")), ("saida", "\x1b[31mfeito\x1b[0m\n```\nfim")):
                m = tarfile.TarInfo(f"./{i}.{nome}")
                m.size = len(v)
                t.addfile(m, io.BytesIO(v.encode()))
    sys.stdin = io.TextIOWrapper(io.BytesIO(b.getvalue()))
    conferir.redigir()
    return {p.name: p.read_text() for p in conferir.SAIDA.iterdir() if p.suffix in (".md", ".patch", ".txt")}


r = rodar(ENTREGA, onde)
assert set(r) == {"pesquisa.md", "mudanca.patch", "testes.md", "minuta-do-pr.md", "como-abrir.md", "titulo.txt"}
assert "https://github.com/melgarafael/DeskcommCRM/pull/7" in r["pesquisa.md"] and "não terminou, e não conta" in r["pesquisa.md"] and "![x](" not in r["pesquisa.md"]
assert "Código de saída: **0** (passou)" in r["testes.md"] and "**1** (não passou)" in r["testes.md"] and "\x1b" not in r["testes.md"] and "````" in r["testes.md"]
assert "- [x] Testes relevantes" in r["minuta-do-pr.md"] and "- [ ] `pnpm lint`" in r["minuta-do-pr.md"] and "dica" not in r["minuta-do-pr.md"]
assert "não envie ainda" in r["como-abrir.md"] and "`git commit -F /caminho/desta/pasta/titulo.txt`" in r["como-abrir.md"] and "`roda.sh`" in r["como-abrir.md"]
# o nome e o e-mail do git vêm antes de gravar, com o aviso de que ficam públicos
passos = r["como-abrir.md"]
assert -1 < passos.index("git config user.name") < passos.index("git config user.email") < passos.index("git commit -F") and "ficam públicos" in passos and "noreply" in passos
muitos = conferir.testes({"falta": ""}, [(f"vitest run {i}", i % 2, "x" * 6000 + f"fim-{i}") for i in range(22)], [])
assert len(muitos) < conferir.LIMITES["testes.md"] and all(f"vitest run {i}`" in muitos and f"fim-{i}\n" in muitos for i in range(22)) and "começo cortado" in muitos
# o resultado cabe no que a tarefa no CRM aceita, contado como ela conta, e o corte é dito
limites = dict(zip(("pesquisa.md", "minuta-do-pr.md", "testes.md"), map(int, re.findall(
    r"(?:pesquisa|minuta|testes): texto\(([\d_]+)\)", (Path(__file__).resolve().parents[2] / "lib/trabalhadores/contribuidor/index.ts").read_text(encoding="utf-8")))))
assert conferir.LIMITES == limites, limites
contar = lambda t: len(t.encode("utf-16-le")) // 2  # noqa: E731
curto = conferir.cortar("a" * 60_000, 60_000)
assert curto == "a" * 60_000 and 59_990 < contar(conferir.cortar("🚀" * 60_000, 60_000)) <= 60_000 and "foi cortado" in conferir.cortar("a" * 60_001, 60_000)
enorme = rodar({**ENTREGA, "conclusao": "x" * 70_000}, onde)
assert contar(enorme["pesquisa.md"]) <= 60_000 and "foi cortado" in enorme["pesquisa.md"] and contar(enorme["minuta-do-pr.md"]) <= 30_000
assert "não envie ainda" not in rodar(ENTREGA, onde, (0, 0))["como-abrir.md"]
assert "- [ ] Testes relevantes" in rodar(ENTREGA, onde, (1,))["minuta-do-pr.md"]

# ---- nenhum texto livre em comando: o mesmo passo a passo, seja qual for o título, e o título chega inteiro ao histórico
assert r["titulo.txt"] == TITULO + "\n"
for titulo in ("fix(a): '; touch x; '", "fix(a): ’$(x)’ \"`x`\"", "fix(a): uma\ncoisa\r\ne outra", "-fix: x\u202ey"):
    outro = rodar({**ENTREGA, "titulo": titulo, "o_que_faz": titulo, "conclusao": titulo, "falta": titulo}, onde)
    assert outro["como-abrir.md"] == r["como-abrir.md"] and outro["titulo.txt"] == " ".join(titulo.replace("\u202e", "").split()) + "\n"
    arvore.git(conferir.PROVA, "commit", "-q", "--allow-empty", "-F", conferir.SAIDA / "titulo.txt")
    assert arvore.git(conferir.PROVA, "log", "-1", "--format=%B").stdout.decode().strip() == outro["titulo.txt"].strip()
for campo, valor in (("repositorio", "a/b; x"), ("repositorio", "a/b\n"), ("commit", "$(x)"), ("commit", "d" * 40 + "\n")):
    try:
        rodar({**ENTREGA, campo: valor}, onde)
        raise AssertionError(valor)
    except SystemExit as e:
        assert "de qual código partiu" in str(e)
# nome de arquivo com crase continua um nome, e texto de fora não engole o que vem depois dele
nome = "`; x`.sh"
assert "`` `; x`.sh ``" in rodar(ENTREGA, mudar(**{nome: b"x\n"}))["como-abrir.md"]
assert conferir.bloco("a\n```sh\nb") == "a\n```sh\nb\n```" and conferir.bloco("```\nb\n```") == "```\nb\n```" and conferir.bloco("~~~~\n```\n~~~") == "~~~~\n```\n~~~\n~~~~"
assert "<!--" not in conferir.bloco("a <!-- b")
assert "Atenção a estes arquivos" not in rodar(ENTREGA, mudar(**{"lib/soma.ts": b"x\n"}))["como-abrir.md"]
# já existe: só a pesquisa, mesmo com arquivos mudados
ja = {k: v for k, v in ENTREGA.items() if k not in ("titulo", "o_que_faz", "testes", "falta")} | {"situacao": "ja_existe"}
assert set(rodar(ja, onde)) == {"pesquisa.md"}
# recusado na conferência: a pesquisa fica, com o motivo
r = rodar(ENTREGA, mudar(**{".github/workflows/x.yml": b"x"}))
assert set(r) == {"pesquisa.md"} and "não pode mexer" in r["pesquisa.md"]
# falha de segurança: relato reservado, sem minuta de pull request
r = rodar({**ENTREGA, "falha_de_seguranca": True}, onde)
assert "minuta-do-pr.md" not in r and "titulo.txt" not in r and "security/advisories/new" in r["como-abrir.md"] and "gh pr create" not in r["como-abrir.md"]

shutil.rmtree(tmp)
print("ok")

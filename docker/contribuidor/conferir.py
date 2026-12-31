"""Confere e escreve o resultado, depois que o programa já morreu e sem rede: conferir.py <extrair|aplicar|redigir>

extrair: compara a pasta do programa com o código original e grava o patch e os testes a rodar, ou diz por que recusou.
aplicar: aplica o patch numa cópia limpa do mesmo commit. É nela que os testes rodam, um contêiner por comando.
redigir: escreve os arquivos que a pessoa recebe. Os resultados dos testes vêm do comando do servidor, não do programa.
"""
import io
import json
import re
import shutil
import sys
import tarfile
import tempfile
from collections import Counter
from pathlib import Path
from unicodedata import category

from arvore import BASE, andar, git, montar
from ocultos import OCULTOS, sem_ocultos

SAIDA, TRABALHO, PROVA = Path("/saida"), Path("/trabalho/repo"), Path("/prova/repo")
LIMITE_PATCH, LIMITE_ARQUIVOS, LIMITE_ENTRADA = 200_000, 40, 4 << 20
LIMITES = {"pesquisa.md": 60_000, "minuta-do-pr.md": 30_000, "testes.md": 30_000}  # o que a tarefa no CRM aceita de volta
# .github muda o que roda no projeto; os outros mudam o que roda na máquina de quem abrir a pasta
PASTAS_PROIBIDAS = {".github", ".git", "node_modules", ".claude", ".codex", ".cursor", ".vscode", ".husky", ".devcontainer", ".idea"}
SEGREDO_NO_NOME = re.compile(r"\.env(\..+)?|.*\.(pem|key|p12|pfx|jks|keystore)|id_(rsa|ed25519|ecdsa)|\.git(attributes|modules)|\.npmrc|"
                             r"\.envrc|\.mcp\.json|\.pnpmfile\.[cm]?js", re.I)
SEGREDO_NO_TEXTO = re.compile(r"sk-(ant-|proj-)?[A-Za-z0-9_-]{24,}|gh[opsu]_[A-Za-z0-9]{30,}|github_pat_\w{30,}|AKIA[0-9A-Z]{16}|"
                              r"-----BEGIN [A-Z ]*PRIVATE KEY|eyJ[\w-]{15,}\.eyJ[\w-]{15,}\.[\w-]{15,}")
CAMINHO_SIMPLES = re.compile(r"[\w@()\[\]+./-]+", re.A)
PRECISA_DE_BANCO = ("tests/invariants/", "tests/e2e/")
# Onde uma contribuição comum mexe. Todo o resto é entregue também, mas a pessoa é avisada.
LUGAR_COMUM = re.compile(r"[^/]+\.md|(app|components|lib|hooks|workers|types|tests|docs|messages)/.+\.(tsx?|css|json|md|txt|snap)|"
                         r"(\.changes|public)/.+\.(md|txt)|evidence/.+\.md")
# e, mesmo nesses lugares, o que ferramentas leem sozinhas
CONFIGURACAO = re.compile(r"\..*|package\.json|tsconfig.*\.json|.*\.config\..*|(claude|agents)\.md", re.I)
BANDEIRA = re.compile("(\U0001f3f4)(?:" + "|".join("".join(chr(0xe0000 + ord(c)) for c in x) for x in ("gbeng", "gbsct", "gbwls")) + ")\U000e007f")


class Recusado(Exception):
    pass


def conferir_caminho(p):
    partes = p.split("/")
    if p.startswith("/") or ".." in partes or not p.isprintable() or "\\" in p:
        raise Recusado(f"há um nome de arquivo fora do comum: {p[:120]!r}")
    if PASTAS_PROIBIDAS & {x.lower() for x in partes} or p.lower().startswith("loop/hooks/"):
        raise Recusado(f"mexe numa pasta que contribuição não pode mexer: {p}")
    if SEGREDO_NO_NOME.fullmatch(partes[-1]) and not partes[-1].endswith(".example"):
        raise Recusado(f"mexe num arquivo que guarda senha ou configuração: {p}")


def desenho(c):
    return c != "" and (category(c) == "So" or ord(c) >= 0x1f000 or c in "\u203c\u2049\u2194\u25fb\u25fc\u25fd\u25fe\u3030\u303d")


def ocultos(texto):
    """Quantas vezes cada caractere oculto aparece entre os mesmos vizinhos. O que compõe um emoji não conta."""
    achados = Counter()
    if OCULTOS.isdisjoint(texto):
        return achados
    texto = BANDEIRA.sub(r"\1", texto)
    for i, c in enumerate(texto):
        if c in OCULTOS:
            antes, depois = texto[i - 1:i], texto[i + 1:i + 2]
            if not (c == "\r" and depois == "\n"
                    or c in "\ufe0e\ufe0f" and (desenho(antes) or antes in tuple("0123456789#*") and depois == "\u20e3")
                    or c == "\u200d" and (antes == "\ufe0f" or desenho(antes)) and desenho(depois)):
                achados[antes, c, depois] += 1
    return achados


def conferir_texto(p, velho, novo):
    """O arquivo inteiro, sem separar linhas. O que o original já tinha não é culpa desta mudança."""
    def segredos(t):
        return Counter(m[0] for m in SEGREDO_NO_TEXTO.finditer(t))

    if segredos(novo) - segredos(velho):
        raise Recusado("há algo com cara de senha ou chave no meio da mudança")
    if acrescentou := ocultos(novo) - ocultos(velho):
        raise Recusado(f"põe um caractere que não aparece na tela (U+{ord(next(iter(acrescentou))[1]):04X}) em {p}")


def merece_aviso(p, antes, depois):
    executa = p in depois and depois[p][2] and not (p in antes and antes[p][2])
    return executa or not LUGAR_COMUM.fullmatch(p) or bool(CONFIGURACAO.fullmatch(p.rsplit("/", 1)[-1]))


def extrair_patch(base, trabalho):
    """O patch entre as duas pastas, feito daqui: o histórico que o programa tinha lá não é consultado."""
    if trabalho.is_symlink() or not trabalho.is_dir():
        raise Recusado("a pasta de trabalho sumiu")
    antes, depois = andar(base), andar(trabalho)
    mudou = [p for p in antes.keys() | depois.keys()
             if antes.get(p) != depois.get(p) or antes[p][0] and (base / p).read_bytes() != (trabalho / p).read_bytes()]
    with tempfile.TemporaryDirectory() as t:
        mini = Path(t)
        git(mini, "init", "-q")
        for g in (p for p in antes if p.rsplit("/", 1)[-1] == ".gitignore"):
            (mini / g).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(base / g, mini / g)
        novos = [p for p in mudou if p not in antes]
        sobra = git(mini, "check-ignore", "--no-index", "-z", "--stdin", input="\0".join(novos).encode("utf-8", "surrogateescape"),
                    check=False).stdout.decode("utf-8", "surrogateescape").split("\0") if novos else []
        # o que os testes e as ferramentas deixam para trás, e que o projeto já ignora
        mudou = sorted(set(mudou) - set(sobra))
        if not mudou:
            raise Recusado("nenhum arquivo foi mudado")
        for p in mudou:
            conferir_caminho(p)
        if len(mudou) > LIMITE_ARQUIVOS:
            raise Recusado(f"mexe em {len(mudou)} arquivos, e o máximo é {LIMITE_ARQUIVOS}")
        for p in mudou:
            if p in depois and not depois[p][0]:
                raise Recusado(f"cria um atalho ou arquivo especial: {p}")
            if p in depois:
                try:
                    conteudo = (trabalho / p).read_bytes().decode("utf-8")
                except UnicodeDecodeError:
                    conteudo = "\0"
                if "\0" in conteudo:
                    raise Recusado(f"tem um arquivo que não é texto: {p}")
                conferir_texto(p, (base / p).read_bytes().decode("utf-8", "replace") if p in antes and antes[p][0] else "", conteudo)
        for origem, tem in ((base, antes), (trabalho, depois)):
            for resto in mini.iterdir():  # do zero: um arquivo pode ter virado pasta, ou o contrário
                if resto.name != ".git":
                    shutil.rmtree(resto) if resto.is_dir() and not resto.is_symlink() else resto.unlink()
            for p in (p for p in mudou if p in tem):
                alvo = mini / p
                alvo.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(origem / p, alvo, follow_symlinks=False)
                if tem[p][0]:
                    alvo.chmod(0o755 if tem[p][2] else 0o644)
            git(mini, "add", "-A", "-f")
            if origem is base:
                git(mini, "commit", "-q", "--allow-empty", "-m", "antes")
        patch = git(mini, "diff", "--cached", "--no-color", "--no-ext-diff", "--no-renames", "--full-index").stdout
    if len(patch) > LIMITE_PATCH:
        raise Recusado(f"a mudança tem {len(patch) // 1000} mil caracteres, e o máximo é {LIMITE_PATCH // 1000} mil")
    if not patch:
        raise Recusado("nenhum arquivo foi mudado")
    return patch, mudou, [p for p in mudou if p in depois], [p for p in mudou if merece_aviso(p, antes, depois)]


def comandos(entrega, existem, raiz):
    """O que dá para provar aqui, sem banco nem navegador. Quem escolhe o comando somos nós; o programa só diz arquivos."""
    pedidos = [t for t in entrega.get("testes", []) if (raiz / t).is_file() and not (raiz / t).is_symlink()]
    todos = [p for p in dict.fromkeys([*pedidos, *existem]) if CAMINHO_SIMPLES.fullmatch(p) and ".." not in p and p[0] not in "-."]
    rodam = [p for p in todos if not p.startswith(PRECISA_DE_BANCO)]
    de_unidade = [p for p in rodam if re.search(r"\.test\.tsx?$", p)]
    de_shell = [p for p in rodam if p.endswith(".test.sh")]
    codigo = [p for p in existem if p in todos and re.search(r"\.tsx?$", p)]
    lista = ([["vitest", "run", *de_unidade]] if de_unidade else []) + [["bash", p] for p in de_shell[:5]]
    return lista + ([["eslint", *codigo]] if codigo else []), [p for p in todos if p.startswith(PRECISA_DE_BANCO)]


def ler_entrada():
    dados = sys.stdin.buffer.read(LIMITE_ENTRADA + 1)
    if len(dados) > LIMITE_ENTRADA:
        raise SystemExit("entrada grande demais")
    return dados


def extrair():
    entrega = json.loads(ler_entrada())
    (SAIDA / "entrega.json").write_text(json.dumps(entrega, ensure_ascii=False), encoding="utf-8")
    if entrega["situacao"] == "ja_existe":
        return
    try:
        patch, _, existem, avisar = extrair_patch(BASE, TRABALHO)
    except Recusado as e:
        (SAIDA / "recusa").write_text(str(e), encoding="utf-8")
        print(e)
        raise SystemExit(3) from None
    lista, de_banco = comandos(entrega, existem, TRABALHO)
    (SAIDA / "mudanca.patch").write_bytes(patch)
    (SAIDA / "mudou.json").write_text(json.dumps({"sem_rodar": de_banco, "avisar": avisar}), encoding="utf-8")
    (SAIDA / "comandos").write_text("".join("\t".join(c) + "\n" for c in lista), encoding="utf-8")


def aplicar():
    patch = ler_entrada()
    montar(PROVA)
    r = git(PROVA, "apply", "--index", "--whitespace=nowarn", "-", input=patch, check=False)
    if r.returncode:
        raise SystemExit("a mudança não se aplica ao código original")


# ---------------------------------------------------------------- o que a pessoa recebe
def cerca(texto):
    """Bloco de código que o texto de dentro não consegue fechar."""
    maior = max((len(m) for m in re.findall(r"`+", texto)), default=0)
    marca = "`" * max(3, maior + 1)
    return f"{marca}\n{texto.rstrip()}\n{marca}\n"


def bloco(texto):
    """Texto de fora em vários parágrafos: cerca aberta é fechada, e comentário, que sumiria na tela, aparece."""
    aberta = None
    for l in texto.split("\n"):
        m = re.match(r" {0,3}(`{3,}|~{3,})(.*)", l)
        if m and aberta is None and not (m[1][0] == "`" and "`" in m[2]):
            aberta = m[1]
        elif m and aberta and m[1].startswith(aberta) and not m[2].strip():
            aberta = None
    return texto.replace("<!--", "&lt;!--") + (f"\n{aberta}" if aberta else "")


def codigo(texto):
    """Um nome no meio da frase, como código, mesmo que ele tenha crase."""
    marca = "`" * (max((len(m) for m in re.findall(r"`+", texto)), default=0) + 1)
    folga = " " if "`" in texto else ""
    return f"{marca}{folga}{texto}{folga}{marca}"


def linha(texto):
    """Texto de fora numa linha só, sem virar link, imagem nem HTML."""
    return re.sub(r"([\\`*_\[\]<>|!])", r"\\\1", " ".join(texto.split()))


def cortar(texto, maximo):
    """O CRM conta como o JavaScript: um emoji vale dois."""
    aviso, b = "\n\n(O resto foi cortado: passou do tamanho que a tarefa no CRM aceita.)\n", texto.encode("utf-16-le")
    return texto if maximo is None or len(b) <= 2 * maximo else b[:2 * (maximo - len(aviso))].decode("utf-16-le", "ignore") + aviso


def pesquisa(e, recusa):
    nome = {"pr": "pull requests", "issue": "issues", "correcao": "correções já feitas"}
    conclusao = {"novo": "**É novo.**", "ja_existe": "**Já existe.** Por isso não foi preparada nenhuma mudança.",
                 "complemento": "**Completa algo que já existe.**"}[e["situacao"]]
    t = f"# O que foi pesquisado\n\n{conclusao}\n\n{bloco(e['conclusao'])}\n"
    if e["itens"]:
        t += "\n## Itens que sustentam a conclusão\n\n"
        t += "".join(f"- [{i}]({e['lidos'][i]['url']}): {linha(e['lidos'][i]['titulo'])} ({e['lidos'][i]['situacao']})\n" for i in e["itens"])
    if recusa:
        t += f"\n## Por que não há mudança para enviar\n\nUma mudança foi preparada, mas a conferência recusou: {linha(recusa)}.\n"
    t += f"\n## Buscas feitas em github.com/{e['repositorio']}\n\n"
    for b in e["buscas"]:
        t += f"- {b['quando']}, {nome[b['tipo']]}, \"{linha(b['termos'])}\": " + (
            f"{len(b['achados'])} resultado(s)\n" if b["deu_certo"] else "a busca não terminou, e não conta\n")
        t += "".join(f"  - {a['id']}: {linha(a['titulo'])} ({a['situacao']})\n" for a in b["achados"][:10])
    t += "\n## Lidos por inteiro\n\n" + ("".join(f"- [{i}]({x['url']}): {linha(x['titulo'])} ({x['situacao']})\n" for i, x in e["lidos"].items())
                                        or "Nenhum.\n")
    return t + f"\nCódigo analisado: commit `{e['commit']}`.\n"


def testes(e, resultados, sem_rodar):
    cada = 24_000 // max(1, len(resultados))  # todos os códigos de saída têm de caber; de cada saída fica o fim, com os erros
    resultados = [(c, rc, s if len(s) <= cada else "(começo cortado)\n" + s[-cada:]) for c, rc, s in resultados]
    t = "# Testes\n\nRodados fora do programa que escreveu a mudança, numa cópia limpa do código com a mudança aplicada.\n"
    t += "".join(f"\n## {codigo(comando)}\n\nCódigo de saída: **{rc}** ({'passou' if rc == 0 else 'não passou'})\n\n{cerca(saida or '(sem saída)')}"
                 for comando, rc, saida in resultados)
    if not resultados:
        t += "\nNenhum teste foi rodado: a mudança não trouxe nenhum que rode sem banco de dados e sem navegador.\n"
    t += "\n## O que não foi rodado aqui\n\n- A suíte inteira, a conferência de tipos, o banco de dados e o navegador. O projeto roda isso sozinho quando o pull request é aberto.\n"
    t += "".join(f"- {codigo(p)}: precisa de banco de dados ou navegador.\n" for p in sem_rodar)
    return t + (f"\n## O que o programa diz que não conferiu\n\n{bloco(e['falta'])}\n" if e["falta"] else "")


def minuta(e, resultados, modelo):
    ok = {c.split()[0]: rc == 0 for c, rc, _ in resultados}
    lista = modelo[modelo.index("## Checklist"):] if "## Checklist" in modelo else "## Checklist\n"
    lista = re.sub(r"<!--.*?-->\n*", "", lista, flags=re.S)
    if ok.get("vitest"):
        lista = re.sub(r"- \[ \] (Testes relevantes .*)", r"- [x] \1", lista)
    t = f"{e['titulo']}\n\n<!-- A linha de cima é o título. O texto do pull request começa aqui embaixo. -->\n\n# O que este PR faz\n\n{bloco(e['o_que_faz'])}\n"
    t += "\n## O que já existia\n\n" + bloco(e["conclusao"]) + "\n" + "".join(f"- {e['lidos'][i]['url']}\n" for i in e["itens"])
    t += "\n## Testes que rodei\n\n" + ("".join(f"- {codigo(c)}: código de saída {rc}\n" for c, rc, _ in resultados) or "Nenhum.\n")
    t += "\nO resto (tipos, suíte inteira, banco e navegador) não foi rodado: fica com o CI.\n"
    if e["falta"]:
        t += f"\nSem conferir: {bloco(e['falta'])}\n"
    return t + "\nMudança preparada com ajuda de IA e lida por mim antes de enviar.\n\n---\n\n" + lista.strip() + "\n"


def como_abrir(e, avisar, resultados):
    """Os comandos daqui são colados num terminal: neles só entram o repositório e o commit, já conferidos em redigir()."""
    repo, ramo = e["repositorio"], "contribuicao-" + e["commit"][:7]
    t = "# Como enviar, se você decidir\n\nNada foi enviado. Quem decide é você.\n\n## Antes\n\n"
    t += "1. Leia `pesquisa.md` e `mudanca.patch`. Confira que não há nome, telefone ou dado de cliente em nenhum arquivo desta pasta.\n"
    if any(rc for _, rc, _ in resultados):
        t += "2. **Há teste que não passou.** Veja `testes.md`. Recomendação: não envie ainda.\n"
    else:
        t += "2. Veja em `testes.md` o que foi conferido e o que não foi.\n"
    if avisar:
        t += ("3. **Atenção a estes arquivos.** Eles ficam fora dos lugares de uma contribuição comum, ou podem mudar o que roda no computador, "
              "no servidor ou no banco de quem instala. Peça a alguém que programa para olhar antes: ") + ", ".join(map(codigo, avisar)) + ".\n"
    if e["falha_de_seguranca"]:
        return t + ("\n## É uma falha de segurança: não abra pull request nem issue\n\nPublicar mostraria a falha antes do conserto. Relate em particular, "
                    f"anexando os textos e o patch desta pasta:\n\nhttps://github.com/{repo}/security/advisories/new\n")
    t += f"""
## Enviar

Você precisa de uma conta no GitHub, do programa `git` e do `gh` (https://cli.github.com), no seu computador. Copie esta pasta para lá.

1. Entre na sua conta: `gh auth login`
2. Faça a sua cópia do projeto: `gh repo fork {repo} --clone` e entre na pasta: `cd {repo.split('/')[1]}`
3. Comece do mesmo ponto em que a mudança foi testada: `git fetch upstream && git checkout -b {ramo} {e['commit']}`
4. Aplique a mudança: `git apply --index /caminho/desta/pasta/mudanca.patch`
5. Se este computador ainda não tem o seu nome no git, diga qual é: `git config user.name "Seu nome"` e `git config user.email "seu-email"`. Os dois ficam públicos na mudança. Para não mostrar o seu e-mail, use o endereço `noreply` que o GitHub dá em https://github.com/settings/emails
6. Grave: `git commit -F /caminho/desta/pasta/titulo.txt`
7. Envie para a sua cópia: `git push -u origin {ramo}`
8. Abra o pull request: `gh pr create --repo {repo} --web`. Na página, o título é o de `titulo.txt`, e o texto é o de `minuta-do-pr.md`, sem a primeira linha.

## Depois

Os testes do projeto podem ficar parados esperando uma liberação: no primeiro envio de alguém isso é normal. Quem cuida do projeto responde no próprio pull request.
"""
    return t


def ler_resultados(dados):
    """Pacote montado pelo comando do servidor: N.codigo, N.comando e N.saida."""
    achados = {}
    with tarfile.open(fileobj=io.BytesIO(dados)) as t:
        for m in t:
            if m.isfile() and (n := re.fullmatch(r"(?:\./)?([0-9]+)\.(codigo|comando|saida)", m.name)):
                achados.setdefault(int(n[1]), {})[n[2]] = sem_ocultos(re.sub(
                    r"\x1b\[[0-9;?]*[A-Za-z]", "", t.extractfile(m).read().decode("utf-8", "replace"))).strip()
    return [(x["comando"].replace("\t", " "), int(x["codigo"]), x["saida"]) for _, x in sorted(achados.items())]


def redigir():
    e = json.loads((SAIDA / "entrega.json").read_text(encoding="utf-8"))
    if not re.fullmatch(r"[\w-]+/[\w-]+", e["repositorio"], re.A) or not re.fullmatch(r"[0-9a-f]{40}", e["commit"]):
        raise SystemExit("a entrega não diz de qual código partiu")
    recusa = (SAIDA / "recusa").read_text(encoding="utf-8") if (SAIDA / "recusa").exists() else None
    textos = {"pesquisa.md": pesquisa(e, recusa)}
    if (SAIDA / "mudanca.patch").exists():
        resultados = ler_resultados(ler_entrada())
        mudou = json.loads((SAIDA / "mudou.json").read_text(encoding="utf-8"))
        modelo = BASE / ".github/PULL_REQUEST_TEMPLATE.md"
        textos |= {"testes.md": testes(e, resultados, mudou["sem_rodar"]), "como-abrir.md": como_abrir(e, mudou["avisar"], resultados)}
        if not e["falha_de_seguranca"]:
            textos["titulo.txt"] = " ".join(e["titulo"].split()) + "\n"
            textos["minuta-do-pr.md"] = minuta(e, resultados, modelo.read_text(encoding="utf-8") if modelo.is_file() else "")
    for nome, texto in textos.items():
        (SAIDA / nome).write_text(cortar(sem_ocultos(texto), LIMITES.get(nome)), encoding="utf-8")


if __name__ == "__main__":
    {"extrair": extrair, "aplicar": aplicar, "redigir": redigir}[sys.argv[1]]()

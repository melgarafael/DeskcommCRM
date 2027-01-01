"""Deixa pronto o que os outros contêineres usam: o programa de IA, da origem oficial, e uma cópia deste código.

A cópia existe porque o programa trabalha noutra imagem, a oficial do Node, que tem o que os testes do produto pedem.
"""
import shutil
import sys
from pathlib import Path

AQUI = Path(__file__).resolve().parent
sys.path.append(str(AQUI.parent / "trabalhadores"))
import baixar  # noqa: E402

if __name__ == "__main__":
    if baixar.main(sys.argv[1:]):
        raise SystemExit(1)
    codigo = baixar.DESTINO / "codigo"
    shutil.rmtree(codigo, ignore_errors=True)
    for pasta in ("trabalhadores", "contribuidor"):
        shutil.copytree(AQUI.parent / pasta, codigo / pasta)

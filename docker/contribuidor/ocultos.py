"""Os caracteres que não aparecem na tela, ou mudam o que se lê nela. A lista é uma só.

Quem a repete em outra linguagem é conferido caractere por caractere: `normalizar` do contribuidor.sh em test_conferir.py,
e lib/trabalhadores/contribuidor/texto.ts em tests/unit/trabalhadores-contribuidor.test.ts.
"""
import re

FAIXAS = (  # controle (menos tabulação e fim de linha), formato, uso privado e o que o Unicode reserva como invisível
    (0x0000, 0x0008), (0x000B, 0x001F), (0x007F, 0x009F), (0x00AD, 0x00AD), (0x034F, 0x034F), (0x0600, 0x0605),
    (0x061C, 0x061C), (0x06DD, 0x06DD), (0x070F, 0x070F), (0x0890, 0x0891), (0x08E2, 0x08E2), (0x115F, 0x1160),
    (0x17B4, 0x17B5), (0x180B, 0x180F), (0x200B, 0x200F), (0x2028, 0x202E), (0x2060, 0x206F), (0x2800, 0x2800),
    (0x3164, 0x3164), (0xE000, 0xF8FF), (0xFE00, 0xFE0F), (0xFEFF, 0xFEFF), (0xFFA0, 0xFFA0), (0xFFF0, 0xFFFB),
    (0x110BD, 0x110BD), (0x110CD, 0x110CD), (0x13430, 0x1343F), (0x1BCA0, 0x1BCA3), (0x1D173, 0x1D17A),
    (0xE0000, 0xE0FFF), (0xF0000, 0x10FFFF),
)
OCULTOS = frozenset(chr(c) for a, b in FAIXAS for c in range(a, b + 1))
_UM = re.compile("[" + "".join(f"\\U{a:08x}-\\U{b:08x}" for a, b in FAIXAS) + "]")


def sem_ocultos(texto):
    return _UM.sub("", texto)

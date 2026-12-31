"""Os modelos que cada programa pode usar. Quem abre o programa usa o primeiro; a porta recusa o que não estiver aqui.

Medido com os programas de VERSOES: os dois pedem só o modelo que lhes é dito, sem nenhum auxiliar. Se uma versão nova
passar a pedir outro, ele entra aqui, e só com preço em gasto.py.
"""
MODELOS = {"claude_code": ("claude-opus-5-5",), "codex": ("gpt-6.1-sol",)}

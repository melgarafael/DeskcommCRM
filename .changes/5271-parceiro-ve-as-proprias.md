---
impacto: nada_mudou
secao: adicionado
titulo: O guia de quem instala para clientes passa a dizer que existe o nível parceiro (módulo de agências) e o que ele não faz
---

O guia `docs/white-label.md` — o que se lê ao instalar o CRM para outras empresas — ensinava a topologia de uma instalação por cliente × uma instalação para todos, e não mencionava o nível intermediário que o produto já tem desde o módulo `agencias` (doc 321): uma organização habilitada como agência cria as organizações dos próprios clientes, vê só a própria carteira e entra nelas por uma sessão de até uma hora com o nome da agência na auditoria.

A seção nova ("Parceiro com carteira própria") diz onde o nível se liga — módulo desligado de fábrica, habilitação pelo painel da plataforma, com limite de clientes — e aponta cada garantia para o caminho que a implementa: `Configurações → Empresa → Organizações clientes`, a policy `agencia_clientes_leitura`, `fn_agencia_criar_cliente`, `fn_agencia_abrir_cliente` e `fn_agencia_barrar_acesso_permanente`. A prova do isolamento é a suíte `tests/invariants/agencias.test.ts`, que já roda no CI.

Também passa a dizer o que o nível **não** faz, para não virar promessa de venda: não fatura os clientes do parceiro (a cobrança do revendedor é outra coisa), não entrega a organização criada a um responsável (a criação não pede e-mail, então o convite de quem vai usar aquela organização é feito depois, pela administração da plataforma), não dá domínio próprio por organização e não é hierarquia de vários níveis. As três cópias — português, inglês e espanhol — recebem a mesma seção.

Nenhuma linha de código, schema ou comportamento mudou: a capacidade já estava na instalação e o que faltava era o documento que a vende.

Contribuição de @webtecnica (#5271).

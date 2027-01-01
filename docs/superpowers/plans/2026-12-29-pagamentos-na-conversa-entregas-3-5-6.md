# Pagamentos na conversa: plano das Entregas 3, 5 e 6

**Goal:** cobrar com a chave Pix da empresa, ver os números e as vendas, lembrar o cliente e ligar a cobrança ao follow-up.

**Spec:** `docs/superpowers/specs/2026-12-16-pagamentos-na-conversa-design.md`.

## Decisões

- **Pix da empresa não é um gateway.** A chave mora em `organizations.settings.pagamentos.pix` (não é segredo: vai dentro do código que o cliente recebe). A cobrança nasce `pendente` com `provedor = pix_da_empresa` e `gateway_id` nulo, e só a equipe a marca como paga.
- **Só chave aleatória ou CNPJ.** Telefone, e-mail e CPF exporiam dado pessoal ao cliente.
- **A venda usa o id da cobrança.** Repetir a conferência não registra outra, e não foi preciso coluna nova. Conta de teste não vira venda. Devolução inteira apaga a venda; parcial, não.
- **Sem retroativo:** cobrança paga antes desta versão não vira venda.
- **Lembrete relê antes de falar** e só sai com a cobrança em aberto no gateway: contestada, em estorno ou não reconhecida cala.
- **O follow-up só abre com conta conectada.** Sem ela ninguém avisa que o cliente pagou, e a sequência insistiria com quem já pagou.
- **Aviso com valor diferente** vira `a_conferir`, com alerta à equipe.

## Fica de fora

- A IA cobrar pela chave da empresa.
- Pix avulso do Asaas sem CPF: a prova no ambiente de teste deles não se completou.
- Mercado Pago e Pagar.me (Entrega 7): dependem de conta de teste.

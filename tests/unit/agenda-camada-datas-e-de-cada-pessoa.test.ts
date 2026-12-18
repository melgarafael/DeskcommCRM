/**
 * A ESCOLHA DA CAMADA "DATAS DOS NEGÓCIOS" É DE CADA PESSOA (#4436, item 1).
 *
 * ─── O que este arquivo prende, e por que ele existe ───────────────────────
 *
 * A gravação (action → `raw_user_meta_data`) e a leitura tolerante
 * (`lerEscolhaDaCamada`) já estão na `main` desde o #4444, cada uma com o seu
 * teste. O que nenhum dos dois prendia é a FRONTEIRA ENTRE PESSOAS: o pedido da
 * issue é "lembrar o funil e os campos escolhidos por usuário", e um teste de
 * uma pessoa só não distingue "por pessoa" de "por acaso, uma pessoa".
 *
 * Aqui a sessão troca de dono no meio do teste, e o caminho é o REAL: a action
 * grava no metadata de QUEM CHAMOU (`auth.updateUser` não aceita outro alvo) e a
 * leitura seguinte relê esse metadata contra a lista de funis que a organização
 * resolveu. Quatro fronteiras:
 *
 *   1. **A visita seguinte de A lê a escolha de A.** Gravação e leitura falam a
 *      MESMA chave — se uma das duas mudar de nome, a camada volta vazia na
 *      recarga e este caso cai.
 *   2. **B, da mesma organização, não herda a de A.** O metadata é da pessoa, não
 *      da organização: `organizations.settings` teria dado ao colega o funil de
 *      quem escolheu, e é justamente o que não acontece.
 *   3. **As duas convivem.** B escolhe outro funil e a escolha de A continua
 *      intacta — gravar a de um não reescreve a do outro.
 *   4. **Funil de outra organização, ou que a pessoa perdeu acesso, não abre a
 *      camada** — e não lança. A lista de funis chega já filtrada por organização
 *      e por RLS; o id gravado simplesmente não está nela, e a escolha cai no
 *      estado vazio de hoje, com a intenção (`ligada`) preservada.
 *
 * Nada de banco: o dublê de `updateUser` guarda o metadata por pessoa e faz o
 * merge por chave de topo que o GoTrue faz — é o recorte mínimo para medir a
 * fronteira, não uma reimplementação do Supabase.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { estado, updateUserMock } = vi.hoisted(() => ({
  /** O metadata de cada pessoa, como o GoTrue devolveria em `user_metadata`. */
  estado: {
    sessao: "ana",
    usuarios: new Map<string, Record<string, unknown>>(),
  },
  updateUserMock: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(async () => ({ id: estado.sessao, support: null })),
}));
vi.mock("@/lib/auth/cache-curto", () => ({ invalidarUsuario: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ supportWriteError: vi.fn(() => null) }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: {
      /**
       * O recorte do `updateUser` que importa aqui: escreve no metadata de QUEM
       * ESTÁ LOGADO — o payload não tem campo de dono —, com merge por chave de
       * topo (`full_name`, idioma e avatar continuam onde estavam).
       */
      updateUser: async (payload: { data: Record<string, unknown> }) => {
        const dono = estado.sessao;
        const anterior = estado.usuarios.get(dono) ?? {};
        estado.usuarios.set(dono, { ...anterior, ...payload.data });
        updateUserMock(payload);
        return { error: null };
      },
    },
  })),
}));

import { definirCamadaDatasDosNegocios } from "@/app/actions/settings/definirCamadaDatasDosNegocios";
import {
  CHAVE_DA_CAMADA,
  escolhaPadraoDaCamada,
  lerEscolhaDaCamada,
  type EscolhaDaCamada,
} from "@/lib/agenda/preferencia-da-camada";
import type { FunilComDatas } from "@/lib/agenda/datas-dos-negocios";

/** Os funis que a organização de A e B resolveu: visíveis, não arquivados. */
const FUNIS_DA_ORGANIZACAO: FunilComDatas[] = [
  {
    id: "3f1c2a9e-7b1d-4a55-9c2f-6e8b0d1a2c34",
    nome: "Experiência do Cliente",
    campos: [
      { key: "data_inicio", label: "Data de início da viagem" },
      { key: "data_fim", label: "Data de fim da viagem" },
    ],
  },
  {
    id: "8a4d5b1f-2c6e-4d08-b7a3-1f9e0c5d6b21",
    nome: "Vendas",
    campos: [{ key: "fechamento", label: "Fechamento" }],
  },
];

/** A mesma pergunta feita dentro de OUTRA organização: outros ids, outros campos. */
const FUNIS_DA_OUTRA_ORGANIZACAO: FunilComDatas[] = [
  {
    id: "c1e7f0a2-3b4d-4e5f-8a6b-7c8d9e0f1a2b",
    nome: "Embarques",
    campos: [{ key: "embarque", label: "Embarque" }],
  },
];

const ESCOLHA_DA_ANA: EscolhaDaCamada = {
  ligada: true,
  funilId: "3f1c2a9e-7b1d-4a55-9c2f-6e8b0d1a2c34",
  campo: "data_inicio",
  campoFim: "data_fim",
};

const ESCOLHA_DO_BRUNO: EscolhaDaCamada = {
  ligada: true,
  funilId: "8a4d5b1f-2c6e-4d08-b7a3-1f9e0c5d6b21",
  campo: "fechamento",
  campoFim: null,
};

/** O metadata de uma pessoa, como o servidor o entrega à leitura. */
function metadataDe(pessoa: string): unknown {
  return estado.usuarios.get(pessoa) ?? {};
}

/** Troca quem está logado — é o único "servidor" que o teste move. */
function entrarComo(pessoa: string): void {
  estado.sessao = pessoa;
}

beforeEach(() => {
  vi.clearAllMocks();
  estado.sessao = "ana";
  estado.usuarios.clear();
  // O perfil que já existia antes desta camada: a gravação não pode apagá-lo.
  estado.usuarios.set("ana", { full_name: "Ana", locale: "pt-BR" });
  estado.usuarios.set("bruno", { full_name: "Bruno", locale: "pt-BR" });
});

describe("Camada 'Datas dos negócios' — a escolha é de cada pessoa (#4436)", () => {
  it("A grava, e a recarga de A lê a mesma escolha — a chave da escrita é a da leitura", async () => {
    expect(await definirCamadaDatasDosNegocios(ESCOLHA_DA_ANA)).toEqual({
      ok: true,
      escolha: ESCOLHA_DA_ANA,
    });

    // A recarga: o mesmo metadata, relido contra a lista que o servidor resolveu.
    const escolhaDaAna = lerEscolhaDaCamada(metadataDe("ana"), FUNIS_DA_ORGANIZACAO);

    expect(escolhaDaAna).toEqual(ESCOLHA_DA_ANA);
    // E o resto do metadata continua no lugar: `updateUser` faz merge por topo.
    expect(estado.usuarios.get("ana")).toMatchObject({
      full_name: "Ana",
      locale: "pt-BR",
      [CHAVE_DA_CAMADA]: ESCOLHA_DA_ANA,
    });
  });

  it("B, da MESMA organização, não herda a escolha de A", async () => {
    await definirCamadaDatasDosNegocios(ESCOLHA_DA_ANA);
    entrarComo("bruno");

    // B nunca escolheu: a camada abre no estado de quem nunca escolheu, mesmo
    // com a escolha de A gravada na mesma organização e a mesma lista de funis.
    expect(lerEscolhaDaCamada(metadataDe("bruno"), FUNIS_DA_ORGANIZACAO)).toEqual(
      escolhaPadraoDaCamada(),
    );
    expect(metadataDe("bruno")).not.toHaveProperty(CHAVE_DA_CAMADA);
  });

  it("as duas escolhas convivem: gravar a de B não reescreve a de A", async () => {
    await definirCamadaDatasDosNegocios(ESCOLHA_DA_ANA);
    entrarComo("bruno");
    await definirCamadaDatasDosNegocios(ESCOLHA_DO_BRUNO);
    entrarComo("ana");

    expect(lerEscolhaDaCamada(metadataDe("ana"), FUNIS_DA_ORGANIZACAO)).toEqual(ESCOLHA_DA_ANA);
    expect(lerEscolhaDaCamada(metadataDe("bruno"), FUNIS_DA_ORGANIZACAO)).toEqual(
      ESCOLHA_DO_BRUNO,
    );
    // Duas gravações, um dono cada: a action nunca escolhe por quem escreve.
    expect(updateUserMock).toHaveBeenCalledTimes(2);
  });

  it("funil de OUTRA organização não abre a camada nem quebra a tela", () => {
    estado.usuarios.set("ana", {
      full_name: "Ana",
      [CHAVE_DA_CAMADA]: {
        ...ESCOLHA_DA_ANA,
        campo: "embarque",
        campoFim: null,
      },
    });

    // A pessoa trocou de organização: o id gravado não existe na lista de agora.
    expect(() => lerEscolhaDaCamada(metadataDe("ana"), FUNIS_DA_OUTRA_ORGANIZACAO)).not.toThrow();
    expect(lerEscolhaDaCamada(metadataDe("ana"), FUNIS_DA_OUTRA_ORGANIZACAO)).toEqual({
      // A intenção sobrevive; o que não existe mais cai.
      ligada: true,
      funilId: null,
      campo: null,
      campoFim: null,
    });
  });

  it("funil que a pessoa perdeu acesso cai no estado vazio de hoje", () => {
    // Mesma organização, mas o funil saiu da lista (arquivado ou fora da RLS):
    // é assim que o servidor entrega — filtrado, não com um marcador de negado.
    const semOVendas = FUNIS_DA_ORGANIZACAO.filter((f) => f.id !== ESCOLHA_DO_BRUNO.funilId);
    estado.usuarios.set("bruno", {
      full_name: "Bruno",
      [CHAVE_DA_CAMADA]: ESCOLHA_DO_BRUNO,
    });

    expect(lerEscolhaDaCamada(metadataDe("bruno"), semOVendas)).toEqual({
      ligada: true,
      funilId: null,
      campo: null,
      campoFim: null,
    });
  });
});

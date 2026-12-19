import { describe, expect, it } from "vitest";

import {
  SECOES_DA_FICHA,
  ehEtiquetaInterna,
  VISTA_DA_EMPRESA_PADRAO,
  lerVistaDaEmpresa,
  secoesDaVista,
  vistaDaPessoa,
} from "./vista";
import { interfaceSettingsSchema, lerInterface } from "@/lib/navigation/interface";

describe("vista simples / completa", () => {
  it("sem nada gravado a vista é a completa: quem não configura não vê diferença", () => {
    expect(lerVistaDaEmpresa(undefined).padrao).toBe("completa");
    expect(vistaDaPessoa({}, VISTA_DA_EMPRESA_PADRAO)).toBe("completa");
  });

  it("a escolha da pessoa vence o padrão da empresa; valor torto cai no padrão", () => {
    const simples = { ...VISTA_DA_EMPRESA_PADRAO, padrao: "simples" as const };
    expect(vistaDaPessoa({ inbox_vista: "completa" }, simples)).toBe("completa");
    expect(vistaDaPessoa({ inbox_vista: "xyz" }, simples)).toBe("simples");
    expect(vistaDaPessoa(null, simples)).toBe("simples");
  });

  it("a completa mostra as sete seções; a simples, só as que a empresa liga", () => {
    expect(secoesDaVista("completa", VISTA_DA_EMPRESA_PADRAO)).toEqual(SECOES_DA_FICHA);
    expect(secoesDaVista("simples", VISTA_DA_EMPRESA_PADRAO)).toEqual(["negocio", "notas"]);
    const empresa = lerVistaDaEmpresa({ padrao: "simples", simplesMostra: ["tarefas", "negocio"] });
    expect(secoesDaVista("simples", empresa)).toEqual(["negocio", "tarefas"]);
  });

  it("viaja em interface_settings sem derrubar o menu, e sobrevive à releitura", () => {
    const gravado = {
      preset: "completa",
      vistaDoInbox: { padrao: "simples", simplesMostra: ["notas"] },
    };
    expect(interfaceSettingsSchema.safeParse(gravado).success).toBe(true);
    expect(lerInterface(gravado).settings.vistaDoInbox).toEqual({
      padrao: "simples",
      simplesMostra: ["notas"],
    });
    // Valor torto: a chave some, o resto do menu segue.
    const torto = lerInterface({ preset: "simplificada", vistaDoInbox: { padrao: "xx" } });
    expect(torto.settings.vistaDoInbox).toBeUndefined();
    expect(torto.settings.preset).toBe("simplificada");
  });

  it("etiquetas internas do bot: prefixo com * e nome exato, sem diferenciar maiúsculas", () => {
    const l = VISTA_DA_EMPRESA_PADRAO.etiquetasInternas;
    expect(ehEtiquetaInterna("bc-saludo-enviado", l)).toBe(true);
    expect(ehEtiquetaInterna("BC-edad-preguntada", l)).toBe(true);
    expect(ehEtiquetaInterna("nuevo-contacto", l)).toBe(true);
    expect(ehEtiquetaInterna("nuevo-contacto-2", l)).toBe(false);
    expect(ehEtiquetaInterna("vip", l)).toBe(false);
    // Uma empresa que gravou a vista antes de existir a lista recebe o padrão.
    expect(lerVistaDaEmpresa({ padrao: "simples", simplesMostra: [] }).etiquetasInternas).toEqual(l);
  });
});

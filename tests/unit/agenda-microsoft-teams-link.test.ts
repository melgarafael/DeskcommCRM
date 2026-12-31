/** O link do Teams: só o que é mesmo do Teams vira link, e o lembrete trata como o Meet (#1754). */
import { describe, expect, it } from "vitest";

import { linkDaReuniao } from "@/lib/agenda/degraus-do-lembrete";
import { corpoDoEventoNovo, linkDoTeams } from "@/lib/agenda/microsoft/escrita";

describe("linkDoTeams", () => {
  it("aceita o endereço de reunião do Teams", () => {
    expect(linkDoTeams("https://teams.microsoft.com/l/meetup-join/abc?x=1")).toBe(
      "https://teams.microsoft.com/l/meetup-join/abc?x=1",
    );
    expect(linkDoTeams("https://teams.live.com/meet/9300")).toBe("https://teams.live.com/meet/9300");
  });

  it.each([
    ["outro domínio", "https://teams.microsoft.com.exemplo.test/l/x"],
    ["sem https", "http://teams.microsoft.com/l/x"],
    ["com credencial", "https://u:p@teams.microsoft.com/l/x"],
    ["com porta", "https://teams.microsoft.com:8443/l/x"],
    ["não é endereço", "teams"],
    ["vazio", null],
    ["número", 42],
  ])("recusa %s", (_nome, valor) => {
    expect(linkDoTeams(valor)).toBeNull();
  });
});

describe("corpoDoEventoNovo", () => {
  const base = {
    titulo: "Reunião",
    descricao: null,
    inicio: "2026-12-04T13:00:00Z",
    fim: "2026-12-04T14:00:00Z",
    situacao: "confirmed" as const,
    local: null,
  };

  it("pede a reunião do Teams só quando o local é o Teams", () => {
    expect(corpoDoEventoNovo({ ...base, comReuniaoNoTeams: true }, "tx")).toMatchObject({
      isOnlineMeeting: true,
      onlineMeetingProvider: "teamsForBusiness",
    });
    expect(corpoDoEventoNovo(base, "tx")).not.toHaveProperty("isOnlineMeeting");
  });
});

describe("linkDaReuniao com o Teams", () => {
  const url = "https://teams.microsoft.com/l/meetup-join/abc";
  it("pronto com link; pendente enquanto o Outlook não respondeu; indisponível se falhou", () => {
    expect(linkDaReuniao({ location_kind: "microsoft_teams", meeting_state: "ready", meeting_url: url })).toEqual({
      estado: "pronto",
      url,
    });
    expect(linkDaReuniao({ location_kind: "microsoft_teams", meeting_state: "not_requested" }).estado).toBe("pendente");
    expect(linkDaReuniao({ location_kind: "microsoft_teams", meeting_state: "failed" }).estado).toBe("indisponivel");
  });
});

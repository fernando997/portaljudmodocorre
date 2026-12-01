import { describe, expect, it, vi } from "vitest";
import { escolherPfx, validadeDoPfx, type CandidatoPfx } from "./escolher-pfx.server";
import { gerarPfxDeTeste as gerarPfx } from "./pfx-de-teste.test-utils";

describe("validadeDoPfx", () => {
  it("lê o vencimento do certificado do titular, não o da AC", async () => {
    const vence = new Date(2027, 3, 15);
    expect(await validadeDoPfx(gerarPfx("s", vence), "s")).toEqual(vence);
  });

  it("devolve null quando a senha não abre", async () => {
    expect(await validadeDoPfx(gerarPfx("certa", new Date(2027, 0, 1)), "errada")).toBe(null);
  });
});

const PFX = (tag: string) => Buffer.concat([Buffer.from([0x30, 0x82]), Buffer.from(tag)]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

const portal = (...senhas: string[]): CandidatoPfx => ({
  url: "https://portal/cert.pfx",
  origem: "portal",
  senhas,
});
const bubble = (...senhas: string[]): CandidatoPfx => ({
  url: "//bubble/cert.pfx",
  origem: "bubble",
  senhas,
});

describe("escolherPfx", () => {
  it("usa o do portal com a senha do portal quando ela abre", async () => {
    const baixar = vi.fn(async (url: string) => PFX(url));
    const r = await escolherPfx([portal("do-portal", "do-bubble"), bubble("do-bubble")], {
      baixar,
      senhaAbre: async (_pfx, senha) => senha === "do-portal",
    });

    expect(r.ok && r.origem).toBe("portal");
    expect(r.ok && r.senha).toBe("do-portal");
    // Não baixa o do Bubble à toa.
    expect(baixar).toHaveBeenCalledTimes(1);
  });

  it("tenta a senha do Bubble no .pfx do portal quando a do portal não abre", async () => {
    // Caso real: 1 locadora tem senha errada no portal e a certa no Bubble.
    const r = await escolherPfx([portal("errada", "do-bubble")], {
      baixar: async (url) => PFX(url),
      senhaAbre: async (_pfx, senha) => senha === "do-bubble",
    });

    expect(r.ok && r.origem).toBe("portal");
    expect(r.ok && r.senha).toBe("do-bubble");
  });

  it("cai no .pfx do Bubble quando nenhuma senha abre o do portal", async () => {
    const r = await escolherPfx([portal("x", "antiga"), bubble("antiga")], {
      baixar: async (url) => PFX(url),
      senhaAbre: async (pfx) => pfx.toString().includes("bubble"),
    });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.origem).toBe("bubble");
    expect(r.senha).toBe("antiga");
    expect(r.pfx.toString()).toContain("//bubble/cert.pfx");
    expect(r.falhas).toEqual([{ origem: "portal", motivo: "senha" }]);
  });

  it("cai no do Bubble quando o download do portal falha", async () => {
    const r = await escolherPfx([portal("s"), bubble("s")], {
      baixar: async (url) => {
        if (url.includes("portal")) throw new Error("HTTP 404");
        return PFX(url);
      },
      senhaAbre: async () => true,
    });

    expect(r.ok && r.origem).toBe("bubble");
  });

  it("nomeia o arquivo errado quando o portal tem uma imagem no lugar do .pfx", async () => {
    const r = await escolherPfx([portal("s")], {
      baixar: async () => PNG,
      senhaAbre: async () => true,
    });

    expect(r).toEqual({
      ok: false,
      falhas: [{ origem: "portal", motivo: "arquivo-invalido", detalhe: "uma imagem PNG" }],
    });
  });

  it("certificado sem nenhuma senha conta como falha de senha, sem baixar", async () => {
    const baixar = vi.fn(async (url: string) => PFX(url));
    const r = await escolherPfx([portal()], { baixar, senhaAbre: async () => true });

    expect(r).toEqual({ ok: false, falhas: [{ origem: "portal", motivo: "sem-senha" }] });
    expect(baixar).not.toHaveBeenCalled();
  });

  it("relata a falha de cada fonte quando nenhuma serve", async () => {
    const r = await escolherPfx([portal("a", "b"), bubble("b")], {
      baixar: async (url) => PFX(url),
      senhaAbre: async () => false,
    });

    expect(r).toEqual({
      ok: false,
      falhas: [
        { origem: "portal", motivo: "senha" },
        { origem: "bubble", motivo: "senha" },
      ],
    });
  });

  it("sem candidatos, não há o que tentar", async () => {
    const baixar = vi.fn();
    expect(await escolherPfx([], { baixar, senhaAbre: async () => true })).toEqual({
      ok: false,
      falhas: [],
    });
    expect(baixar).not.toHaveBeenCalled();
  });
});

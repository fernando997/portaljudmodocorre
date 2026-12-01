import { describe, expect, it, vi } from "vitest";
import { escolherPfx, type CandidatoPfx } from "./escolher-pfx.server";

const PFX = (tag: string) => Buffer.concat([Buffer.from([0x30, 0x82]), Buffer.from(tag)]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

const portal: CandidatoPfx = { url: "https://portal/cert.pfx", origem: "portal" };
const bubble: CandidatoPfx = { url: "//bubble/cert.pfx", origem: "bubble" };

describe("escolherPfx", () => {
  it("usa o do portal quando a senha abre", async () => {
    const baixar = vi.fn(async (url: string) => PFX(url));
    const r = await escolherPfx([portal, bubble], "senha", {
      baixar,
      senhaAbre: async () => true,
    });

    expect(r.ok && r.origem).toBe("portal");
    // Não baixa o do Bubble à toa.
    expect(baixar).toHaveBeenCalledTimes(1);
  });

  it("cai no do Bubble quando a senha não abre o do portal", async () => {
    // Caso real: 3 locadoras têm no Bubble a senha do certificado antigo.
    const r = await escolherPfx([portal, bubble], "senha-antiga", {
      baixar: async (url) => PFX(url),
      senhaAbre: async (pfx) => pfx.toString().includes("bubble"),
    });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.origem).toBe("bubble");
    expect(r.pfx.toString()).toContain("//bubble/cert.pfx");
    expect(r.falhas).toEqual([{ origem: "portal", motivo: "senha" }]);
  });

  it("cai no do Bubble quando o download do portal falha", async () => {
    const r = await escolherPfx([portal, bubble], "senha", {
      baixar: async (url) => {
        if (url.includes("portal")) throw new Error("HTTP 404");
        return PFX(url);
      },
      senhaAbre: async () => true,
    });

    expect(r.ok && r.origem).toBe("bubble");
  });

  it("nomeia o arquivo errado quando o portal tem uma imagem no lugar do .pfx", async () => {
    const r = await escolherPfx([portal], "senha", {
      baixar: async () => PNG,
      senhaAbre: async () => true,
    });

    expect(r).toEqual({
      ok: false,
      falhas: [{ origem: "portal", motivo: "arquivo-invalido", detalhe: "uma imagem PNG" }],
    });
  });

  it("relata a falha de cada fonte quando nenhuma serve", async () => {
    const r = await escolherPfx([portal, bubble], "errada", {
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
    expect(await escolherPfx([], "senha", { baixar, senhaAbre: async () => true })).toEqual({
      ok: false,
      falhas: [],
    });
    expect(baixar).not.toHaveBeenCalled();
  });
});

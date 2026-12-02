import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PORTAL_ARQUIVOS_URL,
  buscarCertificadoPortal,
  escolherCertificado,
  limparCacheCertificados,
  certificadosNoPortal,
  type ArquivoPortal,
} from "./portal-arquivos.server";
import { gerarPfxDeTeste } from "./pfx-de-teste.test-utils";

function arquivo(p: Partial<ArquivoPortal>): ArquivoPortal {
  return {
    id: "id",
    tipo: "contrato",
    tipo_label: "Contrato",
    nome: "arquivo.pdf",
    file_url: "https://exemplo.supabase.co/storage/v1/object/public/investidor-docs/x.pdf",
    created_at: "2026-08-01T00:00:00+00:00",
    ...p,
  };
}

function resposta(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("escolherCertificado", () => {
  it("pega o certificado digital mais recente entre os documentos", () => {
    const arquivos = [
      arquivo({ tipo: "procuracao", file_url: "https://x/procuracao.pdf" }),
      arquivo({
        tipo: "certificado_digital",
        file_url: "https://x/antigo.pfx",
        created_at: "2026-07-01T10:00:00+00:00",
      }),
      arquivo({
        tipo: "certificado_digital",
        file_url: "https://x/novo.p12",
        created_at: "2026-10-22T16:06:49.04733+00:00",
      }),
    ];
    expect(escolherCertificado(arquivos)?.file_url).toBe("https://x/novo.p12");
  });

  it("devolve null quando o portal não tem certificado digital da locadora", () => {
    expect(escolherCertificado([arquivo({ tipo: "cnpj" }), arquivo({ tipo: "rg_cnh" })])).toBe(
      null,
    );
  });

  it("ignora certificado sem URL", () => {
    expect(escolherCertificado([arquivo({ tipo: "certificado_digital", file_url: "" })])).toBe(
      null,
    );
  });
});

describe("buscarCertificadoPortal", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("PROCURACAO_API", "anon-key");
    vi.stubEnv("PROCURACAO_AUTH", "Bearer anon-key");
    vi.stubEnv("PROCURACAO_X_API_KEY", "x-key");
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("consulta a API do portal com as chaves e o id da locadora no Bubble", async () => {
    fetchMock.mockResolvedValue(
      resposta({
        success: true,
        total: 1,
        arquivos: [arquivo({ tipo: "certificado_digital", file_url: "https://x/cert.pfx" })],
      }),
    );

    await buscarCertificadoPortal("1700000000000x123");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(PORTAL_ARQUIVOS_URL);
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({
      "Content-Type": "application/json",
      apikey: "anon-key",
      Authorization: "Bearer anon-key",
      "x-api-key": "x-key",
    });
    expect(JSON.parse(init.body)).toEqual({ locadora_bubble_id: "1700000000000x123" });
  });

  it("devolve a URL e a senha do certificado digital do portal", async () => {
    fetchMock.mockResolvedValue(
      resposta({
        success: true,
        total: 2,
        arquivos: [
          arquivo({ tipo: "cnpj" }),
          arquivo({
            tipo: "certificado_digital",
            file_url: "https://x/cert.pfx",
            senha_certificado: "s3nha",
          }),
        ],
      }),
    );
    expect(await buscarCertificadoPortal("loc")).toEqual({
      url: "https://x/cert.pfx",
      senha: "s3nha",
    });
  });

  it("senha vazia quando o portal ainda não tem a senha do certificado", async () => {
    fetchMock.mockResolvedValue(
      resposta({
        success: true,
        arquivos: [arquivo({ tipo: "certificado_digital", file_url: "https://x/cert.pfx" })],
      }),
    );
    expect(await buscarCertificadoPortal("loc")).toEqual({ url: "https://x/cert.pfx", senha: "" });
  });

  it("devolve null quando a locadora não tem investidor no portal", async () => {
    fetchMock.mockResolvedValue(
      resposta({
        success: true,
        investidor_nome: null,
        total: 0,
        arquivos: [],
        message: "Nenhum investidor encontrado com essa locadora_bubble_id",
      }),
    );
    expect(await buscarCertificadoPortal("loc")).toBe(null);
  });

  it("devolve null (e o chamador cai no Bubble) quando o portal responde erro", async () => {
    fetchMock.mockResolvedValue(resposta({ error: "boom" }, 500));
    expect(await buscarCertificadoPortal("loc")).toBe(null);
  });

  it("devolve null quando a chamada ao portal falha na rede", async () => {
    fetchMock.mockRejectedValue(new Error("ECONNRESET"));
    expect(await buscarCertificadoPortal("loc")).toBe(null);
  });

  it("não chama o portal quando a chave da API não está configurada", async () => {
    vi.stubEnv("PROCURACAO_X_API_KEY", "");
    expect(await buscarCertificadoPortal("loc")).toBe(null);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("certificadosNoPortal", () => {
  const fetchMock = vi.fn();
  const VENCE = new Date(2027, 4, 20);
  const PFX = gerarPfxDeTeste("certa", VENCE);
  /** id → senha que o portal devolve para o certificado. */
  const portal = new Map([
    ["a", "certa"],
    ["c", "certa"],
    ["senha-errada", "errada"],
    ["sem-senha", ""],
  ]);

  beforeEach(() => {
    limparCacheCertificados();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("PROCURACAO_X_API_KEY", "x-key");
    vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockImplementation(async (url: string, init?: { body: string }) => {
      if (url.endsWith(".pfx")) return new Response(new Uint8Array(PFX), { status: 200 });
      const id = JSON.parse(init!.body).locadora_bubble_id as string;
      return resposta({
        success: true,
        arquivos: portal.has(id)
          ? [
              arquivo({
                tipo: "certificado_digital",
                file_url: `https://x/${id}.pfx`,
                senha_certificado: portal.get(id),
              }),
            ]
          : [],
      });
    });
  });

  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const consultas = () => fetchMock.mock.calls.filter((c) => c[0] === PORTAL_ARQUIVOS_URL).length;

  it("devolve o certificado de quem tem e null (confirmado) para quem não tem", async () => {
    const r = await certificadosNoPortal([
      { id: "a", senhaBubble: "" },
      { id: "b", senhaBubble: "" },
      { id: "c", senhaBubble: "" },
    ]);
    expect([...r.keys()].sort()).toEqual(["a", "b", "c"]);
    expect(r.get("a")).toEqual({ validoAte: VENCE.getTime(), temSenha: true });
    expect(r.get("b")).toBe(null);
  });

  it("cache vencido devolve o dado antigo na hora e atualiza por trás", async () => {
    const agora = Date.now();
    const relogio = vi.spyOn(Date, "now").mockReturnValue(agora);
    await certificadosNoPortal([{ id: "a", senhaBubble: "" }]);

    // Passou o cache (5 min) e o portal ficou lento: não pode segurar a resposta.
    relogio.mockReturnValue(agora + 6 * 60_000);
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: { body: string }) => {
      await new Promise((r) => setTimeout(r, 200));
      return original(url, init);
    });
    const inicio = performance.now();
    const r = await certificadosNoPortal([{ id: "a", senhaBubble: "" }], { prazoMs: 5_000 });
    expect(performance.now() - inicio).toBeLessThan(150);
    expect(r.get("a")?.validoAte).toBe(VENCE.getTime());
    expect(consultas()).toBe(2);
  });

  it("quem o portal não respondeu fica fora do mapa (desconhecido, não 'sem certificado')", async () => {
    fetchMock.mockResolvedValue(resposta({ error: "boom" }, 500));
    const r = await certificadosNoPortal([{ id: "a", senhaBubble: "" }]);
    expect(r.has("a")).toBe(false);
  });

  it("usa a senha do Bubble quando a do portal não abre o .pfx", async () => {
    const r = await certificadosNoPortal([{ id: "senha-errada", senhaBubble: "certa" }]);
    expect(r.get("senha-errada")?.validoAte).toBe(VENCE.getTime());
  });

  it("validade null quando nenhuma senha abre, mas o certificado continua listado", async () => {
    const r = await certificadosNoPortal([{ id: "senha-errada", senhaBubble: "outra" }]);
    expect(r.get("senha-errada")).toEqual({ validoAte: null, temSenha: true });
  });

  it("marca quando o portal não tem senha para o certificado", async () => {
    const r = await certificadosNoPortal([{ id: "sem-senha", senhaBubble: "" }]);
    expect(r.get("sem-senha")).toEqual({ validoAte: null, temSenha: false });
  });

  it("consulta cada locadora uma vez só, mesmo repetida", async () => {
    await certificadosNoPortal([
      { id: "a", senhaBubble: "" },
      { id: "a", senhaBubble: "" },
      { id: "b", senhaBubble: "" },
      { id: "", senhaBubble: "" },
    ]);
    expect(consultas()).toBe(2);
  });

  it("reaproveita a resposta em chamadas seguidas (cache)", async () => {
    await certificadosNoPortal([{ id: "a", senhaBubble: "" }]);
    await certificadosNoPortal([
      { id: "a", senhaBubble: "" },
      { id: "b", senhaBubble: "" },
    ]);
    expect(consultas()).toBe(2);
  });

  it("falha do portal fica guardada só por pouco tempo, para não travar toda carga", async () => {
    const agora = Date.now();
    const relogio = vi.spyOn(Date, "now").mockReturnValue(agora);
    fetchMock.mockResolvedValueOnce(resposta({ error: "boom" }, 500));

    expect((await certificadosNoPortal([{ id: "a", senhaBubble: "" }])).size).toBe(0);
    // Logo em seguida não consulta de novo (era isso que segurava o prazo inteiro).
    expect((await certificadosNoPortal([{ id: "a", senhaBubble: "" }])).size).toBe(0);
    expect(consultas()).toBe(1);

    // Passado o intervalo curto, tenta outra vez.
    relogio.mockReturnValue(agora + 31_000);
    expect((await certificadosNoPortal([{ id: "a", senhaBubble: "" }])).has("a")).toBe(true);
    expect(consultas()).toBe(2);
  });
  it("não segura a tela além do prazo: devolve o que já chegou e o resto vai para o cache", async () => {
    const lento = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: { body: string }) => {
      if (url === PORTAL_ARQUIVOS_URL && JSON.parse(init!.body).locadora_bubble_id === "c") {
        await new Promise((r) => setTimeout(r, 300));
      }
      return lento(url, init);
    });

    const inicio = Date.now();
    const r = await certificadosNoPortal(
      [
        { id: "a", senhaBubble: "" },
        { id: "c", senhaBubble: "" },
      ],
      { prazoMs: 100 },
    );
    expect(Date.now() - inicio).toBeLessThan(250);
    expect([...r.keys()]).toEqual(["a"]);

    // A consulta lenta termina em segundo plano e fica no cache para a próxima carga.
    await new Promise((resolve) => setTimeout(resolve, 400));
    const depois = await certificadosNoPortal([{ id: "c", senhaBubble: "" }], { prazoMs: 100 });
    expect(depois.has("c")).toBe(true);
    expect(consultas()).toBe(2);
  });
});

describe("certificadosNoPortal — limite de chamadas simultâneas", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    limparCacheCertificados();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("PROCURACAO_X_API_KEY", "x-key");
  });

  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("não dispara mais de 6 consultas ao portal ao mesmo tempo", async () => {
    // Com dezenas de chamadas simultâneas a Supabase engasga e todas estouram
    // o tempo — a tela inteira virava "sem certificado".
    let emVoo = 0;
    let pico = 0;
    fetchMock.mockImplementation(async () => {
      emVoo++;
      pico = Math.max(pico, emVoo);
      await new Promise((r) => setTimeout(r, 5));
      emVoo--;
      return resposta({ success: true, arquivos: [] });
    });

    const ids = Array.from({ length: 30 }, (_, i) => ({ id: `loc-${i}`, senhaBubble: "" }));
    await certificadosNoPortal(ids, { prazoMs: 5_000 });

    expect(fetchMock).toHaveBeenCalledTimes(30);
    expect(pico).toBeLessThanOrEqual(6);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PORTAL_ARQUIVOS_URL,
  buscarCertificadoPortal,
  escolherCertificado,
  type ArquivoPortal,
} from "./portal-arquivos.server";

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

  it("devolve a URL do certificado digital do portal", async () => {
    fetchMock.mockResolvedValue(
      resposta({
        success: true,
        total: 2,
        arquivos: [
          arquivo({ tipo: "cnpj" }),
          arquivo({ tipo: "certificado_digital", file_url: "https://x/cert.pfx" }),
        ],
      }),
    );
    expect(await buscarCertificadoPortal("loc")).toBe("https://x/cert.pfx");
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

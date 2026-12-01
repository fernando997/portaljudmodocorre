import forge from "node-forge";

/**
 * .pfx autoassinado para testes, com a cadeia titular + AC como nos
 * certificados ICP-Brasil reais. Só usado por arquivos *.test.ts.
 */
export function gerarPfxDeTeste(
  senha: string,
  venceEm: Date,
  acVenceEm = new Date(2040, 0, 1),
): Buffer {
  const keys = forge.pki.rsa.generateKeyPair({ bits: 512 });
  const novo = (cn: string, notAfter: Date) => {
    const c = forge.pki.createCertificate();
    c.publicKey = keys.publicKey;
    c.serialNumber = "01";
    c.validity.notBefore = new Date(2020, 0, 1);
    c.validity.notAfter = notAfter;
    c.setSubject([{ name: "commonName", value: cn }]);
    c.setIssuer([{ name: "commonName", value: "AC TESTE" }]);
    c.sign(keys.privateKey, forge.md.sha256.create());
    return c;
  };
  const p12 = forge.pkcs12.toPkcs12Asn1(
    keys.privateKey,
    [novo("AC TESTE", acVenceEm), novo("LOCADORA TESTE LTDA:12345678000199", venceEm)],
    senha,
    // count: 1 deixa a abertura do .pfx instantânea; o padrão (2048) deixa a suíte lenta.
    { algorithm: "3des", count: 1 },
  );
  return Buffer.from(forge.asn1.toDer(p12).getBytes(), "binary");
}

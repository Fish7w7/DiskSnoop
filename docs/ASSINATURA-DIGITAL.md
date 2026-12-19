# Assinatura digital dos executáveis — processo documentado

> Decisão A1 (14/12/2026): na 1.15.0, **só a documentação do processo**. Nenhum serviço foi contratado e nada foi assinado. Os executáveis da 1.15.0 continuam **sem assinatura de código**, como os da 1.14.1. As informações sobre provedores abaixo foram reunidas em dezembro de 2026; confira condições e preços atuais antes de contratar.

## 1. O que a assinatura resolve e o que não resolve

- **Hoje (1.14.1 e 1.15.0):** cada release publica `SHA256SUMS.txt`, e o Portable confere o hash do arquivo baixado antes de salvá-lo e antes de abri-lo. Isso garante **integridade** (o arquivo é o que a release lista), não **autoria**: quem controlar a release controla também o checksum (decisão D5).
- **Com a assinatura Authenticode:**
  - o Windows mostra o nome do editor em vez de "Fornecedor desconhecido";
  - qualquer alteração no arquivo invalida a assinatura;
  - o atualizador pode exigir que a nova versão tenha o mesmo editor da atual.
- **O que não resolve:** a assinatura não comprova que o código é seguro, e o aviso do SmartScreen depende da reputação acumulada pelo certificado ou pelo arquivo, não só de existir uma assinatura.

## 2. O que precisaria ser assinado

Na ordem em que o electron-builder gera os artefatos:

1. `win-unpacked\DiskSnoop.exe` (o app);
2. `win-unpacked\resources\elevate.exe` (usado pela rechecagem elevada) e, desde a 1.16.0, `win-unpacked\resources\engine\disksnoop-engine.exe` (motor nativo; ver a seção 6);
3. o desinstalador do NSIS (gerado durante o build do Setup);
4. `DiskSnoop-Setup-<versão>-x64.exe`;
5. `DiskSnoop-Portable-<versão>-x64.exe`.

`SHA256SUMS.txt` deve ser gerado **depois** da assinatura: a assinatura muda os bytes, e por isso o hash. O hook `afterAllArtifactBuild` (`scripts/after-all-artifact-build.js`) já roda sobre os artefatos finais, e essa ordem continua correta com a assinatura habilitada.

## 3. Opções de certificado

| Opção | Como funciona | Observações |
|---|---|---|
| Certificado OV de uma autoridade certificadora | Validação da organização ou do desenvolvedor individual; a chave privada fica num token de hardware ou num HSM na nuvem (exigência do CA/Browser Forum desde 2023) | Pago anualmente. Não dá reputação imediata no SmartScreen. |
| Certificado EV | Validação estendida; também em hardware ou HSM | Mais caro. Desde 2024 também não dá reputação imediata no SmartScreen. |
| Serviço de assinatura gerenciado na nuvem da Microsoft (Trusted Signing, depois renomeado Artifact Signing) | A chave fica na nuvem, a identidade é validada pela Microsoft, e a assinatura é feita pelo `signtool` com um plugin | Assinatura mensal. A disponibilidade para pessoas físicas e o país de residência exigido mudaram ao longo do tempo; confira antes. O electron-builder tem suporte nativo (`win.azureSignOptions`). |
| Programa gratuito para projetos de código aberto (por exemplo, SignPath Foundation) | A assinatura é feita pelo serviço, a partir de um build reproduzível no CI do projeto | Exige que o build rode no CI público e aceite as regras do programa. O certificado fica em nome da fundação, não do mantenedor. |

## 4. Processo sugerido (quando houver certificado)

1. **Segredos só no CI:** credenciais (certificado, senha ou identidade do serviço) como *secrets* do repositório, nunca no código nem no `package.json`. Builds locais continuam sem assinatura.
2. **Configuração do electron-builder:**
   - com um certificado em arquivo ou em HSM, use `CSC_LINK`/`CSC_KEY_PASSWORD`, ou `win.signtoolOptions` com o nome do certificado;
   - com o serviço da Microsoft, use `win.azureSignOptions` (endpoint, perfil de certificado e conta) e as variáveis `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` e `AZURE_CLIENT_SECRET`;
   - em ambos os casos, use **carimbo de tempo** (RFC 3161), para que a assinatura continue válida depois que o certificado expirar;
   - algoritmo SHA-256.
3. **Ordem do build:** assinar → gerar `SHA256SUMS.txt` → `release:verify` → `verify-package`. Nenhum passo muda com a assinatura além do primeiro.
4. **Verificação antes de publicar:**
   - `signtool verify /pa /v DiskSnoop-Setup-<versão>-x64.exe` (o mesmo para o Portable e o `DiskSnoop.exe` desempacotado);
   - no PowerShell, `Get-AuthenticodeSignature .\DiskSnoop-Setup-<versão>-x64.exe` deve mostrar `Status: Valid` e o editor esperado.
5. **Atualizador:** com a assinatura estável, o fluxo do Portable pode passar a exigir, além do SHA-256, que a assinatura do arquivo baixado seja válida e do mesmo editor (o app já tem a verificação de assinatura usada em "Tirar dúvida"). O Setup pode usar `publisherName` no electron-updater. **Isso fica para a versão que adotar a assinatura:** exigir antes quebraria as atualizações, porque nenhuma release assinada existe ainda.

## 5. Pendências

- Escolher o provedor e contratar: decisão do mantenedor, fora da 1.15.0.
- Depois da primeira release assinada, acompanhar a reputação no SmartScreen e documentar no README.
- A 1.16.0 adiciona outro executável a assinar (o motor nativo) e é distribuída sem assinatura, como as anteriores.

## 6. Motor nativo (1.16.0)

- `disksnoop-engine.exe` não tem assinatura. O app só o inicia se o SHA-256 for o gravado dentro do `app.asar` no build ([`MOTOR-NATIVO.md`](MOTOR-NATIVO.md), seção 5). Isso comprova que é o arquivo daquele build, não a autoria.
- Um executável novo e sem reputação pode ser bloqueado por antivírus ou pelo Smart App Control. Nesse caso, o scan usa o motor de compatibilidade, e nenhuma proteção é relaxada.
- **Ao adotar a assinatura:** assinar muda o hash. O motor precisa ser assinado **antes** de `engine-manifest.json` ser gravado e do empacotamento, e o electron-builder não deve assiná-lo de novo. O `verify-package` acusa a divergência.

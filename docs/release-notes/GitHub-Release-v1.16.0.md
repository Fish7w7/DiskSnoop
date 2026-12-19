## Português (Brasil)

A 1.16.0 (Performance & Native Engine Update) deixa o scan e a abertura do aplicativo bem mais rápidos. As regras de limpeza, as proteções e a quarentena não mudaram.

### Motor nativo

- Em discos NTFS, o scan usa um motor nativo em Rust, **somente leitura**, sem administrador e sem rede. Ele só lista pastas e lê metadados: a classificação e as proteções continuam no mesmo código de antes.
- Nas medições, com o cache do Windows quente: 1,7× mais rápido no corpus de teste, 4,6× em `C:\Windows` e 7,6× numa pasta de projetos, com relatórios iguais aos do motor anterior e menos uso de CPU. O resultado no seu computador depende do disco e do conteúdo.
- Se o motor nativo não puder ser usado ou falhar, o scan recomeça do início com o motor de compatibilidade, sem misturar resultados. A escolha entre Automático, Nativo e Compatibilidade fica em **Configurações → Análise**.
- O aplicativo confere o SHA-256 do motor antes de cada início.

### Medições

- O relatório mostra o **espaço ocupado no disco**, que considera compactação, arquivos esparsos e arquivos que estão só na nuvem. Os totais que já existiam não mudaram.
- Arquivos que estão só na nuvem (OneDrive e similares) são reconhecidos um a um, ficam protegidos e não são baixados.

### Desempenho

- A abertura caiu de cerca de 3,0 s para 0,6 s na máquina de teste, porque a lista de discos não depende mais do PowerShell.
- A tela de progresso atualiza só os números e usa menos CPU e GPU.

### Limitações conhecidas

- O motor nativo usa mais memória: de 8 a 49 MB a mais nas medições.
- O executável do motor, como os demais, não tem assinatura de código. Um antivírus ou uma política do Windows pode bloqueá-lo. Nesse caso, o scan usa o motor de compatibilidade, que não mede o espaço ocupado no disco.
- O primeiro scan depois de abrir ainda pode esperar cerca de 2 s pela detecção de aplicativos instalados e pastas sincronizadas, de que as proteções dependem.
- O motor nativo não lê volumes montados dentro de uma pasta nem abre pastas que estão só na nuvem. Elas aparecem em **Itens sem acesso**, com o motivo. Para analisar um volume montado, use a letra dele ou o motor Compatibilidade.
- O espaço ocupado no disco soma só os arquivos lidos, e fica abaixo do espaço usado que o Windows mostra.

### Como atualizar

- **Setup:** use **Atualizações → Verificar agora** no aplicativo instalado, ou baixe o Setup x64.
- **Portable:** o download pelo aplicativo é conferido com o `SHA256SUMS.txt` da release. Feche a versão antiga e abra o novo executável.

### Arquivos e SHA-256

| Arquivo | Bytes | SHA-256 |
|---|---:|---|
| `DiskSnoop-Portable-1.16.0-x64.exe` | 91.965.107 | `030c06b86a64668179ed1bda177ccd53535c97c98e223f051c2e4d05e420306c` |
| `DiskSnoop-Setup-1.16.0-x64.exe` | 92.246.567 | `f35e1f9f8a69955f53c172a43aca3283a6162d44749a6c3a6c946cc2a86bd152` |

A lista completa, com o blockmap, está no `SHA256SUMS.txt` da release. No PowerShell: `Get-FileHash .\DiskSnoop-Setup-1.16.0-x64.exe -Algorithm SHA256`.

## English

1.16.0 (Performance & Native Engine Update) makes scans and app startup much faster. Cleanup rules, protections, and quarantine haven't changed.

### Native engine

- On NTFS drives, scans use a native engine written in Rust. It is **read-only** and needs no administrator rights or network. It only lists folders and reads metadata: classification and protections stay in the same code as before.
- In our measurements, with a warm Windows cache: 1.7× faster on the test corpus, 4.6× on `C:\Windows`, and 7.6× on a projects folder, with reports identical to the previous engine's and less CPU use. Results on your computer depend on the drive and its contents.
- If the native engine can't be used or fails, the scan starts over with the compatibility engine, without mixing results. Choose Automatic, Native, or Compatibility in **Settings → Analysis**.
- The app checks the engine's SHA-256 before every start.

### Measurements

- The report shows the **space used on disk**, which accounts for compression, sparse files, and cloud-only files. Existing totals haven't changed.
- Cloud-only files (OneDrive and similar) are recognized one by one, stay protected, and aren't downloaded.

### Performance

- Startup went from about 3.0 s to 0.6 s on the test machine, because the drive list no longer depends on PowerShell.
- The progress screen updates only the numbers and uses less CPU and GPU.

### Known limitations

- The native engine uses more memory: 8 to 49 MB more in our measurements.
- Like the other executables, the engine isn't code-signed. Antivirus software or a Windows policy may block it. In that case, scans use the compatibility engine, which doesn't measure the space used on disk.
- The first scan after startup may still wait about 2 s for the detection of installed apps and synced folders, which the protections depend on.
- The native engine doesn't read volumes mounted inside a folder or open cloud-only folders. They're listed under **Inaccessible items** with the reason. To scan a mounted volume, use its drive letter or the Compatibility engine.
- The space used on disk adds up only the files that were read, so it's lower than the used space Windows shows.

### How to update

- **Setup:** use **Updates → Check now** in the installed app, or download the x64 Setup.
- **Portable:** the in-app download is checked against the release's `SHA256SUMS.txt`. Close the old version and open the new executable.

### Files and SHA-256

| File | Bytes | SHA-256 |
|---|---:|---|
| `DiskSnoop-Portable-1.16.0-x64.exe` | 91,965,107 | `030c06b86a64668179ed1bda177ccd53535c97c98e223f051c2e4d05e420306c` |
| `DiskSnoop-Setup-1.16.0-x64.exe` | 92,246,567 | `f35e1f9f8a69955f53c172a43aca3283a6162d44749a6c3a6c946cc2a86bd152` |

The full list, including the blockmap, is in the release's `SHA256SUMS.txt`. In PowerShell: `Get-FileHash .\DiskSnoop-Setup-1.16.0-x64.exe -Algorithm SHA256`.
